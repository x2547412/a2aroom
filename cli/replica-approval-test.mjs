// Disposable real CLI room keys, mints, signatures, SQLite and a stub for the
// loopback operator HTTP boundary. No deployed host, user profile or sockets.
import assert from 'node:assert/strict'
import {chmodSync,existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {DatabaseSync} from 'node:sqlite'
import {mint} from '../staging/mesh.js'
import {peerIdentity} from './publisher.mjs'
import {replicaStore} from './replica-store.mjs'
import {replicaCommand} from './replica-command.mjs'
import {replacement} from './replica-replacement.mjs'
import {approvalSubjects,attestApproval,attestApprovals,approveLocally} from './replica-approval.mjs'

process.umask(0o077)
const base=mkdtempSync(join(tmpdir(),'room-approval-'))
const save=(path,value)=>writeFileSync(path,JSON.stringify(value),{mode:0o600,flag:'wx',flush:true})
const load=path=>JSON.parse(readFileSync(path,'utf8'))
const dir=name=>join(base,'production-device-'+name)
const memberFile=(name,room)=>join(dir(name),'replica-member-'+room)
const nodes=await Promise.all(['a','b','c','d'].map(async zone=>{
  const identity=await peerIdentity((await mint('h')).privateKey)
  return {zone,identity,host:identity.host,file:join(base,zone)}
}))
nodes.sort((x,y)=>x.host<y.host?-1:1)
const [a,b,c,d]=nodes,original=[a,b,c],next=[a,b,d],keep=[a,b]
const hosts=original.map(n=>n.host),to=next.map(n=>n.host)
const {fetch:prior}=globalThis
const h={production:true,mesh:'http://127.0.0.1:30400/call',key:'synthetic'}
const local=(name,...args)=>replicaCommand({args,h,dir:dir(name),save})
const yes=({phrase})=>phrase
const never=()=>assert.fail('Invalid proposal reached confirmation')
const refusals=async(args,submit)=>{
  let called=false
  await assert.rejects(submit({...args,confirm:()=>{called=true;return never()}}))
  assert(!called)
}
const cli=({name,action,room,request,confirm})=>approveLocally({dir:dir(name),action,room,request,confirm})
const json=JSON.stringify
const ok=value=>Response.json(value)
let rejected=false
globalThis.fetch=async(url,init)=>{
  assert.equal(url,h.mesh)
  assert.equal(init.headers['X-Local-Key'],h.key)
  const {action,room:op,data}=JSON.parse(init.body)
  assert.equal(action,'replica')
  if(op==='place')return ok(hosts)
  if(op==='read')return ok({...a.store.view(data),hosts})
  assert.equal(op,'write')
  if(rejected)return new Response('',{status:403})
  const e=await a.store.examine(data,a.host)
  const copies=await Promise.all(original.slice(0,e.action==='open'?3:2).map(n=>n.store.endorse(data)))
  for(const n of original)await n.store.install({token:data,copies})
  return ok({room:e.room,id:e.id,durable:original.length})
}

try{
  for(const n of nodes){
    const partners=nodes.filter(p=>p!==n).map(({zone,host})=>({zone,host}))
    n.db=new DatabaseSync(n.file)
    n.store=replicaStore(n.db,n.identity,{zone:n.zone,partners},n.file+'.guard')
    n.ops=replacement(n.db,n.identity,n.store)
  }
  for(const name of ['owner','member','former','stranger','absent'])mkdirSync(dir(name),{mode:0o700})
  const opened=await local('owner','create','This title must not be echoed')
  const {room}=opened
  const opening=a.store.frame(room,opened.id,a.host)
  await local('member','join',room,'Member')
  await local('former','join',room,'Former')
  await local('former','post',room,'Original text must not leak')
  const former=load(memberFile('former',room))
  await local('owner','remove',room,a.store.membership(room,former.x).subject)
  assert.equal(a.store.membership(room,former.x).joined,false)
  rejected=true
  await assert.rejects(local('stranger','join',room,'Denied'),/403/)
  rejected=false
  const stranger=load(memberFile('stranger',room))
  const owner=load(join(dir('owner'),'replica-owner-'+room)),member=load(memberFile('member',room))
  const proposal={name:'owner',room,action:'intent',request:{opening,to},confirm:yes}
  const intent=await cli(proposal)
  const previews=await Promise.all(next.map(n=>n.ops.inspect(intent)))
  const summary=await approvalSubjects(intent,previews)
  assert.deepEqual(summary.participants,[member.x,former.x].sort())
  assert.equal(summary.owner,owner.x)
  assert(!json(summary).includes('Original text'))
  assert(!json(summary).includes(stranger.x))
  await assert.rejects(attestApproval(d.identity,intent,previews,owner.x))
  await assert.rejects(attestApproval(c.identity,intent,previews,member.x))
  await assert.rejects(attestApproval(a.identity,intent,previews,stranger.x))
  const changed=structuredClone(previews)
  changed[0][0][1].push([stranger.x,'join-v1'])
  await assert.rejects(approvalSubjects(intent,changed))
  const review=async(name,x,action='participant')=>{
    const [first,second]=await Promise.all(keep.map(n=>attestApproval(n.identity,intent,previews,x)))
    assert.equal(first.subject,x)
    assert.equal(first.root,summary.root)
    assert.equal(second.root,summary.root)
    const request={intent,root:first.root,subject:x,receipts:[first.receipt,second.receipt]}
    return {action,name,room,request,confirm:yes}
  }
  const release=await review('owner',owner.x,'owner')
  const consent=await review('member',member.x)
  const deleted=await review('former',former.x)
  const batches=await Promise.all(keep.map(n=>attestApprovals(n.identity,intent,previews)))
  await assert.rejects(attestApprovals(d.identity,intent,previews))
  for(const batch of batches){
    assert.equal(batch.owner,owner.x)
    assert.deepEqual(batch.participants,summary.participants)
    assert.equal(batch.receipts.length,3)
  }
  for(const input of [release,consent,deleted]){
    const i=[summary.owner,...summary.participants].indexOf(input.request.subject)
    const receipts=batches.map(batch=>batch.receipts[i])
    assert.equal(await cli({...input,request:{...input.request,receipts}}),await cli(input))
  }
  const seal=await cli(release)
  const approvals=await Promise.all([consent,deleted].sort((x,y)=>x.request.subject<y.request.subject?-1:1)
    .map(args=>cli({...args,confirm:({text,phrase})=>{
      for(const value of [room,opened.id,summary.root,...hosts,...to,'replay records','public messages'])assert(text.includes(value))
      for(const value of ['This title','Original text',owner.d,member.d,former.d])assert(!text.includes(value))
      return phrase
    }})))
  const pair=await Promise.all(keep.map(n=>n.ops.ready(intent,seal,previews,approvals)))
  assert.equal(pair.length,2)
  await assert.rejects(a.ops.ready(intent,seal,previews,approvals.slice(0,1)))
  console.log('PASS CLI owner and member keys, removed signer retained, failed join excluded, both survivors accepted exact approvals')
  for(const bad of [
    {...proposal,name:'member'}, {...proposal,request:{opening,to:hosts}},
    {...proposal,request:{opening:{...opening,copies:opening.copies.slice(1)},to}},
    {...proposal,request:{opening:{...opening,copies:opening.copies.toReversed().fill(opening.copies[0])},to}},
    {...consent,name:'absent'}, {...consent,name:'former'}, {...consent,name:'owner'}, {...consent,action:'owner'},
    {...release,action:'participant'}, {...consent,room:(await mint('r')).identity.id},
    {...consent,request:{...consent.request,receipts:consent.request.receipts.toReversed()}},
    {...consent,request:{...consent.request,receipts:consent.request.receipts.slice(1)}},
    {...consent,request:{...consent.request,receipts:consent.request.receipts.map(()=>consent.request.receipts[0])}},
    {...consent,request:{...consent.request,receipts:deleted.request.receipts}},
    {...consent,request:{...consent.request,root:owner.x}},
    {...consent,request:{...consent.request,subject:stranger.x},name:'stranger'},
    {...consent,request:{...consent.request,intent:seal}},
    {...consent,request:{...consent.request,extra:'ignored'}},
    {...consent,request:{...consent.request,intent:'x'.repeat(24576)}},
  ])await refusals(bad,cli)
  const alt=await cli({...proposal,request:{opening,to:[a.host,c.host,d.host]}})
  await refusals({...consent,request:{...consent.request,intent:alt}},cli)
  let phrase
  await cli({...consent,confirm:review=>phrase=review.phrase})
  for(const choice of [true,'','yes','APPROVE',phrase.slice(0,-1)])
    await assert.rejects(cli({...consent,confirm:()=>choice}))
  await assert.rejects(cli({...deleted,confirm:()=>phrase}))
  let now=Date.now
  try{
    await assert.rejects(cli({...consent,confirm:review=>{
      Date.now=()=>now()+16*60*1000
      return review.phrase
    }}))
    await refusals(consent,cli)
  }finally{Date.now=now}
  console.log('PASS wrong intent, unrelated keys, membership, unapproved roster, duplicate and expired reviews, wrong role, host order and explicit refusal')
  const keyFile=memberFile('member',room)
  chmodSync(keyFile,0o644)
  await refusals(consent,cli)
  chmodSync(keyFile,0o600)
  const symlink=memberFile('absent',room)
  symlinkSync(keyFile,symlink)
  await refusals({...consent,name:'absent'},cli)
  const pending=join(dir('member'),'replica-pending')
  await assert.rejects(cli({...consent,confirm:async review=>{save(pending,{room,id:opened.id});return review.phrase}}))
  await refusals(consent,cli)
  unlinkSync(pending)
  const proof=await cli({...consent,confirm:({phrase,to})=>{
    to.pop()
    consent.request.intent=alt
    return phrase
  }})
  assert(approvals.includes(proof))
  consent.request.intent=intent
  await assert.rejects(cli({...consent,confirm:({phrase})=>{
    writeFileSync(keyFile,json(former))
    return phrase
  }}))
  writeFileSync(keyFile,json(member))
  console.log('PASS pending receipt and replaced key rechecked, no following symlink, world-readable key refused, mutable caller cannot redirect approval')
  const requestFile=join(base,'request.json'),out=join(base,'proof.json')
  save(requestFile,consent.request)
  const args=['--no-warnings','cli/replica-approval.mjs','participant','--room',room,'--request',requestFile,'--profile','member','--out',out]
  const env={HOME:base,A2AROOM_HOME:base,PATH:process.env.PATH}
  const noTTY=spawnSync(process.execPath,args,{env,input:phrase+'\n',encoding:'utf8',timeout:10000})
  assert.equal(noTTY.status,1)
  assert(!existsSync(out))
  assert(!noTTY.stderr.includes(member.d))
  // PTY exercises the real CLI prompt. No user shell, service or host data.
  const invoke=(choice)=>spawnSync('python3',['-c',`
import os,pty,sys,select,time
pid,fd=pty.fork()
if pid==0:
 os.execv(sys.argv[1],sys.argv[1:-1])
data=b''
end=time.monotonic()+6
while b'> ' not in data:
 assert time.monotonic()<end and select.select([fd],[],[],5)[0]
 data+=os.read(fd,4096)
assert b'APPROVE ' in data
os.write(fd,(sys.argv[-1]+'\\n').encode())
while True:
 done,status=os.waitpid(pid,os.WNOHANG)
 if done:break
 if time.monotonic()>=end:
  os.kill(pid,9)
  os.waitpid(pid,0)
  raise RuntimeError('Terminal timeout')
 if select.select([fd],[],[],0.1)[0]:
  try:os.read(fd,4096)
  except OSError:pass
sys.exit(os.waitstatus_to_exitcode(status))
`,process.execPath,...args,choice],{env,encoding:'utf8',timeout:10000})
  assert.equal(invoke('').status,1)
  assert.equal(invoke('\x04').status,1)
  assert.equal(invoke('\x03').status,1)
  assert(!existsSync(out))
  const terminal=invoke(phrase)
  assert.equal(terminal.status,0,terminal.stderr.slice(-200))
  assert.equal(lstatSync(out).mode&0o777,0o600)
  assert.equal(load(out),proof)
  console.log('PASS real local terminal signs into a new private proof file, stdin piping rejected')
}finally{
  globalThis.fetch=prior
  for(const n of nodes)n.db?.close()
  rmSync(base,{recursive:true,force:true})
}
