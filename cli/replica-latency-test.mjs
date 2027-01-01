// A deterministic link boundary with the real three stores, signatures and RPC
// handlers. No external services, user profiles, sockets, or persistent files.
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mint} from '../staging/mesh.js'
import {peerIdentity} from './publisher.mjs'
import {replicaNetwork} from './replica-net.mjs'
import {signEvent} from './replica-store.mjs'

const peers=await Promise.all(['a','b','c'].map(async zone=>{
  const identity=await peerIdentity((await mint('h')).privateKey)
  return {identity,host:identity.host,db:new DatabaseSync(':memory:'),zone}
}))
const [a,b,c]=peers
const hosts=peers.map(p=>p.host).sort()
const owner=await mint('r'),room=owner.identity.id
const member=async()=>(await mint('u')).privateKey
const faults=[]
function start(node) {
  const {zone,identity,db}=node
  const partners=peers.filter(p=>p!==node).map(({host,zone})=>({host,zone}))
  node.net=replicaNetwork({identity,db,log:msg=>faults.push(msg),
    config:{replicas:{zone,partners},peers:partners}})
}
function connect(x,y,inspect=()=>0,arrived=()=>{}) {
  let live=true
  function sender(from,to,destination){
    return raw=>{
      if(!live)return false
      const frame=JSON.parse(raw),[id,op,data]=frame.replicaV1
      const delay=inspect({from,to,id,op,data})
      if(delay===false)return false
      const deliver=()=>{
        if(!live)return
        arrived(id,op)
        to.net.receive(destination(),frame).catch(err=>faults.push(err))
      }
      if(delay)setTimeout(deliver,delay)
      else queueMicrotask(deliver)
      return true
    }
  }
  const xy={host:y.host,replicasV1:true,send:sender(x,y,()=>yx)}
  const yx={host:x.host,replicasV1:true,send:sender(y,x,()=>xy)}
  x.net.up(xy)
  y.net.up(yx)
  return ()=>{live=false;x.net.down(xy);y.net.down(yx)}
}
const write=async(node,key,action,value)=>node.net.control('write',await signEvent(key,room,hosts,action,value))
const read=node=>node.net.control('read',room)
const count=(node,action)=>node.db.prepare('SELECT count(*) AS n FROM replica_events WHERE action=?').get(action).n
const actionOf=token=>JSON.parse(Buffer.from(token.split('.')[1],'base64url')).action
const noAuth=p=>assert.rejects(p,e=>e.message==='403')

try {
  for(const n of peers)start(n)
  const ab=connect(a,b),ac=connect(a,c),bc=connect(b,c)
  assert.equal((await write(a,owner.privateKey,'open','Trial')).durable,3)
  ac();bc()
  const writer=await member(),hidden=await member(),removed=await member(),other=await member()
  const arriving=await member()
  for(const key of [writer,hidden,removed,other,arriving])await write(a,key,'join','Alias')
  const original=await write(a,hidden,'post','Hide on return')
  const remove=await write(a,removed,'post','Remove on return')
  const unrelated=await write(a,other,'post','Unrelated post')
  const target=(await read(a)).events.find(row=>row.id===remove.id).member
  await write(a,owner.privateKey,'hide',unrelated.id)
  ab()
  // C has only the opening. Do not wait for a timer or a read on C.
  const trace=[]
  let rejectCopy=true
  const resume=connect(a,c,({from,op,data})=>{
    if(from!==a || typeof op==='number')return
    if(op==='copy'){
      trace.push('copy '+actionOf(data.token))
      if(rejectCopy)return false
    }
    if(op==='endorse')trace.push('endorse '+actionOf(data))
  })
  await assert.rejects(write(a,writer,'post','No proof'),/503/)
  assert.deepEqual(trace.splice(0),['copy hide'])
  assert.equal(count(a,'post'),2)
  rejectCopy=false
  assert.equal((await write(a,writer,'post','First after return')).durable,2)
  assert.deepEqual(trace.splice(0),['copy hide','copy join','endorse post','copy post'])
  assert.equal(count(c,'join'),1)
  assert.equal(count(c,'post'),1)
  await noAuth(write(a,await member(),'post','Not joined'))
  await noAuth(write(a,writer,'remove',target))
  assert.deepEqual(trace.splice(0),[])
  assert.equal((await write(a,owner.privateKey,'hide',original.id)).durable,2)
  assert.deepEqual(trace.splice(0),['copy join','copy post','endorse hide','copy hide'])
  assert.equal((await write(a,owner.privateKey,'remove',target)).durable,2)
  assert.deepEqual(trace.splice(0),['copy join','endorse remove','copy remove'])
  await noAuth(write(a,removed,'post','Still removed'))
  assert.equal(count(c,'join'),2)
  assert.equal(count(c,'post'),1)
  resume()
  console.log('PASS immediate post, hide and removal after failover, missing prerequisites only, failed copy and unauthorized writes refused')

  // B missed the controls and a post. The writer on B cannot use its stale
  // local membership to reintroduce a removed actor while A is unavailable.
  const returning=connect(b,c)
  await noAuth(write(b,removed,'post','Removed during outage'))
  const visible=(await read(b)).events.map(m=>m.text)
  assert.deepEqual(visible,['First after return'])
  assert.equal((await write(b,arriving,'post','Across the new pair')).durable,2)
  assert.deepEqual((await read(c)).events.map(m=>m.text),[...visible,'Across the new pair'])
  returning()
  console.log('PASS returning stale voter cannot restore hidden content or removed authority')

  // The only traffic during the measured read is the real inventory and the
  // missing signed frames. New timers start after the backlog is prepared.
  const pair=connect(a,b)
  await read(a)
  await read(b)
  await read(a)
  for(let i=0;i<105;i++)await write(a,await member(),'join','Returning '+i)
  pair()
  for(const n of peers){n.net.stop();start(n)}
  const missing=count(a,'join')-count(c,'join')
  assert(missing>=105)
  const sent=new Map(),completed=[],inflight=new Set()
  let peak=0,firstRequest
  const delay=({from,op,id,data})=>{
    if(from===c && op==='get'){
      firstRequest??=id
      sent.set(id,data.id)
      inflight.add(id)
      peak=Math.max(peak,inflight.size)
      return 75
    }
    return id===firstRequest?180:75
  }
  const arrived=(id,op)=>{if(typeof op==='number' && inflight.delete(id))completed.push(id)}
  const first=connect(c,a,delay,arrived),second=connect(c,b,delay,arrived)
  const startTime=performance.now()
  const caughtUp=await read(c)
  const elapsed=Math.round(performance.now()-startTime)
  assert(elapsed<12000,'catch-up exceeded the local CLI deadline')
  assert(peak>1 && peak<=6)
  assert.equal(inflight.size,0)
  assert.notEqual(completed[0],firstRequest)
  assert.equal(new Set(sent.values()).size,sent.size)
  assert.equal(sent.size,missing)
  assert.equal(count(c,'join'),count(a,'join'))
  assert.deepEqual(caughtUp.events.map(m=>m.text),[...visible,'Across the new pair'])
  await read(c)
  assert.equal(sent.size,missing)
  first();second()
  // Fill 23 of 24 pending RPC slots and then send one two-peer check.
  // The second call hits the limit, the first is disconnected in flight.
  const offlineA=connect(c,a,()=>50)
  const reference={room,id:caughtUp.events[0].id}
  const queries=Array.from({length:23},()=>c.net.control('receipt',reference))
  const offlineB=connect(c,b,()=>50)
  queries.push(c.net.control('receipt',reference))
  offlineA();offlineB()
  for(const result of await Promise.all(queries))
    assert.deepEqual(result,{...reference,durable:1,confirmed:false})
  assert.deepEqual(faults,[])
  console.log('PASS partial queue saturation and disconnect cannot confirm a receipt')
  console.log('PASS 150 ms simulated RTT,',missing,'missing records in',elapsed,'ms, peak',peak,'in flight, no duplicate fetch across two links')
} finally {
  for(const n of peers){n.net?.stop();n.db.close()}
}
