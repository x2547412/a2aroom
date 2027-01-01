// Account erasure is scoped by authenticated Durable Object identities. The
// browser never supplies a principal, owner, list of rooms or deletion target.
import { realmName } from './realm'
import { clearOwnerViewers } from './viewers'
import { wakeReaders } from './inbox'

const uuid = () => crypto.randomUUID()
const requireValue = (ok, status = 403) => { if (!ok) throw new Response(null, {status}) }
const valid = principal => /^google:[\w-]{43}(:[0-9a-f-]{36})?$/.test(principal)
const subjectOf = principal => principal.slice(0, 50)
const remove = (s, ...keys) => { for (const k of keys) s.sql.exec('DELETE FROM records WHERE k=?',k) }
const prefix = (s, key) => s.sql.exec('DELETE FROM records WHERE k GLOB ?',key+'*')
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b)
const peer = (s,name) => s.env.HOST.getByName(name)
const byID = (a,b) => a.id.localeCompare(b.id)
const item = ({id,name,kind}) => ({id,name,kind})
const owns = (s,name) => s.ctx.id.name===name || s.ctx.id.equals(s.env.HOST.idFromName(name))

// Existing Google subjects retain their current object. After withdrawal use
// a fresh, unrelated account namespace. Never route a stale OIDC callback to it.
export function currentPrincipal(s,subject,started) {
  requireValue(owns(s,'central:google') && valid(subject) && subject===subjectOf(subject))
  const next=s.get('replacement:'+subject)
  return next ? (started > next.since ? next.principal : null) : subject
}
function closeSessions(s,principal) {
  const subject=subjectOf(principal)
  if (currentPrincipal(s,subject,Infinity)===principal)
    s.put('replacement:'+subject,{principal:subject+':'+uuid(),since:Date.now()})
  s.put('retired-account:'+principal,true)
  s.sql.exec("DELETE FROM records WHERE k GLOB 'account:*' AND json_extract(v,'$.principal')=?",principal)
  s.sql.exec("DELETE FROM records WHERE k GLOB 'route:*' AND v=?",JSON.stringify(principal))
  s.sql.exec("DELETE FROM records WHERE k GLOB 'oidc:*' AND json_extract(v,'$.withdrawal.principal')=?",principal)
  remove(s,'source:'+principal,'managed-source:'+principal)
}

export function sharedList(s,owner) {
  requireValue(owns(s,'mesh:shared') && /^u_[\w-]{43}$/.test(owner))
  return s.all('mesh-room:').filter(r=>r.owner===owner).map(item).sort(byID)
}
function closeShared(s,{principal,owner,rooms,operation,resolveOnly}) {
  const done='retired-member:'+owner
  if (s.get(done)) return s.get(done)===operation
  // Only the original confirmation may start deletion. A status probe
  // atomically cancels an uncommitted operation, including a late first RPC.
  const aborted='withdrawal-aborted:'+operation
  if (resolveOnly) {
    s.put(aborted,true)
    return false
  }
  if (s.get(aborted)) return false
  const member=s.get('notice-member:'+owner)
  if ((member && member.principal!==principal) || !same(sharedList(s,owner),rooms)) return false
  for (const {id} of rooms) {
    const room=s.get('mesh-room:'+id)
    requireValue(room.owner===owner && room.kind==='public' && room.guestCreated)
    s.put('retired:'+id,true)
    s.sql.exec('DELETE FROM post_reads WHERE room=?',id)
    s.sql.exec('DELETE FROM events WHERE room=?',id)
    for (const type of ['visitor','reaction','counts','hidden']) prefix(s,type+':'+id+':')
    s.sql.exec("DELETE FROM records WHERE k GLOB 'report:*' AND json_extract(v,'$.room')=?",id)
    remove(s,'mesh-room:'+id,'mesh-key:'+id)
  }
  // Never close another owner's room. Retain the shared conversation without
  // the account's profile association or membership.
  for (const room of s.all('mesh-room:')) if (room.members.includes(owner)) {
    room.members=room.members.filter(id=>id!==owner)
    s.put('mesh-room:'+room.id,room)
  }
  s.sql.exec('DELETE FROM post_reads WHERE reader=?',owner)
  s.sql.exec("UPDATE events SET body=json_set(body,'$.author','deleted') WHERE json_extract(body,'$.author')=? AND json_extract(body,'$.payer') IS NULL",owner)
  s.sql.exec("DELETE FROM records WHERE k GLOB ?",'reaction:*:'+owner+':*')
  // Preserve an explicit host-wide refusal without retaining its principal.
  if(s.get('host-policy:'+principal)===false) s.put('host-policy:retired',false)
  const alias=s.get('username:'+owner)
  if(alias)remove(s,'username:'+owner,'renames:'+owner,'name-owner:'+alias)
  remove(s,'notice-member:'+owner,'host-policy:'+principal)
  s.put(done,operation)
  return true
}

function detachDMs(s,{principal,owner,devices}) {
  if(s.get('retired-member:'+owner)) return
  const bound=s.get('principal:'+owner)
  requireValue(!bound || bound===principal)
  clearOwnerViewers(s,owner)
  for(const id of s.all('inbox:'+owner+':')) {
    const room=s.get('mesh-room:'+id)
    if(!room) continue
    requireValue(room.kind==='dm' && [room.sender,room.recipient].includes(owner))
    // Keep the counterpart's encrypted log. Do not let a pending invitation
    // become usable or let a fresh registration take over the old conversation.
    room.closed=true
    room.withdrawn=true
    room.pending={}
    room.members=room.members.filter(d=>!devices.includes(d))
    if(room.intro?.waiting) delete room.intro
    if(room.links) for (const [leaf,side] of Object.entries(room.links))
      if(devices.includes(leaf) || devices.includes(side)) delete room.links[leaf]
    s.put('mesh-room:'+id,room)
    remove(s,'mesh-key:'+id,'guest-request:'+room.sender+':'+room.recipient)
  }
  for(const d of devices) s.sql.exec('DELETE FROM post_reads WHERE reader=?',d)
  for (const type of ['inbox','dm-wrap','dm-used-key','viewer-revoked-device','viewer-retired','pay-rule','pay-budget','pay-index','pay-message'])
    prefix(s,type+':'+owner+':')
  remove(s,'handle:'+principal,'principal:'+owner,'dm-stock:'+owner,'accept-guest-dm:'+owner,
    'browser-incoming:'+owner,'browser-invite:'+owner,'browser-post-rate:'+owner,
    'browser-incoming-rate:'+owner,'dm-blocked:'+owner,'dm-denied:'+owner,'dm-invite-rate:'+owner,'pay-wallet:'+owner,'connect-test:'+owner)
  s.put('retired-member:'+owner,true)
}

// Only callable over the private DO binding. Retrying these steps is safe.
export function retireIdentity(s,job) {
  const {principal,owner}=job
  requireValue(valid(principal) && /^u_[\w-]{43}$/.test(owner))
  return s.ctx.storage.transactionSync(()=>{
    if(owns(s,'mesh:shared')) return closeShared(s,job)
    if(owns(s,'central:google')) closeSessions(s,principal)
    else if(owns(s,'private:dm')) detachDMs(s,job)
    else if(owns(s,'support:official')) {
      if(s.sql.exec("SELECT 1 FROM sqlite_master WHERE name='support'").toArray().length)
        s.sql.exec("UPDATE support SET sender=NULL, request=NULL, name='', body='', done=1, hidden=1 WHERE sender=?",job.sender)
    } else if(owns(s,'media:v1')) {
      const key='user:'+principal
      if(s.sql.exec("SELECT 1 FROM sqlite_master WHERE name='media'").toArray().length) {
        s.sql.exec('DELETE FROM media_chunks WHERE id IN (SELECT id FROM media WHERE owner=? AND published=0)',key)
        s.sql.exec('DELETE FROM media WHERE owner=? AND published=0',key)
        s.sql.exec("UPDATE media SET owner='' WHERE owner=?",key)
      }
      s.put('retired-media:'+key,true)
    } else requireValue(false)
    return true
  })
}

function inventory(s,owner) {
  const {name,bio,agents=[]}=s.get('profile')
  const devices=s.all('device:').map(d=>d.id).sort()
  const managed=agents.map(({id,name,handle})=>({id,name,handle})).sort(byID)
  const local=s.all('mesh-room:').map(r=>{
    requireValue(r.ownerId ? r.ownerId===owner : devices.includes(r.owner) || agents.some(a=>a.id===r.owner),409)
    return item(r)
  }).sort(byID)
  return {profile:{name,bio},devices,agents:managed,local}
}

// This callback is called only after a new, signed Google OIDC challenge was
// verified for the same subject and account cookie. It cannot delete anything.
export function verifyWithdrawal(s,id) {
  const review=s.get('withdrawal-review')
  if (!review || review.id!==id || review.verified || review.until<=Date.now() ||
      s.get('withdrawal-pending') || s.get('withdrawn')) return false
  const session=s.get('session:'+review.sid)
  if(!session || session.resume || session.until<=Date.now() || session.id!==review.device) return false
  s.put('withdrawal-review',{...review,verified:true,until:Date.now()+180000})
  return true
}

export async function withdraw(s, {principal,account,device,sid,path,body,operator,hash}) {
  requireValue(valid(principal) && owns(s,principal) && device.verified && account)
  const owner=s.get('mesh-user')?.id
  requireValue(owner && !s.get('withdrawal-pending') && !s.get('withdrawn'))
  const central=peer(s,'central:google')
  const online=await central.accountSession(account)
  requireValue(online?.principal===principal && (!online.device || online.device===device.id))
  requireValue(await peer(s,'private:dm').participantHandle(principal)===owner)
  if(path==='withdrawal/start') {
    const id=uuid()
    s.put('withdrawal-review',{id,sid,device:device.id,owner,account,until:Date.now()+300000})
    return {id}
  }
  const review=s.get('withdrawal-review')
  requireValue(review?.verified && review.account===account && review.sid===sid && review.owner===owner &&
    review.device===device.id && review.until>Date.now())
  if(path==='withdrawal/review') {
    requireValue(!review.ticket)
    const rooms=await peer(s,'mesh:shared').withdrawalRooms(owner)
    const local=inventory(s,owner)
    const ticket=uuid()
    s.put('withdrawal-review',{...review,ticket,rooms,inventory:await hash(JSON.stringify(local))})
    return {owner,ticket,operator,profile:local.profile,devices:local.devices,
      agents:local.agents,rooms:[...local.local,...rooms]}
  }
  requireValue(path==='withdrawal/confirm' && review.ticket && review.ticket===body.ticket &&
    body.agree===true && body.confirm==='DELETE' && Object.keys(body).length===3)
  const local=inventory(s,owner)
  requireValue(review.inventory===await hash(JSON.stringify(local)),409)
  const generations=new Set([...s.all('archive:'),...s.all('setup:'),...s.all('vault-generation:')].map(x=>x?.generation).filter(Boolean))
  const job={owner,principal,rooms:review.rooms,devices:local.devices,
    sender:await hash('support:'+principal),operation:uuid(),generations:[...generations]}
  // Arm a retry before committing. No user data is removed until the shared
  // host atomically verifies ownership and the exact reviewed room inventory.
  await s.ctx.storage.setAlarm(Date.now()+60000)
  s.put('withdrawal-pending',job)
  remove(s,'withdrawal-review')
  try {
    return await continueWithdrawal(s,true)
  } catch (error) {
    if (s.get('withdrawn')) return {accepted:true}
    if (s.get('withdrawal-pending')?.committed) return {accepted:true,pending:true}
    if (s.get('withdrawal-pending')) return {accepted:false,pending:true}
    throw error
  }
}

export async function continueWithdrawal(s,initial=false) {
  const job=s.get('withdrawal-pending')
  requireValue(job && owns(s,job.principal))
  const {principal,owner,devices,rooms,operation,sender}=job
  await s.ctx.storage.setAlarm(Date.now()+60000)
  if(!job.committed) {
    const resolve=()=>peer(s,'mesh:shared').retireIdentity({owner,principal,operation,resolveOnly:true})
    // A lost response is not a rejection. Resume only if the same operation
    // committed on the shared host. Alarms never dispatch a new deletion.
    const committed=initial
      ? await peer(s,'mesh:shared').retireIdentity({owner,principal,rooms,operation}).catch(resolve)
      : await resolve()
    if(!committed) {
      remove(s,'withdrawal-pending')
      await s.ctx.storage.deleteAlarm()
      throw new Response(null,{status:409})
    }
  }
  // Stop all sessions and authorization routes first. Never reinstate a
  // principal when an unrelated cleanup target is temporarily unavailable.
  job.committed=true
  s.put('withdrawal-pending',job)
  for (const socket of s.ctx.getWebSockets()) if(socket.readyState===1) {
    // An idle tab should ask for a new session check, not keep showing its cached screen.
    try { socket.send('refresh'); socket.close(1008) }
    catch { /* A concurrent disconnect needs no retry. */ }
  }
  await peer(s,'central:google').retireIdentity({owner,principal})
  await peer(s,'private:dm').retireIdentity({owner,principal,devices})
  await peer(s,'support:official').retireIdentity({owner,principal,sender})
  await peer(s,'media:v1').retireIdentity({owner,principal})
  for (const generation of job.generations) {
    await Promise.all([1,2,3].map(i=>peer(s,realmName(principal,generation,i)).clearShare()))
    job.generations=job.generations.slice(1)
    s.put('withdrawal-pending',job)
  }
  // Only the isolated account object is cleared. No shared store, client
  // database, migration backup or other account is ever cleared wholesale.
  s.ctx.storage.transactionSync(()=>{
    requireValue(owns(s,principal) && s.get('mesh-user')?.id===owner)
    s.sql.exec('DELETE FROM post_reads')
    s.sql.exec('DELETE FROM events')
    s.sql.exec('DELETE FROM records')
    s.put('withdrawn',true)
  })
  wakeReaders(s)
  await s.ctx.storage.deleteAlarm()
  return {accepted:true}
}
