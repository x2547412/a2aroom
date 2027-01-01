// Opt-in, temporary access for a separately authenticated account on a pinned
// custodian. State here never grants ordinary local membership or ownership.
import {ensure,hash} from './replica-store.mjs'
import {checkPass} from './replica-pass.mjs'
import {publicDomain} from '../staging/hostname.js'
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
export function validateSites(sites,origin){
  const valid=s=>typeof s==='string' && s.startsWith('https://') && publicDomain(s.slice(8)) &&
    new URL(s).origin===s
  ensure(valid(origin) && Array.isArray(sites) && sites.length && sites.length<=8 &&
    sites.every(s=>s && Object.keys(s).sort().join()==='host,origin' && valid(s.origin) &&
      typeof s.host==='string' && /^[a-f0-9]{32}$/.test(s.host)) &&
    new Set(sites.map(s=>s.host)).size===sites.length &&
    new Set([origin,...sites.map(s=>s.origin)]).size===sites.length+1,400)
}
export function visits({db,auth,replicas,host,origin,sites,member}){
  if(!sites)return
  validateSites(sites,origin)
  ensure(sites.every(s=>s.host!==host && replicas.partner(s.host)),400)
  db.exec(`CREATE TABLE IF NOT EXISTS web_replica_visits(
    account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    session TEXT NOT NULL REFERENCES sessions(digest) ON DELETE CASCADE,
    device TEXT NOT NULL,room TEXT NOT NULL,opening TEXT NOT NULL,source TEXT NOT NULL,
    origin_pair TEXT NOT NULL, nonce TEXT UNIQUE NOT NULL, writer TEXT UNIQUE NOT NULL,
    expires INTEGER NOT NULL, actor TEXT, permit TEXT, PRIMARY KEY(account,room));
    CREATE TABLE IF NOT EXISTS web_replica_spent(
      nonce TEXT PRIMARY KEY,writer TEXT UNIQUE NOT NULL,expires INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS consume_replica_request BEFORE INSERT ON web_replica_visits
    BEGIN
      INSERT INTO web_replica_spent VALUES(NEW.nonce,NEW.writer,NEW.expires+2000);
    END;`)
  const prune=()=>{
    const now=Date.now()
    db.prepare('DELETE FROM web_replica_visits WHERE expires<=?').run(now)
    db.prepare('DELETE FROM web_replica_spent WHERE expires<=?').run(now)
  }
  const get=(account,room)=>db.prepare('SELECT * FROM web_replica_visits WHERE account=? AND room=? AND expires>?')
    .get(account,room,Date.now())
  const source=id=>sites.find(s=>s.host===id)?.origin
  const origins=id=>hash(JSON.stringify([source(id),origin]))
  function current(account,device,session,room){
    if(replicas.successor(room))return
    const row=get(account,room)
    if(!row || !row.actor || row.device!==device || row.session!==session ||
      !source(row.source) || origins(row.source)!==row.origin_pair)return
    return row
  }
  async function handle({room,body,account,device,key,session,sid,checkSession,checkBinding}){
    const {action,other,token,challenge}=body
    const shape=keys=>ensure(Object.keys(body).sort().join()===keys,400)
    prune()
    if(action==='endVisit'){
      shape('action,permit,room')
      ensure(body.permit && current(account,device,sid,room)?.permit===body.permit)
      db.prepare('DELETE FROM web_replica_visits WHERE account=? AND room=? AND session=?').run(account,room,sid)
      return {ok:true}
    }
    const requesting=action==='askVisit', granting=action==='grantVisit'
    ensure(requesting || granting || action==='acceptVisit')
    shape(granting?'action,binding,challenge,other,room,token':'action,binding,other,room,token')
    const site=source(other)
    ensure(site && session && sid && typeof token==='string')
    ensure(auth.allowGuest('join',device),429)
    const route=granting?{start:origin,end:site}:{start:site,end:origin}
    const pass=await checkPass(token,{...route,request:requesting,raw:requesting||granting,live:true})
    ensure(pass.room===room && pass.from===(granting?host:other) && pass.to===(granting?other:host))
    const signer=action==='acceptVisit'?pass.writer:pass.signer
    ensure(signer!==key)
    checkBinding(signer)
    const state=await replicas.read(room,requesting?null:pass.signer)
    checkSession()
    ensure(!state.generation && state.opening===pass.opening && same(state.hosts,pass.hosts))
    const original=member(account,room)
    if(granting){
      ensure(original?.device===device && original.actor===pass.signer && state.joined && !state.removed)
      const request=await checkPass(challenge,{...route,request:true,live:true})
      ensure(same(request.value,pass.value.slice(0,8)) && request.signer===pass.writer)
    }else ensure(!original)
    const now=Date.now()
    if(requesting || granting){
      ensure(Math.abs(now-(requesting?pass.asked:pass.issued))<60000)
      const code=await replicas.stamp(room,token)
      checkSession()
      ensure(Date.now()<pass.asked+300000)
      if(requesting){
        ensure(!member(account,room) && !get(account,room)?.actor,409)
        ensure(!db.prepare('SELECT 1 FROM web_replica_spent WHERE nonce=? OR writer=?').get(pass.nonce,signer),409)
        ensure(db.prepare('SELECT count(*) n FROM web_replica_spent').get().n<1024,429)
        ensure(db.prepare('SELECT count(*) n FROM web_replica_visits').get().n<512,429)
        db.prepare(`INSERT INTO web_replica_visits VALUES(?,?,?,?,?,?,?,?,?,?,NULL,NULL)
          ON CONFLICT(account,room) DO UPDATE SET session=excluded.session,device=excluded.device,
          opening=excluded.opening,source=excluded.source,origin_pair=excluded.origin_pair,
          nonce=excluded.nonce,writer=excluded.writer,expires=excluded.expires`)
          .run(account,sid,device,room,pass.opening,other,origins(other),pass.nonce,signer,pass.asked+300000)
      }
      return {code}
    }
    // Consume the outstanding request once under this device's current login.
    ensure(state.joined && !state.removed && Date.now()<pass.asked+300000)
    const changed=db.prepare(`UPDATE web_replica_visits SET actor=?,permit=?,expires=?
      WHERE account=? AND session=? AND room=? AND device=? AND opening=? AND nonce=? AND writer=?
      AND source=? AND origin_pair=? AND actor IS NULL AND expires>?`).run(pass.signer,hash(token),pass.until,
      account,sid,room,device,pass.opening,pass.nonce,pass.writer,other,origins(other),Date.now())
    ensure(changed.changes===1)
    return {until:pass.until}
  }
  return {current,handle,prune,options:hosts=>sites.filter(s=>hosts.includes(s.host))}
}
