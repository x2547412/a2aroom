// Crash a child at the actual SQLite commit boundary. All keys and storage
// belong to this exercise. No daemon, network or installed profile.
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {fileURLToPath} from 'node:url'
import {mint} from '../staging/mesh.js'
import {publisher} from './publisher.mjs'
import {hash,replicaStore,signEvent} from './replica-store.mjs'

process.umask(0o077)
const save=(file,data)=>writeFileSync(file,JSON.stringify(data),{mode:0o600})
const [dir,phase,step]=process.argv.slice(2)
const root=dir||mkdtempSync(join(tmpdir(),'replica-commit-'))
const file=join(root,'test.db'),guard=file+'.guard'
const hosts=await Promise.all(['a','b','c'].map(n=>publisher(join(root,n),save,'https://host.example.test')))
const config={zone:'a',partners:hosts.slice(1).map(({host},i)=>({host,zone:'peer'+i}))}
const load=db=>replicaStore(db,hosts[0],config,guard)
const fixture=join(root,'event')
if(dir){
  const db=new DatabaseSync(file)
  const packet=JSON.parse(readFileSync(fixture,'utf8'))
  let active=step==='init'
  const exec=db.exec.bind(db)
  db.exec=sql=>{
    const die=active && sql==='COMMIT'
    if(die && phase==='before')process.kill(process.pid,'SIGKILL')
    exec(sql)
    if(die && phase==='after')process.kill(process.pid,'SIGKILL')
  }
  const store=load(db)
  active=true
  if(step==='format')store.requireMoveFormat()
  if(step==='vote')await store.endorse(packet.token)
  if(step==='event')await store.install(packet)
  throw Error('Missed commit boundary')
} else try {
  const owner=await mint('r'),room=owner.identity.id
  const token=await signEvent(owner.privateKey,room,hosts.map(n=>n.host).sort(),'open','Durable')
  const packet={token,copies:await Promise.all(hosts.map(h=>h.signCopy(hash(token),Date.now())))}
  save(fixture,packet)
  const crash=(step,phase)=>{
    const child=spawnSync(process.execPath,[fileURLToPath(import.meta.url),root,phase,step],{timeout:8000})
    assert.equal(child.signal,'SIGKILL',child.stderr.toString())
    const db=new DatabaseSync(file)
    const store=load(db)
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
    const votes=db.prepare('SELECT count(*) n FROM replica_votes').get().n
    const installed=step==='format'||step==='event' && phase==='after'
    assert.equal(store.has(hash(token)),installed)
    assert.equal(votes,Number(step==='vote' && phase==='after' || step==='event' && phase==='before'))
    db.close()
    console.log('PASS',step,phase,'COMMIT: reopened exact last committed state')
  }
  for(const step of ['init','vote','event']){
    if(step==='event')copyFileSync(file,file+'.prior')
    for(const phase of ['before','after']){
      if(step==='init'){
        rmSync(file,{force:true});rmSync(guard,{force:true})
      }
      crash(step,phase)
    }
  }
  const db=new DatabaseSync(file)
  assert.equal(await load(db).install(packet),hash(token))
  assert.equal(db.prepare('SELECT count(*) n FROM replica_events').get().n,1)
  db.close()
  const stale=new DatabaseSync(file+'.prior')
  assert.throws(()=>load(stale),/503/)
  stale.close()
  // A finalization failure after COMMIT must not allow even a duplicate
  // receipt or an already reserved vote to escape the live damaged process.
  for(const op of ['vote','install']){
    const dest=join(root,'io-'+op)
    const open=conn=>replicaStore(conn,hosts[0],config,dest+'.guard')
    const io=new DatabaseSync(dest)
    const broken=open(io)
    const commit=io.exec.bind(io)
    io.exec=sql=>{
      commit(sql)
      if(sql==='COMMIT')throw Error('simulated I/O error following SQL commit')
    }
    const submit=()=>op==='vote'?broken.endorse(token):broken.install(packet)
    await assert.rejects(submit(),/^Error: 503$/)
    await assert.rejects(submit(),/^Error: 503$/)
    assert.throws(()=>broken.has(hash(token)),/503/)
    assert.throws(()=>broken.list(),/503/)
    io.close()
    const again=new DatabaseSync(dest)
    const recovered=open(again)
    if(op==='vote')assert.equal(await recovered.endorse(token),
      again.prepare('SELECT vote FROM replica_votes').get().vote)
    assert.equal(await recovered.install(packet),hash(token))
    assert.equal(again.prepare('SELECT count(*) n FROM replica_events').get().n,1)
    again.close()
    console.log('PASS',op,'post-commit error refused until restart, exactly one event')
  }
  const prior=readFileSync(guard,'utf8')
  assert.equal(prior[32],'-')
  crash('format','before')
  assert.equal(readFileSync(guard,'utf8'),prior)
  crash('format','after')
  const saved=readFileSync(guard,'utf8')
  assert.equal(saved[32],'~')
  const current=new DatabaseSync(file)
  const protectedStore=load(current)
  protectedStore.requireMoveFormat()
  assert.equal(readFileSync(guard,'utf8'),saved)
  current.close()
  console.log('PASS signed transfer format change survives either side of COMMIT and repeated activation')
  for(const invalid of [prior,saved+'\n'+prior,saved+'\n'+saved,saved+'\n'+saved.slice(1),saved+'\n'+hosts[1].host+saved.slice(32),'']){
    writeFileSync(guard,invalid)
    const bad=new DatabaseSync(file)
    assert.throws(()=>load(bad),/503/)
    bad.close()
  }
  console.log('PASS replay deduplicated, stale database and malformed or foreign checkpoints rejected')
} finally {rmSync(root,{recursive:true,force:true})}
