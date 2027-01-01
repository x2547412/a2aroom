// Local-only identity binding. The distributed event has no browser cookie,
// credential, device ID, account ID, email address or server-issued session.
import {createPublicKey,verify} from 'node:crypto'
import {ensure,roomID} from './replica-store.mjs'
import {replicaBinding} from './web-guest.mjs'

export function replicaWeb({db,auth,host,origin,replicas}) {
  db.exec(`CREATE TABLE IF NOT EXISTS web_replica_members(
    account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    device TEXT NOT NULL,room TEXT NOT NULL,actor TEXT UNIQUE NOT NULL,
    PRIMARY KEY(account,room))`)
  const member=(account,room)=>db.prepare('SELECT actor,device FROM web_replica_members WHERE account=? AND room=?').get(account,room)
  let listing
  async function list(account,device) {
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
      const binding=member(account,room)
      const foreign=binding && binding.device!==device
      const status=replicas.membership(room,binding?.actor)
      return {id:'replica-'+room,host,name,hosts,opening,generation,source:'replica',guests:false,
        reviewable:replicas.canReview===true && !generation && !!binding && !foreign && (status.joined || status.removed),
        joined:status.joined && !foreign,locked:status.removed || !!foreign}
    })
  }
  async function handle({account,device,key,body,user,session}) {
    const {room,action,token,binding,id}=body
    ensure(roomID(room),400)
    const shape=fields=>ensure(Object.keys(body).sort().join()===fields,400)
    const current=()=>ensure(user().id===account)
    current()
    const record=member(account,room)
    // A device may review its own storage change, even when the only
    // retained records are anti-replay markers for a removed participant.
    // A review confers no posting rights and exposes no other signatures.
    if(action==='storage'){
      shape('action,room')
      ensure(record?.device===device)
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
    const bytes=Buffer.from(replicaBinding(origin,session,key,token))
    let checked=false
    return replicas.write(token,e=>{
      current()
      ensure(e.room===room && e.action===action && e.actor!==key)
      if(!checked){
        const publicKey=createPublicKey({format:'jwk',key:{kty:'OKP',crv:'Ed25519',x:e.actor}})
        ensure(verify(null,bytes,publicKey,Buffer.from(binding,'base64url')))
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
  return {list,handle}
}
