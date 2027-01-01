// Use disposable signatures, trusted local profiles and real SQLite. Kill a
// separate child inside actual commits, stage creation and publication.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {spawnSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {syncBuiltinESMExports} from 'node:module'
import {DatabaseSync} from 'node:sqlite'
import {mint} from '../staging/mesh.js'
import {peerIdentity} from './publisher.mjs'
import {hash,replicaStore,signEvent,signMovedEvent} from './replica-store.mjs'
import {replacement,authorizeReplacement,previewReplacement,approveReplacement,consentToMove} from './replica-replacement.mjs'

process.umask(0o077)
const [path,fault]=process.argv.slice(2)
const root=path||fs.mkdtempSync(join(tmpdir(),'replica-activate-'))
const load=async(file,key,config)=>{
  const identity=await peerIdentity(key)
  const db=new DatabaseSync(file)
  const store=replicaStore(db,identity,config.replicas,file+'.guard')
  return {identity,db,store,ops:replacement(db,identity,store),config,file}
}
const fixture=join(root,'case.json')
if(path){
  const {room,key,config}=JSON.parse(fs.readFileSync(fixture))
  const node=await load(join(root,'old'),key,config)
  const base=node.db.location()+'.successor-'+room
  function trip(point){if(fault===point)process.kill(process.pid,'SIGKILL')}
  const rename=fs.renameSync,write=fs.writeFileSync
  fs.renameSync=(from,to)=>{
    const suffix=['','.guard','.started'].findIndex(s=>to===base+s)
    if(suffix>=0)trip('before-publish-'+suffix)
    rename(from,to)
    if(suffix>=0)trip('after-publish-'+suffix)
  }
  fs.writeFileSync=(file,...args)=>{
    write(file,...args)
    if(file.startsWith(base+'.seed-') && file.endsWith('.started'))trip('seed-written')
  }
  syncBuiltinESMExports()
  const raw=DatabaseSync.prototype.exec
  let source=0,seed=0
  DatabaseSync.prototype.exec=function(sql){
    let point
    if(sql==='COMMIT'){
      if(this===node.db)point=['recover','manifest','live'][source++]
      else if(this.location()?.startsWith(base+'.seed-'))point='seed-'+(++seed)
    }
    if(point)trip('before-'+point)
    const result=raw.call(this,sql)
    if(point)trip('after-'+point)
    return result
  }
  const net=await node.ops.resume(room,config,true)
  net.stop()
  throw Error('missed fault '+fault)
}

const peers=await Promise.all(['a','b','c','d'].map(async zone=>{
  const key=(await mint('h')).privateKey
  return {key,zone,host:(await peerIdentity(key)).host}
}))
const [a,b,c,d]=peers.sort((x,y)=>x.host<y.host?-1:1),next=[a,b,d]
const from=[a.host,b.host,c.host],to=next.map(n=>n.host)
const owner=await mint('r'),room=owner.identity.id,writer=(await mint('u')).privateKey
const other=await mint('r')
const oldFiles=['','.guard','.retired-'+room]
const files=['','.guard','.started']
const suffix='.successor-'+room
const cleanup=new Set()
async function copy(n,label,crash){
  const dir=join(root,label)
  fs.mkdirSync(dir)
  const file=join(dir,'old')
  for(const ext of oldFiles)fs.copyFileSync(n.file+ext,file+ext)
  fs.writeFileSync(join(dir,'case.json'),JSON.stringify({room,key:n.key,config:n.config}))
  if(crash){
    const child=spawnSync(process.execPath,['--no-warnings',fileURLToPath(import.meta.url),dir,crash],{timeout:10000})
    assert.equal(child.signal,'SIGKILL',child.stderr.toString())
  }
  const p=await load(file,n.key,n.config)
  cleanup.add(p)
  return {...p,base:file+suffix}
}
async function old(key,id,action,value){
  const token=await signEvent(key,id,from,action,value)
  const voters=action==='open'?[a,b,c]:[a,c]
  const copies=await Promise.all(voters.map(n=>n.identity.signCopy(hash(token),Date.now())))
  for(const n of [a,b])await n.store.install({token,copies})
  return hash(token)
}
const initialize=(n,first=true)=>n.ops.resume(room,n.config,first)
const rejectBoth=async n=>{
  for(const first of [false,true])await assert.rejects(initialize(n,first))
}
const image=n=>files.map(ext=>hash(fs.readFileSync(n.base+ext)))
function link(x,y){
  const bind=(from,to,reverse)=>({host:to.identity.host,generation:to.net.id,send(raw){
    queueMicrotask(()=>to.net.receive(reverse(),JSON.parse(raw)).catch(e=>assert.fail(e)))
    return true
  }})
  const xy=bind(x,y,()=>yx),yx=bind(y,x,()=>xy)
  x.net.up(xy);y.net.up(yx)
}
try{
  for(const n of peers){
    const partners=peers.filter(p=>p!==n).map(({host,zone})=>({host,zone}))
    Object.assign(n,await load(join(root,n.zone),n.key,{peers:partners,replicas:{zone:n.zone,partners}}))
  }
  const opening=await old(owner.privateKey,room,'open','Activation')
  await old(writer,room,'join','Member')
  const post=await old(writer,room,'post','Initial')
  const unrelated=await old(other.privateKey,other.identity.id,'open','Other')
  const intent=await authorizeReplacement(owner.privateKey,room,opening,from,to)
  const previews=await Promise.all(next.map(n=>n.ops.inspect(intent)))
  const digest=await previewReplacement(intent,previews)
  const approval=await approveReplacement(owner.privateKey,intent,digest)
  const consents=[await consentToMove(writer,intent,digest)]
  const pair=await Promise.all([a,b].map(n=>n.ops.ready(intent,approval,previews,consents)))
  const frozen=await Promise.all(next.map(n=>n.ops.freeze(intent,pair)))
  const [[archive,one],[,two]]=await Promise.all([a,b].map(n=>n.ops.stage(intent,approval,frozen,consents)))
  const [,three]=await d.ops.stage(intent,approval,[archive,[one,two]],consents)
  for(const n of next)await n.ops.accept([intent,approval,[one,two,three],consents])
  for(const n of peers)n.db.close()
  const failures=['seed-written',...['seed-1','seed-2','manifest','publish-0','publish-1','publish-2','live']
    .flatMap(step=>['before-'+step,'after-'+step])]
  for(const [i,fault] of failures.entries()){
    const src=i%2?a:d
    const n=await copy(src,fault,fault)
    const finished=fault==='after-live'
    await assert.rejects(initialize(n,finished))
    const net=await initialize(n,!finished)
    assert.equal(net.id,hash(n.db.prepare('SELECT certificate FROM replica_replacement WHERE room=?').get(room).certificate))
    await assert.rejects(net.control('read',room),/503/)
    net.stop()
    const sealed=image(n)
    await assert.rejects(initialize(n),/409/)
    const again=await initialize(n,false)
    again.stop()
    assert.deepEqual(image(n),sealed)
    const db=new DatabaseSync(n.base,{readOnly:true})
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
    assert.deepEqual(db.prepare("SELECT id FROM replica_events WHERE action='post'").all().map(r=>r.id),[post])
    assert.equal(db.prepare('SELECT count(*) n FROM replica_events WHERE room<>?').get(room).n,0)
    assert.equal(db.prepare('SELECT count(*) n FROM replica_used').get().n,3)
    db.close()
    assert.throws(()=>n.ops.fence(room,0,b.host))
    if(src===a)assert.equal(n.store.opening(other.identity.id),unrelated)
  }
  console.log('PASS 15 SIGKILL boundaries across seed, source commit, three publications and activation, original IDs and unrelated room intact')
  for(const kind of ['missing-guard','changed-image','wrong-stamp','collision','journal','symlink']){
    const n=await copy(d,'incomplete-'+kind,'after-publish-0')
    const row=n.db.prepare('SELECT * FROM replica_activation WHERE room=?').get(room)
    const tmp=n.base+'.seed-'+row.attempt
    if(kind==='missing-guard')fs.renameSync(tmp+'.guard',tmp+'.saved')
    if(kind==='changed-image')fs.appendFileSync(n.base,'other')
    if(kind==='wrong-stamp')fs.writeFileSync(tmp+'.started',hash('bad'))
    if(kind==='collision')fs.writeFileSync(n.base+'.guard','never replace')
    if(kind==='journal')fs.writeFileSync(n.base+'-journal','in use')
    if(kind==='symlink')fs.symlinkSync(tmp+'.guard',n.base+'.guard')
    const after=hash(fs.readFileSync(n.base))
    await rejectBoth(n)
    assert.equal(hash(fs.readFileSync(n.base)),after)
    assert(!fs.existsSync(n.base+'.started'))
    if(kind==='collision')assert.equal(fs.readFileSync(n.base+'.guard','utf8'),'never replace')
    assert.equal(n.db.prepare('SELECT phase FROM replica_activation WHERE room=?').get(room).phase,'pending')
  }
  console.log('PASS no publication over changed files, missing guard, foreign marker, journal, collision or symlink')
  const left=await copy(a,'left'),right=await copy(d,'right')
  left.net=await initialize(left)
  right.net=await initialize(right)
  const initial=right.base+'.initial'
  fs.copyFileSync(right.base,initial)
  const early=fs.readFileSync(right.base+'.guard')
  link(left,right)
  const token=await signMovedEvent(owner.privateKey,room,to,right.net.id,'hide',post)
  const receipt=await right.net.control('write',token)
  assert.equal(receipt.durable,2)
  assert.deepEqual((await left.net.control('read',room)).events,[])
  right.net.stop()
  left.net.stop()
  const latest=image(right)
  const restarted=await initialize(right,false)
  const committed=fs.readFileSync(right.base+'.guard')
  assert.notDeepEqual(early,committed)
  fs.writeFileSync(right.base+'.guard',early)
  await assert.rejects(restarted.control('list'),/503/)
  fs.writeFileSync(right.base+'.guard',committed)
  fs.renameSync(right.base+'.guard',right.base+'.save')
  await assert.rejects(restarted.control('list'),/503/)
  restarted.stop()
  await rejectBoth(right)
  fs.renameSync(right.base+'.save',right.base+'.guard')
  assert.deepEqual(image(right),latest)
  fs.copyFileSync(initial,right.base)
  await rejectBoth(right)
  assert.equal(hash(fs.readFileSync(right.base)),hash(fs.readFileSync(initial)))
  for(const ext of files)fs.renameSync(left.base+ext,left.base+ext+'.save')
  await rejectBoth(left)
  for(const ext of files)assert(!fs.existsSync(left.base+ext))
  console.log('PASS committed moderation, missing or rolled-back active guard, stale successor DB and missing active triple never allow reseeding')
  // The original experiment had no source row. Intact pre-upgrade triples
  // can start in restart mode, with the exact original certificate stamp.
  const legacy=await copy(d,'legacy')
  const legacyNet=await initialize(legacy)
  legacyNet.stop()
  const stamp=legacy.db.prepare('SELECT stamp FROM replica_activation WHERE room=?').get(room).stamp
  legacy.db.prepare('DELETE FROM replica_activation WHERE room=?').run(room)
  await rejectBoth(legacy)
  fs.writeFileSync(legacy.base+'.started',stamp)
  const restored=await initialize(legacy,false)
  assert.equal(restored.id,legacyNet.id)
  restored.stop()
  await assert.rejects(initialize(legacy),/409/)
  console.log('PASS predecessor intact marker accepted for restart only, current activation with missing source record refused')
}finally{
  for(const n of cleanup)n.db.close()
  fs.rmSync(root,{recursive:true,force:true})
}
