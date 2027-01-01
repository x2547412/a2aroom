// Signed preparation, sequential freeze and interrupted startup. No sockets,
// deployed profiles or persistent user data. SIGKILL targets disposable children.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {DatabaseSync} from 'node:sqlite'
import {copyFileSync,existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {mint} from '../staging/mesh.js'
import {peerIdentity} from './publisher.mjs'
import {replicaStore,hash,signEvent} from './replica-store.mjs'
import {replicaNetwork} from './replica-net.mjs'
import {holdMove,checkMoveHold} from './replica-hold.mjs'
import {replacement,authorizeReplacement,approveReplacement,previewReplacement} from './replica-replacement.mjs'

process.umask(0o077)
if(process.argv[2]==='--crash'){
  const [, , ,file,edge]=process.argv
  const db=new DatabaseSync(file)
  db.exec('PRAGMA synchronous=FULL')
  const exec=db.exec.bind(db)
  db.exec=sql=>{
    if(sql==='COMMIT' && edge==='before')process.kill(process.pid,'SIGKILL')
    exec(sql)
    if(sql==='COMMIT' && edge==='after')process.kill(process.pid,'SIGKILL')
  }
  holdMove(db,...JSON.parse(readFileSync(file+'.input')))
  throw Error('Missed crash point')
}
const root=mkdtempSync(join(tmpdir(),'move-hold-'))
const peers=await Promise.all(['a','b','c','d','e'].map(async zone=>{
  const identity=await peerIdentity((await mint('h')).privateKey)
  return {identity,host:identity.host,file:join(root,zone),zone}
}))
const [a,b,c,d,e]=peers.sort((x,y)=>x.host<y.host?-1:1)
const from=[a.host,b.host,c.host],owner=await mint('r'),room=owner.identity.id
const other=await mint('r'),id=other.identity.id
const suffix='.move-hold-'+room
const start=n=>replicaNetwork({...n,log:()=>{}})
function open(n){
  n.db?.close()
  const partners=peers.filter(p=>p.host!==n.host).map(({host,zone})=>({host,zone}))
  n.config={peers:partners,replicas:{zone:n.zone,partners}}
  n.guardFile=n.file+'.guard'
  n.db=new DatabaseSync(n.file)
  n.store=replicaStore(n.db,n.identity,n.config.replicas,n.guardFile)
  n.ops=replacement(n.db,n.identity,n.store)
}
async function create(key){
  const token=await signEvent(key.privateKey,key.identity.id,from,'open','Disposable')
  const copies=await Promise.all([a,b,c].map(n=>n.identity.signCopy(hash(token),Date.now())))
  for(const n of [a,b,c])await n.store.install({token,copies})
  return {token,copies}
}
async function plan(add){
  const intent=await authorizeReplacement(owner.privateKey,room,a.store.opening(room),from,[a.host,b.host,add.host])
  const inputs=await Promise.all([a,b,add].map(n=>n.ops.inspect(intent)))
  const seal=await approveReplacement(owner.privateKey,intent,await previewReplacement(intent,inputs))
  const ready=(n,hold=false)=>n.ops.ready(intent,seal,inputs,[],hold)
  return {intent,ready,inputs,seal}
}
function crash(args,edge){
  const file=join(root,'crash-'+edge)
  for(const s of ['','.guard'])copyFileSync(b.file+s,file+s)
  writeFileSync(file+'.input',JSON.stringify(args))
  const child=spawnSync(process.execPath,[fileURLToPath(import.meta.url),'--crash',file,edge],{timeout:10000})
  assert.equal(child.signal,'SIGKILL',child.stderr.toString())
  const n={...b,file,db:null}
  open(n)
  try{
    assert.equal(n.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
    assert(existsSync(file+suffix))
    if(edge==='before')assert.throws(()=>start(n),/503/)
    assert.throws(()=>holdMove(n.db,...args.slice(0,4),hash('other')),/409/)
    holdMove(n.db,...args)
    holdMove(n.db,...args)
    checkMoveHold(n.db,...args)
    const net=start(n)
    try{assert.throws(()=>net.browser.membership(room),/404/)}finally{net.stop()}
    const marker=readFileSync(file+suffix)
    writeFileSync(file+suffix,'invalid')
    assert.throws(()=>start(n),/503/)
    assert.throws(()=>holdMove(n.db,...args),/503/)
    writeFileSync(file+suffix,marker)
    n.db.exec('BEGIN')
    n.db.prepare('DELETE FROM replica_used WHERE room=?').run(room)
    assert.throws(()=>start(n),/503/)
    n.db.exec('ROLLBACK')
    rmSync(file+suffix)
    assert.throws(()=>start(n),/503/)
    assert.throws(()=>holdMove(n.db,...args),/503/)
  }finally{n.db.close()}
}
try{
  for(const n of peers)open(n)
  const opening=await create(owner)
  await create(other)
  const current=await plan(d),otherPlan=await plan(e)
  const alternate=await Promise.all([a,b].map(n=>otherPlan.ready(n)))
  const {intent,seal,inputs,ready}=current
  await assert.rejects(b.ops.ready(intent,seal,inputs,['bad'],true))
  assert(!existsSync(b.file+suffix))
  const preview=await ready(b)
  crash([b.host,room,intent,preview[0][1],preview[1]],'before')
  crash([b.host,room,intent,preview[0][1],preview[1]],'after')
  console.log('PASS interrupted hold before and after COMMIT, exact retry, SQL, marker and frozen-source mismatches rejected')
  const pair=await Promise.all([a,b].map(n=>ready(n,true)))
  await assert.rejects(otherPlan.ready(b,true),/409/)
  await assert.rejects(b.ops.freeze(otherPlan.intent,alternate),/409/)
  assert(!existsSync(b.file+'.retired-'+room))
  const first=await a.ops.freeze(intent,pair)
  open(b)
  const net=start(b)
  try{
    const replies=[]
    const link={host:c.host,replicasV1:true,send(raw){
      replies.push(JSON.parse(raw).replicaV1.slice(1))
      return true
    }}
    net.up(link)
    const late=await signEvent(owner.privateKey,room,from,'close',null)
    for(const [op,data] of [['inventory',room],['get',{room,id:hash(opening.token)}],
      ['copy',opening],['endorse',late]]) {
      await net.receive(link,{replicaV1:[randomUUID(),op,data]})
      assert.deepEqual(replies.shift(),[404,null])
    }
    await net.receive(link,{replicaV1:[randomUUID(),'roster',null]})
    assert.deepEqual(replies.shift(),[200,[{room:id,hosts:from}]])
    await assert.rejects(net.control('read',room),/404/)
    await assert.rejects(net.control('write',late),/404/)
    assert.throws(()=>net.browser.membership(room),/404/)
  }finally{net.stop()}
  console.log('PASS prepared survivor restarted before freeze cannot serve old room to C, other room visible, alternate freeze refused')
  open(b)
  await ready(b,true)
  const frozen=[first,await b.ops.freeze(intent,pair),await d.ops.freeze(intent,pair)]
  const [one,two]=await Promise.all([a,b].map(n=>n.ops.stage(intent,seal,frozen,[])))
  const [,last]=await d.ops.stage(intent,seal,[one[0],[one[1],two[1]]],[])
  const cert=[intent,seal,[one[1],two[1],last],[]]
  for(const n of [a,b,d]){
    await n.ops.accept(cert)
    open(n)
    await n.ops.recover(room)
    const net=start(n)
    try{await assert.rejects(net.control('read',room),/404/)}finally{net.stop()}
  }
  console.log('PASS matching proposal resumed through retirement, release, acceptance and durable v1 exclusion')
}finally{
  for(const n of peers)n.db?.close()
  rmSync(root,{recursive:true,force:true})
}
