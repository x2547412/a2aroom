// Local transport for ui/private.js. The browser uses the existing OpenMLS
// client, single-use KeyPackages and Welcome handshake from staging/direct.js.
// This module has no network client, public-directory adapter or decryption key.
import {localName,fullName} from '../staging/username.js'
import {webName} from './web-names.mjs'
import {externalJoin} from '../staging/device-link.js'
import {privateGroups} from './web-groups.mjs'
import {createHash,randomBytes,randomUUID} from 'node:crypto'

const minute=60000
const digest=x=>createHash('sha256').update(x).digest('base64url')
const poolSize=4 // leave room for the signed envelope under the 30 kB web limit
const uuid=x=>typeof x==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x)
const identifier=x=>typeof x==='string' && /^@dm_[\w-]{24}$/.test(x)
function check(ok,status=403) {
  if(!ok) throw Object.assign(Error(String(status)),{status})
}
function fields(obj,keys) {
  check(obj && typeof obj==='object' && !Array.isArray(obj),400)
  const wanted=keys ? keys.split(',') : []
  check(Object.keys(obj).length===wanted.length && wanted.every(k=>Object.hasOwn(obj,k)),400)
}
function wire(s,max,type) {
  check(typeof s==='string' && s.length>=128 && s.length<=max,400)
  const b=Buffer.from(s,'base64')
  check(b.toString('base64')===s && b.readUInt16BE(0)===1 && b.readUInt16BE(2)===type,400)
  return b
}
// Shape checks only. OpenMLS authenticates every encrypted frame on the
// receiving device. Only signed external joins can advance an established epoch.
function privateFrame(s,group,commit,epoch=1) {
  const b=wire(s,16000,2)
  check(b[4]===36 && b.subarray(5,41).equals(Buffer.from(group)) &&
    b.readBigUInt64BE(41)===(commit?0n:BigInt(epoch)) && b[49]===(commit?3:1),400)
}

// Called in the same transaction as the operator's account-wide revocation.
// Keep old pair bindings retired. A fresh login can enroll a new device, but
// cannot read or append to old conversations, or use their reserved packages.
export function retireWebDM(db,account) {
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='web_dm_devices'").get())return
  db.prepare("UPDATE web_dm_devices SET state='retired',browser=NULL WHERE account=?").run(account)
  db.prepare('DELETE FROM web_dm_keys WHERE leaf IN (SELECT leaf FROM web_dm_devices WHERE account=?)').run(account)
  db.prepare("UPDATE web_dm_rooms SET closed=1,package=NULL WHERE initiator=? OR recipient=?").run(account,account)
}

export function openWebDM(db,origin,allowCreate=false,browserGuestDM=false) {
  // Open on the existing web-auth connection only. There is no data in the
  // public room worker's records, catalog, notices or relay tables.
  db.exec(`
    CREATE TABLE IF NOT EXISTS web_dm_contacts(
      account TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
      origin TEXT NOT NULL, handle TEXT NOT NULL UNIQUE
    );
    CREATE TABLE IF NOT EXISTS web_dm_guest_optin(
      account TEXT PRIMARY KEY REFERENCES web_dm_contacts(account) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS web_dm_devices(
      leaf TEXT PRIMARY KEY, account TEXT NOT NULL REFERENCES web_dm_contacts(account) ON DELETE CASCADE,
      browser TEXT, state TEXT NOT NULL CHECK(state IN ('ready','reserved','retired')),
      version TEXT NOT NULL, UNIQUE(account,browser)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS web_dm_active ON web_dm_devices(account) WHERE state='ready';
    CREATE TABLE IF NOT EXISTS web_dm_blocks(
      account TEXT NOT NULL REFERENCES web_dm_contacts(account) ON DELETE CASCADE,
      other TEXT NOT NULL REFERENCES web_dm_contacts(account) ON DELETE CASCADE,
      PRIMARY KEY(account,other)
    );
    CREATE TABLE IF NOT EXISTS web_dm_unanswered(
      sender TEXT NOT NULL REFERENCES web_dm_contacts(account) ON DELETE CASCADE,
      recipient TEXT NOT NULL REFERENCES web_dm_contacts(account) ON DELETE CASCADE,
      PRIMARY KEY(sender,recipient)
    );
    CREATE TABLE IF NOT EXISTS web_dm_keys(
      id TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE, expires INTEGER NOT NULL,
      leaf TEXT NOT NULL REFERENCES web_dm_devices(leaf) ON DELETE CASCADE, package TEXT
    );
    CREATE INDEX IF NOT EXISTS web_dm_pool ON web_dm_keys(leaf,expires) WHERE package IS NOT NULL;
    CREATE TABLE IF NOT EXISTS web_dm_rooms(
      id TEXT PRIMARY KEY, pair TEXT NOT NULL, group_id TEXT NOT NULL UNIQUE,
      initiator TEXT NOT NULL REFERENCES web_dm_contacts(account) ON DELETE CASCADE,
      recipient TEXT NOT NULL REFERENCES web_dm_contacts(account) ON DELETE CASCADE,
      owner TEXT NOT NULL REFERENCES web_dm_devices(leaf) ON DELETE CASCADE,
      target TEXT NOT NULL REFERENCES web_dm_devices(leaf) ON DELETE CASCADE,
      package TEXT, seq INTEGER NOT NULL DEFAULT 0, waiting INTEGER NOT NULL DEFAULT 1,
      closed INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL
    );
    -- Retain the type of the original request even across a passkey upgrade.
    CREATE TABLE IF NOT EXISTS web_dm_guest_requests(
      room TEXT PRIMARY KEY REFERENCES web_dm_rooms(id) ON DELETE CASCADE
    );
    CREATE UNIQUE INDEX IF NOT EXISTS web_dm_pairs ON web_dm_rooms(pair) WHERE closed=0;
    -- Local operator queue. A report never includes message text, ciphertext,
    -- email addresses, authentication proofs, arbitrary text or attachments.
    CREATE TABLE IF NOT EXISTS web_dm_reports(
      room TEXT NOT NULL REFERENCES web_dm_rooms(id) ON DELETE CASCADE,
      reporter TEXT NOT NULL REFERENCES web_dm_contacts(account) ON DELETE CASCADE,
      created INTEGER NOT NULL, PRIMARY KEY(room,reporter)
    );
    CREATE INDEX IF NOT EXISTS web_dm_from ON web_dm_rooms(owner) WHERE closed=0;
    CREATE INDEX IF NOT EXISTS web_dm_to ON web_dm_rooms(target) WHERE closed=0;
    CREATE TABLE IF NOT EXISTS web_dm_events(
      room TEXT NOT NULL REFERENCES web_dm_rooms(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL, op TEXT NOT NULL, event TEXT NOT NULL,
      digest TEXT NOT NULL, PRIMARY KEY(room,seq), UNIQUE(room,op), UNIQUE(room,digest)
    );
    CREATE TABLE IF NOT EXISTS web_dm_restore(
      leaf TEXT NOT NULL REFERENCES web_dm_devices(leaf) ON DELETE CASCADE, browser TEXT NOT NULL,
      device TEXT NOT NULL UNIQUE,PRIMARY KEY(leaf,browser));
    CREATE TRIGGER IF NOT EXISTS retire_dm_restore AFTER UPDATE OF state ON web_dm_devices
      WHEN NEW.state='retired' BEGIN DELETE FROM web_dm_restore WHERE leaf=NEW.leaf; END;
    CREATE INDEX IF NOT EXISTS web_dm_controls ON web_dm_events(room) WHERE json_extract(event,'$.reaction')=1;`)
  const run=(q,...p)=>db.prepare(q).run(...p)
  const one=(q,...p)=>db.prepare(q).get(...p)
  const all=(q,...p)=>db.prepare(q).all(...p)
  const domain=new URL(origin).host
  // Reuse the existing namespace even for older contacts without an assigned
  // name. The authenticated home transaction lazily fills only missing names.
  const address=(id,name)=>fullName(name || webName(db,id),domain)
  const pair=(a,b)=>[a,b].sort().join(':')
  const acceptsGuests=account=>browserGuestDM && !!one('SELECT 1 FROM web_dm_guest_optin WHERE account=?',account)
  const paused=r=>r.waiting && one('SELECT 1 FROM web_dm_guest_requests WHERE room=?',r.id) && !acceptsGuests(r.recipient)
  const blocked=(a,b)=>one('SELECT 1 FROM web_dm_blocks WHERE (account=? AND other=?) OR (account=? AND other=?)',a,b,b,a)
  function limit(scope,max) {
    const now=Date.now()
    const key='dm:'+digest(scope)
    const prev=one('SELECT n,expires FROM limits WHERE id=?',key)
    if(!prev || prev.expires<=now)run('INSERT OR REPLACE INTO limits VALUES(?,?,?)',key,1,now+minute)
    else {
      check(prev.n<max,429)
      run('UPDATE limits SET n=n+1 WHERE id=?',key)
    }
  }
  function links(id) {
    return all("SELECT event FROM web_dm_events WHERE room=? AND json_extract(event,'$.action')='link' ORDER BY seq",id)
      .map(r=>JSON.parse(r.event))
  }
  function history(room,after){
    check(Number.isSafeInteger(after) && after>=0 && after<=room.seq,400)
    const events=all('SELECT event FROM web_dm_events WHERE room=? AND seq>? ORDER BY seq LIMIT 50',room.id,after)
    return {events:events.map(row=>JSON.parse(row.event)),last:room.seq,kind:'dm',
      members:room.seq?[room.owner,room.target]:[room.owner]}
  }
  // Use the same external-commit admission and sponsor rules as hosted DMs.
  // The archive capability gives no access to a different account or to a
  // pending, ended, blocked, or newly created conversation.
  function restore(profile,action,room,body,roster){
    const {leaf,linked}=profile
    check(linked && !room.waiting && room.seq && body.source===leaf && typeof body.code==='string' &&
      typeof body.generation==='string' && /^[a-f0-9-]{72}$/.test(body.code))
    check(one(`SELECT 1 FROM local_vault v JOIN local_resume r USING(generation)
      JOIN local_rooms m USING(generation)
      WHERE v.active=1 AND v.leaf=? AND v.generation=? AND r.digest=? AND m.room=? AND m.group_id=?`,
      leaf,body.generation,digest(body.code),room.id,room.group_id))
    limit('restore:'+leaf,60)
    const descriptor={kind:'dm',id:room.id,members:[room.owner,room.target],owner:room.owner,
      intro:{id:room.group_id},last:room.seq,links:Object.fromEntries(roster.map(e=>[e.device,e.author]))}
    if(action==='link-log')return {...history(room,body.after),self:leaf,group:room.group_id,
      linked:!!descriptor.links[linked],sponsor:room.owner===leaf?'owner':leaf}
    const bytes=wire(body.commit,22000,1)
    check(bytes[4]===36 && bytes.subarray(5,41).equals(Buffer.from(room.group_id)) &&
      typeof body.signature==='string' && /^[a-zA-Z0-9+/]{86}==$/.test(body.signature),400)
    check(uuid(body.ID),400)
    const prior=one('SELECT event FROM web_dm_events WHERE room=? AND op=?',room.id,body.ID)
    if(!prior)check(bytes.readBigUInt64BE(41)===BigInt(1+roster.length),409)
    const result=externalJoin(descriptor,linked,leaf,room.owner===leaf?'owner':leaf,body,
      prior && JSON.parse(prior.event),check)
    if(result.event){
      check(run('INSERT OR IGNORE INTO web_dm_events VALUES(?,?,?,?,?)',room.id,result.data,body.ID,
        JSON.stringify(result.event),digest(body.commit)).changes,409)
      run('UPDATE web_dm_rooms SET seq=?,updated=? WHERE id=?',result.data,Date.now(),room.id)
    }
    if(profile.pendingBrowser){
      check(result.event)
      run('INSERT INTO web_dm_restore VALUES(?,?,?)',leaf,profile.pendingBrowser,linked)
      run('DELETE FROM local_prepared WHERE device=?',linked)
    }
    return result.data
  }
  function deviceFor(account,browser,reserve,joining) {
    let contact=one('SELECT * FROM web_dm_contacts WHERE account=?',account)
    if(!contact && reserve){
      const handle='@dm_'+randomBytes(18).toString('base64url')
      run('INSERT INTO web_dm_contacts VALUES(?,?,?)',account,origin,handle)
      contact={origin,handle}
    }
    check(contact?.origin===origin)
    const active=one("SELECT * FROM web_dm_devices WHERE account=? AND state='ready'",account)
    if(active && active.browser!==browser) {
      const linked=one('SELECT device FROM web_dm_restore WHERE leaf=? AND browser=?',active.leaf,browser)
      // An uncommitted reservation cannot authorize home, read, post or block.
      if(!linked && joining){
        const ticket=one(`SELECT p.device FROM local_prepared p JOIN local_vault v USING(generation)
          WHERE v.leaf=? AND v.active=1 AND p.browser=? AND p.expires>?`,active.leaf,browser,Date.now())
        check(ticket)
        return {...active,linked:ticket.device,pendingBrowser:browser}
      }
      check(linked)
      return {...active,handle:contact.handle,linked:linked.device}
    }
    let current=active||one('SELECT * FROM web_dm_devices WHERE account=? AND browser=?',account,browser)
    if(!current && reserve) {
      current={leaf:'w_'+randomBytes(32).toString('base64url'),version:randomUUID(),state:'reserved'}
      run("INSERT INTO web_dm_devices VALUES(?,?,?,'reserved',?)",current.leaf,account,browser,current.version)
    }
    check(current && current.state!=='retired')
    return {...current,handle:contact.handle}
  }
  const group=privateGroups(db,{one,all,run,limit,check,fields,digest,wire,uuid,blocked})
  function process(account,browser,packet,guest) {
    fields(packet,'body,path')
    const {path,body}=packet
    check(typeof path==='string' && path.length<=60,400)
    if(guest)check(browserGuestDM &&
      /^(?:home|stock|settings|create|block|unblock|guest-dm-policy|(?:report|consent|read|package|approve|post)\/[0-9a-f-]{36})$/.test(path))
    if(path==='group/list' && !one("SELECT 1 FROM web_dm_devices WHERE account=? AND browser=? AND state='ready'",account,browser))return null
    const profile=deviceFor(account,browser,path==='home',path.startsWith('link-log/') || path.startsWith('link/'))
    const {leaf,version,linked}=profile
    if(linked)check(!guest && (path==='home' || path.startsWith('link-log/') || path.startsWith('link/') ||
      path.startsWith('report/') || path==='guest-dm-policy' || path==='settings' ||
      path.startsWith('read/') || path.startsWith('post/') || path==='block' || path==='unblock'))
    const enabled=profile.state==='ready'
    function settings(){
      const denied=all(`SELECT c.handle,c.account,n.name FROM web_dm_blocks b
        JOIN web_dm_contacts c ON c.account=b.other LEFT JOIN web_names n ON n.account=c.account
        WHERE b.account=? AND c.origin=?`,account,origin)
      return {me:leaf,enabled,dmHandle:profile.handle,address:address(account),blocked:denied.map(r=>r.handle),
        blockedAddresses:Object.fromEntries(denied.map(r=>[r.handle,address(r.account,r.name)])),
        ...(browserGuestDM && {guestDMs:acceptsGuests(account)})}
    }
    if(path==='settings'){
      fields(body,'')
      return settings()
    }
    // A sender that never uploaded a Welcome cannot permanently reserve a
    // conversation. Its one-time package is burned, never returned to stock.
    run(`UPDATE web_dm_rooms SET closed=1,package=NULL WHERE closed=0 AND seq=0
         AND (owner=? OR target=?) AND updated<=?`,leaf,leaf,Date.now()-10*minute)
    if(path==='home'||path==='stock'){
      run('UPDATE web_dm_keys SET package=NULL WHERE leaf=? AND package IS NOT NULL AND expires<=?',leaf,Date.now())
      const remaining=poolSize-one('SELECT count(*) AS n FROM web_dm_keys WHERE leaf=? AND package IS NOT NULL',leaf).n
      if(path==='home'){
        fields(body,'')
        const rows=all(`SELECT r.*,c.handle,c.account,n.name,a.kind AS partner_kind,
          (SELECT count(*) FROM web_dm_events e WHERE e.room=r.id AND json_extract(e.event,'$.reaction')=1) AS controls
          FROM web_dm_rooms r JOIN web_dm_contacts c
          ON c.account=CASE WHEN r.owner=? THEN r.recipient ELSE r.initiator END
          JOIN accounts a ON a.id=c.account LEFT JOIN web_names n ON n.account=c.account
          WHERE c.origin=? AND r.closed=0 AND (r.owner=? OR (r.target=? AND r.seq>0))
          ORDER BY r.updated DESC`,leaf,origin,leaf,leaf).filter(r=>!paused(r)).map(r=>({...r,linked:links(r.id)}))
          .filter(r=>!linked || r.linked.some(e=>e.device===linked && e.author===leaf)).map(r=>({
            ...(r.linked.length && {links:r.linked.map(({device,author,sequence})=>({device,author,sequence}))}),
            id:r.id,kind:'dm',guestDM:false,connected:true,owner:r.owner===leaf,self:leaf,
            partnerGuest:r.partner_kind==='browser-dm',partnerAddress:address(r.account,r.name),
            partner:r.handle,members:r.seq?[r.owner,r.target]:[r.owner],target:r.target,
            pending:!r.seq?[r.target]:[],intro:{id:r.group_id,waiting:!!r.waiting},
            last:Math.max(0,r.seq-1),messageCount:Math.max(0,r.seq-1-r.controls-r.linked.length),timelineVersion:r.seq,lastPostAt:r.seq>1?r.updated:null,
          }))
        return {...settings(),...(linked && {device:linked}),rows,invites:[],
          dmStock:!linked && remaining?{remaining,version}:null}
      }
      fields(body,'keys,version')
      if(body.version!==version)return false
      check(Array.isArray(body.keys)&&body.keys.length>0&&body.keys.length<=remaining,400)
      limit('stock:'+account,30)
      for(const key of body.keys) {
        fields(key,'id,package')
        check(uuid(key.id),400)
        // A raw KeyPackage begins with MLS 1.0, followed by the suite used by
        // the bundled client. The creator checks the signed device credential.
        const bytes=wire(key.package,6000,0x004d)
        check(bytes.includes(Buffer.from(leaf)),400)
        const fingerprint=digest(bytes)
        check(!one('SELECT 1 FROM web_dm_rooms WHERE id=? OR group_id=?',key.id,key.id),409)
        check(run('INSERT OR IGNORE INTO web_dm_keys VALUES(?,?,?,?,?)',key.id,fingerprint,Date.now()+7*86400000,leaf,key.package).changes,409)
      }
      run("DELETE FROM web_dm_devices WHERE account=? AND leaf<>? AND state='reserved'",account,leaf)
      run("UPDATE web_dm_devices SET version=?,state='ready' WHERE leaf=?",randomUUID(),leaf)
      return true
    }
    check(enabled)
    if(path==='guest-dm-policy'){
      fields(body,'enabled')
      check(browserGuestDM && typeof body.enabled==='boolean')
      if(body.enabled)run('INSERT OR IGNORE INTO web_dm_guest_optin VALUES(?)',account)
      else run('DELETE FROM web_dm_guest_optin WHERE account=?',account)
      return true
    }
    if(path.startsWith('group/'))return group(account,leaf,path.slice(6),body,allowCreate)
    if(['create','block','unblock'].includes(path)){
      fields(body,path==='create'?(body?.kind==='dm'?'intro,kind,partner':'intro,partner'):'partner')
      // Resolve a current local name inside the same write transaction that
      // reserves the recipient's KeyPackage. Never treat a domain as a route.
      // Older clients and block actions use the immutable contact reference.
      const legacy=identifier(body.partner)
      const name=!legacy && path==='create' && localName(body.partner,domain)
      check(name || legacy,400)
      const contact=legacy
        ? one('SELECT account,kind FROM web_dm_contacts JOIN accounts ON id=account WHERE origin=? AND handle=?',origin,body.partner)
        : one(`SELECT c.account,a.kind FROM web_dm_contacts c JOIN accounts a ON a.id=c.account
          JOIN web_names n ON n.account=c.account WHERE c.origin=? AND n.name=?`,origin,name)
      check(contact && contact.account!==account,404)
      const other=contact.account, key=pair(account,other)
      if(path==='block') {
        run('INSERT OR IGNORE INTO web_dm_blocks VALUES(?,?)',account,other)
        run('UPDATE web_dm_rooms SET closed=1,package=NULL WHERE pair=? AND closed=0',key)
        return true
      }
      if(path==='unblock') {
        if(run('DELETE FROM web_dm_blocks WHERE account=? AND other=?',account,other).changes)
          run('DELETE FROM web_dm_unanswered WHERE sender=? AND recipient=?',other,account)
        return true
      }
      check(body.intro===true,400)
      check(!blocked(account,other),404)
      const previous=one('SELECT id,owner,seq,waiting,recipient FROM web_dm_rooms WHERE pair=? AND closed=0',key)
      if(previous){
        check(!paused(previous),404)
        check(previous.owner===leaf||previous.seq>0,409)
        return previous.id
      }
      check((browserGuestDM || contact.kind!=='browser-dm') && (!guest || acceptsGuests(other)),404)
      if(guest)limit('guest-incoming:'+other,3)
      // A sender cannot give itself another five messages by blocking and
      // unblocking the recipient or having its own browser key retired.
      check(!one('SELECT 1 FROM web_dm_unanswered WHERE sender=? AND recipient=?',account,other),404)
      const target=one("SELECT leaf FROM web_dm_devices WHERE account=? AND state='ready'",other)?.leaf
      check(target,404)
      const kp=one('SELECT id,package FROM web_dm_keys WHERE leaf=? AND package IS NOT NULL AND expires>? ORDER BY expires LIMIT 1',target,Date.now())
      check(kp,404)
      limit('invite:'+account,30)
      run('UPDATE web_dm_keys SET package=NULL WHERE id=?',kp.id)
      run('UPDATE web_dm_devices SET version=? WHERE leaf=?',randomUUID(),target)
      const id=randomUUID()
      run(`INSERT INTO web_dm_rooms(id,pair,group_id,initiator,recipient,owner,target,package,updated)
        VALUES(?,?,?,?,?,?,?,?,?)`,id,key,kp.id,account,other,leaf,target,kp.package,Date.now())
      if(guest)run('INSERT INTO web_dm_guest_requests VALUES(?)',id)
      return id
    }
    const [action,id]=path.split('/')
    check(path===action+'/'+id && uuid(id) && ['report','consent','read','package','approve','post','link-log','link'].includes(action),400)
    const room=one('SELECT * FROM web_dm_rooms WHERE id=? AND closed=0 AND (owner=? OR target=?)',id,leaf,leaf)
    check(room,404)
    const owner=room.owner===leaf
    check(!paused(room))
    check((owner?room.initiator:room.recipient)===account && !blocked(room.initiator,room.recipient))
    const roster=links(id)
    if(action==='link' || action==='link-log')return restore(profile,action,room,body,roster)
    if(linked)check(roster.some(e=>e.device===linked && e.author===leaf))
    if(action==='report'){
      fields(body,'')
      check(room.seq>1)
      if(!one('SELECT 1 FROM web_dm_reports WHERE room=? AND reporter=?',id,account)){
        limit('report:'+account,5)
        run('INSERT INTO web_dm_reports VALUES(?,?,?)',id,account,Date.now())
      }
      return true
    }
    if(action==='consent') {
      fields(body,'')
      check(!owner && room.seq>0)
      run('UPDATE web_dm_rooms SET waiting=0 WHERE id=?',id)
      run('DELETE FROM web_dm_guest_requests WHERE room=?',id)
      run('DELETE FROM web_dm_unanswered WHERE sender=? AND recipient=?',room.initiator,room.recipient)
      return true
    }
    if(action==='package'){
      fields(body,'device')
      check(owner && !room.seq && room.target===body.device)
      return room.package
    }
    if(action==='read'){
      fields(body,'after')
      check(owner || room.seq>0)
      return history(room,body.after)
    }
    const approve=action==='approve'
    const control=body?.reaction===true
    fields(body,approve?'ID,after,commit,device,welcome':'ID,after,cipher'+
      (body?.timedReceipt===undefined?'':',timedReceipt')+(control?',reaction':''))
    check(!control || !room.waiting)
    check(uuid(body.ID)&&Number.isSafeInteger(body.after)&&body.after>=0,400)
    if(approve){
      check(owner && body.device===room.target)
      privateFrame(body.commit,room.group_id,true)
      wire(body.welcome,16000,3)
    } else {
      check(body.timedReceipt===undefined||body.timedReceipt===true,400)
      privateFrame(body.cipher,room.group_id,false,1+roster.filter(e=>e.sequence<=body.after).length)
    }
    const receipt=e=>body.timedReceipt?{sequence:e.sequence,postedAt:e.postedAt}:e.sequence
    const prior=one('SELECT event FROM web_dm_events WHERE room=? AND op=?',id,body.ID)
    if(prior) {
      const old=JSON.parse(prior.event)
      check(old.sequence===body.after+1 && old.author===leaf && old.leaf===linked && old.action===action &&
        !!old.reaction===control && old.cipher===body.cipher && old.commit===body.commit && old.welcome===body.welcome,409)
      return receipt(old)
    }
    check(body.after===room.seq,409)
    const now=Date.now()
    const event={action,sequence:room.seq+1,author:leaf,op:body.ID}
    if(approve){
      check(!room.seq && room.package)
      Object.assign(event,{device:room.target,commit:body.commit,welcome:body.welcome})
    }else{
      check(room.seq>0 && (!room.waiting||(owner && room.seq<=5)))
      if(linked)event.leaf=linked
      limit('post:'+account,30)
      if(room.waiting && room.seq===1) {
        run('DELETE FROM web_dm_unanswered WHERE sender=? AND recipient=?',room.recipient,room.initiator)
        run('INSERT INTO web_dm_unanswered VALUES(?,?)',room.initiator,room.recipient)
      }
      Object.assign(event,{cipher:body.cipher,postedAt:now,...(control && {reaction:true})})
    }
    check(run('INSERT OR IGNORE INTO web_dm_events VALUES(?,?,?,?,?)',
      id,event.sequence,event.op,JSON.stringify(event),digest(event.cipher||event.commit)).changes,409)
    run('UPDATE web_dm_rooms SET seq=?,updated=?,package=NULL WHERE id=?',event.sequence,now,id)
    return receipt(event)
  }
  return ({account,device,packet,user})=>{
    db.exec('BEGIN IMMEDIATE')
    try {
      // Share SQLite's write lock with CLI revocation so a stale session never
      // races a commit. HTTP already verified the origin, signing key and nonce.
      const current=user()
      check(current.id===account.id && typeof device==='string' && /^[\w-]{43}$/.test(device),401)
      const browser=digest(JSON.stringify(['dm-browser',origin,account.id,device]))
      const result=process(account.id,browser,packet,current.kind==='browser-dm')
      db.exec('COMMIT')
      return result
    }catch(e) {
      if(db.isTransaction)db.exec('ROLLBACK')
      throw e
    }
  }
}
