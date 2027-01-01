// A dedicated successor session on fresh files and ephemeral loopback ports.
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import net from 'node:net'
import {once} from 'node:events'
import WebSocket from 'ws'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {setTimeout as sleep} from 'node:timers/promises'
import {mint} from '../staging/mesh.js'
import {peerIdentity} from './publisher.mjs'
import {startWire} from './peer-wire.mjs'
import {hash,replicaStore,signEvent,signMovedEvent} from './replica-store.mjs'
import {replacement,authorizeReplacement,previewReplacement,approveReplacement,consentToMove} from './replica-replacement.mjs'
import {serveSuccessor} from './replica-serving.mjs'

process.umask(0o077)
const root=mkdtempSync(join(tmpdir(),'successor-wire-'))
const connect=net.Socket.prototype.connect
let external=0
net.Socket.prototype.connect=function(...args){
  const addr=Array.isArray(args[0])?args[0][0]:args[0]
  if(addr.host!=='127.0.0.1'){external++;throw Error('non-loopback')}
  return connect.apply(this,args)
}
async function until(ok){
  for(let i=0;i<300;i++){if(ok())return;await sleep(20)}
  assert.fail('timeout waiting for signed wire')
}
const nodes=await Promise.all(['a','b','c','d'].map(async zone=>{
  const identity=await peerIdentity((await mint('h')).privateKey)
  return {identity,host:identity.host,zone,file:join(root,zone)}
}))
const [a,b,c,d]=nodes.sort((x,y)=>x.host<y.host?-1:1)
const all=[a,b,d],survivors=[a,b],from=[a.host,b.host,c.host],to=all.map(n=>n.host)
const owner=await mint('r'),room=owner.identity.id,foreign=(await mint('r')).identity.id
const writer=(await mint('u')).privateKey
const url=n=>'ws://127.0.0.1:'+n.service.port+'/peer-v1'
const endpoint=(n,dial=[])=>({
  official:false,listen:0,
  // Include the former host in the larger pool. It must never be dialed or
  // admitted to this channel, even if it presents its real signed identity.
  peers:n.config.partners.map(({host})=>{
    const target=dial.find(x=>x.host===host)
    return target?{host,url:url(target)}:{host}
  }),
  replicas:n.config,
})
async function original(key,action,value){
  const token=await signEvent(key,room,from,action,value,undefined,Date.now()-12000)
  const copies=await Promise.all((action==='open'?[a,b,c]:[a,b]).map(n=>n.identity.signCopy(hash(token),Date.now())))
  for(const n of survivors)await n.store.install({token,copies})
  return hash(token)
}
async function prepare(){
  for(const n of all){
    n.config={zone:n.zone,partners:nodes.filter(x=>x!==n).map(({host,zone})=>({host,zone}))}
    n.db=new DatabaseSync(n.file)
    n.store=replicaStore(n.db,n.identity,n.config,n.file+'.guard')
    n.ops=replacement(n.db,n.identity,n.store)
  }
  const opening=await original(owner.privateKey,'open','Successor trial')
  await original(writer,'join','Writer')
  await original(writer,'post','Before')
  const intent=await authorizeReplacement(owner.privateKey,room,opening,from,to)
  const preview=await Promise.all(all.map(n=>n.ops.inspect(intent)))
  const digest=await previewReplacement(intent,preview)
  const seal=await approveReplacement(owner.privateKey,intent,digest)
  const proofs=[await consentToMove(writer,intent,digest)]
  const pair=await Promise.all(survivors.map(n=>n.ops.ready(intent,seal,preview,proofs,true)))
  const frozen=await Promise.all(all.map(n=>n.ops.freeze(intent,pair)))
  const [[archive,p],[,q]]=await Promise.all(survivors.map(n=>n.ops.stage(intent,seal,frozen,proofs)))
  const [,r]=await d.ops.stage(intent,seal,[archive,[p,q]],proofs)
  const cert=[intent,seal,[p,q,r],proofs]
  for(const n of all)await n.ops.accept(cert)
  return hash(JSON.stringify(cert))
}

async function start(n,dial,create,ops=n.ops){
  n.service=await serveSuccessor({identity:n.identity,config:endpoint(n,dial),room,ops,create})
  return n.service
}
const read=n=>n.service.control('read',room)
const ready=nodes=>until(()=>nodes.every(n=>n.service.connected()===nodes.length-1))
async function stale(n,text){
  let seen=0,closed=0
  const peer=await startWire({identity:n.identity,replicas:{partners:[{host:a.host}]},
    peers:[{host:a.host,url:url(a)}],
    onUp(link){seen++;link.send(text)},
    onData(){},onDown(){closed++}})
  try{
    await until(()=>closed>0)
    assert.equal(seen,1)
    assert.equal(a.service.connected(),0)
  }finally{await peer.close()}
}
const {promise,resolve}=Promise.withResolvers()
try{
  const generation=await prepare()
  const attempt=config=>serveSuccessor({identity:a.identity,config,ops:a.ops,room,create:true})
  await assert.rejects(attempt({...endpoint(a),official:true}))
  await assert.rejects(attempt({...endpoint(a),official:undefined}))
  await assert.rejects(attempt({...endpoint(a),peers:[{host:b.host},{host:c.host}]}))
  const learned=endpoint(a)
  learned.peers.find(p=>p.host===b.host).learned=true
  await assert.rejects(attempt(learned))
  const collision=structuredClone(endpoint(a))
  collision.replicas.partners.find(p=>p.host===b.host).zone=a.zone
  await assert.rejects(attempt(collision))
  await assert.rejects(serveSuccessor({identity:a.identity,config:endpoint(a),ops:a.ops,room:foreign,create:true}))
  const service=await start(a,[],true)
  assert.equal(service.id,generation)
  // The old host still appears in the larger config. Even a peer claiming
  // that ID cannot obtain a signed challenge on the successor listener.
  const old=new WebSocket(url(a))
  let responses=0
  old.on('message',()=>{
    if(++responses===1)old.send(JSON.stringify({host:c.host,challenge:hash('old')}))
  })
  try{
    await once(old,'close',{signal:AbortSignal.timeout(3000)})
    assert.equal(responses,1)
  }finally{old.terminate()}
  await stale(b,JSON.stringify({successorV1:hash('stale')}))
  await stale(d,JSON.stringify({activate:generation}))
  await stale(b,JSON.stringify({replicaAfterMove:[generation,[crypto.randomUUID(),'roster',null]]}))
  await assert.rejects(read(a),/503/)
  console.log('PASS official, retired, missing or learned pins, same zones, wrong room, stale hello, older handshake and early frames refused')

  const other=await start(b,[a],true)
  await ready([a,b])
  const view=await read(b)
  assert.deepEqual(view.hosts,to)
  assert.equal(view.room,room)
  assert.equal(view.generation,generation)
  assert.deepEqual(view.events.map(e=>e.text),['Before'])
  assert.deepEqual((await other.control('list')).map(r=>r.room),[room])
  for(const [op,data] of [['read',foreign],['receipt',{room:foreign,id:hash('x')}],['list',room],['place',null],
    ['write',await signEvent(writer,room,from,'post','old')],
    ['write',await signMovedEvent(writer,foreign,to,generation,'post','other')],
    ['write',await signMovedEvent(writer,room,to,hash('other'),'post','stale')],
    ['write',await signMovedEvent(writer,room,from,generation,'post','retired')]]){
    await assert.rejects(service.control(op,data))
  }
  const post=await service.control('write',await signMovedEvent(writer,room,to,generation,'post','After'))
  assert.equal(post.durable,2)
  assert.equal((await other.control('receipt',{room,id:post.id})).confirmed,true)
  console.log('PASS signed activation, scope-bound reads, old events, new votes and receipts on a survivor pair')
  await start(d,[a,b],true)
  await ready(all)
  await service.close()
  await ready([b,d])
  assert.deepEqual((await read(d)).events.map(e=>e.text),['Before','After'])
  const newcomer=(await mint('u')).privateKey
  for(const [action,text] of [['join','New'],['post','With D']]){
    const token=await signMovedEvent(newcomer,room,to,generation,action,text)
    assert.equal((await d.service.control('write',token)).durable,2)
  }
  await d.service.close()
  await ready([b])
  await assert.rejects(read(b),/503/)
  console.log('PASS three links, disconnected survivor, incoming host catch-up, new membership, post and isolated refusal')

  // Force a local control to remain pending after the socket closes.
  let gate=false,waiting=false,stopped=false
  const ops={...a.ops,async resume(...args){
    const real=await a.ops.resume(...args)
    return {...real,async control(...params){
      const result=await real.control(...params)
      if(gate){waiting=true;await promise}
      return result
    },stop(){stopped=true;real.stop()}}
  }}
  const again=await start(a,[b],false,ops)
  await ready([a,b])
  assert.deepEqual((await read(a)).events.map(e=>e.text),['Before','After','With D'])
  gate=true
  const request=assert.rejects(read(a),/503/)
  await until(()=>waiting)
  const closed=again.close()
  assert.equal(again.close(),closed)
  await assert.rejects(read(a),/503/)
  await ready([b])
  assert.equal(stopped,false)
  resolve()
  await Promise.all([closed,request])
  assert.equal(stopped,true)
  assert.equal(external,0)
  console.log('PASS restart and resync, shutdown blocks new calls and drains pending work before store stop, loopback only')
}finally{
  resolve()
  await Promise.all(all.map(n=>n.service?.close()))
  for(const n of all)n.db?.close()
  net.Socket.prototype.connect=connect
  rmSync(root,{recursive:true,force:true})
}
