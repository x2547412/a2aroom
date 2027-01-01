// Real local WebSocket links, signed end-to-end events and separate on-disk
// stores. No public listings, customer profiles or external hosts.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs'
import net from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {setTimeout as sleep} from 'node:timers/promises'
import {publisher} from './publisher.mjs'
import {productionSite,request} from './link.mjs'
import {replicaCommand} from './replica-command.mjs'
import {readConfig,startMesh} from './peer-mesh.mjs'
import {mint} from '../staging/mesh.js'
import {start as roomWorker} from '../staging/local.mjs'
import {hash,replicaStore,signEvent} from './replica-store.mjs'

process.umask(0o077)
const tmp=mkdtempSync(join(tmpdir(),'replica-test-'))
const save=(path,value)=>writeFileSync(path,JSON.stringify(value),{mode:0o600})
const read=path=>JSON.parse(readFileSync(path,'utf8'))
const loop='127.0.0.1'
const nodes=[]
const original=net.Socket.prototype.connect,fetcher=globalThis.fetch
let outbound=0
net.Socket.prototype.connect=function(...args) {
  const [first,second]=Array.isArray(args[0])?args[0]:args
  const o=typeof first==='object'?first:{port:first,host:second}
  if((o.host||o.hostname)!==loop){outbound++;throw Error('External connection')}
  return original.apply(this,args)
}
globalThis.fetch=async(url,...args)=>{
  if(new URL(url).hostname!==loop){outbound++;throw Error('External request')}
  return fetcher(url,...args)
}
async function until(fn) {
  const end=Date.now()+8000
  do {if(await fn())return;await sleep(100)}while(Date.now()<end)
  throw Error('No convergence')
}
async function node(zone) {
  const root=join(tmp,zone)
  const dir=join(root,'device')
  mkdirSync(dir,{recursive:true})
  const {host}=await publisher(join(root,'key'),save,productionSite)
  const server=net.createServer()
  server.listen(0,loop)
  await once(server,'listening')
  const listen=server.address().port
  await new Promise(done=>server.close(done))
  const item={root,dir,host,listen,zone}
  nodes.push(item)
  return item
}
function config(n) {
  const others=nodes.filter(p=>p!==n)
  return {listen:n.listen,official:false,peers:others.map(p=>({host:p.host,
    ...(n.host<p.host && {url:'ws://'+loop+':'+p.listen+'/peer-v1'})})),
    replicas:{zone:n.zone,partners:others.map(({host,zone})=>({host,zone}))}}
}
const command=(n,...args)=>replicaCommand({h:n.h,dir:n.dir,save,args})
const call=(n,action,room,data)=>request(n.h.mesh,{action,room,data},{'X-Local-Key':n.h.key})
const sync=n=>command(n,'list')
const count=async(n,total)=>await until(async()=>(await call(n,'status')).connected===total)
const write=(n,token)=>call(n,'replica','write',token)
async function start(n) {
  const {root,host}=n
  const identity=await publisher(join(root,'key'),save,productionSite)
  assert.equal(identity.host,host)
  const path=join(root,'mesh.json')
  save(path,config(n))
  const key=randomUUID()+randomUUID()
  n.worker=await roomWorker(join(root,'production-db'),()=>{outbound++;throw Error('External request')},key,
    {CLI_HOST:host,CLI_CENTRAL:productionSite})
  const h=n.h={production:true,official:false,private:(await n.worker.ready).origin,key,host}
  n.mesh=await startMesh({root,identity,h,config:readConfig(path)})
  n.h.mesh=n.mesh.url
}
async function stop(n){await n.mesh?.close();n.mesh=null;await n.worker?.dispose();n.worker=null}
const rejected=(p,code)=>assert.rejects(p,e=>e.message===String(code))
const get=(n,room)=>command(n,'read',room)
const texts=async(n,room)=>(await get(n,room)).events.map(r=>r.text)
try {
  const a=await node('one'), b=await node('two'), c=await node('three')
  const hosts=nodes.map(n=>n.host).sort()
  const db=new DatabaseSync(':memory:')
  try {
    const identities=await Promise.all(nodes.map(n=>publisher(join(n.root,'key'),save,productionSite)))
    const first=replicaStore(db,identities[0],config(a).replicas)
    const owner=await mint('r'), guest=await mint('u')
    const room=owner.identity.id
    const proposal=(action,value,key=owner.privateKey)=>signEvent(key,room,hosts,action,value)
    const open=await proposal('open','Room')
    const own=await first.endorse(open)
    const other=await identities[1].signCopy(hash(open),Date.now())
    const third=await identities[2].signCopy(hash(open),Date.now())
    await rejected(first.install({token:open,copies:[own,other]}),403)
    await rejected(first.install({token:open,copies:[own,own,third]}),403)
    await rejected(first.install({token:await proposal('open','changed'),copies:[own,other,third]}),403)
    await rejected(first.endorse(await proposal('open','second')),409)
    await rejected(first.endorse(await proposal('open','wrong',guest.privateKey)),403)
    await rejected(first.endorse(await signEvent(owner.privateKey,room,[a.host,b.host,b.host],'open','Room')),403)
    await rejected(first.endorse(await signEvent(owner.privateKey,room,hosts,'open','Room',randomUUID(),Date.now()-65000)),403)
    await first.install({token:open,copies:[own,other,third]})
    const interrupted=await proposal('join','interrupted',guest.privateKey)
    const attempted=(await first.examine(interrupted,a.host)).id
    const approvals=await Promise.all(identities.slice(0,2).map(i=>i.signCopy(hash(interrupted),Date.now())))
    let authorized=true
    const pendingWrite=first.install({token:interrupted,copies:approvals},a.host,room,attempted,
      ()=>{if(!authorized)throw Error('401')})
    authorized=false
    await rejected(pendingWrite,401)
    assert(!first.has(attempted))
    console.log('PASS session revoked during asynchronous verification cannot commit an endorsed browser event')
    await rejected(first.endorse(await proposal('post','no membership',guest.privateKey)),403)
    await rejected(first.endorse(await proposal('close',null,guest.privateKey)),403)
    await rejected(first.endorse(await proposal('dm','private',guest.privateKey)),403)
    assert.throws(()=>first.inventory(room,'d'.repeat(32)))
    assert.throws(()=>first.frame(room,hash(open),'d'.repeat(32)))
    console.log('PASS signer substitution, duplicate attestations, wrong scope, expiry, unknown peer and non-member rejected')
    async function opening(i) {
      const r=await mint('r')
      return signEvent(r.privateKey,r.identity.id,hosts,'open','Slot '+i)
    }
    async function installOpening(token) {
      const vote=await first.endorse(token)
      const more=await Promise.all(identities.slice(1).map(p=>p.signCopy(hash(token),Date.now())))
      await first.install({token,copies:[vote,...more]})
    }
    for(let i=1;i<7;i++)await installOpening(await opening(i))
    assert(first.space())
    const contenders=await Promise.all([opening(7),opening(8)])
    const results=await Promise.allSettled(contenders.map(t=>first.endorse(t)))
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1)
    assert.equal(results.find(r=>r.status==='rejected').reason.message,'429')
    assert(!first.space())
    await installOpening(contenders[results.findIndex(r=>r.status==='fulfilled')])
    assert.equal(first.list().length,8)
    assert(!first.space())
    const joinToken=async()=>proposal('join','Visitor',(await mint('u')).privateKey)
    for(let i=1;i<159;i++)await first.endorse(await joinToken())
    const joins=await Promise.all([joinToken(),joinToken()])
    const raced=await Promise.allSettled(joins.map(t=>first.endorse(t)))
    assert.equal(raced.filter(r=>r.status==='fulfilled').length,1)
    assert.equal(raced.find(r=>r.status==='rejected').reason.message,'429')
    await first.endorse(await proposal('close',null))
    console.log('PASS final placement and operation slots resist concurrent reservations, owner can still close')
  } finally {db.close()}

  await start(a);await start(b)
  await count(a,1)
  await rejected(command(a,'create','too few'),503)
  await start(c)
  await Promise.all(nodes.map(n=>count(n,2)))
  const created=await command(a,'create','Seaside')
  const {room}=created
  assert.equal(created.durable,3)
  assert.deepEqual((await sync(b)).rooms,[{room,hosts,name:'Seaside'}])
  for(const n of nodes)assert.deepEqual(await call(n,'catalog'),[])
  await command(b,'join',room,'visitor')
  const authorizedFetch=globalThis.fetch
  let lost=false
  globalThis.fetch=async(url,...args)=>{
    const result=await authorizedFetch(url,...args)
    if(JSON.parse(args[0].body).room==='write') {
      assert(result.ok)
      await result.body.cancel()
      lost=true
      throw Error('Response lost')
    }
    return result
  }
  try {await assert.rejects(command(b,'post',room,'hello'),/Response lost/)}
  finally {globalThis.fetch=authorizedFetch}
  assert(lost)
  await rejected(command(b,'post',room,'hello'),409)
  await rejected(command(b,'post',room,'alternate payload'),409)
  await Promise.all([stop(a),stop(b)])
  await count(c,0)
  await start(a)
  await start(b)
  // The next room creation requires all three links, including A to C.
  await Promise.all(nodes.map(n=>count(n,2)))
  await rejected(command(b,'post',room,'hello'),409)
  const first=await command(b,'receipt')
  assert(first.confirmed && first.durable===3)
  await rejected(command(b,'receipt'),404)
  console.log('PASS lost response, two concurrent stops and restart, receipt survives without second submission')
  for(const n of nodes)assert.deepEqual(await texts(n,room),['hello'])
  // Exercise throttling independently of the duration of a cold restart.
  const rateRoom=(await command(c,'create','Rate check')).room
  const crossRoom=await call(b,'replica','receipt',{room:rateRoom,id:first.id})
  assert.deepEqual(crossRoom,{room:rateRoom,id:first.id,durable:0,confirmed:false})
  await command(b,'join',rateRoom,'rate guest')
  await command(b,'post',rateRoom,'first')
  await rejected(command(b,'post',rateRoom,'too fast'),429)
  await command(c,'close',rateRoom)
  await rejected(command(b,'close',room),403)
  console.log('PASS three opted-in storage hosts, room identity, isolated listings, guest permissions and rate limit')
  await stop(a)
  await count(b,1)
  await command(c,'join',room,'visitor-2')
  const key=read(c.dir+'/replica-member-'+room)
  const op=randomUUID()
  const proof=await signEvent(key,room,hosts,'post','offline',op)
  const receipt=await write(c,proof)
  assert.equal(receipt.durable,2)
  assert.equal((await write(b,proof)).id,receipt.id)
  await rejected(write(c,await signEvent(key,room,hosts,'post','wrong',op)),409)
  assert.deepEqual(await texts(b,room),['hello','offline'])
  console.log('PASS original host offline, join, post, identical replay deduplicated and conflicting replay rejected')
  for(let i=0;i<105;i++) {
    const member=await mint('u')
    await write(b,await signEvent(member.privateKey,room,hosts,'join','Returning '+i))
    await sleep(48)
  }
  await stop(c)
  await count(b,0)
  await rejected(get(b,room),503)
  await rejected(command(b,'post',room,'isolated'),503)
  await stop(b)
  const snapshot=join(tmp,'before-moderation.sqlite')
  copyFileSync(join(b.root,'peer-v1.sqlite'),snapshot)
  await start(b);await start(c)
  await count(b,1)
  assert.deepEqual(await texts(c,room),['hello','offline'])
  await start(a)
  await count(a,2)
  assert.deepEqual(await texts(a,room),['hello','offline'])
  await count(a,2)
  const caughtUp=new DatabaseSync(join(a.root,'peer-v1.sqlite'),{readOnly:true})
  try{
    assert.equal(caughtUp.prepare("SELECT count(*) AS n FROM replica_events WHERE room=? AND action='join'").get(room).n,107)
  }finally{caughtUp.close()}
  console.log('PASS delayed host caught up 105 additional signed events without exceeding the wire budget')
  console.log('PASS isolated replica fails closed, remaining pair cold restart, original host catches up')

  await stop(c)
  await count(a,1)
  await command(a,'hide',room,first.id)
  assert.deepEqual(await texts(a,room),['offline'])
  await stop(b);await start(c)
  await count(c,1)
  assert.deepEqual(await texts(c,room),['offline'])
  const member=(await get(a,room)).events[0].member
  assert.notEqual(member,key.x)
  await command(a,'remove',room,member)
  assert.deepEqual(await texts(c,room),[])
  await rejected(command(c,'post',room,'blocked'),403)
  await start(b)
  await count(a,2)
  assert.deepEqual(await texts(b,room),[])
  await stop(b)
  await count(a,1)
  await command(a,'close',room)
  await stop(a);await start(b);await count(b,1)
  await rejected(get(b,room),404)
  assert.deepEqual((await sync(b)).rooms,[])
  console.log('PASS signed hide, member removal, intentional closure and stale copy suppression after disconnected restart')
  const stale=new DatabaseSync(snapshot)
  try {
    const identity=await publisher(join(b.root,'key'),save,productionSite)
    assert.throws(()=>replicaStore(stale,identity,config(b).replicas,join(b.root,'replica.guard')),/503/)
  } finally {stale.close()}
  console.log('PASS partial rollback to an older SQLite snapshot rejected before serving')
} finally {
  for(const n of nodes)await stop(n)
  net.Socket.prototype.connect=original
  globalThis.fetch=fetcher
  rmSync(tmp,{recursive:true,force:true})
  assert.equal(outbound,0)
}
console.log('PASS no external TCP or fetch attempts')
