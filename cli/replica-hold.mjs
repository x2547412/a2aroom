// A signed transfer keeps every prepared source read-only across crashes.
// Preserve both witnesses, including after its matching retirement. Never
// expire a hold or allow a daemon restart to reopen a prepared room.
import {randomUUID} from 'node:crypto'
import {lstatSync,readFileSync,renameSync,writeFileSync} from 'node:fs'
import {basename,dirname} from 'node:path'
import {ensure,hash,roomID,syncDirectory} from './replica-store.mjs'

const digest=v=>typeof v==='string' && /^[\w-]{43}$/.test(v)
const pathFor=(file,room)=>file+'.move-hold-'+room
const stamp=({self,room,proposal,frozen,evidence})=>{
  ensure(typeof self==='string' && /^[0-9a-f]{32}$/.test(self) && roomID(room) &&
    [proposal,frozen,evidence].every(digest),503)
  return hash(JSON.stringify(['a2aroom-prepared-move-v1',self,room,proposal,frozen,evidence]))
}
function marker(file,room){
  ensure(file && roomID(room),503)
  const path=pathFor(file,room),stat=lstatSync(path,{throwIfNoEntry:false})
  if(!stat)return null
  ensure(stat.isFile() && stat.nlink===1 && !(stat.mode&0o077) && stat.size===43,503)
  const value=readFileSync(path,'utf8')
  ensure(digest(value),503)
  return value
}
const table=db=>db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='replica_move_hold'").get()
const row=(db,room)=>table(db)&&db.prepare('SELECT * FROM replica_move_hold WHERE room=?').get(room)
function expected(self,room,intent,frozen,evidence){
  ensure(typeof intent==='string' && intent.length>0 && intent.length<2048,503)
  return stamp({self,room,proposal:hash(intent),frozen,evidence})
}

// Called under the offline daemon lock only after signed previews, operator
// intent, every affected key and the exact current source have been checked.
export function holdMove(db,self,room,intent,frozen,evidence){
  const file=db.location(),target=expected(self,room,intent,frozen,evidence)
  ensure(file && !db.isTransaction && db.prepare('PRAGMA synchronous').get().synchronous>=2 &&
    ['delete','truncate','persist','wal'].includes(db.prepare('PRAGMA journal_mode').get().journal_mode),503)
  db.exec('BEGIN IMMEDIATE')
  try{
    const existing=row(db,room),prior=marker(file,room)
    if(existing)ensure(existing.self===self && stamp(existing)===prior,503)
    if(prior)ensure(prior===target,409)
    if(!existing){
      if(!prior){
        // Never expose a partially written marker. The private directory,
        // exclusive profile lock and source transaction serialize publication.
        const tmp=file+'.prepare-seed-'+randomUUID()
        writeFileSync(tmp,target,{flag:'wx',mode:0o600,flush:true})
        ensure(!marker(file,room),503)
        renameSync(tmp,pathFor(file,room))
      }
      // Also required after a crash between rename and directory fsync.
      syncDirectory(dirname(file))
      db.exec(`CREATE TABLE IF NOT EXISTS replica_move_hold(
        room TEXT PRIMARY KEY, self TEXT NOT NULL, proposal TEXT NOT NULL,
        frozen TEXT NOT NULL, evidence TEXT NOT NULL)`)
      db.prepare('INSERT INTO replica_move_hold VALUES(?,?,?,?,?)').run(room,self,hash(intent),frozen,evidence)
    }
    db.exec('COMMIT')
  }catch(error){
    if(db.isTransaction)db.exec('ROLLBACK')
    throw error
  }
}

// Low-level offline fixtures may have no prior hold. A held room must
// retire with exactly the approved proposal, source and proof set.
export function checkMoveHold(db,self,room,intent,frozen,evidence){
  const existing=row(db,room),prior=marker(db.location(),room)
  if(!existing && !prior)return
  ensure(existing && existing.self===self && stamp(existing)===prior,503)
  ensure(prior===expected(self,room,intent,frozen,evidence),409)
}

export function heldMoves(db,self,entries){
  const file=db.location(),prefix=basename(file)+'.move-hold-'
  const markers=entries.filter(entry=>entry.startsWith(prefix))
  const rows=table(db)?db.prepare('SELECT * FROM replica_move_hold LIMIT 9').all():[]
  ensure(rows.length===markers.length && rows.length<=8,503)
  const holds=new Map()
  for(const record of rows){
    ensure(record.self===self && !holds.has(record.room) &&
      stamp(record)===marker(file,record.room),503)
    holds.set(record.room,record.frozen)
  }
  return holds
}
