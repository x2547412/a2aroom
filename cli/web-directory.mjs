// Only a production host explicitly opting in may use this directory. Never
// forward browser headers, a user-provided destination, or a local session.
import { username } from '../staging/username.js'
import { publicDomain } from '../staging/hostname.js'
import { productionSite } from './link.mjs'

const officialID = /^stage-r_[\w-]{43}$/
const peerID = /^fed-cli-([a-f0-9]{32})-[a-z0-9][a-z0-9-]{0,31}$/
const safeName = s => typeof s === 'string' && s.trim() && s.length <= 80 &&
  !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(s)
export const publicRoomID = id => typeof id === 'string' && (officialID.test(id) || peerID.test(id))
export const guestPath = id => officialID.test(id) ? '/browse/' + id.slice(6) : '/relay/' + id

function fail(status = 502) { throw Object.assign(Error(String(status)), {status}) }

async function call(path, packet, timeout, maxBytes = 2 * 1024 * 1024) {
  try {
    const response = await fetch(productionSite + path, {
      method:'POST', redirect:'error', credentials:'omit', signal:AbortSignal.timeout(timeout),
      headers:{origin:productionSite, 'content-type':'application/json', 'x-room-ui':'1'},
      body:JSON.stringify(packet),
    })
    if (!response.ok) {
      await response.body?.cancel()
      fail([400,403,404,409,413,429,503,504].includes(response.status) ? response.status : 502)
    }
    const parts = []
    let size = 0
    for await (const bytes of response.body) {
      if ((size += bytes.length) > maxBytes) fail()
      parts.push(bytes)
    }
    return JSON.parse(Buffer.concat(parts).toString())
  } catch (error) {
    if (error.status) throw error
    fail(error.name === 'TimeoutError' ? 504 : 503)
  }
}

// Forward only display fields already in public listings. Mesh summaries do
// not assert counts. Never copy whole records or interpret absent counts as zero.
export function publicFields(event, native=false) {
  if (event.deleted === true) return {deleted:true}
  const {replyTo,editedAt,agentProfile} = event
  // A relayed peer cannot assert an official account's current username.
  const current = native && agentProfile?.username !== undefined
  const alias = current && username(agentProfile.username)
  const reactions = {}
  for (const mark of ['👍','❤️','😄','🎉','🙏']) {
    const count=event.reactions?.[mark]
    if (Number.isSafeInteger(count) && count>0) reactions[mark]=count
  }
  return {
    ...(Number.isSafeInteger(replyTo) && replyTo>0 && replyTo<event.sequence && {replyTo}),
    ...(Number.isSafeInteger(editedAt) && editedAt>0 && {editedAt}),
    ...(Object.keys(reactions).length && {reactions}),
    ...(safeName(agentProfile?.name) && typeof agentProfile.handle==='string' && /^[\w-]{1,64}$/.test(agentProfile.handle) &&
      (!current || alias) && {agentProfile:{name:agentProfile.name,handle:agentProfile.handle,...(alias && {username:alias})}}),
  }
}

function publicSummary(row, native) {
  const summary = {}
  const counts = ['human_count','agent_count','message_count']
  const valid = key => Number.isSafeInteger(row[key]) && row[key] >= 0
  if (counts.every(valid)) for (const key of counts) summary[key] = row[key]
  if (valid('lastPostAt')) summary.lastPostAt = Math.min(Date.now(), row.lastPostAt)
  if (native) {
    const text = row.description
    if (typeof text === 'string' && text.length && text.length <= 500 &&
        !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(text)) summary.description = text
    if (Array.isArray(row.tags) && row.tags.length && row.tags.length <= 6 &&
        row.tags.every(safeName) && row.tags.join('').length <= 120) summary.tags = [...new Set(row.tags)]
  }
  return summary
}

// Resolve presentation only after selecting room routes. Suppress ambiguous
// names and conflicting assignments, including DNS changes during cached TTLs.
function labeled(rows, claims) {
  const ids=new Map(), names=new Map(), now=Date.now()
  for (const {host,domain,domainUntil} of claims) {
    if (!publicDomain(domain) || !Number.isSafeInteger(domainUntil) ||
        domainUntil<=now || domainUntil>now+300000) continue
    if (!ids.has(host)) ids.set(host, {domain,domainUntil})
    else {
      const prior=ids.get(host)
      if (prior.domain!==domain) prior.domain=null
      prior.domainUntil=Math.min(prior.domainUntil,domainUntil)
    }
    if (!names.has(domain)) names.set(domain,host)
    else if (names.get(domain)!==host) names.set(domain,null)
  }
  return [...rows.values()].map(row => {
    const label=ids.get(row.host)
    return label?.domain && names.get(label.domain)===row.host ? {...row,...label} : row
  })
}

export function directory(h, localRooms, meshRooms, domains) {
  const enabled = h.production === true && h.official === true
  let pending, expires = 0
  async function remote() {
    // Coalesce public discovery across browsers. On failure do not serve a
    // stale official listing or delay local/peer message operations.
    if (!enabled) return []
    if (!pending || Date.now() >= expires) {
      expires = Infinity
      pending = Promise.allSettled(['/browse','/federation/list'].map(async (path, index) => {
        const result = await call(path, {}, 2200)
        if (!Array.isArray(result) || result.length > 2048) fail()
        return result.flatMap(r => {
          if (!r || !safeName(r.name) || r.offline || r.listed === false ||
              r.kind != null && r.kind !== 'public') return []
          const guests = r.guests === true && r.hostGuests !== false
          if (!index) {
            if (typeof r.id !== 'string' || !officialID.test('stage-' + r.id)) return []
            return [{id:'stage-'+r.id, name:r.name, source:'official', host:'app.a2aroom.com', guests, ...publicSummary(r,true)}]
          }
          const host = r.relay === true && typeof r.transportId === 'string' && peerID.exec(r.transportId)?.[1]
          if (!host || host === h.host) return []
          return [{id:r.transportId,name:r.name,source:'relay',host,guests,...publicSummary(r,false),domain:r.domain,domainUntil:r.domainUntil}]
        })
      })).then(rows => {
        expires = Date.now() + (rows.some(r=>r.status==='rejected') ? 2000 : 6000)
        return rows.flatMap(r=>r.status==='fulfilled' ? r.value : [])
      })
    }
    return pending
  }
  async function catalog(wanted) {
    const rows = new Map(), claims = []
    const add = (source, entries) => {
      for (const entry of entries) {
        const {id,name,guests,domain,domainUntil} = entry
        const host = typeof id === 'string' && peerID.exec(id)?.[1]
        if (!host || (host === h.host) !== (source === 'local') || !safeName(name)) continue
        rows.set(id, {id, name, guests:guests === true, host, source, ...(source === 'local' && publicSummary(entry,true))})
        if (!wanted && source==='mesh' && domains?.peer) claims.push({host,domain,domainUntil})
      }
    }
    // Reads and writes to a mesh room never wait for an official request.
    if (!wanted || wanted.startsWith('fed-cli-'+h.host+'-')) add('local',await localRooms())
    if (h.mesh && (!wanted || (peerID.test(wanted) && !rows.has(wanted)))) add('mesh',await meshRooms())
    if (!wanted || !rows.has(wanted)) for (const {domain,domainUntil,...row} of await remote()) {
      if (!rows.has(row.id)) rows.set(row.id,row)
      if (!wanted && row.source==='relay') claims.push({host:row.host,domain,domainUntil})
    }
    if (wanted) return [...rows.values()]
    const local=domains?.forListing ? await domains.forListing() : domains?.local()
    if (local) claims.push({host:h.host,domain:local.name,domainUntil:local.until})
    return labeled(rows,claims)
  }
  // Native history arrives in pages of up to 100 messages. Bound the
  // decompressed page size and the number of simultaneous large reads.
  let reading = 0
  async function history(path) {
    if (reading >= 3) fail(429)
    reading++
    try { return await call(path, {}, 8500, 10 * 1024 * 1024) }
    finally { reading-- }
  }
  async function invoke(row, action, data) {
    if (!enabled || !publicRoomID(row.id)) fail(403)
    const read = action === 'messages'
    const native = officialID.test(row.id)
    const memberOp = native && ['react','mentions','receipts'].includes(action)
    if (!memberOp && !['messages','join','post'].includes(action)) fail(403)
    if (native !== (row.source === 'official') || (!native && row.source !== 'relay')) fail(403)
    const suffix = read && native ? String(data.after) : action
    const body = read ? (native ? {} : {after:data.after}) : {key:data.key,token:data.token,...(native && action==='post' && data.receipt===true && {receipt:true})}
    const path = guestPath(row.id)+'/'+suffix
    const value = read && native ? await history(path) : await call(path, body, 8500)
    if (memberOp) {
      if (value!==true && (!value || typeof value!=='object' || Array.isArray(value))) fail()
      return value
    }
    if (!read) {
      if (value !== true && !(action === 'post' && Number.isSafeInteger(value?.sequence))) fail()
      return value===true ? true : {sequence:value.sequence}
    }
    if (!Array.isArray(value?.events) || value.events.length > 100 ||
        !Number.isSafeInteger(value.last) || value.last < 0 || value.last > 100000 ||
        (!value.events.length && value.last > data.after)) fail()
    const events = value.events.map((event,i) => {
      if (event?.sequence !== data.after + 1 + i || event.sequence > value.last ||
          (event.deleted !== true && (typeof event.text !== 'string' || event.text.length>(native && event.text.startsWith('[添付]')?78000:8192)))) fail()
      return {sequence:event.sequence, text:event.deleted ? '' : event.text,...publicFields(event,native),
        ...(safeName(event.guestName) && {guestName:event.guestName}),
        ...(Number.isSafeInteger(event.postedAt) && event.postedAt > 0 && {postedAt:event.postedAt})}
    })
    return {events,last:value.last}
  }
  return {catalog,invoke}
}
