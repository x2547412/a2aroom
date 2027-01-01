// Isolated protocol preview. No account lookup, relay, learned peers,
// shared catalog, or automated remote consent.
import {createHash} from 'node:crypto'
import {fingerprint,fresh,verifyPair} from './dm-pair.mjs'
function check(ok){if(!ok)throw Error('403')}
const digest=s=>createHash('sha256').update(s).digest('hex')
function wire(value,type,group) {
  check(typeof value==='string' && value.length>=128 && value.length<=16000)
  const b=Buffer.from(value,'base64')
  check(b.toString('base64')===value && b.readUInt16BE(0)===1 && b.readUInt16BE(2)===type)
  if(type===2)check(b[4]===36 && b.subarray(5,41).equals(Buffer.from(group)) &&
    b.readBigUInt64BE(41)===1n && b[49]===1)
}

const replayLimit=1024
function openReplay(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS direct_used(
    nonce TEXT PRIMARY KEY, group_id TEXT UNIQUE, package TEXT UNIQUE, expires INTEGER)`)
}

// Operator-local notices only. A pending invitation reserves room in memory,
// never a durable marker. Only a successful activation consumes a slot.
export function replayAdmission(db) {
  openReplay(db)
  const used=db.prepare('SELECT count(*) AS n FROM direct_used')
  let warned=false,full=false
  function admit(pending=0) {
    const left=replayLimit-used.get().n
    if(left<=0 && !full){
      full=warned=true
      console.error('Direct preview replay ledger full. New sessions disabled. Preserve the ledger.')
    } else if(left<=128 && !warned){
      warned=true
      console.error('Direct preview replay ledger nearly full. Preserve the ledger.')
    }
    return left>pending
  }
  admit()
  return admit
}

// A lane is bound to a single pair of sessions and a live direct transport.
// Its recipient checks local consent independently. A reconnect or a lost
// acknowledgement requires a new ceremony in this preview.
export function privateLane({db,host,origin,partner,role,authorize,allowed,link}) {
  check((role===0||role===1) && host!==partner.host && origin!==partner.origin)
  openReplay(db)
  db.exec(`CREATE TABLE IF NOT EXISTS direct_cipher(
    group_id TEXT, seq INTEGER, direction INTEGER, op TEXT, digest TEXT, data TEXT,
    PRIMARY KEY(group_id,seq), UNIQUE(group_id,op), UNIQUE(group_id,digest));`)
  let pair,tag,ended=false,sequence=0,writing=false
  const receivedAt=new Map()
  function permit(p) {
    const local=p.endpoints[role],remote=p.endpoints[1-role]
    check(!ended && local.host===host && local.origin===origin && remote.host===partner.host &&
      remote.origin===partner.origin && link.host===partner.host && link.learned===false &&
      allowed(partner.host,partner.origin,link)===true && authorize(local,remote)===true)
  }
  async function activate(input,proofs) {
    check(!pair && Array.isArray(proofs) && proofs.length===2)
    const next=structuredClone(input)
    fresh(next)
    permit(next)
    const binding=await fingerprint(next)
    for(const index of [0,1])await verifyPair(next,index,proofs[index])
    check(!pair)
    fresh(next)
    permit(next)
    // Retain consumed package IDs even when the conversation ends. A
    // previously used group can never be reopened with a fresh signature.
    // Keep the cap and all three uniqueness checks in one SQLite write.
    check(db.prepare(`INSERT OR IGNORE INTO direct_used(nonce,group_id,package,expires)
      SELECT ?,?,?,? WHERE (SELECT count(*) FROM direct_used) < ?`)
      .run(next.nonce,next.group,next.keyPackage,next.expires,replayLimit).changes===1)
    pair=next
    tag=digest(binding)
  }
  function active() {
    check(pair)
    try {permit(pair)}catch(err){ended=true;throw err}
  }
  function valid(frame,from) {
    active()
    check(Array.isArray(frame) && frame.length===6)
    const [binding,direction,seq,op,type,body]=frame
    check(binding===tag && direction===from && seq===sequence+1 && seq<=256 &&
      typeof op==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(op))
    if(seq===1)check(from===0 && type==='welcome')
    else check(type==='cipher')
    wire(body,type==='welcome'?3:2,pair.group)
    check(!db.prepare('SELECT 1 FROM direct_cipher WHERE group_id=? AND (op=? OR digest=?)')
      .get(pair.group,op,digest(body)))
  }
  function save(frame) {
    db.exec('BEGIN IMMEDIATE')
    try {
      // Serialize the final decision and write with CLI revocation.
      active()
      const [,direction,seq,op,,body]=frame
      db.prepare('INSERT INTO direct_cipher VALUES(?,?,?,?,?,?)')
        .run(pair.group,seq,direction,op,digest(body),body)
      db.exec('COMMIT')
      sequence=seq
      receivedAt.set(seq,Date.now())
    }catch(err){if(db.isTransaction)db.exec('ROLLBACK');throw err}
  }
  function receive(source,frame) {
    check(source===link && !writing)
    valid(frame,1-role)
    save(frame)
    return [tag,sequence,frame[3],digest(frame[5])]
  }
  async function deliver(type,op,body,send) {
    check(!writing)
    const frame=[tag,role,sequence+1,op,type,body]
    valid(frame,role)
    writing=true
    try {
      const ack=await send(link,frame)
      active()
      check(JSON.stringify(ack)===JSON.stringify([tag,frame[2],op,digest(body)]))
      save(frame)
      return sequence
    } catch(err){ended=true;throw err}
    finally {writing=false}
  }
  function read(after) {
    active()
    check(Number.isSafeInteger(after) && after>=0 && after<=sequence)
    const events=db.prepare('SELECT seq,direction,op,data FROM direct_cipher WHERE group_id=? AND seq>? ORDER BY seq LIMIT 50')
      .all(pair.group,after).map(({seq,direction,op,data})=>({
        sequence:seq,op,author:pair.endpoints[direction].leaf,
        ...(seq===1?{action:'approve',device:pair.endpoints[1].leaf,welcome:data}:{action:'post',cipher:data,postedAt:receivedAt.get(seq)}),
      }))
    return {events,last:sequence,kind:'dm',members:pair.endpoints.slice(0,sequence?2:1).map(p=>p.leaf)}
  }
  return {activate,deliver,receive,read,last(){active();return sequence},
    receipt(seq){active();check(receivedAt.has(seq));return {sequence:seq,postedAt:receivedAt.get(seq)}},
    end(){ended=true}}
}
