// No external hosts, identities or persistent state. Test the acceptor against
// deliberately scheduled frames and then against the actual loopback CLI wire.
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {setTimeout as pause} from 'node:timers/promises'
import {DatabaseSync} from 'node:sqlite'
import {WebSocketServer} from 'ws'
import {mint} from '../staging/mesh.js'
import {peerIdentity} from '../cli/publisher.mjs'
import {startWire} from '../cli/peer-wire.mjs'
import {replicaNetwork} from '../cli/replica-net.mjs'
import {hash,signEvent} from '../cli/replica-store.mjs'
import {acceptReplicaSocket} from './wire.mjs'

const ids=await Promise.all(Array.from({length:3},async()=>peerIdentity((await mint('h')).privateKey)))
const [self,a,b]=ids
const hosts=new Set([a.host,b.host])
const nonce=()=>randomBytes(32).toString('base64url')
const rpc=(op,data=null,id=randomUUID())=>JSON.stringify({replicaV1:[id,op,data]})
async function until(check) {
  for(let n=0;n<400;n++){if(check())return;await pause(5)}
  throw Error('Timeout')
}
class Socket extends EventTarget {
  readyState=1
  sent=[]
  send(data){assert.equal(this.readyState,1);this.sent.push(data)}
  push(data){this.dispatchEvent(new MessageEvent('message',{data}))}
  close(){
    if(this.readyState===3)return
    this.readyState=3
    this.dispatchEvent(new Event('close'))
  }
}
function blank({links=new Map(),receive,identity=self,pins=hosts}={}) {
  const socket=new Socket()
  const state={socket,links,up:0,down:0,closed:0,inbox:[]}
  const network={
    up(link){state.up++;state.link=link},
    down(){state.down++},
    receive:receive||((_,frame)=>state.inbox.push(frame)),
  }
  state.close=acceptReplicaSocket({socket,links,hosts:pins,network,identity,onClose:()=>state.closed++})
  return state
}
async function handshake(options) {
  const s=blank(options)
  const start=JSON.parse(s.socket.sent[0]),challenge=nonce()
  assert.equal(start.host,self.host)
  s.socket.push(JSON.stringify({host:a.host,challenge}))
  await until(()=>s.socket.sent.length===2)
  assert.deepEqual(await a.verify(s.socket.sent[1],self.host),{
    kind:'peer-hello',from:self.host,to:a.host,role:'accept',replicasV1:true,challenge:start.challenge,echo:challenge})
  s.hello={kind:'peer-hello',from:a.host,to:self.host,role:'dial',challenge,echo:start.challenge,replicasV1:true}
  s.header=(seq,data,delta={})=>a.sign({kind:'peer-data',from:a.host,to:self.host,seq,
    challenge:start.challenge,body:hash(data),...delta})
  s.deliver=async(seq,data,delta)=>{
    s.socket.push(await s.header(seq,data,delta))
    s.socket.push(data)
  }
  return s
}
async function ready(options) {
  const s=await handshake(options)
  s.socket.push(await a.sign(s.hello))
  await until(()=>s.up===1)
  assert.equal(s.links.get(a.host),s.link)
  return s
}
async function closed(s){
  await until(()=>s.closed)
  s.close()
  assert.equal(s.closed,1)
  assert.equal(s.down,s.up)
  assert.equal(s.links.size,0)
  if(s.link)assert.equal(s.link.send(rpc('roster')),false)
}

for(const pins of [new Set([a.host]),new Set([a.host,self.host]),new Set([a.host,b.host,self.host])])
  await closed(blank({pins}))
for(const input of [JSON.stringify({host:'0'.repeat(32),challenge:nonce()}),new Uint8Array(4),'x'.repeat(4097)]) {
  const s=blank();s.socket.push(input);await closed(s)
}
for(const change of [{replicasV1:false},{role:'accept'},{echo:nonce()},{to:b.host},{discoveryV1:'direct'}]){
  const s=await handshake()
  s.socket.push(await a.sign({...s.hello,...change}))
  await closed(s)
  assert.equal(s.up,0)
}
{
  const s=await handshake()
  s.socket.push(await b.sign(s.hello))
  await closed(s)
  const replay=await handshake()
  replay.socket.push(await a.sign(s.hello))
  await closed(replay)
  const first=await ready(),second=await handshake({links:first.links})
  second.socket.push(await a.sign(second.hello))
  await until(()=>second.closed)
  assert.equal(first.links.get(a.host),first.link)
  first.socket.dispatchEvent(new Event('error'))
  await closed(first)
}
console.log('PASS fixed pins, mutual role and challenge, wrong signer, hello replay, duplicate connection, cleanup')

for(const action of ['gap','wrong-socket','modified','binary','oversize','other','unsupported','duplicate']){
  const s=await ready()
  const data=rpc('roster')
  if(action==='gap')await s.deliver(2,data)
  if(action==='wrong-socket')await s.deliver(1,data,{challenge:nonce()})
  if(action==='modified'){s.socket.push(await s.header(1,data));s.socket.push(data+' ')}
  if(action==='binary')s.socket.push(new Uint8Array(4))
  if(action==='oversize')s.socket.push('あ'.repeat(44000))
  if(action==='other')await s.deliver(1,'{"directV1":[]}')
  if(action==='unsupported')await s.deliver(1,rpc('post'))
  if(action==='duplicate'){
    await s.deliver(1,data)
    await until(()=>s.inbox.length===1)
    await s.deliver(1,data)
  }
  await closed(s)
  assert.equal(s.inbox.length,Number(action==='duplicate'))
}
{
  const wait=Promise.withResolvers(),started=Promise.withResolvers()
  const s=await handshake({identity:{...self,async verify(...args){
    started.resolve()
    await wait.promise
    return self.verify(...args)
  }}})
  s.socket.push(await a.sign(s.hello))
  await started.promise
  s.socket.close()
  wait.resolve()
  await pause(15)
  assert.equal(s.up,0)
  await closed(s)
}
{
  const s=await ready()
  assert(!s.link.send('x'.repeat(128*1024+1)))
  for(let i=0;i<64;i++)assert(s.link.send(rpc('get',i)))
  assert(!s.link.send(rpc('get',64)))
  await until(()=>s.socket.sent.length===130)
  for(let i=0;i<64;i++){
    const token=s.socket.sent[2+i*2],raw=s.socket.sent[3+i*2]
    assert.deepEqual(await a.verify(token,self.host),{kind:'peer-data',from:self.host,to:a.host,
      challenge:s.hello.challenge,seq:i+1,body:hash(raw)})
    assert.equal(JSON.parse(raw).replicaV1[2],i)
  }
  for(let i=0;i<129;i++)s.socket.push('pending')
  await closed(s)
}
console.log('PASS payload bounds, frame replay, exact digest, ordered signed output, backpressure and private protocol rejection')

{
  const wait=Promise.withResolvers(),order=[]
  const s=await ready({receive:async(_,frame)=>{
    const op=frame.replicaV1[1]
    order.push(op)
    if(op==='get')await wait.promise
    if(op===200)wait.resolve()
  }})
  await s.deliver(1,rpc('get'))
  await s.deliver(2,rpc('inventory'))
  await s.deliver(3,rpc(200))
  await until(()=>order.length===3)
  assert.deepEqual(order,['get',200,'inventory'])
  s.close()
  await closed(s)
}
console.log('PASS in-order requests without blocking responses')

// Two CLI peers dial the storage socket. They must also directly connect to
// each other before signing the new room's placement. No HTTP directory.
const links=new Map(),dbs=[],wires=[],networks=[],clients=new Map()
const server=new WebSocketServer({host:'127.0.0.1',port:0,path:'/peer-v1',perMessageDeflate:false})
const endpoint=port=>'ws://127.0.0.1:'+port+'/peer-v1'
try{
  await once(server,'listening')
  const cfg=ids.map((identity,i)=>{
    const partners=ids.flatMap((p,j)=>i===j?[]:[{host:p.host,zone:'z'+j}])
    const config={peers:partners.map(p=>({host:p.host})),replicas:{zone:'z'+i,partners}}
    const db=new DatabaseSync(':memory:')
    dbs.push(db)
    networks.push(replicaNetwork({identity,db,config,log:()=>{}}))
    return config
  })
  const storage=networks[0]
  server.on('connection',socket=>acceptReplicaSocket({socket,identity:self,hosts,links,onClose:()=>{},
    network:{...storage,up(link){storage.up(link);return storage.sync()}}}))
  for(const i of [1,2]){
    const identity=ids[i],network=networks[i]
    const ad=await identity.sign({kind:'catalog',from:identity.host,seq:1,at:Date.now(),rooms:[]})
    const wire=await startWire({identity,listen:0,replicas:cfg[i].replicas,peers:[
      {host:self.host,url:endpoint(server.address().port)},
      i===1?{host:b.host}:{host:a.host,url:endpoint(wires[0].port)},
    ],onUp(link){
      network.up(link)
      clients.set(i+link.host,link)
      if(link.host===self.host)assert(link.send(JSON.stringify({token:ad,path:[identity.host]})))
    },onDown(link){network.down(link);clients.delete(i+link.host)},
    onData(link,raw){return network.receive(link,JSON.parse(raw))}})
    wires.push(wire)
  }
  await until(()=>links.size===2 && clients.size===4)
  const placement=await networks[1].control('place')
  assert.deepEqual(placement,ids.map(x=>x.host).sort())
  const {identity:{id},privateKey}=await mint('r')
  const opened=await networks[1].control('write',await signEvent(privateKey,id,placement,'open','Local fixture'))
  assert.equal(opened.durable,3)
  await wires[0].close()
  await until(()=>links.size===1 && clients.size===1)
  assert.equal((await networks[2].control('read',id)).name,'Local fixture')
  const member=(await mint('u')).privateKey
  const write=async(action,value,key=member)=>networks[2].control('write',await signEvent(key,id,placement,action,value))
  assert.equal((await write('join','Sample')).durable,2)
  const event=await write('post','試験')
  assert.equal(event.durable,2)
  assert.equal((await networks[0].control('read',id)).events[0].text,'試験')
  assert.equal((await write('hide',event.id,privateKey)).durable,2)
  assert.deepEqual((await networks[0].control('read',id)).events,[])
  console.log('PASS two CLI wires, ignored catalog, real three signatures, two-way read, write and hide after a disconnect')
}finally{
  for(const wire of wires.reverse())await wire.close()
  for(const link of links.values())link.close()
  for(const network of networks)network.stop()
  await new Promise(done=>server.close(done))
  for(const db of dbs)db.close()
}
