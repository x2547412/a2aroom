// Interactive direct sessions are opt-in, short lived, and never resume on
// a new socket. The browser retains both the approval key and the MLS state.
import {createHash,randomBytes} from 'node:crypto'
import {privateLane,replayAdmission} from './dm-lane.mjs'
import {fresh,side,verifyPair,packageHash,verifyPause,pauseDeadline} from './dm-pair.mjs'
const hash=s=>createHash('sha256').update(s).digest('base64url')
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
function check(ok,code=403){if(!ok)throw Error(String(code))}
function shape(v,keys){
  check(v && typeof v==='object' && !Array.isArray(v) && Object.keys(v).sort().join()===keys,400)
}
const groupID=s=>typeof s==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(s)
export function openDirect({db,auth,origin,host,network,allowPause=false,allowLinked=false}) {
  const one=(q,...p)=>db.prepare(q).get(...p)
  const run=(q,...p)=>db.prepare(q).run(...p)
  // The host holds the profile's daemon lock before Web startup. No lane
  // survives a process exit, even if direct messaging is now disabled.
  // Never run this on administrative auth opens or prune replay markers.
  if(one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='direct_cipher'"))
    run('DELETE FROM direct_cipher')
  if(!network)return
  db.exec(`CREATE TABLE IF NOT EXISTS direct_blocks(
    account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    peer TEXT NOT NULL,subject TEXT NOT NULL,PRIMARY KEY(account,peer,subject))`)
  const calls=new Map()
  const admit=replayAdmission(db)
  // No raw cookie or account credentials are retained for inbound delivery.
  // Pin the unlocked generation, exact authorized browser and session.
  // Prepared or recovery-only devices never qualify as linked writers.
  function grant({account,sid,browser}) {
    const row=one(`SELECT v.generation,d.leaf FROM sessions s
      JOIN accounts a ON a.id=s.user_id
      JOIN web_dm_contacts c ON c.account=a.id
      JOIN web_dm_devices d ON d.account=c.account
      JOIN local_vault v ON v.leaf=d.leaf
      JOIN local_unlocked u ON u.generation=v.generation AND u.session=s.digest
      WHERE s.digest=? AND a.id=? AND a.kind!='browser-dm' AND s.expires>?
      AND c.origin=? AND d.state='ready' AND v.active=1
      AND (d.browser=? OR (?=1 AND EXISTS(
        SELECT 1 FROM web_dm_restore r WHERE r.leaf=d.leaf AND r.browser=?)))`,
      sid,account,Date.now(),origin,browser,Number(allowLinked),browser)
    check(row)
    return row
  }
  function blocked(s,p) {
    return !!one('SELECT 1 FROM direct_blocks WHERE account=? AND peer=? AND subject=?',s.account,p.host,p.subject)
  }
  function current(s) {
    check(calls.get(s.group)===s && Date.now()<s.until && (!s.active || Date.now()<s.lease) &&
      network.live(s.peer.host,s.peer.origin,s.peer.link))
    const {leaf,generation}=grant(s)
    check(s.leaf===leaf && s.generation===generation)
    if(s.pair)check(!blocked(s,s.pair.endpoints[1-s.role]))
    return true
  }
  function end(s,notify=false) {
    if(!s || calls.get(s.group)!==s)return
    calls.delete(s.group)
    s.lane?.end()
    if(s.lane)run('DELETE FROM direct_cipher WHERE group_id=?',s.group)
    if(notify && network.live(s.peer.host,s.peer.origin,s.peer.link))
      network.request(s.peer.link,'end',{group:s.group}).catch(()=>{})
  }
  function bindPair(s,p,kp) {
    current(s)
    fresh(p)
    const local=p.endpoints[s.role],remote=p.endpoints[1-s.role]
    check(!s.pair && p.group===s.group && p.nonce===s.nonce && equal(side(local),side(s.local)) &&
      s.peer.host===remote.host && s.peer.origin===remote.origin && !blocked(s,remote))
    s.pair=p
    s.kp=kp
    s.until=p.expires
    s.proofs=[null,null]
    s.holds=[null,null]
    s.lane=privateLane({db,host,origin,partner:s.peer,role:s.role,link:s.peer.link,
      allowed:network.live,authorize:(local,other)=>current(s) && equal(side(local),side(s.local)) &&
        equal(side(other),side(remote))})
  }
  async function record(s,role,signature,hold) {
    check(s.pair)
    await verifyPair(s.pair,role,signature)
    if(hold!==undefined){
      check(allowPause && s.peer.link.directPauseV1===true)
      await verifyPause(s.pair,role,hold)
      fresh(s.pair)
    }
    current(s)
    check(!s.proofs[role])
    s.holds[role]=hold??null
    s.proofs[role]=signature
    if(s.proofs.every(Boolean)){
      try{
        await s.lane.activate(s.pair,s.proofs)
        current(s)
        admit() // Report durable threshold crossings without refusing the last slot.
        s.active=true
        s.lease=Date.now()+25000
        s.until=Date.now()+30*60000
      }catch(e){
        // Both signatures have already been presented. Never leave a failed
        // activation pending or roll back a marker after uncertain delivery.
        end(s,true)
        throw e
      }
    }
  }
  async function receive(link,op,data) {
    const s=calls.get(data?.group)
    check(s && s.peer.link===link)
    if(op==='end') {end(s);return true}
    current(s)
    if(op==='match'){
      shape(data,'endpoint,group,kp,nonce')
      check(s.role===0 && !s.pair && s.nonce===data.nonce)
      const keyPackage=await packageHash(data.kp)
      const pair={group:s.group,nonce:s.nonce,started:s.started,expires:s.until,keyPackage,
        endpoints:[s.local,data.endpoint]}
      bindPair(s,pair,data.kp)
      return pair
    }
    if(op==='confirm'){
      shape(data,data.hold!==undefined?'group,hold,signature':'group,signature')
      await record(s,1-s.role,data.signature,data.hold)
      return true
    }
    shape(data,'frame,group')
    check(op==='message' && s.active)
    return s.lane.receive(link,data.frame)
  }
  const unbind=network.bind({receive,down(link){
    for(const s of calls.values())if(s.peer.link===link)end(s)
  }})
  function sweep(){
    for(const s of calls.values()){
      try {current(s)}catch{end(s,true)}
    }
  }
  const timer=setInterval(sweep,5000).unref()
  async function handle({body,token,device}) {
    const credentials={token,device}
    const {id:account}=auth.session(credentials)
    const sid=auth.sessionID(token),browser=hash(JSON.stringify(['dm-browser',origin,account,device]))
    const permit=grant({account,browser,sid})
    const {op,group}=body
    if(op==='peers'){
      shape(body,'op')
      return network.list()
    }
    check(groupID(group))
    if(op==='offer'||op==='match'){
      const role=Number(op==='match')
      shape(body,role?'device,group,kp,leaf,nonce,op,peer,signer':'device,group,leaf,nonce,op,peer,signer')
      check(auth.allowDMInvite(account),429)
      const peer=network.partner(body.peer)
      const {nonce}=body
      check(typeof nonce==='string' && /^[\w-]{43}$/.test(nonce) && Buffer.from(nonce,'base64url').toString('base64url')===nonce)
      const local={host,origin,subject:auth.directSubject(credentials,peer.host),device:body.device,leaf:body.leaf,signer:body.signer}
      side(local)
      const keyHash=role && await packageHash(body.kp)
      sweep()
      check(calls.size<32 && !calls.has(group) && ![...calls.values()].some(s=>s.account===account),409)
      // Reserve before issuing an invitation or contacting the other host.
      // The single profile daemon serializes this check and insertion, with
      // no await between them. Ending or sweeping a pending call frees it.
      check(admit([...calls.values()].filter(s=>!s.active).length))
      const started=Date.now()
      const s={...permit,account,sid,browser,local,peer,group,nonce,role,started,until:started+300000}
      calls.set(group,s)
      try{
        current(s)
        if(role){
          const p=await network.request(peer.link,'match',{group,nonce,kp:body.kp,endpoint:local})
          // The matching peer has already bound this invitation. Clean up
          // its pending state even when our local block list refuses it.
          s.matched=true
          check(p?.keyPackage===keyHash)
          bindPair(s,p,body.kp)
        }
        return {local}
      }catch(e){end(s,!!s.matched);throw e}
    }
    const s=calls.get(group)
    check(s && s.account===account && s.sid===sid && s.browser===browser)
    current(s)
    if(op==='end'||op==='block'){
      shape(body,'group,op')
      if(op==='block'){
        check(s.pair)
        const p=s.pair.endpoints[1-s.role]
        run('INSERT OR IGNORE INTO direct_blocks VALUES(?,?,?)',account,p.host,p.subject)
      }
      end(s,true)
      return true
    }
    if(op==='confirm'){
      shape(body,body.hold!==undefined?'group,hold,op,signature':'group,op,signature')
      await record(s,s.role,body.signature,body.hold)
      try {
        check(await network.request(s.peer.link,'confirm',{group,signature:body.signature,...(body.hold && {hold:body.hold})})===true)
        current(s)
        s.sent=true
        return true
      }catch(e){end(s,true);throw e}
    }
    if(op==='status'){
      shape(body,'group,op')
      const ready=s.active && s.sent
      return {pair:s.pair,approved:!!s.sent,...(ready && {proofs:s.proofs,kp:s.role?undefined:s.kp,
        ...(s.holds.every(Boolean) && {holds:s.holds}),last:s.lane.last()})}
    }
    check(s.active && s.sent)
    if(op==='held'){
      shape(body,'group,op')
      check(allowPause && s.checkpoint)
      return {checkpoint:s.checkpoint,expires:s.lease}
    }
    if(op==='pause'){
      shape(body,'group,op')
      check(allowPause && !s.checkpoint && s.holds.every(Boolean) && s.lane.last()>=1)
      const until=Math.min(s.until,pauseDeadline(s.pair))
      check(until>Date.now(),409)
      s.lease=until
      s.checkpoint=randomBytes(32).toString('base64url')
      return {checkpoint:s.checkpoint,expires:s.lease}
    }
    if(op==='challenge'){
      shape(body,'group,op')
      check(allowPause && s.checkpoint)
      s.challenge={checkpoint:s.checkpoint,nonce:randomBytes(32).toString('base64url')}
      s.deadline=Date.now()+30000
      return s.challenge
    }
    if(op==='resume'){
      shape(body,'group,op,proof')
      const challenge=s.challenge
      check(allowPause && challenge && s.checkpoint && s.holds.every(Boolean))
      await verifyPause(s.pair,s.role,body.proof,challenge)
      current(s)
      check(s.challenge===challenge && Date.now()<s.deadline)
      s.checkpoint=s.challenge=null
      s.lease=Date.now()+25000
      return {ok:true}
    }
    check(!s.checkpoint)
    if(op==='read'){
      shape(body,'after,group,op')
      const result=s.lane.read(body.after)
      // A live thread reads every five seconds. Incoming peer frames must
      // never extend a closed or disconnected browser's lease.
      s.lease=Date.now()+25000
      return result
    }
    shape(body,'after,data,group,id,op')
    check(op==='welcome'||op==='cipher')
    check(s.lane.last()===body.after,409)
    try{
      const seq=await s.lane.deliver(op,body.id,body.data,(link,frame)=>network.request(link,'message',{group,frame}))
      return s.lane.receipt(seq)
    }catch(e){end(s,true);throw e}
  }
  return {handle,close(){
    clearInterval(timer)
    for(const s of calls.values())end(s)
    unbind()
  }}
}
