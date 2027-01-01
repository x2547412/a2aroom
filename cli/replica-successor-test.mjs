// Signed localhost WebSockets between independent files. No DNS, relay or
// operator profile. The offline evidence exchange stays in memory.
import assert from 'node:assert/strict'
import net from 'node:net'
import {DatabaseSync} from 'node:sqlite'
import {setTimeout as sleep} from 'node:timers/promises'
import {mkdtempSync,rmSync,copyFileSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {mint} from '../staging/mesh.js'
import {hash,replicaStore,signEvent,signMovedEvent} from './replica-store.mjs'
import {replicaNetwork} from './replica-net.mjs'
import {startWire} from './peer-wire.mjs'
import {peerIdentity} from './publisher.mjs'
import {replacement,authorizeReplacement,previewReplacement,approveReplacement,consentToMove} from './replica-replacement.mjs'

process.umask(0o077)
const root=mkdtempSync(join(tmpdir(),'successor-'))
let outbound=0
const connect=net.Socket.prototype.connect
net.Socket.prototype.connect=function(...args){
  const opts=Array.isArray(args[0])?args[0][0]:args[0]
  if(opts.host!=='127.0.0.1'){outbound++;throw Error('non-loopback')}
  return connect.apply(this,args)
}
const peers=await Promise.all(['a','b','c','d'].map(async zone=>{
  const identity=await peerIdentity((await mint('h')).privateKey)
  return {zone,identity,host:identity.host,file:join(root,zone)}
}))
const [a,b,c,d]=peers.sort((x,y)=>x.host<y.host?-1:1)
const from=[a,b,c].map(n=>n.host),survivors=[a,b],next=[a,b,d],to=next.map(n=>n.host)
const owner=await mint('r'),room=owner.identity.id
const member=async()=>(await mint('u')).privateKey
const writer=await member(),removed=await member(),newcomer=await member()
const open=n=>{
  n.db?.close()
  const partners=peers.filter(p=>p!==n).map(({host,zone})=>({host,zone}))
  n.config={peers:partners,replicas:{zone:n.zone,partners}}
  n.db=new DatabaseSync(n.file)
  n.store=replicaStore(n.db,n.identity,n.config.replicas,n.file+'.guard')
  n.ops=replacement(n.db,n.identity,n.store)
}
async function original(key,action,value,op){
  const token=await signEvent(key,room,from,action,value,op,Date.now()-12000)
  const copies=await Promise.all((action==='open'?[a,b,c]:[a,c]).map(n=>n.identity.signCopy(hash(token),Date.now())))
  for(const n of survivors)await n.store.install({token,copies})
  return hash(token)
}
const write=(n,key,action,value,op)=>signMovedEvent(key,room,to,n.net.id,action,value,op)
  .then(t=>n.net.control('write',t))
const read=n=>n.net.control('read',room)
const wires=new Set()
async function pair(x,y){
  const connected=new Set()
  async function wire(n,peer,url){
    const network=n.net
    const wire=await startWire({identity:n.identity,listen:url?undefined:0,replicas:n.config.replicas,
      peers:[{host:peer.host,url}],
      onUp(link){
        assert(link.replicasV1&&!link.learned)
        assert(link.send(JSON.stringify({activate:network.id})))
      },
      onData(link,raw){
        const frame=JSON.parse(raw)
        if(!connected.has(link)){
          assert.deepEqual(frame,{activate:network.id})
          link.generation=frame.activate
          network.up(link)
          connected.add(link)
          return
        }
        return network.receive(link,frame)
      },
      onDown(link){network.down(link);connected.delete(link)},
    })
    wires.add(wire)
    return wire
  }
  const left=await wire(x,y)
  const right=await wire(y,x,'ws://127.0.0.1:'+left.port+'/peer-v1')
  for(let i=0;i<200&&connected.size!==2;i++)await sleep(20)
  assert.equal(connected.size,2)
  return async()=>{
    for(const side of [right,left]){await side.close();wires.delete(side)}
  }
}
try{
  for(const n of next)open(n)
  const opening=await original(owner.privateKey,'open','Survivors')
  await original(writer,'join','Actor')
  await original(removed,'join','Removed')
  const prior=await original(writer,'post','Visible')
  const op=crypto.randomUUID(),hidden=await original(writer,'post','Hidden',op)
  await original(owner.privateKey,'hide',hidden)
  await original(owner.privateKey,'remove',a.store.membership(room,removed.x).subject)
  const intent=await authorizeReplacement(owner.privateKey,room,opening,from,to)
  const snapshots=await Promise.all(next.map(n=>n.ops.inspect(intent)))
  const rootHash=await previewReplacement(intent,snapshots)
  const seal=await approveReplacement(owner.privateKey,intent,rootHash)
  const approvals=await Promise.all([writer,removed].sort((x,y)=>x.x<y.x?-1:1).map(k=>consentToMove(k,intent,rootHash)))
  const signed=await Promise.all(survivors.map(n=>n.ops.ready(intent,seal,snapshots,approvals)))
  const frozen=await Promise.all(next.map(n=>n.ops.freeze(intent,signed)))
  const [[archive,one],[,two]]=await Promise.all(survivors.map(n=>n.ops.stage(intent,seal,frozen,approvals)))
  const [,three]=await d.ops.stage(intent,seal,[archive,[one,two]],approvals)
  const cert=[intent,seal,[one,two,three],approvals]
  await assert.rejects(d.ops.resume(room,d.config,true))
  for(const n of next){
    await n.ops.accept(cert)
    n.net=await n.ops.resume(room,n.config,true)
    assert.equal(n.net.id,hash(JSON.stringify(cert)))
    await assert.rejects(n.ops.resume(room,n.config,true),/409/)
    assert.throws(()=>n.net.up({host:c.host,generation:n.net.id}))
    assert.throws(()=>n.net.up({host:to.find(host=>host!==n.host),generation:hash('other')}))
    await assert.rejects(read(n),/503/)
  }
  const base=d.file+'.successor-'+room
  const freshCopy=base+'.before'
  copyFileSync(base,freshCopy)
  // Generation agreement has to be checked for the actual connection, not
  // just inferred from an address or an earlier pin of the same identity.
  const ghost={host:a.host,generation:d.net.id,send:()=>assert.fail('unexpected reply')}
  assert.throws(()=>d.net.up({...ghost,learned:true}))
  d.net.up(ghost)
  await assert.rejects(d.net.receive(ghost,{replicaV1:[crypto.randomUUID(),'roster',null]}))
  await assert.rejects(d.net.receive(ghost,{replicaAfterMove:[hash('wrong'),[crypto.randomUUID(),'roster',null]]}))
  await assert.rejects(d.net.receive({...ghost},{replicaAfterMove:[d.net.id,[crypto.randomUUID(),'roster',null]]}))
  d.net.down(ghost)
  const ad=await pair(a,d)
  const view=await read(d)
  assert.deepEqual(view.hosts,to)
  assert.deepEqual(view.events.map(e=>e.id),[prior])
  const marker=a.file+'.retired-'+room
  const originalMarker=readFileSync(marker)
  writeFileSync(marker,'changed')
  await assert.rejects(read(a),/503/)
  await assert.rejects(write(a,newcomer,'join','No'),/503/)
  writeFileSync(marker,originalMarker)
  assert.deepEqual((await read(a)).events,view.events)
  console.log('PASS current signed channel required, foreign generation and old envelope refused, altered retirement marker stops in-service reads and writes')
  await assert.rejects(write(a,removed,'post','No'))
  await assert.rejects(write(d,writer,'post','No',op),/409/)
  await assert.rejects(write(d,writer,'hide',prior))
  for(const roster of [from,to]){
    await assert.rejects(d.net.control('write',await signEvent(writer,room,roster,'post','V1')))
    await assert.rejects(d.net.control('write',await signMovedEvent(writer,room,roster,hash('another'),'post','V2')))
  }
  assert.equal((await write(d,newcomer,'join','New')).durable,2)
  const post=await write(a,writer,'post','After move')
  assert.equal(post.durable,2)
  assert.equal((await d.net.control('receipt',{room,id:post.id})).confirmed,true)
  assert.deepEqual((await read(d)).events.map(e=>e.id),[prior,post.id])
  console.log('PASS signed successor pair A+D with B down, stable ID, original membership, moderation, receipts and spent slots')
  await ad()
  await assert.rejects(read(a),/503/)
  await assert.rejects(write(a,owner.privateKey,'hide',prior),/503/)
  d.net.stop()
  open(d)
  d.net=await d.ops.resume(room,d.config)
  const bd=await pair(b,d)
  assert.deepEqual((await read(b)).events.map(e=>e.id),[prior,post.id])
  await write(b,owner.privateKey,'hide',prior)
  const more=await write(d,newcomer,'post','On B and D')
  await bd()
  const ab=await pair(a,b)
  const visible=(await read(a)).events.map(e=>e.id)
  assert.deepEqual(visible.toSorted(),[post.id,more.id].sort())
  await write(a,owner.privateKey,'close',null)
  await ab()
  const again=await pair(b,d)
  await assert.rejects(read(d),/404/)
  await again()
  console.log('PASS D restart and B+D catch-up with A down, A+B catch-up with D down, replicated hide and closure, isolated refusal')
  d.net.stop()
  const current=new DatabaseSync(base)
  try{
    assert.throws(()=>replicaNetwork({db:current,identity:d.identity,guardFile:base+'.guard',config:d.config}),/503/)
  }finally{current.close()}
  const stamp=readFileSync(base+'.started')
  writeFileSync(base+'.started','invalid')
  await assert.rejects(d.ops.resume(room,d.config),/503/)
  writeFileSync(base+'.started',stamp)
  copyFileSync(freshCopy,base)
  await assert.rejects(d.ops.resume(room,d.config),/503/)
  assert.equal(outbound,0)
  console.log('PASS wrong generation, old votes and v1 opening, foreign participant, wrong activation stamp and stale successor DB denied, loopback only')
}finally{
  await Promise.all([...wires].map(w=>w.close()))
  for(const n of next){n.net?.stop();n.db?.close()}
  net.Socket.prototype.connect=connect
  rmSync(root,{recursive:true,force:true})
}
