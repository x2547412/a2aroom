// Real SQLite files and signed handoff records. In-memory links only.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {mint} from '../staging/mesh.js'
import {peerIdentity} from './publisher.mjs'
import {frozenSource,replicaNetwork} from './replica-net.mjs'
import {hash,replicaStore,signEvent} from './replica-store.mjs'
import {approveReplacement,authorizeReplacement,consentToMove,previewReplacement,replacement} from './replica-replacement.mjs'

process.umask(0o077)
const root=mkdtempSync(join(tmpdir(),'fence-'))
const peers=await Promise.all(['a','b','c','d'].map(async zone=>{
  const identity=await peerIdentity((await mint('h')).privateKey)
  return {zone,identity,host:identity.host,file:join(root,zone)}
}))
const [a,b,c,d]=peers.sort((x,y)=>x.host<y.host?-1:1)
const hosts=[a.host,b.host,c.host],next=[a.host,b.host,d.host],movers=[a,b,d]
const faults=[]
function open(n){
  n.net?.stop()
  n.db?.close()
  const partners=peers.filter(p=>p!==n).map(({host,zone})=>({host,zone}))
  n.config={peers:partners,replicas:{zone:n.zone,partners}}
  n.db=new DatabaseSync(n.file)
  n.guardFile=n.file+'.guard'
}
function network(n){
  return replicaNetwork({...n,log:m=>faults.push(m)})
}
function start(n){
  open(n)
  n.net=network(n)
}
async function packet(key,id,action,value,group=hosts){
  const token=await signEvent(key,id,group,action,value)
  const voters=peers.filter(n=>group.includes(n.host)).slice(0,action==='open'?3:2)
  return {token,copies:await Promise.all(voters.map(n=>n.identity.signCopy(hash(token),Date.now())))}
}
async function opening(group){
  const owner=await mint('r')
  return packet(owner.privateKey,owner.identity.id,'open','Other',group)
}
function connect(x,y){
  const send=(n,link)=>raw=>{
    queueMicrotask(()=>n.net.receive(link(),JSON.parse(raw)).catch(e=>faults.push(e)))
    return true
  }
  const xy={host:y.host,replicasV1:true,send:send(y,()=>yx)}
  const yx={host:x.host,replicasV1:true,send:send(x,()=>xy)}
  x.net.up(xy)
  y.net.up(yx)
}
function rpc(n,host){
  const results=new Map()
  const link={host,replicasV1:true,send(raw){
    const [id,code,data]=JSON.parse(raw).replicaV1
    if(code==='roster'){
      // An old peer advertising the retired room must not trigger a pull.
      queueMicrotask(()=>n.net.receive(link,{replicaV1:[id,200,[{room,hosts}]]}).catch(e=>faults.push(e)))
    }else if(code==='inventory' && data===other.identity.id){
      queueMicrotask(()=>n.net.receive(link,{replicaV1:[id,404,null]}).catch(e=>faults.push(e)))
    }else if(typeof code!=='number'){faults.push(code);return false}
    else results.set(id,[code,data])
    return true
  }}
  n.net.up(link)
  return async (op,data)=>{
    const id=randomUUID()
    await n.net.receive(link,{replicaV1:[id,op,data]})
    const reply=results.get(id)
    results.delete(id)
    return reply
  }
}
const owner=await mint('r'),room=owner.identity.id
const actor=(await mint('u')).privateKey
const other=await mint('r'),id=other.identity.id
try {
  for(const n of movers){
    open(n)
    n.store=replicaStore(n.db,n.identity,n.config.replicas,n.guardFile)
    n.ops=replacement(n.db,n.identity,n.store)
  }
  const first=await packet(owner.privateKey,room,'open','Retired')
  const old=[first,await packet(actor,room,'join','Writer'),await packet(actor,room,'post','Old text')]
  const active=await packet(other.privateKey,id,'open','Active')
  for(const p of [...old,active])for(const n of [a,b])await n.store.install(p)
  for(let i=0;i<6;i++)await d.store.install(await opening(next))
  const intent=await authorizeReplacement(owner.privateKey,room,hash(first.token),hosts,next)
  const previews=await Promise.all(movers.map(n=>n.ops.inspect(intent)))
  const digest=await previewReplacement(intent,previews)
  const seal=await approveReplacement(owner.privateKey,intent,digest)
  const approvals=[await consentToMove(actor,intent,digest)]
  const pair=await Promise.all([a,b].map(n=>n.ops.ready(intent,seal,previews,approvals)))
  const frozen=await Promise.all(movers.map(n=>n.ops.freeze(intent,pair)))
  const onDisk=frozenSource(a.db,room)
  for(const n of movers)start(n)
  connect(a,b)
  const remote=rpc(a,c.host)
  const late=await packet(actor,room,'post','Delayed')
  assert.deepEqual(await remote('roster',null),[200,[{room:id,hosts}]])
  for(const [op,value] of [['inventory',room],['get',{room,id:hash(first.token)}],
    ['endorse',late.token],['copy',late],['copy',first]]){
    assert.deepEqual(await remote(op,value),[404,null])
  }
  const api=a.net
  const unauthorized=()=>assert.fail('Browser grant invoked for a retired room')
  assert.throws(()=>api.browser.membership(room,actor.x),/404/)
  for(const call of [
    ()=>api.control('write',late.token),()=>api.control('read',room),
    ()=>api.control('receipt',{room,id:hash(first.token)}),
    ()=>api.browser.read(room,actor.x),()=>api.browser.receipt(room,actor.x,hash(first.token)),
    ()=>api.browser.write(late.token,unauthorized),
  ])await assert.rejects(call(),/404/)
  assert.deepEqual(await api.browser.list(),[{room:id,hosts,name:'Active',opening:hash(active.token)}])
  assert.deepEqual(frozenSource(a.db,room),onDisk)
  assert.deepEqual(faults,[])
  console.log('PASS retired room filtered from sync, inventory, frames, votes, copies, control, receipts and Web')
  const joinToken=await signEvent(actor,id,hosts,'join','New writer')
  const post=await signEvent(actor,id,hosts,'post','New text')
  let checked=0
  const auth=()=>checked++
  assert.equal((await api.browser.write(joinToken,auth)).durable,2)
  const saved=await b.net.control('write',post)
  assert.equal(saved.durable,2)
  assert.equal((await api.browser.receipt(id,actor.x,saved.id)).confirmed,true)
  assert.equal((await api.browser.read(id,actor.x)).events[0].text,'New text')
  assert(checked>1)
  assert.deepEqual(frozenSource(a.db,room),onDisk)
  console.log('PASS unrelated room membership, Web grant, post, read, receipt and unchanged frozen history')
  const incoming=rpc(d,a.host)
  rpc(d,b.host)
  const stale=await packet(owner.privateKey,room,'open','Reopen',next)
  assert.deepEqual(await incoming('endorse',stale.token),[404,null])
  assert.deepEqual(await incoming('copy',stale),[404,null])
  const contenders=await Promise.all([opening(next),opening(next)])
  const result=await Promise.all(contenders.map(p=>incoming('copy',p)))
  assert.deepEqual(result.map(r=>r[0]).sort(),[200,429])
  assert.equal(d.db.prepare("SELECT count(*) AS n FROM replica_events WHERE action='open'").get().n,7)
  assert.deepEqual(await incoming('ready',next),[200,false])
  assert.deepEqual(await incoming('endorse',(await opening(next)).token),[429,null])
  assert.deepEqual(frozenSource(d.db,room),[[],[],[]])
  console.log('PASS incoming slot held through competing placements and stale opening refused')
  for(const n of movers){
    open(n)
    n.store=replicaStore(n.db,n.identity,n.config.replicas,n.guardFile)
    n.ops=replacement(n.db,n.identity,n.store)
  }
  const [one,two]=await Promise.all([a,b].map(n=>n.ops.stage(intent,seal,frozen,approvals)))
  const [,proof]=await d.ops.stage(intent,seal,[one[0],[one[1],two[1]]],approvals)
  const certificate=[intent,seal,[one[1],two[1],proof],approvals]
  for(const n of movers){
    await n.ops.accept(certificate)
    start(n)
    await assert.rejects(n.net.control('read',room),/404/)
  }
  connect(a,b)
  assert.equal((await a.net.control('read',id)).events[0].text,'New text')
  assert.deepEqual(faults,[])
  console.log('PASS recovery of the handoff after other room writes, restart still excludes v1 access')
  open(a)
  const marker=a.file+'.retired-'+room
  const original=readFileSync(marker)
  for(const replacement of [readFileSync(b.file+'.retired-'+room),Buffer.from('broken'),null]){
    if(replacement)writeFileSync(marker,replacement)
    else rmSync(marker)
    assert.throws(()=>network(a),/503/)
  }
  writeFileSync(marker,original,{mode:0o600})
  for(const sql of ["DELETE FROM replica_replacement","UPDATE replica_replacement SET evidence='changed'",
    "DELETE FROM replica_events WHERE room=? AND action='post'"]){
    a.db.exec('BEGIN')
    a.db.prepare(sql).run(...(sql.includes('?')?[room]:[]))
    assert.throws(()=>network(a),/503/)
    a.db.exec('ROLLBACK')
  }
  network(a).stop()
  console.log('PASS missing, foreign or broken marker, missing or mismatched SQL evidence and altered frozen history fail startup')
} finally {
  for(const n of peers){n.net?.stop();n.db?.close()}
  rmSync(root,{recursive:true,force:true})
}
