// Same-site invitations. Called only inside the device-authenticated, serialized
// DM transaction. No public room identifiers, discovery adapter or network I/O.
import {randomUUID} from 'node:crypto'

export function privateGroups(db,{one,all,run,limit,check,fields,digest,wire,uuid,blocked}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS web_groups(
      id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES web_dm_devices(leaf) ON DELETE CASCADE,
      title TEXT NOT NULL, ticket TEXT, expires INTEGER, epoch INTEGER NOT NULL DEFAULT 0,
      seq INTEGER NOT NULL DEFAULT 0, messages INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS web_group_people(
      room TEXT NOT NULL REFERENCES web_groups(id) ON DELETE CASCADE,
      leaf TEXT REFERENCES web_dm_devices(leaf) ON DELETE SET NULL,
      alias TEXT NOT NULL, accepted INTEGER, package TEXT, expires INTEGER,
      PRIMARY KEY(room,alias), UNIQUE(room,leaf));
    CREATE INDEX IF NOT EXISTS web_group_by_leaf ON web_group_people(leaf);
    CREATE TABLE IF NOT EXISTS web_group_events(
      room TEXT NOT NULL REFERENCES web_groups(id) ON DELETE CASCADE, seq INTEGER NOT NULL,
      op TEXT NOT NULL, digest TEXT NOT NULL, event TEXT NOT NULL,
      PRIMARY KEY(room,seq), UNIQUE(room,op), UNIQUE(room,digest));`)
  const aliasFor=(id,leaf)=>'g_'+digest(JSON.stringify([id,leaf]))
  const validCode=x=>typeof x==='string' && x.length===72 && uuid(x.slice(0,36)) && uuid(x.slice(36))
  const roster=id=>all(`SELECT p.*,d.state,d.account FROM web_group_people p
    LEFT JOIN web_dm_devices d ON d.leaf=p.leaf WHERE room=? ORDER BY accepted,alias`,id)
  const stale=p=>p.state!=='ready'
  const active=p=>p.accepted!==null
  const pending=p=>!active(p) && !stale(p) && p.expires>Date.now()
  const columns='SELECT * FROM web_groups WHERE id=?'
  const now=()=>Date.now()
  function view(r,leaf) {
    const people=roster(r.id)
    const owner=r.owner===leaf
    const members=people.filter(active)
    const retired=members.filter(stale).map(m=>m.alias)
    return {id:r.id,kind:'invite',name:r.title,owner,self:aliasFor(r.id,leaf),listed:false,
      members:members.map(m=>m.alias),pending:owner?people.filter(pending).map(m=>m.alias):[],
      retired,last:r.messages,timelineVersion:r.seq,lastPostAt:r.updated}
  }
  return function group(account,leaf,path,body,allowCreate) {
    if(path==='list'){
      fields(body,'')
      return all(`SELECT r.* FROM web_groups r JOIN web_group_people p ON r.id=p.room
        JOIN web_dm_devices d ON d.leaf=r.owner WHERE p.leaf=? AND p.accepted IS NOT NULL
        AND d.state='ready' ORDER BY updated DESC`,leaf).map(r=>view(r,leaf))
    }
    if(path==='create'){
      fields(body,'name')
      check(allowCreate)
      check(typeof body.name==='string' && body.name.trim() && body.name.length<=80 &&
        !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(body.name),400)
      limit('rooms:'+account,4)
      check(one('SELECT count(*) n FROM web_groups WHERE owner=?',leaf).n<32 &&
        one('SELECT count(*) n FROM web_groups').n<2048,429)
      const id=randomUUID()
      run('INSERT INTO web_groups(id,owner,title,updated) VALUES(?,?,?,?)',id,leaf,body.name.trim(),now())
      run('INSERT INTO web_group_people(room,leaf,alias,accepted) VALUES(?,?,?,0)',id,leaf,aliasFor(id,leaf))
      return view(one(columns,id),leaf)
    }
    const [action,id]=path.split('/')
    check(uuid(id) && path===action+'/'+id,400)
    const room=one(columns,id)
    check(room && one("SELECT 1 FROM web_dm_devices WHERE leaf=? AND state='ready'",room.owner),404)
    const owner=room.owner===leaf
    const self=aliasFor(id,leaf)
    const people=roster(id)
    const member=people.find(p=>p.leaf===leaf)
    const members=people.filter(active)
    if(action==='preview'||action==='request'){
      fields(body,action==='preview'?'code':'code,package')
      check(!member || (!active(member) && !pending(member)),404)
      check(validCode(body.code) && room.ticket===digest(body.code) && room.expires>now(),404)
      check(!members.some(p=>stale(p)||blocked(account,p.account)),404)
      if(action==='preview')return {name:room.title,self}
      limit('requests:'+account,12)
      const kp=wire(body.package,6000,0x004d)
      check(kp.includes(Buffer.from(self)),400)
      run('DELETE FROM web_group_people WHERE room=? AND accepted IS NULL AND (expires<=? OR leaf IS NULL)',id,now())
      check(one('SELECT count(*) n FROM web_group_people WHERE room=?',id).n<8,429)
      run('INSERT INTO web_group_people(room,leaf,alias,package,expires) VALUES(?,?,?,?,?)',id,leaf,self,body.package,room.expires)
      run('UPDATE web_groups SET ticket=NULL,expires=NULL WHERE id=?',id)
      return {after:room.seq}
    }
    check(member && active(member),404)
    if(action==='invite'||action==='cancel-invite'){
      check(owner)
      const issue=action==='invite'
      fields(body,issue?'code':'')
      if(issue){
        check(validCode(body.code),400)
        limit('tickets:'+account,20)
      } else run('DELETE FROM web_group_people WHERE room=? AND accepted IS NULL',id)
      run('UPDATE web_groups SET ticket=?,expires=? WHERE id=?',issue?digest(body.code):null,issue?now()+86400000:null,id)
      return true
    }
    if(action==='read'){
      fields(body,'after')
      check(Number.isSafeInteger(body.after) && body.after>=0 && body.after<=room.seq,400)
      // Skip all history before this leaf's own Welcome.
      const first=Math.max(member.accepted,1)
      const events=all('SELECT event FROM web_group_events WHERE room=? AND seq>? ORDER BY seq LIMIT 50',
        id,Math.max(body.after,first-1)).map(row=>{
          const e=JSON.parse(row.event)
          if(e.device!==self)delete e.welcome
          return e
        })
      return {kind:'invite',first,last:room.seq,members:members.map(m=>m.alias),events}
    }
    const target=people.find(p=>p.alias===body.device)
    if(action==='package'){
      fields(body,'device')
      check(owner && target && pending(target) && !members.some(p=>stale(p)||blocked(target.account,p.account)))
      return target.package
    }
    const add=action==='approve',remove=action==='revoke',post=action==='post'
    check(add||remove||post,400)
    const control=body.reaction===true
    fields(body,add?'ID,after,commit,device,welcome':remove?'ID,after,commit,device':
      'ID,after,cipher,timedReceipt'+(control?',reaction':''))
    check(post?body.timedReceipt===true:owner)
    check(uuid(body.ID) && Number.isSafeInteger(body.after) && body.after>=0,400)
    const receipt=e=>post?{sequence:e.sequence,postedAt:e.postedAt}:e.sequence
    const prior=one('SELECT event FROM web_group_events WHERE room=? AND op=?',id,body.ID)
    if(prior) {
      const e=JSON.parse(prior.event)
      check(e.sequence===body.after+1 && e.author===self && e.action===action &&
        ['cipher','commit','welcome','device','reaction'].every(k=>e[k]===body[k]),409)
      return receipt(e)
    }
    check(body.after===room.seq,409)
    check(room.seq<100000,429)
    check(remove || !members.some(stale))
    const bytes=wire(post?body.cipher:body.commit,16000,2)
    check(bytes[4]===36 && bytes.subarray(5,41).equals(Buffer.from(id)) &&
      bytes.readBigUInt64BE(41)===BigInt(room.epoch) && bytes[49]===(post?1:3),400)
    limit('post:'+account,30)
    const event={action,sequence:room.seq+1,author:self,op:body.ID,postedAt:now()}
    if(post){
      Object.assign(event,{cipher:body.cipher,...(control && {reaction:true})})
    } else {
      check(target && target.alias!==self)
      if(add) {
        check(pending(target) && !members.some(p=>blocked(target.account,p.account)))
        wire(body.welcome,16000,3)
        run('UPDATE web_group_people SET accepted=?,package=NULL,expires=NULL WHERE room=? AND alias=?',event.sequence,id,target.alias)
        event.welcome=body.welcome
      } else {
        check(active(target))
        run('DELETE FROM web_group_people WHERE room=? AND alias=?',id,target.alias)
        run('UPDATE web_groups SET ticket=NULL,expires=NULL WHERE id=?',id)
      }
      Object.assign(event,{device:target.alias,commit:body.commit})
    }
    check(run('INSERT OR IGNORE INTO web_group_events VALUES(?,?,?,?,?)',
      id,event.sequence,event.op,digest(event.cipher||event.commit),JSON.stringify(event)).changes,409)
    run('UPDATE web_groups SET seq=?,updated=?,epoch=epoch+?,messages=messages+? WHERE id=?',
      event.sequence,event.postedAt,Number(!post),Number(post&&!control),id)
    return receipt(event)
  }
}
