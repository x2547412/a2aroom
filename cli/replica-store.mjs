// Explicit, new public rooms only. No import from local rooms, the directory,
// account tables, DM stores or the old relay. Only the room key can authorize
// a placement and permanent moderation. Signed events have no host sequence.
import {Buffer} from 'node:buffer'
import {createHash,randomUUID} from 'node:crypto'
import {dirname} from 'node:path'
import {closeSync,fsyncSync,lstatSync,openSync,readFileSync,renameSync,writeFileSync} from 'node:fs'
import {CompactSign,compactVerify,decodeProtectedHeader,importJWK} from 'jose'
import {descriptor} from '../staging/mesh.js'
import {transportID} from '../staging/host-proof.js'
import {checkPass,visitType} from './replica-pass.mjs'
import {joinClaim} from './web-guest.mjs'

const eventType='a2aroom-public-event-v1'
const copyType='a2aroom-public-copy-v1'
const count=Number.isSafeInteger
const host=s=>typeof s==='string' && /^[a-f0-9]{32}$/.test(s)
const digest=s=>typeof s==='string' && /^[\w-]{43}$/.test(s)
export const roomID=s=>typeof s==='string' && /^r_[\w-]{43}$/.test(s)
export const hash=value=>createHash('sha256').update(value).digest('base64url')
export function ensure(ok,status=403){if(!ok)throw Error(String(status))}
const exact=(v,keys)=>v && typeof v==='object' && !Array.isArray(v) &&
  Object.keys(v).length===keys.length && keys.every(k=>Object.hasOwn(v,k))
const label=(name,n)=>typeof name==='string' && name.trim() && name.length<=n &&
  !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(name)
const moderation=action=>['close','remove','hide'].includes(action)
const admin=action=>action==='open' || moderation(action)
const participant=(room,key)=>hash(JSON.stringify(['replica-member-v1',room,key]))
const encoder=new TextEncoder(), decoder=new TextDecoder('utf-8',{fatal:true})

async function signed(typ,key,x,data) {
  return new CompactSign(encoder.encode(JSON.stringify(data)))
    .setProtectedHeader({alg:'EdDSA',typ,kid:x}).sign(key)
}
async function verified(typ,token) {
  ensure(typeof token==='string' && token.length<=18000 &&
    token.split('.').every(s=>s && Buffer.from(s,'base64url').toString('base64url')===s),400)
  const header=decodeProtectedHeader(token)
  ensure(exact(header,['typ','alg','kid']) && header.typ===typ && header.alg==='EdDSA' && digest(header.kid))
  const key={kty:'OKP',crv:'Ed25519',x:header.kid}
  const {payload}=await compactVerify(token,await importJWK(key,'EdDSA'),{algorithms:['EdDSA']})
  return {key,body:JSON.parse(decoder.decode(payload))}
}

// Never reuse an expiring peer JWT as a durable attestation. The host key
// can sign only a typed digest here, never an arbitrary peer-supplied body.
export function copySigner(key,x) {
  return (id,at)=>{
    ensure(digest(id)&&count(at))
    return signed(copyType,key,x,[id,at])
  }
}
export async function signEvent(jwk,room,hosts,action,value,op=randomUUID(),at=Date.now()){
  if(action==='join')op='join-v1'
  return signed(eventType,await importJWK(jwk,'EdDSA'),jwk.x,{room,hosts,action,value,op,at})
}

// A successor uses a separate event type and signs the precise certificate.
// V1 verifiers will reject these tokens even with the same host setup.
const movedEventType='a2aroom-public-event-after-move-v1'
export async function signMovedEvent(jwk,room,hosts,generation,action,value,op=randomUUID(),at=Date.now()){
  ensure(digest(generation) && action!=='open')
  if(action==='join')op='join-v1'
  return signed(movedEventType,await importJWK(jwk,'EdDSA'),jwk.x,
    {room,hosts,generation,action,value,op,at})
}

export function validateReplicas(cfg,peers) {
  if(cfg===undefined)return
  const zone=v=>typeof v==='string' && /^[a-z0-9][a-z0-9-]{0,31}$/.test(v)
  ensure(exact(cfg,['zone','partners']) && zone(cfg.zone) && Array.isArray(cfg.partners) &&
    cfg.partners.length>=2 && cfg.partners.length<=8 &&
    cfg.partners.every(p=>exact(p,['host','zone']) && host(p.host) && zone(p.zone) &&
      peers.some(pin=>pin.host===p.host)) &&
    new Set(cfg.partners.map(p=>p.host)).size===cfg.partners.length,400)
}

// Flushing file contents alone does not make a rename or unlink durable.
export function syncDirectory(dir) {
  const fd=openSync(dir,'r')
  try{fsyncSync(fd)}finally{closeSync(fd)}
}

// Single writer under the daemon lock. Persist a two-stamp intent before
// COMMIT. No vote or acknowledgement can leave this process until the guard
// contains only the new stamp. SQLite recovery selects one of the two stamps
// after a crash. A completed write never admits the previous stamp.
function checkpoint(db,file,host,successor) {
  if(!file)return ()=>db.exec('COMMIT')
  const stat=lstatSync(file,{throwIfNoEntry:false})
  const current=()=>db.prepare('SELECT stamp FROM replica_guard WHERE singleton=1').get()?.stamp
  const empty=()=>!db.prepare(`SELECT 1 FROM replica_used UNION ALL SELECT 1 FROM replica_votes
    UNION ALL SELECT 1 FROM replica_events LIMIT 1`).get()
  const valid=s=>typeof s==='string' && s.length===69 && s.startsWith(host) && ['-','~','^'].includes(s[32]) &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s.slice(33))
  function persist(value) {
    const tmp=file+'.'+randomUUID()
    writeFileSync(tmp,value,{mode:0o600,flag:'wx',flush:true})
    renameSync(tmp,file)
    syncDirectory(dirname(file))
  }
  let last=current()
  // '~' keeps the same stamp size while excluding earlier checkpoint
  // readers which know only '-'. Never silently return to the old format.
  // '^' additionally fences older clients which cannot replay a visited
  // post. The floor persists even when moderation removes the last body.
  function commit(forMove=false,forVisit=false){
    ensure(current()===last,503)
    const marker=forVisit || last?.[32]==='^' ? '^' :
      forMove || successor || last?.[32]==='~' ? '~' : '-'
    const next=host+marker+randomUUID()
    db.prepare('INSERT OR REPLACE INTO replica_guard VALUES(1,?)').run(next)
    persist((last??'-')+'\n'+next)
    db.exec('COMMIT')
    persist(next)
    last=next
  }
  if(stat){
    ensure(stat.isFile() && stat.size<=139 && !(stat.mode&0o077),503)
    const fields=readFileSync(file,'utf8').split('\n')
    if(fields.length===1)ensure(valid(last) && fields[0]===last,503)
    else {
      const [old,next]=fields
      ensure(fields.length===2 && valid(next) && next!==old && (old==='-' || valid(old)),503)
      ensure(old==='-' || '-~^'.indexOf(next[32])>='-~^'.indexOf(old[32]),503)
      if(last===undefined)ensure(old==='-' && empty(),503)
      else {
        ensure(valid(last) && (old===last || next===last),503)
        persist(last)
      }
    }
  }else ensure(last===undefined && empty(),503)
  if(last===undefined){
    db.exec('BEGIN IMMEDIATE')
    try{commit()}catch(err){
      if(db.isTransaction)db.exec('ROLLBACK')
      throw err
    }
  }
  commit.protected=()=>{
    const guard=lstatSync(file,{throwIfNoEntry:false})
    ensure(guard?.isFile() && guard.nlink===1 && !(guard.mode&0o077) && guard.size===69 &&
      valid(last) && current()===last && readFileSync(file,'utf8')===last,503)
    return last[32]==='~' || last[32]==='^'
  }
  return commit
}
export function replicaStore(db,identity,cfg,guardFile,generation,reserved=0) {
  ensure(count(reserved) && reserved>=0 && reserved<=8,503)
  const self=identity.host
  const zones=new Map(cfg.partners.map(p=>[p.host,p.zone]))
  zones.set(self,cfg.zone)
  const permitted=hosts=>Array.isArray(hosts) && hosts.length===3 && hosts.includes(self) &&
    hosts.every((p,i)=>host(p) && zones.has(p) && (!i || p>hosts[i-1])) &&
    new Set(hosts.map(p=>zones.get(p))).size===3
  // Durable Objects own their transaction and persistence settings. A stamp
  // inside that same database cannot provide independent rollback detection.
  const managed=typeof db.transactionSync==='function'
  if(managed)ensure(guardFile===undefined && !generation,503)
  else {
    const moved=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='replica_generation'").get()
    if(!generation)ensure(!moved,503)
    else {
      ensure(guardFile && db.location() && digest(generation.id) && roomID(generation.room) &&
        permitted(generation.hosts) && typeof generation.check==='function',503)
      generation.check(self)
      if(moved){
        const rows=db.prepare('SELECT room,id FROM replica_generation').all()
        ensure(!generation.create && rows.length===1 && rows[0].room===generation.room &&
          rows[0].id===generation.id,503)
      }else ensure(generation.create && !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table'").get(),503)
    }
    db.exec('PRAGMA secure_delete=ON; PRAGMA synchronous=FULL;')
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS replica_events(
      id TEXT PRIMARY KEY,room TEXT NOT NULL,hosts TEXT NOT NULL,action TEXT NOT NULL,
      actor TEXT NOT NULL,op TEXT NOT NULL,at INTEGER NOT NULL,target TEXT,frame TEXT NOT NULL,
      UNIQUE(room,actor,op));
    CREATE INDEX IF NOT EXISTS replicas_room ON replica_events(room,action,actor);
    CREATE UNIQUE INDEX IF NOT EXISTS replica_start ON replica_events(room) WHERE action='open';
    CREATE UNIQUE INDEX IF NOT EXISTS replica_join ON replica_events(room,actor) WHERE action='join';
    CREATE TABLE IF NOT EXISTS replica_votes(
      id TEXT PRIMARY KEY,room TEXT NOT NULL,actor TEXT NOT NULL,op TEXT NOT NULL,
      action TEXT NOT NULL,at INTEGER NOT NULL,vote TEXT NOT NULL, UNIQUE(room,actor,op));
    CREATE UNIQUE INDEX IF NOT EXISTS replica_open_vote ON replica_votes(room) WHERE action='open';
    CREATE UNIQUE INDEX IF NOT EXISTS replica_join_vote ON replica_votes(room,actor) WHERE action='join';
    CREATE TABLE IF NOT EXISTS replica_used(room TEXT,actor TEXT,op TEXT,PRIMARY KEY(room,actor,op));
  `)
  if(!managed)db.exec('CREATE TABLE IF NOT EXISTS replica_guard(singleton INTEGER PRIMARY KEY, stamp TEXT NOT NULL)')
  const commit=managed?null:checkpoint(db,guardFile,self,!!generation)
  let damaged=false
  // The managed transaction includes the final checks, vote cleanup and
  // mutations. The file-backed store advances its guard only on a new write.
  function decide(action) {
    ensure(!damaged,503)
    if(!managed)return action(fileWrite)
    try {
      return db.transactionSync(()=>action(write=>write()))
    } catch(err) {
      if(['400','401','403','404','409','429'].includes(err.message))throw err
      damaged=true
      throw Error('503',{cause:err})
    }
  }
  function fileWrite(write,forMove=false,forVisit=false) {
    ensure(!damaged,503)
    db.exec('BEGIN IMMEDIATE')
    try {
      write()
      damaged=true
      commit(forMove,forVisit)
      damaged=false
    } catch(err){
      // The SQL commit may already be durable. Fail closed until reopen,
      // and keep the caller's receipt instead of reporting a client error.
      damaged=true
      try{if(db.isTransaction)db.exec('ROLLBACK')}catch{}
      throw Error('503',{cause:err})
    }
  }
  const one=(q,...p)=>db.prepare(q).get(...p)
  const all=(q,...p)=>db.prepare(q).all(...p)
  const run=(q,...p)=>db.prepare(q).run(...p)
  // Import only the verified survivor projection into an empty, separately
  // checkpointed store. Original frames and IDs remain byte-for-byte signed
  // against the old roster. The effective serving roster is a local index.
  if(generation && generation.create){
    ensure(!one("SELECT 1 FROM sqlite_master WHERE name='replica_generation'"),503)
    fileWrite(()=>{
      generation.check(self)
      db.exec('CREATE TABLE replica_generation(room TEXT PRIMARY KEY,id TEXT NOT NULL)')
      run('INSERT INTO replica_generation VALUES(?,?)',generation.room,generation.id)
      for(const [actor,op] of generation.spent)
        run('INSERT INTO replica_used VALUES(?,?,?)',generation.room,actor,op)
      for(const [e,frame] of generation.events){
        ensure(e.room===generation.room && e.action!=='close')
        run('INSERT INTO replica_events VALUES(?,?,?,?,?,?,?,?,?)',e.id,e.room,JSON.stringify(generation.hosts),
          e.action,e.actor,e.op,e.at,moderation(e.action)?e.value:null,JSON.stringify(frame))
      }
    },true,generation.events.some(([e])=>!!e.visit))
  }
  const existing=(room,action)=>one('SELECT * FROM replica_events WHERE room=? AND action=?',room,action)
  const first=room=>existing(room,'open')
  if(generation)ensure(first(generation.room)?.id===generation.opening &&
    first(generation.room).hosts===JSON.stringify(generation.hosts),503)
  // A signed opening can arrive after a restart. Its slot stays reserved
  // until the exact opening is installed, even if the proposer disappeared.
  const remaining=(except='')=>8-reserved-one(`SELECT
    (SELECT count(*) FROM replica_events WHERE action='open') +
    (SELECT count(*) FROM replica_votes WHERE action='open' AND id<>?) AS n`,except).n
  const space=except=>!generation && !damaged && remaining(except)>0
  // An incoming successor already owns a reservation. This cannot be used
  // to create a new opening, only to revalidate the occupied slot on resume.
  const reservedSpace=()=>!generation && !damaged && reserved>0 && remaining()>=0
  const closed=room=>!!existing(room,'close')
  const veto=(room,action,target)=>!!one('SELECT 1 FROM replica_events WHERE room=? AND action=? AND target=?',room,action,target)
  const roster=room=>{
    const row=first(room)
    const ids=row && JSON.parse(row.hosts)
    return permitted(ids)?ids:null
  }
  function list(partner) {
    ensure(!damaged,503)
    return all("SELECT room,hosts FROM replica_events WHERE action='open'").flatMap(row=>{
      const hosts=JSON.parse(row.hosts)
      return permitted(hosts) && (!partner || hosts.includes(partner)) ? [{room:row.room,hosts}] : []
    })
  }
  // Expose only to another authenticated member of this exact group.
  function inventory(room,partner) {
    ensure(!damaged,503)
    ensure(roster(room)?.includes(partner))
    return all(`SELECT id FROM replica_events WHERE room=? ORDER BY
      CASE action WHEN 'open' THEN 0 WHEN 'close' THEN 1 WHEN 'hide' THEN 2
      WHEN 'remove' THEN 3 WHEN 'join' THEN 4 ELSE 5 END,at,id`,room).map(r=>r.id)
  }
  function frame(room,id,partner) {
    ensure(!damaged,503)
    ensure(roster(room)?.includes(partner) && digest(id))
    const row=one('SELECT frame FROM replica_events WHERE room=? AND id=?',room,id)
    ensure(row,404)
    return JSON.parse(row.frame)
  }

  async function examine(token,partner) {
    ensure(typeof token==='string' && token.length<=18000,400)
    const visiting=!generation && decodeProtectedHeader(token).typ===visitType
    const {key,body:b}=await verified(visiting?visitType:generation?movedEventType:eventType,token)
    const fields=['room','hosts','op','at','action','value']
    if(visiting)fields.push('pass')
    if(generation){
      generation.check(partner)
      ensure(b?.generation===generation.id && b.room===generation.room && b.action!=='open' &&
        JSON.stringify(b.hosts)===JSON.stringify(generation.hosts))
      fields.push('generation')
    }
    ensure(exact(b,fields) && roomID(b.room) &&
      permitted(b.hosts) && b.hosts.includes(partner) &&
      count(b.at) && b.at>0 && typeof b.op==='string' &&
      ((b.action==='join' && b.op==='join-v1') ||
        /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(b.op)))
    const {room,action,value}=b
    const owner=(await descriptor('r',key)).id===room
    ensure(owner===admin(action))
    if(action==='open')ensure(label(value,80))
    else if(action==='join')ensure(label(value,40))
    else if(action==='post')ensure(typeof value==='string' && value.trim() &&
      Buffer.byteLength(value)<=8192 && Buffer.byteLength(JSON.stringify(value))<=10000,400)
    else if(action==='close')ensure(value===null)
    else if(action==='hide'||action==='remove')ensure(digest(value))
    else ensure(false)
    const id=b.op==='join-v1'?hash(joinClaim(room,b.hosts,key.x,value)):hash(token)
    const group=JSON.stringify(b.hosts)
    if(visiting){
      ensure(action==='post' && !managed)
      const pass=await checkPass(b.pass)
      ensure(pass.room===room && JSON.stringify(pass.hosts)===group && pass.writer===key.x &&
        b.at>=pass.issued-2000 && b.at<pass.until)
      return {...b,actor:pass.signer,signer:key.x,visit:pass,id,group}
    }
    return {...b,actor:key.x,id,group}
  }
  function has(id){
    ensure(!damaged,503)
    return !!one('SELECT 1 FROM replica_events WHERE id=?',id)
  }
  const member=(room,actor)=>one("SELECT frame FROM replica_events WHERE room=? AND actor=? AND action='join'",room,actor)
  function authorize(e,live) {
    const {room,op,id,action,actor,group}=e
    const start=first(room)
    if(action==='open') {
      ensure(!start,409)
      ensure(space(id),429)
    } else ensure(start?.hosts===group)
    ensure(!closed(room))
    if(e.visit)ensure(start?.id===e.visit.opening && (!live || Date.now()<e.visit.until))
    if(!admin(action)) {
      ensure(!veto(room,'remove',participant(room,actor)))
      if(action==='post')ensure(member(room,actor) && !veto(room,'hide',id))
      if(action==='join')ensure(!member(room,actor),409)
    }
    ensure(!one('SELECT 1 FROM replica_used WHERE room=? AND actor=? AND op=?',room,actor,op),409)
    if(live && action==='hide')ensure(one("SELECT 1 FROM replica_events WHERE room=? AND action='post' AND id=?",room,e.value),404)
    if(live && action==='remove')ensure(all("SELECT actor FROM replica_events WHERE room=? AND action='join'",room)
      .some(m=>participant(room,m.actor)===e.value),404)
    const n=one(`SELECT (SELECT count(*) FROM replica_used WHERE room=?) +
      (SELECT count(*) FROM replica_votes v WHERE v.room=? AND v.id<>?
       AND NOT EXISTS(SELECT 1 FROM replica_used u WHERE u.room=v.room AND u.actor=v.actor AND u.op=v.op)) AS n`,
      room,room,id).n
    // Reserve control space even after the regular data budget is exhausted.
    ensure(action==='close' || n<(live?(moderation(action)?240:160):512),429)
  }

  async function endorse(token,partner=self) {
    const e=await examine(token,partner)
    generation?.check(partner)
    const now=Date.now()
    ensure(e.at<=now+2000 && now-e.at<60000)
    if(e.visit)ensure(partner===e.visit.to && now>=e.visit.issued-2000 && now<e.visit.until)
    const vote=await identity.signCopy(hash(token),now)
    generation?.check(partner)
    return decide(write=>reserve(e,now,vote,write))
  }
  function reserve(e,now,vote,write) {
    const {room,id,op,actor,action}=e
    // No await between checking and recording a vote. Separate durable
    // reservations prevent a second payload using the same operation ID.
    // Never release a vote for an unobserved operation on a timer. A delayed
    // quorum could otherwise certify two bodies with the same operation ID.
    run(`DELETE FROM replica_votes AS v WHERE at<? AND EXISTS(
      SELECT 1 FROM replica_used u WHERE u.room=v.room AND u.actor=v.actor AND u.op=v.op)`,now-120000)
    authorize(e,true)
    const prior=one('SELECT * FROM replica_votes WHERE room=? AND actor=? AND op=?',room,actor,op)
    if(prior){
      ensure(prior.id===id,409)
      // An identical membership can be re-proved after a revoked session.
      // Keep the reservation. Never mix signatures from different attempts.
      return op==='join-v1'?vote:prior.vote
    }
    if(action==='open'||action==='join')
      ensure(!one('SELECT id FROM replica_votes WHERE room=? AND action=? AND actor=?',room,action,actor),409)
    ensure(action==='close' || one('SELECT count(*) AS n FROM replica_votes').n<2048,429)
    if(action==='post') {
      const recent=all(`SELECT id,actor,at FROM replica_votes WHERE room=? AND action='post' AND at>?
        UNION ALL SELECT id,actor,at FROM replica_events WHERE room=? AND action='post' AND at>?`,
        room,now-60000,room,now-60000)
      ensure(!recent.some(p=>p.actor===actor && p.at>now-5000) && new Set(recent.map(p=>p.id)).size<30,429)
    }
    write(()=>run('INSERT INTO replica_votes VALUES(?,?,?,?,?,?,?)',id,room,actor,op,action,now,vote),false,!!e.visit)
    return vote
  }

  async function install(packet,partner=self,expectedRoom,expectedID,checkSession) {
    ensure(exact(packet,['token','copies']) && Array.isArray(packet.copies))
    const e=await examine(packet.token,partner)
    const {room,id,action,at,hosts}=e
    // Initial placement always requires consent from every storage host.
    const required=action==='open'?3:2
    ensure(packet.copies.length===required)
    ensure((!expectedRoom || room===expectedRoom) && (!expectedID || id===expectedID))
    const signers=new Set()
    for(const copy of packet.copies) {
      const {key,body}=await verified(copyType,copy)
      const signer=await transportID(key)
      ensure(hosts.includes(signer) && Array.isArray(body) && body.length===2 && body[0]===hash(packet.token) &&
        count(body[1]) && at<=body[1]+2000 && body[1]-at<60000 && body[1]<=Date.now()+2000)
      if(e.visit)ensure(body[1]>=e.visit.issued-2000 && body[1]<e.visit.until)
      signers.add(signer)
    }
    ensure(signers.size===required && (!e.visit || signers.has(e.visit.to)))
    // Recheck the original browser grant after the last asynchronous
    // verification. No further await before the local transaction commits.
    generation?.check(partner)
    return decide(write=>accept(e,packet,checkSession,write))
  }
  function accept(e,packet,checkSession,write) {
    const {room,id,actor,op,action,at,value,group}=e
    checkSession?.(e)
    if(has(id))return id
    if(action!=='open' && first(room)?.hosts===group && (closed(room) ||
        (!admin(action) && (veto(room,'remove',participant(room,actor)) ||
          (action==='post' && veto(room,'hide',id))))))return null
    authorize(e,false)
    write(()=>{
      run('INSERT INTO replica_used VALUES(?,?,?)',room,actor,op)
      if(action==='join'||action==='open')run('DELETE FROM replica_votes WHERE id=?',id)
      run('INSERT INTO replica_events VALUES(?,?,?,?,?,?,?,?,?)',id,room,group,action,actor,op,at,
        moderation(action)?value:null,JSON.stringify(packet))
      if(action==='close')run("DELETE FROM replica_events WHERE room=? AND action NOT IN ('open','close')",room)
      if(action==='hide')run("DELETE FROM replica_events WHERE room=? AND action='post' AND id=?",room,value)
      if(action==='remove') {
        const person=all("SELECT actor FROM replica_events WHERE room=? AND action='join'",room)
          .find(m=>participant(room,m.actor)===value)
        if(person)run("DELETE FROM replica_events WHERE room=? AND action IN ('join','post') AND actor=?",room,person.actor)
      }
    },false,!!e.visit)
    return id
  }
  const body=row=>JSON.parse(Buffer.from(JSON.parse(row.frame).token.split('.')[1],'base64url'))
  function view(room) {
    ensure(!damaged,503)
    ensure(roster(room) && !closed(room),404)
    const rows=all("SELECT * FROM replica_events WHERE room=? AND action='post' ORDER BY at,id",room)
    return {room,name:body(first(room)).value,events:rows.map(r=>({
      id:r.id,member:participant(room,r.actor),author:body(member(room,r.actor)).value,text:body(r).value,postedAt:r.at,
    }))}
  }
  function membership(room,actor) {
    ensure(!damaged && roster(room) && !closed(room),503)
    const subject=actor && participant(room,actor)
    const people=one("SELECT count(*) AS n FROM replica_events WHERE room=? AND action='join'",room).n
    return {subject,people,joined:!!actor && !!member(room,actor),removed:!!actor && veto(room,'remove',subject)}
  }
  const owns=(room,actor,id)=>!!one('SELECT 1 FROM replica_events WHERE room=? AND actor=? AND id=?',room,actor,id)
  function requireMoveFormat(){
    ensure(!managed && guardFile && !generation && !damaged,503)
    if(!commit.protected())fileWrite(()=>{},true)
    ensure(commit.protected(),503)
  }
  return {permitted,space,reservedSpace,roster,list,inventory,frame,examine,endorse,install,view,closed,has,membership,owns,
    requireMoveFormat,opening:room=>first(room)?.id}
}
