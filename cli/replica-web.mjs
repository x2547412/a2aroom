// Local-only identity binding. The distributed event has no browser cookie,
// credential, device ID, account ID, email address or server-issued session.
import {createPublicKey,verify} from 'node:crypto'
import {visits} from './replica-visit.mjs'
import {ensure,roomID,hash} from './replica-store.mjs'
import {replicaBinding} from './web-guest.mjs'

export function replicaWeb({db,auth,host,origin,replicas,creation,sites}) {
  db.exec(`CREATE TABLE IF NOT EXISTS web_replica_members(
    account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    device TEXT NOT NULL,room TEXT NOT NULL,actor TEXT UNIQUE NOT NULL,
    PRIMARY KEY(account,room))`)
  const member=(account,room)=>db.prepare('SELECT actor,device FROM web_replica_members WHERE account=? AND room=?').get(account,room)
  const alternate=visits({db,auth,replicas,host,origin,sites,member})
  const canCreate=user=>creation==='members' || (creation==='admins' && user?.admin===true)
  // A local binding alone cannot confer ownership. The room key signs every action.
  const owners=()=>db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='web_replica_owners'").get()
  if(creation)db.exec(`CREATE TABLE IF NOT EXISTS web_replica_owners(
    account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    device TEXT NOT NULL, room TEXT PRIMARY KEY, opening TEXT UNIQUE NOT NULL)`)
  const owner=(account,device,room)=>owners() && db.prepare(
    'SELECT opening FROM web_replica_owners WHERE account=? AND device=? AND room=?').get(account,device,room)
  let listing
  async function list(account,device,sid) {
    alternate?.prune()
    ensure(auth.allowGuest('read',device),429)
    // Never share a prior snapshot or another user's membership. Batch only
    // requests that arrive before the next inventory has started.
    if(!listing){
      listing=new Promise(resolve=>setTimeout(()=>{
        listing=null
        resolve(replicas.list())
      },40))
    }
    const rows=await listing
    return rows.map(({room,name,hosts,opening,generation})=>{
      const original=member(account,room)
      const visit=!generation && !original && alternate?.current(account,device,sid,room)
      const binding=original || (visit?.opening===opening && visit)
      const foreign=binding && binding.device!==device
      const status=replicas.membership(room,binding?.actor)
      return {id:'replica-'+room,host,name,hosts,opening,generation,source:'replica',guests:false,
        ...(!generation && owner(account,device,room)?.opening===opening && {replicaOwner:true}),
        ...(alternate && !generation && !foreign && !status.removed && (visit || replicas.supportsVisit(room)) && {
          sites:alternate.options(hosts),...(visit && status.joined && {visiting:true,until:visit.expires,permit:visit.permit})}),
        reviewable:replicas.canReview===true && !generation && !!original && !foreign && (status.joined || status.removed),
        joined:status.joined && !foreign,locked:status.removed || !!foreign}
    })
  }
  async function handle({account,device,key,body,user,session,sid}) {
    const {room,action,token,binding,id}=body
    const shape=fields=>ensure(Object.keys(body).sort().join()===fields,400)
    const current=()=>ensure(user().id===account)
    current()
    if(action==='previewPlacement'){
      shape('action')
      ensure(canCreate(user()))
      ensure(auth.allowGuest('read',device),429)
      const hosts=await replicas.placement()
      current()
      ensure(canCreate(user()))
      return {hosts}
    }
    ensure(roomID(room),400)
    if(action==='open' || action==='close'){
      const open=action==='open'
      ensure(open ? canCreate(user()) : owner(account,device,room))
      shape('action,binding,room,token')
      ensure(typeof token==='string' && typeof binding==='string' && /^[\w-]{86}$/.test(binding))
      ensure(auth.allowGuest(open?'create':'post',device),429)
      const bytes=Buffer.from(replicaBinding(origin,session,key,token))
      let checked=false
      return replicas.owner(token,e=>{
        current()
        ensure(e.room===room && e.action===action && e.actor!==key &&
          e.at<=Date.now()+2000 && Date.now()-e.at<60000)
        if(open)ensure(canCreate(user()))
        if(!checked){
          const publicKey=createPublicKey({format:'jwk',key:{kty:'OKP',crv:'Ed25519',x:e.actor}})
          ensure(verify(null,bytes,publicKey,Buffer.from(binding,'base64url')))
          checked=true
        }
        // Bind only once the local opening has its first durable vote.
        // Recheck at final commit, including after a possible logout.
        if(open && e.reserved)db.prepare('INSERT OR IGNORE INTO web_replica_owners VALUES(?,?,?,?)')
          .run(account,device,room,e.id)
        const saved=owner(account,device,room)
        if(!open)ensure(saved)
        else if(saved || e.reserved)ensure(saved?.opening===e.id,409)
      })
    }
    const original=member(account,room)
    const visit=!original && alternate?.current(account,device,sid,room)
    const record=original || visit
    const checkBinding=signer=>{
      ensure(typeof token==='string' && typeof binding==='string' && /^[\w-]{86}$/.test(binding))
      const bytes=Buffer.from(replicaBinding(origin,session,key,token))
      const pub=createPublicKey({format:'jwk',key:{kty:'OKP',crv:'Ed25519',x:signer}})
      ensure(verify(null,bytes,pub,Buffer.from(binding,'base64url')))
    }
    if(['askVisit','grantVisit','acceptVisit','endVisit'].includes(action)){
      ensure(alternate && sid)
      return alternate.handle({room,body,account,device,key,session,sid,checkSession:current,checkBinding})
    }
    // A device may review its own storage change, even when the only
    // retained records are anti-replay markers for a removed participant.
    // A review confers no posting rights and exposes no other signatures.
    if(action==='storage'){
      shape('action,room')
      ensure(original?.device===device)
      ensure(auth.allowGuest('read',device),429)
      const {joined,removed,hosts,opening,generation}=await replicas.read(room,record.actor)
      current()
      const entry=member(account,room)
      ensure(entry?.device===device && entry.actor===record.actor && (joined || removed))
      const move=generation?replicas.move(room,record.actor):null
      ensure(!generation || move?.generation===generation,503)
      return {actor:record.actor,hosts,opening,generation,move,joined,removed,
        reviewable:replicas.canReview===true && !generation}
    }
    if(action==='read'||action==='receipt'){
      ensure(auth.allowGuest('read',device),429)
      const actor=record?.device===device?record.actor:null
      shape(action==='read'?'action,room':'action,id,room')
      if(action==='receipt')ensure(actor && typeof id==='string' && /^[\w-]{43}$/.test(id))
      const result=action==='read'?await replicas.read(room,actor):await replicas.receipt(room,actor,id)
      current()
      if(visit){
        const active=alternate.current(account,device,sid,room)
        ensure(active?.permit===visit.permit && !result.generation &&
          (action==='receipt' || visit.opening===result.opening))
      }
      if(action==='read' && result.generation && !result.joined && !result.removed){
        const entry=member(account,room)
        // A denied attempt may have reserved a local key without producing
        // a membership. Only the same device may retry it as a fresh join.
        result.canStart=!entry || (entry.device===device && entry.actor===actor)
      }
      return result
    }
    ensure(action==='post'||action==='join')
    shape('action,binding,room,token')
    ensure(auth.allowGuest(action,device),429)
    ensure(typeof token==='string' && typeof binding==='string' && /^[\w-]{86}$/.test(binding))
    let checked=false
    return replicas.write(token,e=>{
      current()
      ensure(e.room===room && e.action===action && e.actor!==key)
      const active=alternate?.current(account,device,sid,room)
      if(e.visit){
        ensure(visit && active?.permit===hash(e.pass) && active.actor===e.actor && active.writer===e.signer &&
          active.opening===e.visit.opening && e.visit.to===host && e.signer!==key && !member(account,room))
        if(!checked)checkBinding(e.signer)
        checked=true
        return
      }
      ensure(!visit && !active)
      if(!checked){
        checkBinding(e.actor)
        if(action==='join'){
          ensure(e.at<=Date.now()+2000 && Date.now()-e.at<60000)
          db.prepare('INSERT OR IGNORE INTO web_replica_members VALUES(?,?,?,?)').run(account,device,room,e.actor)
        }
        checked=true
      }
      const entry=member(account,room)
      ensure(entry && entry.device===device && entry.actor===e.actor)
    })
  }
  return {list,handle,canCreate}
}
