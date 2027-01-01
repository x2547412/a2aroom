// Disposable, signed channels only. Reopen two activated successors beside a
// normal room in one daemon. No browser profiles, public listeners or DNS.
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdtempSync,mkdirSync,existsSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {createServer as httpServer} from 'node:http'
import net from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {setTimeout as sleep} from 'node:timers/promises'
import {mint} from '../staging/mesh.js'
import {peerIdentity} from './publisher.mjs'
import {hash,replicaStore,signEvent,signMovedEvent} from './replica-store.mjs'
import {replacement,authorizeReplacement,previewReplacement,approveReplacement,consentToMove} from './replica-replacement.mjs'
import {replicaRoutes} from './replica-routes.mjs'
import {request} from './link.mjs'
import {startMesh} from './peer-mesh.mjs'
import {startWire} from './peer-wire.mjs'

process.umask(0o077)
const home=mkdtempSync(join(tmpdir(),'successor-routes-'))
const loop='127.0.0.1',connect=net.Socket.prototype.connect
let external=0
net.Socket.prototype.connect=function(...args){
  const addr=Array.isArray(args[0])?args[0][0]:args[0]
  if(addr.host!==loop){external++;throw Error('non-loopback')}
  return connect.apply(this,args)
}
const until=async pred=>{
  for(let i=0;i<200;i++){if(await pred())return;await sleep(30)}
  assert.fail('convergence deadline')
}
const json=JSON.stringify
const nodes=await Promise.all(['a','b','c','d'].map(async zone=>{
  const identity=await peerIdentity((await mint('h')).privateKey)
  const root=join(home,zone)
  mkdirSync(root)
  const hold=net.createServer().listen(0,loop)
  await once(hold,'listening')
  return {root,identity,host:identity.host,zone,hold,port:hold.address().port,
    file:join(root,'peer-v1.sqlite'),guardFile:join(root,'replica.guard')}
}))
const [a,b,c,d]=nodes.sort((x,y)=>x.host<y.host?-1:1)
const prior=[a,b,c],survivors=[a,b],current=[a,b,d],from=prior.map(n=>n.host),to=current.map(n=>n.host)
const newcomer=(await mint('u')).privateKey
const writer=(await mint('u')).privateKey,removed=(await mint('u')).privateKey
const warnings=[]
const open=n=>n.db=new DatabaseSync(n.file)
const shut=n=>{n.db?.close();n.db=null}
const routes=(n,config=n.config)=>replicaRoutes({...n,config,log:s=>warnings.push(s)})
const oldRead=(n,room,data)=>request(n.mesh.url,{action:'replica',room,data},{'X-Local-Key':n.h.key})
const url=n=>'ws://127.0.0.1:'+n.port+'/peer-v1'
const host=n=>'https://'+n.zone+'.example.org'
const fake=httpServer((req,res)=>{
  if(req.url!=='/cli/catalog')return res.writeHead(404).end()
  req.resume()
  res.writeHead(200,{'Content-Type':'application/json'})
  res.end('[]')
}).listen(0,loop)
await once(fake,'listening')
async function start(n,config=n.config){
  n.h={private:'http://'+loop+':'+fake.address().port,key:crypto.randomUUID()}
  n.mesh=await startMesh({...n,config,webOrigin:host(n)})
  n.api=n.mesh.replicas
}
async function stop(n){
  await n.mesh?.close()
  n.mesh=null
}
async function record(key,room,action,value,group=prior,stores=survivors){
  const token=await signEvent(key,room,group.map(n=>n.host),action,value,undefined,Date.now()-12000)
  const copies=await Promise.all((action==='open'?group:survivors).map(n=>n.identity.signCopy(hash(token),Date.now())))
  for(const n of stores)await n.store.install({token,copies})
  return hash(token)
}
async function move(title){
  const owner=await mint('r'),room=owner.identity.id
  const opening=await record(owner.privateKey,room,'open',title)
  await record(writer,room,'join','Writer')
  await record(writer,room,'post','Before')
  await record(removed,room,'join','Removed')
  await record(owner.privateKey,room,'remove',a.store.membership(room,removed.x).subject)
  const intent=await authorizeReplacement(owner.privateKey,room,opening,from,to)
  const snapshots=await Promise.all(current.map(n=>n.ops.inspect(intent)))
  const root=await previewReplacement(intent,snapshots)
  const seal=await approveReplacement(owner.privateKey,intent,root)
  const own=await consentToMove(writer,intent,root),other=await consentToMove(removed,intent,root)
  const proofs=writer.x<removed.x?[own,other]:[other,own]
  const ready=await Promise.all(survivors.map(n=>n.ops.ready(intent,seal,snapshots,proofs,true)))
  const frozen=await Promise.all(current.map(n=>n.ops.freeze(intent,ready,true)))
  const [[archive,p],[,q]]=await Promise.all(survivors.map(n=>n.ops.stage(intent,seal,frozen,proofs)))
  const [,r]=await d.ops.stage(intent,seal,[archive,[p,q]],proofs)
  const cert=[intent,seal,[p,q,r],proofs]
  for(const n of current)await n.ops.accept(cert)
  return {room,opening,owner:owner.privateKey,generation:hash(json(cert)),intent,root,own,other}
}
const bad=()=>assert.fail('unexpected authorization')
let probe
try{
  for(const n of current){
    const partners=nodes.filter(x=>x!==n)
    const replicas={zone:n.zone,partners:partners.map(({zone,host})=>({zone,host}))}
    n.config={official:false,listen:n.port,replicas,
      peers:partners.map(p=>({host:p.host,...(p.host<n.host && {url:url(p)})})),
      directPreview:partners.map(p=>({host:p.host,origin:host(p)}))}
    n.store=replicaStore(open(n),n.identity,replicas,n.guardFile)
    n.ops=replacement(n.db,n.identity,n.store)
  }
  const stable=await mint('r'),v1=stable.identity.id
  await record(stable.privateKey,v1,'open','Ordinary',current,current)
  const first=await move('One'),second=await move('Two')
  const {room,opening,generation}=first
  for(const n of current)shut(n)
  open(d)
  const noSeed=await routes(d)
  assert(!existsSync(d.file+'.successor-'+room))
  await assert.rejects(noSeed.browser.read(room,writer.x),/404/)
  await noSeed.stop()
  shut(d)
  for(const n of current){
    n.store=replicaStore(open(n),n.identity,n.config.replicas,n.guardFile)
    n.ops=replacement(n.db,n.identity,n.store)
    for(const item of [first,second]){
      const session=await n.ops.resume(item.room,n.config,true)
      assert.equal(session.id,item.generation)
      session.stop()
    }
    shut(n)
  }
  for(const n of nodes)await new Promise(done=>n.hold.close(done))
  console.log('PASS two separately approved moves, no implicit seed or exposure before explicit activation')

  open(a)
  const collision=structuredClone(a.config)
  collision.replicas.partners.find(p=>p.host===d.host).zone=collision.replicas.zone
  const noPin=structuredClone(a.config)
  noPin.replicas.partners=noPin.replicas.partners.filter(p=>p.host!==d.host)
  const externalPin=structuredClone(a.config)
  externalPin.peers.find(p=>p.host===d.host).url='wss://example.org/peer-v1'
  for(const cfg of [collision,noPin,externalPin,{...a.config,official:true}]){
    const handle=await routes(a,cfg)
    assert.equal(handle.browser.canReview,cfg!==externalPin && !cfg.official)
    const link={host:b.host,replicasV1:true,replicaRoutesV1:true,send:bad}
    handle.up(link)
    await assert.rejects(handle.browser.read(room,writer.x),/404/)
    handle.down(link)
    await handle.stop()
  }
  assert.equal(warnings.length,7)
  const daemon=await routes(a)
  assert.equal(daemon.browser.canReview,true)
  const sent=[]
  const link={host:b.host,replicasV1:true,replicaRoutesV1:true,send:raw=>{sent.push(raw);return true}}
  const unshared=[{...link,host:c.host},{...link,learned:true},{...link,replicaRoutesV1:false}]
  const packet={replicaAfterMove:[generation,[crypto.randomUUID(),'roster',null]]}
  for(const peer of unshared){
    daemon.up(peer)
    await assert.rejects(daemon.receive(peer,packet))
    daemon.down(peer)
  }
  assert.deepEqual(sent,[])
  daemon.up(link)
  assert.equal(sent.length,1)
  assert.equal(JSON.parse(sent[0]).replicaRoutesV1.length,2)
  assert(!sent[0].includes(room) && !sent[0].includes(generation))
  await assert.rejects(daemon.receive(link,packet))
  await assert.rejects(daemon.receive(link,{replicaRoutesV1:Array(9).fill(hash('x'))}))
  await daemon.receive(link,JSON.parse(sent[0])) // Reflection is not agreement.
  await assert.rejects(daemon.receive(link,packet))
  await assert.rejects(daemon.receive(link,JSON.parse(sent[0])))
  daemon.down(link)
  await daemon.stop()
  await assert.rejects(daemon.browser.read(room,writer.x),/503/)
  shut(a)
  console.log('PASS invalid zone, revoked pin, external endpoint and official mode withhold moved rooms, retired/learned/legacy peers see no hint, stale scope and replay refused')

  await start(a)
  await start(b)
  await until(()=>a.mesh.direct.list().length===1 && b.mesh.direct.list().length===1)
  await until(async()=> (await a.api.list()).length===3)
  const unbind=b.mesh.direct.bind({receive(link,op,body){
    assert.equal(link.host,a.host)
    assert.equal(op,'match')
    return body
  }})
  assert.equal(await a.mesh.direct.request(a.mesh.direct.partner(b.host).link,'match','probe'),'probe')
  unbind()
  assert.deepEqual((await a.api.list()).map(r=>r.room).sort(),[room,second.room,v1].sort())
  const row=(await a.api.list()).find(r=>r.room===room)
  assert.deepEqual(row,{room,opening,hosts:to,name:'One',generation})
  const view=await b.api.read(room,writer.x)
  assert.equal(view.generation,generation)
  assert.equal(view.opening,opening)
  assert.equal(view.joined,true)
  assert.equal(view.events[0].mine,true)
  assert.deepEqual(a.api.move(room,writer.x),{generation,intent:first.intent,root:first.root,proof:first.own})
  assert.equal(a.api.move(room,removed.x).proof,first.other)
  assert.throws(()=>a.api.move(room,newcomer.x))
  assert.throws(()=>a.api.move(room,null))
  assert.equal(a.api.move(v1,writer.x),null)
  assert.equal((await b.api.read(v1,writer.x)).generation,undefined)
  assert.deepEqual((await oldRead(a,'list')).map(r=>r.room),[v1])
  await assert.rejects(oldRead(a,'read',room),/404/)
  const token=await signMovedEvent(writer,room,to,generation,'post','After')
  await assert.rejects(oldRead(a,'write',token))
  for(const invalid of [
    'invalid',await signEvent(writer,room,from,'post','old'),
    await signMovedEvent(writer,room,from,generation,'post','Old roster'),
    await signMovedEvent(writer,room,to,second.generation,'post','stale'),
    await signMovedEvent(writer,second.room,to,generation,'post','cross-room'),
    await signMovedEvent(writer,v1,to,generation,'post','v1'),
    await signMovedEvent(first.owner,room,to,generation,'close',null)
  ])await assert.rejects(a.api.write(invalid,bad))
  assert.equal(b.api.membership(room,removed.x).removed,true)
  await assert.rejects(b.api.write(await signMovedEvent(removed,room,to,generation,'post','No'),()=>{}))
  await assert.rejects(a.api.write(token,()=>{throw Error('revoked')}),/revoked/)
  let checked=0
  const saved=await a.api.write(token,e=>{assert.equal(e.generation,generation);checked++})
  assert(checked>1)
  assert.equal(saved.durable,2)
  assert.equal(saved.generation,generation)
  assert.equal((await b.api.receipt(room,writer.x,saved.id)).confirmed,true)
  await assert.rejects(b.api.receipt(room,removed.x,saved.id),/409/)
  assert.equal((await a.api.read(second.room,writer.x)).events.length,1)
  assert.equal((await a.api.write(await signEvent(newcomer,v1,to,'join','Other'),()=>{})).durable,2)
  console.log('PASS signed loopback normal mesh, two generations and v1 coexist, Web grant, receipts, original key, owner bypass, removed member and mixed events blocked')

  // Exercise a still-pinned authenticated former partner on the shared wire.
  const observed=[]
  let seen=false
  probe=await startWire({identity:c.identity,peers:[{host:a.host,url:url(a)}],
    replicas:{partners:[{host:a.host}]},replicaRoutes:true,
    onUp(){seen=true},onDown(){},onData(link,raw){
      observed.push(raw)
      const [id,op]=JSON.parse(raw).replicaV1??[]
      if(op==='roster')link.send(json({replicaV1:[id,200,[{room,hosts:from}]]}))
    }})
  await until(()=>seen && observed.length>0)
  await a.api.list()
  assert(observed.every(raw=>!raw.includes('replicaRoutesV1')&&!raw.includes('replicaAfterMove')&&
    !raw.includes(generation)&&!raw.includes(room)))
  await probe.close()
  probe=null
  await start(d)
  await until(()=>d.mesh.direct.list().length===2)
  await stop(a)
  await until(()=>d.mesh.direct.list().length===1)
  assert.deepEqual((await d.api.read(room,writer.x)).events.map(e=>e.text),['Before','After'])
  for(const [action,value] of [['join','New'],['post','After join']]){
    const t=await signMovedEvent(newcomer,room,to,generation,action,value)
    assert.equal((await d.api.write(t,()=>{})).durable,2)
  }
  assert.equal(d.api.move(room,newcomer.x).proof,null)
  await stop(b)
  await until(()=>d.mesh.direct.list().length===0)
  await assert.rejects(d.api.read(room,writer.x),/503/)
  await assert.rejects(d.api.write(token,bad),/503/)
  assert.deepEqual(await d.api.list(),[])
  assert.throws(()=>d.api.move(room,newcomer.x),/503/)
  await stop(d)
  console.log('PASS retired partner gets no moved traffic, reconnect and catch-up, new member, two-host writes and isolated refusal')

  const started=d.file+'.successor-'+room+'.started'
  const before=readFileSync(started)
  writeFileSync(started,'damaged')
  await start(a)
  await start(d)
  await until(()=>a.mesh.direct.list().length===1 && d.mesh.direct.list().length===1)
  assert.deepEqual((await d.api.list()).map(r=>r.room).sort(),[v1,second.room].sort())
  await assert.rejects(d.api.read(room,newcomer.x),/404/)
  await assert.rejects(a.api.read(room,writer.x),/503/)
  await stop(d)
  assert.equal(readFileSync(started,'utf8'),'damaged')
  writeFileSync(started,before)
  await start(d)
  await until(()=>a.mesh.direct.list().length===1 && d.mesh.direct.list().length===1)
  assert.deepEqual((await a.api.read(room,writer.x)).events.map(e=>e.text),['Before','After','After join'])
  assert.equal((await d.api.read(v1,newcomer.x)).joined,true)
  const pending=a.api.read(room,writer.x)
  const closed=stop(a)
  await assert.rejects(pending,/503/)
  await closed
  await stop(d)
  console.log('PASS damaged activation stays fenced independently, full restart, preserved v1 and successor state, close during read')

  // Six existing v1 rooms plus D's two reservations must permit recovery
  // but never an additional seat. A pending activation cannot self-promote.
  d.store=replicaStore(open(d),d.identity,d.config.replicas,d.guardFile)
  for(let i=0;i<5;i++){
    const extra=await mint('r')
    await record(extra.privateKey,extra.identity.id,'open','Other',current,[d])
  }
  const capacity=async count=>{
    const handle=await routes(d)
    try{
      const frames=[]
      handle.up({host:a.host,replicasV1:true,replicaRoutesV1:true,send:raw=>{frames.push(JSON.parse(raw));return true}})
      assert.equal(frames.length,1)
      assert.equal(frames[0].replicaRoutesV1.length,count)
      await assert.rejects(handle.control('place'),/429/)
    }finally{await handle.stop()}
  }
  await capacity(2)
  d.db.prepare("UPDATE replica_activation SET phase='pending' WHERE room=?").run(room)
  await capacity(1)
  assert.equal(d.db.prepare('SELECT phase FROM replica_activation WHERE room=?').get(room).phase,'pending')
  assert.equal(external,0)
  console.log('PASS incoming reservations retained at the eight-room limit, pending activation unchanged, no external connections')
}finally{
  await probe?.close()
  for(const n of nodes){n.hold.close();await stop(n);shut(n)}
  fake.closeAllConnections()
  fake.close()
  net.Socket.prototype.connect=connect
  rmSync(home,{recursive:true,force:true})
}
