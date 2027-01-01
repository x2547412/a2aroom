// Local operator console for disposable public replicas. No new
// listener for administrative operations. Never infer a default host profile.
import {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
import {lstatSync,readFileSync,realpathSync,renameSync,writeFileSync,mkdirSync} from 'node:fs'
import {dirname,isAbsolute,join,resolve} from 'node:path'
import {parseArgs} from 'node:util'
import {createInterface} from 'node:readline/promises'
import {peerIdentity} from './publisher.mjs'
import {readConfig} from './peer-mesh.mjs'
import {protectFederation} from './update.mjs'
import {ensure,hash,roomID,replicaStore,syncDirectory} from './replica-store.mjs'
import {replacement,replacementPlan} from './replica-replacement.mjs'
import {openTransfer} from './replica-transfer.mjs'
import {serveSuccessor} from './replica-serving.mjs'
import {successorCommand} from './replica-command.mjs'

const json=JSON.stringify
const stat=path=>lstatSync(path,{throwIfNoEntry:false})
const owned=s=>s && s.uid===process.getuid() && !(s.mode&0o077)
function directory(path){
  const s=stat(path)
  ensure(owned(s) && s.isDirectory() && realpathSync(path)===path)
}
function file(path,limit=Infinity,optional=false){
  const s=stat(path)
  if(!s && optional)return
  ensure(owned(s) && s.isFile() && s.nlink===1 && s.size<=limit)
}
function read(path,limit=1024*1024){
  file(path,limit)
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(path)))
}
// The exclusive lock serializes this host. Never replace a recovery bundle.
function save(path,object){
  if(stat(path)){
    ensure(json(read(path))===json(object),409)
    return
  }
  const tmp=join(dirname(path),'.pending-'+randomUUID())
  writeFileSync(tmp,json(object),{mode:0o600,flag:'wx',flush:true})
  renameSync(tmp,path)
  syncDirectory(dirname(path))
}
function lock(path){
  file(path,Infinity,true)
  const db=new DatabaseSync(path)
  try{db.exec('PRAGMA busy_timeout=200; BEGIN IMMEDIATE');return db}
  catch{db.close();throw Error('409')}
}
const phaseNames=['opening','transfer','activate','serve']
async function confirmChange(confirm,phase,data){
  const fingerprint=hash(json(['operator-action-v1',phase,data]))
  const phrase=phase.toUpperCase()+' '+fingerprint.slice(0,16)
  ensure(await confirm({phase,data:structuredClone(data),phrase})===phrase)
}
async function withProfile(root,profile,room,session,args){
  const dir=join(root,'production-device-'+profile)
  if(!stat(dir)){mkdirSync(dir,{mode:0o700});syncDirectory(root)}
  directory(dir)
  const guard=lock(join(dir,'lock'))
  try{
    for(const suffix of ['pending','owner-'+room,'member-'+room])
      file(join(dir,'replica-'+suffix),2048,true)
    return await successorCommand({session,room,args,dir,save})
  }finally{guard.close()}
}
export async function operator({root,work,mesh,room,mode,profile='default',confirm}){
  ensure(phaseNames.includes(mode) && roomID(room) && typeof confirm==='function' &&
    typeof profile==='string' && /^[a-zA-Z0-9_-]{1,40}$/.test(profile),400)
  for(const dir of [root,work]){
    ensure(isAbsolute(dir))
    directory(dir)
  }
  ensure(root!==work)
  const path=name=>join(work,name+'.json')
  const config=readConfig(mesh)
  ensure(!config.official && config.replicas && config.peers.every(p=>!p.url||p.url.startsWith('ws://127.0.0.1:')))
  // A single console per working directory, even with different host roots.
  const workLock=lock(join(work,'console.lock'))
  let guard,db,session,running,closing
  async function finish(){
    try{await running?.catch(()=>{});await session?.close()}
    finally{
      try{db?.close()}finally{try{guard?.close()}finally{workLock.close()}}
    }
  }
  function close(){
    if(!closing)closing=finish()
    return closing
  }
  try{
    guard=lock(join(root,'daemon-lock'))
    const identity=await peerIdentity(read(join(root,'production-key.json'),2048))
    const self=identity.host
    const fileName=join(root,'peer-v1.sqlite'),guardFile=join(root,'replica.guard')
    file(fileName)
    file(guardFile,139)
    const serve=mode==='activate'||mode==='serve'
    const intent=mode==='transfer'?read(path('intent'),2048):null
    const plan=intent?await replacementPlan(intent):null
    if(mode==='transfer')ensure(plan && plan.room===room && plan.to.includes(self))
    // The installed CLI holds the installation lock. Mark this existing
    // storage before opening its database under the exclusive daemon lock.
    protectFederation(root,true)
    db=new DatabaseSync(fileName)
    const store=replicaStore(db,identity,config.replicas,guardFile)
    if(mode==='opening'){
      const from=store.roster(room),to=read(path('hosts'),512)
      ensure(from && !store.closed(room) && store.permitted(to) &&
        from.filter(h=>to.includes(h)).length===2 && from.includes(self))
      const opening=store.frame(room,store.opening(room),self)
      await confirmChange(confirm,mode,{self,room,from,to})
      save(path('opening'),{opening,to})
      await close()
      return {closed:true,close}
    }
    const ops=replacement(db,identity,store)
    const description=serve?{room,self,to:(await ops.recover(room)).hosts}:
      {room,self,from:plan.from,to:plan.to,opening:plan.opening}
    await confirmChange(confirm,mode,description)
    session=serve?await serveSuccessor({identity,config,ops,room,create:mode==='activate'}):
      await openTransfer({identity,config,ops,intent})
    const leader=!serve && session.coordinator
    let reviewed
    async function run(action,value){
      ensure(typeof action==='string' && (!value||typeof value==='string') && (value?.length??0)<=8192,400)
      if(action==='status')return {mode,self,room,leader,connected:session.connected(),generation:session.id}
      if(serve){
        let args
        if(['list','receipt'].includes(action))args=[action]
        else if(action==='forget')args=[action,value]
        else if(['read','close'].includes(action))args=[action,room]
        else {
          ensure(['join','post','hide','remove'].includes(action) && value,400)
          args=[action,room,value]
        }
        ensure(!value||args.at(-1)===value,400)
        if(['close','remove','hide','forget'].includes(action))
          await confirmChange(confirm,action,{...description,profile,generation:session.id,value})
        return withProfile(root,profile,room,session,args)
      }
      ensure(leader && value===undefined)
      if(action==='review'){
        ensure(!stat(path('bundle')),409)
        reviewed=null
        const {owner,participants,root:digest}=await session.preview()
        const subjects=[owner,...participants]
        const batch=randomUUID()
        const folder=join(work,batch)
        mkdirSync(folder,{mode:0o700})
        syncDirectory(work)
        for(const key of subjects){
          ensure(/^[\w-]{43}$/.test(key))
          save(join(folder,'review-'+key+'.json'),await session.review(key))
        }
        reviewed={owner,participants,digest}
        return {batch,owner,participants,digest}
      }
      if(action==='prepare'){
        ensure(reviewed && !stat(path('bundle')),409)
        const {owner,participants,digest}=reviewed
        const proof=key=>{
          const token=read(path('proof-'+key),2048)
          ensure(typeof token==='string')
          return token
        }
        const evidence=[intent,digest,proof(owner),participants.map(proof)]
        if(stat(path('approved')))ensure(json(read(path('approved')))===json(evidence),409)
        await confirmChange(confirm,action,{...description,digest,participants:participants.length})
        // Preserve exact inputs before either survivor can record a hold.
        // Invalid input must not prevent a fresh attempt with valid approvals.
        const pending=path('request-'+hash(json(evidence)))
        save(pending,evidence)
        const result=await session.prepare(evidence[2],evidence[3])
        save(path('approved'),evidence)
        save(path('bundle'),result)
        return {prepared:true,digest,bundle:hash(json(result))}
      }
      ensure(action==='commit',400)
      const bundle=read(path('bundle')),evidence=read(path('approved'))
      ensure(evidence[0]===intent && bundle[0]===intent &&
        json(bundle.slice(1,3))===json(evidence.slice(2)))
      await confirmChange(confirm,action,{...description,digest:evidence[1],bundle:hash(json(bundle))})
      const accepted=await session.commit(bundle)
      save(path('accepted'),accepted)
      return accepted
    }
    return {leader,close,async command(...args){
      ensure(!running && !closing,409)
      try{running=run(...args);return await running}finally{running=null}
    }}
  }catch(err){await close();throw err}
}

function safe(value){
  return json(value).replace(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,'?')
}
async function main(args){
  process.umask(0o077)
  ensure(process.stdin.isTTY&&process.stderr.isTTY&&process.stdout.isTTY)
  const {values,positionals,tokens}=parseArgs({args,tokens:true,allowPositionals:true,options:{
    room:{type:'string'},work:{type:'string'},mesh:{type:'string'},profile:{type:'string'}
  }})
  ensure(tokens.filter(t=>t.kind==='option').length===Object.keys(values).length,400)
  ensure(positionals.length===1 && values.work && values.mesh && process.env.A2AROOM_HOME,400)
  const io=createInterface({input:process.stdin,output:process.stderr,terminal:true,historySize:0})
  const abort=new AbortController()
  const stop=()=>{abort.abort();io.close()}
  io.once('SIGINT',stop)
  io.once('close',()=>abort.abort())
  process.once('SIGTERM',stop)
  const ask=text=>io.question(text,{signal:abort.signal})
  const confirm=async({phase,data,phrase})=>{
    console.error('Experimental public storage. Check the exact room, host IDs and action.')
    if(['prepare','commit'].includes(phase))
      console.error('This can permanently disable the old room. Keep all recovery files.')
    if(phase==='transfer')console.error('The coordinator can request this transfer after approval.')
    console.error(safe(data))
    return ask('Type '+phrase+' to proceed or press Enter to refuse. ')
  }
  let handle
  try{
    handle=await operator({...values,mode:positionals[0],root:resolve(process.env.A2AROOM_HOME),
      work:resolve(values.work),confirm})
    if(handle.closed)return console.log('Wrote opening.json')
    console.error((handle.leader?'review, prepare, commit, ':positionals[0]==='transfer'?'':'list, read, join NAME, post TEXT, receipt, forget ID, hide ID, remove ID, close, ')+'status, quit')
    while(!abort.signal.aborted){
      const line=await ask('> ')
      if(line==='quit')break
      const split=line.indexOf(' ')
      try{
        const result=await handle.command(...(split===-1?[line]:[line.slice(0,split),line.slice(split+1)]))
        console.log(safe(result))
      }catch{console.error('Operation unconfirmed. Check status and recovery evidence before retrying.')}
    }
  }finally{io.close();await handle?.close()}
}
export async function operatorCLI(args){
  try{await main(args)}catch{
    console.error('Operator session stopped. Do not discard the recovery files or revert a held room.')
    process.exitCode=1
  }
}
if(import.meta.main)await operatorCLI(process.argv.slice(2))
