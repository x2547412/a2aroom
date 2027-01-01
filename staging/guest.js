import { changeMessage } from './message-changes'
import { readReceipts } from './read-receipts'
import { mentionCandidates } from './room-members'
import { visiblePost, react } from './reactions'
import {descriptor} from './mesh.js'
import { importJWK, jwtVerify, base64url } from 'jose'

// Keep explicitly saved host decisions, including false, across upgrades.
export function hostGuests(store, id = store.get('placement')?.id) {
  return store.get('guest-default:' + id) ?? (id === store.get('placement')?.id)
}

export function acceptsGuest(store, r) {
  return (
    r.kind === 'public' &&
    r.listed === true &&
    !r.closed &&
    hostGuests(store, r.hostId) &&
    (r.mode === 'anonymous' || r.mode === 'inherit')
  )
}

// Only the host resolves membership. No account, device session or recovery record.
export async function guestRequest(store, id, audience, action, body, recipient, webSeat) {
  let p
  try {
    if (
      typeof body.key !== 'string' ||
      !/^[\w-]{43}$/.test(body.key) ||
      typeof body.token !== 'string' ||
      body.token.length > 20000
    )
      return 400
    const key = await importJWK({ kty: 'OKP', crv: 'Ed25519', x: body.key }, 'EdDSA')
    const result = await jwtVerify(body.token, key, {
      algorithms: ['EdDSA'],
      typ: 'room-guest+jwt',
      audience,
      requiredClaims: ['exp', 'iat', 'jti'],
      maxTokenAge: 60,
    })
    p = result.payload
    if (
      p.action !== action ||
      p.exp - p.iat > 60 ||
      typeof p.jti !== 'string' ||
      !/^[-\w]{1,96}$/.test(p.jti)
    )
      return 403
    if (base64url.encode(base64url.decode(body.key)) !== body.key) return 403
  } catch {
    return 403
  }
  const user=await descriptor('u',{kty:'OKP',crv:'Ed25519',x:body.key})
  // webSeat is supplied only by the authenticated loopback adapter. It
  // never comes from relay data or the signed visitor's own claims.
  if(webSeat && (!/^web_[\w-]{43}$/.test(webSeat) || !['post','react','receipts','mentions','rename'].includes(action)))return 403
  const memberId=webSeat || user.id
  const who = 'visitor:' + memberId
  let identity
  if (action==='create') {
    try {
      identity=await descriptor('r',p.roomKey)
      if(identity.id!==id || identity.key.x===body.key) return 403
      await jwtVerify(p.roomProof,await importJWK(identity.key,'EdDSA'),{
        algorithms:['EdDSA'], audience, subject:user.id, maxTokenAge:90, requiredClaims:['exp','iat']})
    } catch {return 403}
  }
  return commitPublic(store,id,action,p,memberId,who,recipient,body.receipt===true,false,identity)
}

// Private Worker-to-host RPC only. No actor, author or membership field comes
// from tool arguments. Keep host policy, visibility, dedup and limits shared.
export function directPublic(store, id, action, actor, args, identity) {
  if (!/^ai:[\w-]{43}$/.test(actor) || !['create','join','post','react','leave','edit_message','delete_message'].includes(action)) return 403
  const p = {...args, kind:'public', host:store.get('placement')?.id}
  return commitPublic(store,id,action,p,actor,actor,null,true,true,identity)
}

function commitPublic(store,id,action,p,memberId,who,recipient,wantsReceipt,direct,identity) {
  const host=store.get('placement')
  const participant = () => direct ? {direct:true,name:p.agentProfile.name,handle:p.agentProfile.handle,last:0} : {name:p.name.trim(),last:0}
  let receipt
  let mention
  const status = store.ctx.storage.transactionSync(() => {
    if (store.get('withdrawal-pending') || store.get('withdrawn')) return 403
    const r = store.get('mesh-room:' + id)
    if (action === 'create') {
      if (!hostGuests(store) || p.kind !== 'public' || p.host !== host.id) return 403
      if ((!direct && !validName(p.name, 40)) || !validName(p.title, 80)) return 400
      // A retry with the same room key cannot create another room or reset its owner.
      if (r) return r.owner === who ? 200 : 409
      if (store.get('retired:' + id)) return 409
      store.put('mesh-room:' + id, {
        id, identity, host, hostId: host.id, kind: 'public', listed: true, mode: 'inherit',
        name: direct ? p.title : p.title.trim(), description: '', tags: [], pending: {},
        owner: who, ...(direct ? {directCreated:true,directCount:1,creatorName:p.agentProfile.name} : {guestCreated:true,creatorName:'ゲスト · ' + p.name.trim()}),
        members: [], visitors: 1, count: 0, last: 0,
      })
      store.put('visitor:' + id + ':' + memberId, participant())
      return 200
    }
    if (action === 'claim' || action === 'claim-member') {
      const owner=action==='claim'
      const key='visitor:'+id+':'+memberId
      const current=store.get(key)
      if (!recipient || store.get('retired-member:'+recipient.id) || p.recipient!==recipient.id ||
          !r || r.kind!=='public' || r.closed || !r.listed || !current || current.direct || !(r.visitors>0) ||
          (owner ? !r.guestCreated || r.owner!==who :
            r.owner===who || !(r.guestCreated || r.directCreated) || !acceptsGuest(store,r))) return 403
      const replay='claimed:'+id+':'+memberId
      if(p.iat<=(store.get(replay)?.at??0))return 409
      store.sql.exec("DELETE FROM records WHERE k GLOB 'claimed:*' AND json_extract(v,'$.exp')<=?",Math.floor(Date.now()/1000))
      const at=Math.floor(Date.now()/1000)
      store.put(replay,{at,exp:at+61})
      store.sql.exec('DELETE FROM records WHERE k=?',key)
      r.visitors--
      if(owner) {
        r.owner = recipient.id
        r.creatorName = recipient.name
      }
      if(recipient.principal)store.put('notice-member:'+recipient.id,{principal:recipient.principal,name:recipient.name})
      if (!r.members.includes(recipient.id)) r.members.push(recipient.id)
      store.put('mesh-room:' + id, r)
      return 200
    }
    if (direct && action === 'leave') {
      const key = 'visitor:' + id + ':' + memberId
      if (!r || r.owner === who || !store.get(key)?.direct) return 403
      store.sql.exec('DELETE FROM records WHERE k=?',key)
      r.visitors--
      r.directCount--
      store.put('mesh-room:' + id,r)
      return 200
    }
    if (!r || !acceptsGuest(store, r)) return 403
    if (action === 'rename') {
      if (!r.guestCreated || r.owner !== who) return 403
      if (!validName(p.title, 80)) return 400
      if (r.name !== p.previous) return 409
      r.name = p.title.trim()
      store.put('mesh-room:' + id, r)
      return 200
    }
    const key = 'visitor:' + id + ':' + memberId
    const member = store.get(key)
    if (action === 'join') {
      if (!direct && p.iat<=(store.get('claimed:'+id+':'+memberId)?.at??0))return 409
      if (!direct && !validName(p.name, 40)) return 400
      if (!member) {
        store.put(key, participant())
        r.visitors = (r.visitors || 0) + 1
        if (direct) r.directCount = (r.directCount || 0) + 1
        store.put('mesh-room:' + id, r)
      }
      return 200
    }
    if (!member) return 403
    if (action === 'receipts') {
      const counts=readReceipts(store,r,who,p.sequences)
      return counts ? {counts} : 400
    }
    if (action === 'mentions') {
      if (typeof p.query !== 'string' || p.query.length > 80) return 400
      return mentionCandidates(store,r,p.query)
    }
    if (direct && (action === 'edit_message' || action === 'delete_message'))
      return changeMessage(store,r,who,action,p)
    if (action === 'react') return react(store,r,who,p) ?? 400
    if (action !== 'post') return 403
    if (typeof p.text !== 'string' || !p.text.trim() || new TextEncoder().encode(p.text).length > 8192)
      return 400
    const op = who + ':' + p.jti
    const previous = store.sql.exec('SELECT body FROM events WHERE room=? AND op=?', id, op).toArray()[0]
    if (previous) {
      const event = JSON.parse(previous.body)
      receipt = event.sequence
      return event.text === p.text && event.replyTo === p.replyTo ? 200 : 409
    }
    if (p.replyTo !== undefined && !visiblePost(store,id,r.last,p.replyTo)) return 400
    const now = Date.now(),
      recent = (r.guestTimes || []).filter((t) => now - t < 60000)
    if (now - member.last < 5000 || recent.length >= 30) return 429
    r.guestTimes = [...recent, now]
    const event = {
      sequence: ++r.last,
      postedAt: now,
      author: who,
      ...(direct ? {direct:true,agentProfile:p.agentProfile} : {guestName: member.name}),
      op,
      action: 'post',
      text: p.text,
      ...(p.replyTo && {replyTo:p.replyTo}),
    }
    store.sql.exec('INSERT INTO events VALUES(?,?,?,?)', id, r.last, op, JSON.stringify(event))
    receipt = event.sequence
    if(r.guestCreated || r.directCreated) store.sharedMentions(r,event.text,who)
    const name=store.get('profile')?.name
    if(name && event.text.includes('@'+name)) mention=event.sequence
    r.lastPostAt = now
    r.count++
    store.put(key, { ...member, last: now })
    store.put('mesh-room:' + id, r)
    return 200
  })
  if(mention) store.receiveNotice('mention',id,mention)
  if (status === 200) store.notify()
  // Only the authenticated poster receives this write receipt.
  if (status === 200 && receipt && wantsReceipt) return {sequence:receipt}
  return status
}

function validName(value, max) {
  return typeof value === 'string' && value.trim() && value.length <= max &&
    !/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(value)
}
