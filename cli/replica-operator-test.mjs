// Only fresh hosts and synthetic CLI subjects. No human confirmations.
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {spawnSync} from 'node:child_process'
import {existsSync,mkdtempSync,mkdirSync,readFileSync,writeFileSync,realpathSync,rmSync,symlinkSync,unlinkSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createServer} from 'node:net'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import {mint} from '../staging/mesh.js'
import {peerIdentity} from './publisher.mjs'
import {operator} from './replica-operator.mjs'
import {approveLocally} from './replica-approval.mjs'
import {hash,replicaStore,signEvent} from './replica-store.mjs'

process.umask(0o077)
const base=realpathSync(mkdtempSync(join(tmpdir(),'operator-fixture-')))
const save=(dir,file,data)=>writeFileSync(join(dir,file),JSON.stringify(data),{mode:0o600,flag:'wx'})
const load=(dir,file)=>JSON.parse(readFileSync(join(dir,file)))
const owner=(await mint('r')).privateKey,author=(await mint('u')).privateKey
const room=owner.kid,confirm=async item=>{assert.equal(item.room??item.data.room,room);return item.phrase}
const nodes=await Promise.all(['a','b','c','d'].map(async zone=>{
  const key=(await mint('h')).privateKey
  const identity=await peerIdentity(key),root=join(base,zone),work=root+'-work'
  for(const dir of [root,work])mkdirSync(dir)
  const profile='device',dir=join(root,'production-device-'+profile)
  mkdirSync(dir)
  save(root,'production-key.json',key)
  const server=createServer().listen(0,'127.0.0.1')
  await once(server,'listening')
  return {root,dir,work,profile,confirm,room,mesh:join(root,'mesh.json'),identity,zone,
    host:identity.host,port:server.address().port,server}
}))
const [a,b,c,d]=nodes.sort((x,y)=>x.host<y.host?-1:1)
const group=[a,b,d],from=[a.host,b.host,c.host],to=group.map(n=>n.host)
const old=[a,b,c]
async function record(key,op,text){
  const token=await signEvent(key,room,from,op,text,undefined,Date.now()-12000)
  const copies=await Promise.all((op==='open'?old:[a,b]).map(n=>n.identity.signCopy(hash(token),Date.now())))
  for(const n of [a,b])await n.store.install({token,copies})
}
async function start(n,mode){n.op=await operator({...n,mode})}
async function stop(n){await n.op?.close();n.op=null}
async function begin(mode){
  for(const n of group)await start(n,mode)
  for(let i=0;i<200;i++){
    const ready=await Promise.all(group.map(async n=>
      (await n.op.command('status')).connected===(mode==='transfer' && n!==a?1:2)))
    if(ready.every(Boolean))return
    await delay(40)
  }
  throw Error('no quorum')
}
try{
  for(const n of group){
    const partners=nodes.filter(x=>x!==n)
    const replicas={zone:n.zone,partners:partners.map(({zone,host})=>({zone,host}))}
    save(n.root,'mesh.json',{official:false,listen:n.port,replicas,
      peers:partners.map(p=>({host:p.host,...(p.host>n.host && {url:'ws://127.0.0.1:'+p.port+'/peer-v1'})}))})
    n.db=new DatabaseSync(join(n.root,'peer-v1.sqlite'))
    n.store=replicaStore(n.db,n.identity,replicas,join(n.root,'replica.guard'))
  }
  await record(owner,'open','Console')
  await record(author,'join','Test')
  await record(author,'post','Prior')
  for(const n of nodes){n.db?.close();n.db=null;await new Promise(done=>n.server.close(done))}
  save(a.dir,'replica-owner-'+room,owner)
  save(b.dir,'replica-member-'+room,author)
  save(a.work,'hosts.json',to)
  await assert.rejects(operator({...a,mode:'opening',confirm:async()=>''}),/403/)
  await assert.rejects(operator({...a,mode:'opening',work:a.root}),/403/)
  const args=['--no-warnings','cli/replica-operator.mjs','opening','--room',room,'--work',a.work,'--mesh',a.mesh]
  const env={HOME:base,A2AROOM_HOME:a.root,PATH:process.env.PATH}
  assert.equal(spawnSync(process.execPath,args,{input:'yes\n',env,timeout:8000}).status,1)
  // A real terminal and a synthetic operator. Never collect terminal text.
  const trial=choice=>spawnSync('python3',['-c',String.raw`
import os,pty,re,select,sys,time
pid,fd=pty.fork()
if pid==0: os.execv(sys.argv[1],sys.argv[1:-1])
end=time.monotonic()+8
try:
 data=b''
 while time.monotonic()<end:
  if not select.select([fd],[],[],.1)[0]: continue
  data+=os.read(fd,4096)
  if b'to proceed or press Enter to refuse.' in data: break
 match=re.search(rb'Type (OPENING [\w-]{16}) to proceed',data)
 assert match and b'"room":' in data and b'"from":' in data and b'"to":' in data
 os.write(fd,(match.group(1) if sys.argv[-1]=='confirm' else b'')+b'\n')
 while time.monotonic()<end:
  done,status=os.waitpid(pid,os.WNOHANG)
  if done:
   pid=0
   sys.exit(os.waitstatus_to_exitcode(status))
  if select.select([fd],[],[],.1)[0]:
   try:os.read(fd,4096)
   except OSError:pass
 raise RuntimeError('terminal timeout')
finally:
 if pid:
  os.kill(pid,9)
  os.waitpid(pid,0)
`,process.execPath,...args,choice],{env,timeout:12000})
  assert.equal(trial('cancel').status,1)
  assert(!existsSync(join(a.work,'opening.json')))
  assert.equal(trial('confirm').status,0)
  assert(existsSync(join(a.work,'opening.json')))
  console.log('PASS terminal refuses piped input and cancellation, explicit operator confirmation exports the signed opening')
  const intent=await approveLocally({action:'intent',room,request:load(a.work,'opening.json'),dir:a.dir,confirm})
  for(const n of group)save(n.work,'intent.json',intent)
  const blocked=new DatabaseSync(join(a.root,'daemon-lock'))
  blocked.exec('BEGIN IMMEDIATE')
  await assert.rejects(start(a,'transfer'),/409/)
  blocked.close()
  await begin('transfer')
  await assert.rejects(a.op.command('commit'))
  await assert.rejects(b.op.command('review'),/403/)
  const {batch,participants}=await a.op.command('review')
  assert.deepEqual(participants,[author.x])
  for(const [action,key,n] of [['owner',owner,a],['participant',author,b]]){
    await assert.rejects(a.op.command('prepare'))
    const request=load(join(a.work,batch),'review-'+key.x+'.json')
    const proof=await approveLocally({dir:n.dir,room,action,request,confirm})
    save(a.work,'proof-'+key.x+'.json',proof)
  }
  console.log('PASS explicit consent, exclusive host lock, role separation, missing owner and participant refusal')
  assert((await a.op.command('prepare')).prepared)
  const saved=load(a.work,'bundle.json')
  assert(!JSON.stringify(saved).includes('Prior') && !JSON.stringify(saved).includes(author.d))
  await Promise.all(group.map(stop))
  await begin('transfer')
  const result=await a.op.command('commit')
  assert.deepEqual(result.hosts,to)
  assert.deepEqual(result,await a.op.command('commit'))
  await Promise.all(group.map(stop))
  console.log('PASS preserved signed bundle across console restarts, deterministic commit and confirmation')
  await begin('activate')
  assert.equal((await d.op.command('read')).events[0].text,'Prior')
  await b.op.command('post','After')
  const posted=Date.now()
  await assert.rejects(b.op.command('post','Too soon'),/429/)
  await d.op.command('join','Another')
  const {id}=await d.op.command('post','Remote')
  await assert.rejects(d.op.command('close'))
  await a.op.command('hide',id)
  assert.deepEqual((await d.op.command('read')).events.map(e=>e.text).sort(),['After','Prior'])
  await Promise.all(group.map(stop))
  console.log('PASS original keys still usable, new member, non-owner rejection and owner moderation')
  await begin('serve')
  await stop(d)
  const pending='replica-pending'
  save(b.dir,pending,{id,room,generation:hash('foreign')})
  await assert.rejects(b.op.command('receipt'),/409/)
  await assert.rejects(b.op.command('forget',id),/409/)
  unlinkSync(join(b.dir,pending))
  symlinkSync(join(b.dir,'replica-member-'+room),join(b.dir,pending))
  await assert.rejects(b.op.command('post','fail'),/403/)
  unlinkSync(join(b.dir,pending))
  await delay(Math.max(0,5100+posted-Date.now()))
  await b.op.command('post','Reopened')
  await a.op.command('close')
  await assert.rejects(b.op.command('read'),/404/)
  console.log('PASS foreign receipts and symlinks rejected, existing pair continues after restart and closes')
}finally{
  for(const n of nodes){await stop(n);n.db?.close();n.server.close()}
  rmSync(base,{recursive:true,force:true})
}
