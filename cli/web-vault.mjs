// Server-local software realms, using the same Juicebox implementation as
// the hosted service. The server accepts only an encrypted, bounded archive.
// All checks and guess counters are committed on one SQLite connection.
import {randomBytes,randomUUID,createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import * as glue from '../staging/realm/pkg/stage_realm_bg.js'

const sha=x=>createHash('sha256').update(x).digest('base64url')
const requireValue=(ok,status=403)=>{if(!ok)throw Object.assign(Error('Denied'),{status})}
let instance
function realm(input,stored,write) {
  if(!instance){
    const bytes=readFileSync(new URL('../staging/realm/pkg/stage_realm_bg.wasm',import.meta.url))
    instance=new WebAssembly.Instance(new WebAssembly.Module(bytes),{'./stage_realm_bg.js':glue})
    glue.__wbg_set_wasm(instance.exports)
    instance.exports.__wbindgen_start()
  }
  const data=glue.handle(new Uint8Array(input),new Uint8Array(stored || 0),randomBytes(32),write)
  const split=4+new DataView(data.buffer,data.byteOffset).getUint32(0)
  requireValue(split<=data.length && data.length<=32768)
  return {response:data.slice(4,split),share:data.length>split?data.slice(split):null}
}
export function localVault(db,origin,auth) {
  const run=(sql,...args)=>db.prepare(sql).run(...args)
  const one=(sql,...args)=>db.prepare(sql).get(...args)
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_vault(
      generation TEXT PRIMARY KEY, leaf TEXT NOT NULL REFERENCES web_dm_devices(leaf) ON DELETE CASCADE,
      active INTEGER NOT NULL, writer TEXT, expires INTEGER, blob TEXT, saved INTEGER);
    CREATE UNIQUE INDEX IF NOT EXISTS local_vault_slot ON local_vault(leaf,active);
    CREATE TABLE IF NOT EXISTS local_unlocked(
      generation TEXT NOT NULL REFERENCES local_vault(generation) ON DELETE CASCADE,
      session TEXT NOT NULL REFERENCES sessions(digest) ON DELETE CASCADE, PRIMARY KEY(generation,session));
    CREATE TABLE IF NOT EXISTS local_rooms(
      generation TEXT NOT NULL REFERENCES local_vault(generation) ON DELETE CASCADE,
      room TEXT NOT NULL REFERENCES web_dm_rooms(id) ON DELETE CASCADE, group_id TEXT NOT NULL,
      PRIMARY KEY(generation,room));
    CREATE TABLE IF NOT EXISTS local_prepared(
      generation TEXT NOT NULL REFERENCES local_vault(generation) ON DELETE CASCADE,
      browser TEXT NOT NULL, device TEXT NOT NULL UNIQUE, expires INTEGER NOT NULL,
      PRIMARY KEY(generation,browser));
    CREATE TABLE IF NOT EXISTS local_resume(
      generation TEXT PRIMARY KEY REFERENCES local_vault(generation) ON DELETE CASCADE, digest TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS local_share(
      generation TEXT NOT NULL REFERENCES local_vault(generation) ON DELETE CASCADE,
      realm INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY(generation,realm));
    CREATE TABLE IF NOT EXISTS local_grant(
      digest TEXT PRIMARY KEY, generation TEXT NOT NULL REFERENCES local_vault(generation) ON DELETE CASCADE,
      realm INTEGER NOT NULL, device TEXT NOT NULL, session TEXT NOT NULL, writing INTEGER NOT NULL, expires INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS retire_vault AFTER UPDATE OF state ON web_dm_devices
      WHEN NEW.state='retired' BEGIN DELETE FROM local_vault WHERE leaf=NEW.leaf; END;
  `)
  function atomic(fn){
    db.exec('BEGIN IMMEDIATE')
    try{
      const now=Date.now()
      run('DELETE FROM local_grant WHERE expires<=?',now)
      run('DELETE FROM local_prepared WHERE expires<=?',now)
      run('DELETE FROM local_vault WHERE active=0 AND expires<=?',now)
      const result=fn(now)
      db.exec('COMMIT')
      return result
    }catch(e){if(db.isTransaction)db.exec('ROLLBACK');throw e}
  }
  function context(token,device) {
    const {id}=auth.session({token,device})
    const row=one("SELECT d.* FROM web_dm_devices d JOIN web_dm_contacts c ON d.account=c.account WHERE d.account=? AND d.state='ready' AND c.origin=?",id,origin)
    if(!row)return null
    const writer=row.browser===sha(JSON.stringify(['dm-browser',origin,id,device]))
    return {leaf:row.leaf,owner:JSON.stringify(['independent-history-v1',origin,id,row.leaf]),writer,linked:!writer && linked(id,device)}
  }
  function request({body,token,device}) {
    return atomic(now=>{
      const ctx=context(token,device)
      if(!ctx && body.action==='status')return {writer:false,generation:null}
      requireValue(ctx)
      const {leaf,owner,writer}=ctx
      const current=one('SELECT generation,saved FROM local_vault WHERE active=1 AND leaf=?',leaf)
      const sid=auth.sessionID(token)
      const unlocked=!!current && !!one('SELECT 1 FROM local_unlocked WHERE generation=? AND session=?',current.generation,sid)
      if(body.action==='status')return {owner,writer,linked:ctx.linked,unlocked,generation:current?.generation || null,saved:current?.saved}
      requireValue(body.owner===owner && body.previous===(current?.generation || null),409)
      const session=sha(token)
      if(body.action==='vault-unlock'){
        requireValue(current && (writer || ctx.linked) && typeof body.code==='string' &&
          one('SELECT digest FROM local_resume WHERE generation=?',current.generation)?.digest===sha(body.code))
        run('INSERT OR IGNORE INTO local_unlocked VALUES(?,?)',current.generation,sid)
        return {generation:current.generation,unlocked:true}
      }
      if(body.action==='vault-open'){
        const writing=body.write===true
        requireValue(writing ? writer && (!current || unlocked) : current)
        const generation=writing?randomUUID():current.generation
        if(writing){
          run('DELETE FROM local_vault WHERE leaf=? AND active=0 AND writer=?',leaf,session)
          requireValue(!one('SELECT 1 FROM local_vault WHERE leaf=? AND active=0',leaf),409)
          run('INSERT INTO local_vault(generation,leaf,active,writer,expires) VALUES(?,?,0,?,?)',generation,leaf,session,now+120000)
        }
        requireValue(one('SELECT COUNT(*) AS n FROM local_grant WHERE generation=?',generation).n<60,429)
        const tokens=[1,2,3].map(i=>{
          const grant=randomUUID()+randomUUID()
          run('INSERT INTO local_grant VALUES(?,?,?,?,?,?,?)',sha(grant),generation,i,device,session,Number(writing),now+120000)
          return grant
        })
        return {generation,tokens}
      }
      if(body.action==='vault-save' || body.action==='vault-sync'){
        const {generation,blob}=body
        const updating=body.action==='vault-sync'
        requireValue(writer && (!current || unlocked) && typeof generation==='string' && typeof blob==='string' && blob.length<440000 &&
          /^[\w-]+\.\.[\w-]+\.[\w-]+\.[\w-]+$/.test(blob))
        requireValue(typeof body.code==='string' && /^[a-f0-9-]{72}$/.test(body.code))
        if(updating) {
          // Keep the PIN, attempt counters and linked devices. Only the original
          // browser holding this generation's capability may update a snapshot.
          requireValue(current && generation===current.generation &&
            one('SELECT digest FROM local_resume WHERE generation=?',generation)?.digest===sha(body.code))
          const prior=one('SELECT blob FROM local_vault WHERE generation=?',generation)
          requireValue(body.revision===sha(prior.blob),409)
        } else {
          requireValue(one('SELECT 1 FROM local_vault WHERE generation=? AND leaf=? AND active=0 AND writer=?',generation,leaf,session) &&
            one('SELECT COUNT(*) AS n FROM local_share WHERE generation=?',generation).n===3,409)
        }
        // Only the existing local room IDs and MLS group IDs are indexed.
        // Neither the archive nor private conversation data enters discovery.
        requireValue(Array.isArray(body.rooms) && body.rooms.length<=256,400)
        const seen=new Set()
        for(const row of body.rooms) {
          requireValue(typeof row?.id==='string' && typeof row.group==='string' &&
            one(`SELECT 1 FROM web_dm_rooms WHERE id=? AND group_id=? AND closed=0 AND
              waiting=0 AND seq=? AND (owner=? OR target=?)`,row.id,row.group,row.after,leaf,leaf),409)
          requireValue(!seen.has(row.id),400)
          seen.add(row.id)
          const prior=updating && one('SELECT group_id FROM local_rooms WHERE generation=? AND room=?',generation,row.id)
          if(prior)requireValue(prior.group_id===row.group,409)
          else run('INSERT INTO local_rooms VALUES(?,?,?)',generation,row.id,row.group)
        }
        if(updating){
          requireValue(one('SELECT COUNT(*) AS n FROM local_rooms WHERE generation=?',generation).n<=256,409)
          run('UPDATE local_vault SET blob=?,saved=? WHERE generation=?',blob,now,generation)
          return {generation,saved:now}
        }
        run('INSERT INTO local_resume VALUES(?,?)',generation,sha(body.code))
        run('DELETE FROM local_vault WHERE active=1 AND leaf=?',leaf)
        run('DELETE FROM local_grant WHERE generation=?',generation)
        run('UPDATE local_vault SET active=1,writer=NULL,expires=NULL,blob=?,saved=? WHERE generation=?',blob,now,generation)
        run('INSERT INTO local_unlocked VALUES(?,?)',generation,sid)
        return {generation,saved:now,unlocked:true}
      }
      if(body.action==='prepare'){
        requireValue(!writer && current && typeof body.code==='string' &&
          one('SELECT digest FROM local_resume WHERE generation=?',current.generation)?.digest===sha(body.code))
        const browser=sha(JSON.stringify(['dm-browser',origin,auth.session({token,device}).id,device]))
        let target=one('SELECT device FROM web_dm_restore WHERE browser=? AND leaf=?',browser,leaf)?.device
        if(!target){
          const g=current.generation
          target=one('SELECT device FROM local_prepared WHERE generation=? AND browser=?',g,browser)?.device
          if(!target){
            requireValue(one(`SELECT (SELECT COUNT(*) FROM web_dm_restore WHERE leaf=?)+
              (SELECT COUNT(*) FROM local_prepared WHERE generation=?) AS n`,leaf,g).n<8,429)
            target=randomUUID()
            run('INSERT INTO local_prepared VALUES(?,?,?,?)',g,browser,target,now+120000)
          }
        }
        return {device:target}
      }
      requireValue(body.action==='vault-read' && current)
      const saved=one('SELECT generation,blob FROM local_vault WHERE generation=?',current.generation)
      return {...saved,revision:sha(saved.blob)}
    })
  }
  function handle({token,grant,generation,index,input}){
    return atomic(()=>{
      const ticket=one('SELECT * FROM local_grant WHERE digest=? AND generation=? AND realm=?',sha(grant),generation,index)
      requireValue(ticket && token && ticket.session===sha(token))
      const ctx=context(token,ticket.device)
      requireValue(ctx && (!ticket.writing || ctx.writer) &&
        one('SELECT 1 FROM local_vault WHERE generation=? AND leaf=? AND active=?',generation,ctx.leaf,1-ticket.writing))
      const stored=one('SELECT data FROM local_share WHERE generation=? AND realm=?',generation,index)?.data
      requireValue(input.length>0 && input.length<=2048)
      const {response,share}=realm(input,stored,!!ticket.writing)
      if(share)run('INSERT OR REPLACE INTO local_share VALUES(?,?,?)',generation,index,share)
      return response
    })
  }
  function linked(id,device) {
    const browser=sha(JSON.stringify(['dm-browser',origin,id,device]))
    return !!one(`SELECT 1 FROM web_dm_restore r JOIN web_dm_devices d USING(leaf)
      WHERE r.browser=? AND d.account=? AND d.state='ready'`,browser,id)
  }
  return {request,handle,linked}
}
