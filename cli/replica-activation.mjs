// Publish a complete, checkpointed successor under the exclusive profile lock.
// Until "live" is durable the successor has never served a request. No path
// may reseed the archive once any state has been made available to a peer.
import {randomUUID} from 'node:crypto'
import {closeSync,lstatSync,openSync,readFileSync,renameSync,writeFileSync} from 'node:fs'
import {dirname} from 'node:path'
import {ensure,hash,syncDirectory} from './replica-store.mjs'

const exists=path=>!!lstatSync(path,{throwIfNoEntry:false})
const inspect=(path,max=Infinity)=>{
  const stat=lstatSync(path,{throwIfNoEntry:false})
  ensure(stat?.isFile() && stat.nlink===1 && !(stat.mode&0o077) && stat.size>0 && stat.size<=max,503)
}
const maxSeed=64*1024*1024
const digest=(path,limit=maxSeed)=>{
  inspect(path,limit)
  return hash(readFileSync(path))
}
const clean=base=>['-wal','-shm','-journal'].every(s=>!exists(base+s))
const phaseStamp=row=>hash(JSON.stringify(['replica-activation-v1',row.stamp,row.attempt,row.image,row.guard]))
const valid=row=>typeof row.attempt==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][0-9a-f]{3}-[a-f0-9]{12}$/.test(row.attempt) &&
  [row.image,row.guard].every(s=>typeof s==='string'&&/^[\w-]{43}$/.test(s))

export function activation({db,room,base,stamp,transaction,verify,create,seed}){
  ensure(typeof create==='boolean',400)
  const dir=dirname(base),paths=[base,base+'.guard',base+'.started']
  const hasTable=()=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='replica_activation'").get()
  const read=()=>hasTable()?db.prepare('SELECT * FROM replica_activation WHERE room=?').get(room):null
  const temporary=attempt=>base+'.seed-'+attempt
  const unclaimed=()=>!paths.some(exists)&&clean(base)
  verify()
  let row=read()
  if(create && !row){
    ensure(unclaimed(),409)
    // A failed seed has no authoritative name or published record. Preserve
    // its files for diagnosis. Each explicit retry gets a fresh name.
    const attempt=randomUUID(),tmp=temporary(attempt)
    ensure(!exists(tmp+'.guard') && !exists(tmp+'.started') && clean(tmp),503)
    closeSync(openSync(tmp,'wx',0o600))
    seed(tmp)
    ensure(clean(tmp),503)
    const image=digest(tmp),guard=digest(tmp+'.guard',69)
    const marker=phaseStamp({stamp,attempt,image,guard})
    writeFileSync(tmp+'.started',marker,{mode:0o600,flag:'wx',flush:true})
    syncDirectory(dir)
    transaction(()=>{
      verify()
      db.exec(`CREATE TABLE IF NOT EXISTS replica_activation(
        room TEXT PRIMARY KEY, stamp TEXT NOT NULL, attempt TEXT NOT NULL,
        image TEXT NOT NULL, guard TEXT NOT NULL, phase TEXT NOT NULL CHECK(phase IN ('pending','live')))`)
      ensure(!read() && unclaimed(),409)
      db.prepare("INSERT INTO replica_activation VALUES(?,?,?,?,?,'pending')").run(room,stamp,attempt,image,guard)
    })
    row=read()
  }
  if(row)ensure(row.stamp===stamp && valid(row),503)
  const expected=row?phaseStamp(row):stamp
  if(create){
    ensure(row?.phase==='pending',409)
    transaction(()=>{
      verify()
      const current=read()
      ensure(current?.phase==='pending' && phaseStamp(current)===expected,503)
      const tmp=temporary(row.attempt)
      ensure(clean(base)&&clean(tmp),503)
      // SQLite in the source profile serializes final installation. A crash
      // can leave any prefix in place. Reject split or changed evidence
      // before renaming anything. A published file is never overwritten.
      const names=[tmp,tmp+'.guard',tmp+'.started']
      const hashes=[row.image,row.guard,hash(expected)]
      let staged=false
      for(const [i,path] of paths.entries()){
        const done=exists(path)
        ensure(done!==exists(names[i]) && !(staged && done),503)
        staged=!done
        ensure(digest(done?path:names[i],[maxSeed,69,43][i])===hashes[i],503)
      }
      for(const [i,path] of paths.entries()){
        if(!exists(names[i]))continue
        ensure(!exists(path),503)
        renameSync(names[i],path)
        syncDirectory(dir)
      }
      // A retry may have seen the last rename before its directory fsync.
      syncDirectory(dir)
      db.prepare("UPDATE replica_activation SET phase='live' WHERE room=?").run(room)
    })
  }
  function check(){
    // A predecessor build had no source row. Its distinct stamp permits only
    // an ordinary restart of the intact triple, never repair by reseeding.
    const current=read()
    if(row)ensure(current?.phase==='live' && phaseStamp(current)===expected,503)
    else ensure(!current,503)
    inspect(base)
    inspect(paths[1],139)
    inspect(paths[2],43)
    ensure(readFileSync(paths[2],'utf8')===expected,503)
  }
  check()
  return check
}
