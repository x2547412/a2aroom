// Local synthetic identities and SQLite only. Kill disposable processes
// immediately before and after each durable handoff boundary.
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {copyFileSync,existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {fileURLToPath} from 'node:url'
import {mint} from '../staging/mesh.js'
import {replicaNetwork} from './replica-net.mjs'
import {publisher} from './publisher.mjs'
import {hash,replicaStore,signEvent} from './replica-store.mjs'
import {previewReplacement,consentToMove,authorizeReplacement,approveReplacement,checkReplacement,replacement,replacementRoot} from './replica-replacement.mjs'

process.umask(0o077)
const [dir,which,method,edge]=process.argv.slice(2)
const root=dir??mkdtempSync(join(tmpdir(),'replacement-'))
const save=(file,value)=>writeFileSync(file,JSON.stringify(value),{mode:0o600})
const nodes=await Promise.all(['a','b','c','d','e'].map(async zone=>{
  const identity=await publisher(join(root,zone),save,'https://example.test')
  return {zone,identity,host:identity.host,file:join(root,zone+'.db')}
}))
const [a,b,c]=nodes.slice(0,3).sort((x,y)=>x.host<y.host?-1:1)
const [d,e]=nodes.slice(3),old=[a,b,c],next=[a,b,d]
const from=old.map(n=>n.host),to=next.map(n=>n.host).sort()
function start(n,file=n.file){
  n.db?.close()
  n.db=new DatabaseSync(file)
  const partners=nodes.filter(v=>v!==n).map(({host,zone})=>({host,zone}))
  n.store=replicaStore(n.db,n.identity,{zone:n.zone,partners},file+'.guard')
  n.ops=replacement(n.db,n.identity,n.store)
  return n.ops
}
const fixture=join(root,'args')
if(dir){
  const node=nodes.find(n=>n.zone===which)
  const ops=start(node,join(root,'child-'+which+'-'+method))
  const exec=node.db.exec.bind(node.db)
  node.db.exec=sql=>{
    if(sql==='COMMIT' && edge==='before')process.kill(process.pid,'SIGKILL')
    exec(sql)
    if(sql==='COMMIT' && edge==='after')process.kill(process.pid,'SIGKILL')
  }
  await ops[method](...JSON.parse(readFileSync(fixture)))
  throw Error('Commit boundary missed')
}
async function crash(n,op,...args){
  const file=join(root,'child-'+n.zone+'-'+op)
  save(fixture,args)
  for(const side of ['before','after']){
    for(const suffix of ['','.guard'])copyFileSync(n.file+suffix,file+suffix)
    const marker='.retired-'+room
    if(op!=='freeze')copyFileSync(n.file+marker,file+marker)
    else rmSync(file+marker,{force:true})
    const child=spawnSync(process.execPath,[fileURLToPath(import.meta.url),root,n.zone,op,side],{timeout:10000})
    assert.equal(child.signal,'SIGKILL',child.stderr.toString())
    const reboot={...n,db:null}
    try {
      const db=reboot.db=new DatabaseSync(file)
      const partners=nodes.filter(v=>v!==n).map(({host,zone})=>({host,zone}))
      const store=replicaStore(db,n.identity,{zone:n.zone,partners},file+'.guard')
      const ops=replacement(db,n.identity,store)
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
      const row=db.prepare('SELECT * FROM replica_replacement WHERE room=?').get(room)
      assert.equal(!!row,op!=='freeze'||side==='after')
      assert.equal(!!row?.seal,op==='accept'||(op==='stage'&&side==='after'))
      assert.equal(!!row?.certificate,op==='accept'&&side==='after')
      const network=()=>replicaNetwork({db,identity:n.identity,guardFile:file+'.guard',
        config:{peers:partners,replicas:{zone:n.zone,partners}}})
      if(!row)assert.throws(network,/503/)
      else {
        const net=network()
        try{await assert.rejects(net.control('read',room),/404/)}finally{net.stop()}
      }
      assert.throws(()=>ops.fence(room,0,c.host))
      if(!row && n===a)await assert.rejects(ops.freeze(alternate,args[1]))
      assert.throws(()=>ops.fence(room,1,b.host))
      await ops[op](...args)
      if(op==='accept')ops.fence(room,1,b.host)
      // Only remove the synthetic marker for this disposable crash copy.
      rmSync(file+marker)
      assert.throws(network,/503/)
    } finally {reboot.db?.close()}
  }
}
const {privateKey:owner,identity:{id:room}}=await mint('r')
const actor=(await mint('u')).privateKey,other=(await mint('u')).privateKey
async function packet(action,value,key=owner,id=room){
  const token=await signEvent(key,id,from,action,value)
  const voters=action==='open'?old:[a,c]
  const copies=await Promise.all(voters.map(n=>n.identity.signCopy(hash(token),Date.now())))
  return {token,copies}
}
async function place(nodes,frame){
  return (await Promise.all(nodes.map(n=>n.store.install(frame))))[0]
}
const intentFor=(key,id,targets=to)=>authorizeReplacement(key,id,a.store.opening(id),from,targets)
const inspect=intent=>Promise.all(next.map(n=>n.ops.inspect(intent)))
const freeze=(intent,pair)=>Promise.all(next.map(n=>n.ops.freeze(intent,pair)))
async function planned(intent,key,actors=[]){
  const preview=await inspect(intent),rootHash=await previewReplacement(intent,preview)
  const seal=await approveReplacement(key,intent,rootHash)
  const proofs=await Promise.all(actors.toSorted((x,y)=>x.x<y.x?-1:1).map(k=>consentToMove(k,intent,rootHash)))
  const pair=await Promise.all([a,b].map(n=>n.ops.ready(intent,seal,preview,proofs)))
  return {preview,rootHash,seal,proofs,pair}
}
function unfrozen(id){
  for(const n of next){
    assert(!existsSync(n.file+'.retired-'+id))
    assert.equal(n.db.prepare('SELECT 1 FROM replica_replacement WHERE room=?').get(id),undefined)
  }
}
const clone=structuredClone
let alternate
try {
  for(const n of next)start(n)
  const opening=await place([a,b],await packet('open','Replacement'))
  await place([a,b],await packet('join','Guest',actor))
  await place([a,b],await packet('join','Removed',other))
  const visible=await place([a],await packet('post','Survives',actor))
  const hidden=await place([a,b],await packet('post','Hidden content',actor))
  await place([a,b],await packet('post','Removed content',other))
  const subject=b.store.membership(room,other.x).subject
  await place([b],await packet('remove',subject))
  await place([b],await packet('hide',hidden))
  a.db.exec("CREATE TABLE fake_dm(text); INSERT INTO fake_dm VALUES('PRIVATE')")
  const separate=await mint('r'),sid=separate.identity.id
  await place([a,b],await packet('open','Other room',separate.privateKey,sid))
  const intent=await intentFor(owner,room)
  alternate=await intentFor(owner,room,[a.host,b.host,e.host].sort())
  await assert.rejects(intentFor(other,room))
  await assert.rejects(intentFor(owner,room,from))
  await assert.rejects(a.ops.inspect(await authorizeReplacement(owner,room,hash('fake'),from,to)))
  await assert.rejects(a.ops.inspect(await intentFor(owner,room,[b.host,c.host,d.host].sort())))
  const blocked=replacement(a.db,a.identity,{...a.store,permitted:()=>false})
  await assert.rejects(blocked.inspect(intent))
  const {preview,rootHash,seal,proofs,pair}=await planned(intent,owner,[actor,other])
  await assert.rejects(a.ops.ready(intent,seal,preview,proofs.slice(0,1)))
  await assert.rejects(d.ops.ready(intent,seal,preview,proofs))
  await assert.rejects(replacementRoot(intent,preview))
  await assert.rejects(a.ops.freeze(intent))
  await assert.rejects(a.ops.freeze(intent,[pair[0],pair[0]]))
  await assert.rejects(d.ops.freeze(intent,pair.toReversed()))
  await assert.rejects(a.ops.freeze(alternate,pair))
  assert(!JSON.stringify(pair).includes(actor.x))
  unfrozen(room)
  for(const n of [a,d])await crash(n,'freeze',intent,pair)
  const staleDb=join(root,'rollback')
  for(const suffix of ['','.guard'])copyFileSync(a.file+suffix,staleDb+suffix)
  const frozen=await freeze(intent,pair)
  copyFileSync(a.file+'.retired-'+room,staleDb+'.retired-'+room)
  const rollback={...a,db:null}
  try {
    const guard=start(rollback,staleDb)
    assert.throws(()=>guard.fence(room,0,b.host))
    await assert.rejects(guard.freeze(alternate,pair))
    assert.deepEqual(await guard.freeze(intent,pair),frozen[0])
  } finally {rollback.db?.close()}
  assert.deepEqual(await freeze(intent,pair),frozen)
  for(const n of next){
    assert.throws(()=>n.ops.fence(room,0,c.host))
    assert.throws(()=>n.ops.fence(room,1,a.host))
  }
  a.ops.fence(sid,0,b.host)
  await assert.rejects(a.ops.freeze(alternate,pair))
  await assert.rejects(replacementRoot(intent,frozen.slice(0,2)))
  await assert.rejects(replacementRoot(intent,[frozen[0],frozen[0],frozen[2]]))
  const stale=clone(frozen)
  stale[1][0][0].pop()
  await assert.rejects(replacementRoot(intent,stale))
  // Even a survivor's valid envelope cannot replace an original copy.
  const badFrame=clone(frozen)
  const copies=badFrame[0][0][0][0].copies
  copies[0]=copies[1]
  badFrame[0][1]=await a.identity.signCopy(hash(JSON.stringify(['a2aroom-replacement-v1','freeze',
    hash(intent),hash(JSON.stringify(badFrame[0][0]))])),Date.now())
  await assert.rejects(replacementRoot(intent,badFrame))
  assert.equal(await replacementRoot(intent,frozen),rootHash)
  await assert.rejects(previewReplacement(intent,frozen))
  await assert.rejects(approveReplacement(other,intent,rootHash))
  await assert.rejects(a.ops.stage(intent,await approveReplacement(owner,intent,hash('bad')),frozen))
  const stranger=(await mint('u')).privateKey
  await assert.rejects(consentToMove(owner,intent,rootHash))
  for(const invalid of [undefined,[],proofs.toReversed(),proofs.slice(0,1),[proofs[0],proofs[0]],
    [proofs[0],await consentToMove(stranger,intent,rootHash)],
    [proofs[0],await consentToMove(other,alternate,rootHash)],
    [proofs[0],await consentToMove(other,intent,hash('wrong'))]]){
    await assert.rejects(a.ops.stage(intent,seal,frozen,invalid))
    assert.equal(a.db.prepare('SELECT archive FROM replica_replacement WHERE room=?').get(room).archive,null)
  }
  console.log('PASS missing, duplicate, foreign, wrong-roster and wrong-snapshot consents block archive release')
  await crash(a,'stage',intent,seal,frozen,proofs)
  const [one,two]=await Promise.all([a,b].map(n=>n.ops.stage(intent,seal,frozen,proofs)))
  const [archive,first]=one
  start(a)
  await assert.rejects(a.ops.stage(intent,seal,frozen,proofs.toReversed()))
  assert.deepEqual(await a.ops.stage(intent,seal,frozen,proofs),one)
  console.log('PASS ordered consent records and exact storage receipt after restart')
  assert.deepEqual(archive,two[0])
  assert.equal(archive[1].length,8)
  assert.equal(archive[0].length,5)
  const actions=archive[0].map(f=>JSON.parse(Buffer.from(f.token.split('.')[1],'base64url')))
  assert.deepEqual(actions.map(x=>x.action),['open','hide','remove','join','post'])
  assert.equal(actions.at(-1).value,'Survives')
  assert.equal(hash(archive[0][0].token),opening)
  assert.equal(hash(archive[0].at(-1).token),visible)
  assert.equal(actions[2].value,subject)
  assert(!JSON.stringify(archive).includes('PRIVATE'))
  assert(!JSON.stringify(archive).includes(owner.d))
  const evidence=[archive,[first,two[1]]]
  const changed=clone(evidence)
  changed[0][1].pop()
  await assert.rejects(d.ops.stage(intent,seal,changed,proofs))
  await assert.rejects(d.ops.stage(intent,seal,[archive,[first,first]],proofs))
  await assert.rejects(d.ops.stage(intent,seal,[archive,[first,frozen[1][1]]],proofs))
  await assert.rejects(d.ops.stage(intent,seal,evidence,proofs.slice(1)))
  await crash(d,'stage',intent,seal,evidence,proofs)
  const [,last]=await d.ops.stage(intent,seal,evidence,proofs)
  const cert=[intent,seal,[first,two[1],last],proofs]
  await assert.rejects(checkReplacement([intent,seal,cert[2],proofs.slice(1)]))
  assert.equal((await checkReplacement(cert)).root,rootHash)
  await assert.rejects(checkReplacement([alternate,seal,cert[2],proofs]))
  await assert.rejects(a.ops.accept([intent,seal,[first,two[1]],proofs]))
  await assert.rejects(a.ops.accept([intent,seal,[first,two[1],first],proofs]))
  for(const n of [a,d])await crash(n,'accept',cert)
  console.log('PASS 12 SIGKILL boundaries, freeze/stage/accept retries, stale database fenced and original proof recovered')
  for(const n of next){
    assert.throws(()=>n.ops.fence(room,1,a.host))
    assert.deepEqual(await n.ops.accept(cert),{room,epoch:1,hosts:to,archive})
    start(n)
    assert.throws(()=>n.ops.fence(room,1,b.host))
    assert.deepEqual((await n.ops.recover(room)).archive,archive)
    n.ops.fence(room,1,b.host)
    assert.throws(()=>n.ops.fence(room,1,c.host))
    assert.throws(()=>n.ops.fence(room,0,a.host))
    assert.throws(()=>n.ops.fence(room,2,b.host))
  }
  await assert.rejects(a.ops.freeze(alternate))
  console.log('PASS original ID, signed union, spent slots, hide/remove, no unrelated rows, strict roster and epoch')
  // Prepare a second successor independently before racing the two freezes.
  start(e)
  const alternatives=await Promise.all([d,e].map(async added=>{
    const choice=await intentFor(separate.privateKey,sid,[a.host,b.host,added.host].sort())
    const inputs=await Promise.all([a,b,added].map(n=>n.ops.inspect(choice)))
    const approval=await approveReplacement(separate.privateKey,choice,await previewReplacement(choice,inputs))
    return [choice,await Promise.all([a,b].map(n=>n.ops.ready(choice,approval,inputs,[])))]
  }))
  const competing=await Promise.allSettled(alternatives.map(args=>a.ops.freeze(...args)))
  assert.equal(competing.filter(x=>x.status==='fulfilled').length,1)
  const lock=await mint('r'),lid=lock.identity.id
  await place([a,b],await packet('open','Pending',lock.privateKey,lid))
  await a.store.endorse((await packet('close',null,lock.privateKey,lid)).token)
  const pending=await intentFor(lock.privateKey,lid)
  await assert.rejects(planned(pending,lock.privateKey),/409/)
  unfrozen(lid)
  const test=await mint('r'),tid=test.identity.id
  await place([a,b],await packet('open','Preflight',test.privateKey,tid))
  const proposal=await intentFor(test.privateKey,tid)
  const beforeJoin=await planned(proposal,test.privateKey)
  const pendingJoin=await packet('join','Participant',actor,tid)
  await a.store.endorse(pendingJoin.token)
  await assert.rejects(a.ops.freeze(proposal,beforeJoin.pair),/409/)
  await assert.rejects(a.ops.ready(proposal,beforeJoin.seal,beforeJoin.preview,[]),/409/)
  await assert.rejects(planned(proposal,test.privateKey,[actor]),/409/)
  unfrozen(tid)
  await place([b],pendingJoin)
  await planned(proposal,test.privateKey,[actor])
  await place([a],pendingJoin)
  const pendingPost=await packet('post','Unconfirmed',actor,tid)
  await a.store.endorse(pendingPost.token)
  await assert.rejects(planned(proposal,test.privateKey,[actor]),/409/)
  const confirmed=await place([b],pendingPost)
  await planned(proposal,test.privateKey,[actor])
  await place([b],await packet('hide',confirmed,test.privateKey,tid))
  await assert.rejects(planned(proposal,test.privateKey,[actor]),/409/)
  unfrozen(tid)
  console.log('PASS pending join, post, erased frame and closure stop before freeze, matching durable frames reconcile, changed inputs refused')
  const done=await mint('r'),did=done.identity.id
  await place([a,b],await packet('open','Closed',done.privateKey,did))
  await place([b],await packet('close',null,done.privateKey,did))
  await assert.rejects(b.ops.inspect(await intentFor(done.privateKey,did)),/409/)
  const realCommit=b.db.exec.bind(b.db)
  b.db.exec=sql=>{
    realCommit(sql)
    if(sql==='COMMIT')throw Error('uncertain commit')
  }
  await assert.rejects(b.ops.accept(cert),/uncertain commit/)
  assert.throws(()=>b.ops.fence(room,1,a.host))
  await start(b).recover(room)
  copyFileSync(a.file+'.retired-'+room,b.file+'.retired-'+room)
  assert.throws(()=>b.ops.fence(room,1,a.host))
  await assert.rejects(start(b).recover(room))
  d.db.prepare("UPDATE replica_replacement SET archive='[]' WHERE room=?").run(room)
  await assert.rejects(start(d).recover(room))
  assert.throws(()=>d.ops.fence(room,1,b.host))
  console.log('PASS concurrent fork, invalid owner, partial/forged certificate, unresolved moderation, closure and corrupted recovery refused')
} finally {
  for(const n of nodes)n.db?.close()
  rmSync(root,{recursive:true,force:true})
}
