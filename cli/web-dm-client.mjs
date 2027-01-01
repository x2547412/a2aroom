// This adapter uses the same OpenMLS state machine as the official app. Only
// signed same-origin requests cross the independent web boundary.
import { dmAddress } from '../ui/dm-address.js'
import { beginNamedDM, prepareDMKey, privateRoom, replenishDM } from '../ui/private.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const leaf = /^w_[a-zA-Z0-9_-]{43}$/
const localHandle = /^@dm_[a-zA-Z0-9_-]{24}$/
const accountStore = userId => 'independent-dm-mls:' + userId
export const vaultStore = userId => 'independent-dm-vault:' + userId
const lockEvent = 'independent-dm-lock'

export function lockIndependentDM(userId) {
  if (!userId) return
  window.dispatchEvent(new CustomEvent(lockEvent, { detail: userId }))
  if (typeof BroadcastChannel !== 'undefined') {
    const channel = new BroadcastChannel(lockEvent)
    channel.postMessage(userId)
    channel.close()
  }
}

export function watchLock(userId, lock) {
  const channel = typeof BroadcastChannel !== 'undefined' && new BroadcastChannel(lockEvent)
  const local = event => { if (event.detail === userId) lock() }
  if (channel) channel.onmessage = event => { if (event.data === userId) lock() }
  window.addEventListener(lockEvent, local)
  return () => {
    if (channel) channel.close()
    window.removeEventListener(lockEvent, local)
  }
}

// Logout retains encrypted local MLS state so the same device can come back.
// Account deletion must erase this browser's store, including unspent packages.
export async function eraseIndependentDM(userId) {
  if (!UUID.test(userId)) throw Error('400')
  lockIndependentDM(userId)
  await Promise.all([accountStore(userId),vaultStore(userId)].map(name => new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(Error('409'))
  })))
}

function check(condition) {
  if (!condition) throw Error('403')
}

function validate(home) {
  check(leaf.test(home.me) && typeof home.enabled === 'boolean' && localHandle.test(home.dmHandle) &&
    Array.isArray(home.rows) && (home.enabled || home.rows.length === 0) &&
    Array.isArray(home.blocked) && home.blocked.every(handle => localHandle.test(handle)))
  // An inbox from before the update cannot safely resolve or display names.
  if (!home.address) throw Error('503')
  const addresses = new Set()
  function uniqueAddress(address) {
    check(address && dmAddress(address) === address && !addresses.has(address))
    addresses.add(address)
  }
  uniqueAddress(home.address)
  check(home.blockedAddresses && typeof home.blockedAddresses === 'object' &&
    !Array.isArray(home.blockedAddresses) && Object.keys(home.blockedAddresses).length === home.blocked.length)
  for (const partner of home.blocked) uniqueAddress(home.blockedAddresses[partner])
  if(home.device)check(UUID.test(home.device) && !home.dmStock)
  const partners = new Set()
  for (const row of home.rows) {
    check(UUID.test(row.id) && UUID.test(row.intro?.id) && row.kind === 'dm' &&
      localHandle.test(row.partner) && row.partner !== home.dmHandle &&
      !partners.has(row.partner) && !home.blocked.includes(row.partner) && !row.closed &&
      row.self === home.me && leaf.test(row.target) && typeof row.owner === 'boolean' &&
      typeof row.intro.waiting === 'boolean' && Number.isSafeInteger(row.timelineVersion) &&
      row.timelineVersion >= 0 && row.last === Math.max(0, row.timelineVersion - 1) &&
      row.members.every(id => leaf.test(id)) && row.members[0] !== row.target &&
      (row.owner ? row.members[0] === home.me : row.target === home.me))
    const links=row.links || []
    check(Array.isArray(links) && links.length<=16 &&
      links.every((l,i)=>UUID.test(l.device) && row.members.includes(l.author) &&
        Number.isSafeInteger(l.sequence) && l.sequence>(links[i-1]?.sequence || 1) && l.sequence<=row.timelineVersion) &&
      new Set(links.map(l=>l.device)).size===links.length)
    if(home.device)check(links.some(l=>l.device===home.device && l.author===home.me))
    if (row.messageCount !== undefined) {
      check(Number.isSafeInteger(row.messageCount) && row.messageCount>=0 && row.messageCount<=row.last &&
        (!row.intro.waiting || row.messageCount===row.last))
      row.last=row.messageCount
    }
    if (!row.timelineVersion) {
      check(row.owner && row.members.length === 1 && row.pending.length === 1 && row.pending[0] === row.target)
    } else check(row.members.length === 2 && row.members[1] === row.target && !row.pending.length)
    uniqueAddress(row.partnerAddress)
    partners.add(row.partner)
  }
  return home
}

export function independentDM(api, userId, session, onLock, guest=false) {
  check(UUID.test(userId) && session && (!guest || session===userId))
  let onTimeline
  let me, self, stopped = false, rooms = new Map()
  const assertActive = () => { if (stopped) throw Error('401') }
  const storage = {
    dbName: accountStore(userId),
    verifyDMGroup(room, status, sequence) {
      assertActive()
      const expected=rooms.get(room.id)
      check(expected && expected.intro.id===room.intro?.id && expected.owner===room.owner)
      const enrolled=(expected.links || []).filter(l=>l.sequence<=sequence)
      const members=['owner',expected.target,...enrolled.map(l=>l.device)]
      check(status.active && status.memberCount===members.length &&
        Object.keys(status.members).length===members.length &&
        members.every(id=>Object.hasOwn(status.members,id)) &&
        new Set(members.map(id=>status.members[id].public)).size===members.length)
    },
    verifyInbound(room,event) {
      const row=rooms.get(room.id)
      const links=row.links || []
      if(event.action==='link') {
        check(links.some(l=>l.sequence===event.sequence && l.device===event.device && l.author===event.author) &&
          event.sponsor===(event.author===row.members[0]?'owner':row.target))
      } else {
        check(event.action==='post' && (event.leaf || event.author)!==me && row.members.includes(event.author) &&
          (!event.leaf || links.some(l=>l.sequence<event.sequence && l.device===event.leaf && l.author===event.author)))
      }
    },
    async readDMReceipt(id, body) {
      // Lost HTTP response, possibly to the fifth pre-consent message. Only
      // a byte-identical accepted frame can complete it. Never retransmit.
      const {events} = await call('read/' + id, {after:body.after})
      const event = events[0]
      if (event?.action === 'post' && event.sequence === body.after + 1 && event.author === self && (event.leaf || event.author)===me &&
          event.op === body.ID && event.cipher === body.cipher && !!event.reaction === !!body.reaction)
        return {sequence:event.sequence, postedAt:event.postedAt}
      return null
    },
  }
  async function call(path, body = {}) {
    assertActive()
    try {
      const result = await api(guest?'browser-dm':'dm', { path, body }, false, session)
      assertActive()
      if (path === 'home') {
        validate(result)
        me ??= result.device || result.me
        self ??= result.me
        check(me === (result.device || result.me) && self===result.me)
        rooms = new Map(result.rows.map(r => [r.id, r]))
        onTimeline?.(result)
      } else if (path.startsWith('read/')) {
        const row = rooms.get(path.slice(5))
        check(row && result.kind === 'dm' && !result.viewerTargets &&
          Array.isArray(result.events) && result.events.length <= 50 &&
          Number.isSafeInteger(result.last) && result.last >= body.after + result.events.length &&
          (result.last === body.after || result.events.length))
        for (const event of result.events) {
          check(event.sequence === 1
            ? event.action === 'approve' && event.device === row.target && event.author === row.members[0]
            : event.action==='link' ? UUID.test(event.device) && typeof event.commit==='string' && typeof event.signature==='string'
            : event.action === 'post' && row.members.includes(event.author) && (event.reaction===undefined || event.reaction===true) && typeof event.cipher === 'string')
        }
      }
      return result
    } catch (error) {
      const status = String(error.status || error.message)
      // A late response to a suspended tab is stale, not a revocation of
      // the fresh client that may already be visible again.
      if (!stopped && (status === '401' || (path === 'home' && status === '403'))) {
        stopped = true
        onLock(status)
      }
      // The shared MLS client recognizes definite rejections by numeric message.
      throw Error(status)
    }
  }
  const home = () => call('home')
  async function enable() {
    check(window.isSecureContext && navigator.locks && window.crypto?.subtle && window.indexedDB)
    await prepareDMKey()
    const current = await home()
    await replenishDM(call, me, current, storage)
    const ready = await home()
    check(ready.enabled)
    return ready
  }
  async function active(id) {
    const row = (await home()).rows.find(r => r.id === id)
    check(row)
    return row
  }
  async function send({ id, partner, text, op, reaction }) {
    if (reaction) check(id)
    const maxBytes = reaction && text.startsWith('[change:v1:') ? 8192+64 : 8192
    if (!text.trim() || new TextEncoder().encode(text).length > maxBytes || !UUID.test(op)) throw Error('400')
    let destination
    if (!id) {
      destination = dmAddress(partner)
      if (!destination) throw Error('400')
      const current = await home()
      check(!current.device && current.enabled && current.address !== destination)
      const contact = current.rows.find(r => r.partnerAddress === destination) ||
        await beginNamedDM(call, me, { kind:'dm', partner:destination }, storage)
      id = contact.id
      partner = contact.partner
    }
    const row = await active(id)
    check(row.partner === partner && (!destination || row.partnerAddress === destination))
    // A lost response after create may leave the initial Welcome unsent.
    if (row.owner && row.pending.length) {
      await privateRoom(call, me, row, 'approve', {device:row.target, automatic:true}, storage)
    }
    check(!row.intro.waiting || (row.owner && !reaction))
    let log
    try {
      log = await privateRoom(call, me, row, 'post', { ID:op, Text:text, reaction }, storage)
    } catch (error) {
      if (['400','401','403','404','409','429'].includes(error.message)) throw error
      log = await privateRoom(call, me, await active(id), 'preview', {}, storage)
      if (!log.some(m => m.author === self && m.op === op)) throw error
    }
    assertActive()
    return {id, log}
  }
  async function accept(id) {
    const row = await active(id)
    check(!row.owner && row.intro.waiting)
    // Consume the encrypted introduction before granting permission to continue.
    const log = await privateRoom(call, me, row, 'preview', {}, storage)
    check(log.length > 0)
    await call('consent/' + id)
  }
  return {
    call, storage, home, enable, send, accept,
    watchTimeline(listener) {
      check(!guest)
      onTimeline=listener
      return () => { if(onTimeline===listener)onTimeline=null }
    },
    stop: () => { stopped = true; onTimeline=null },
    topUp: current => replenishDM(call, me, current, storage),
    async open(row) {
      // A preview cannot send a pending outgoing frame, create an MLS group,
      // or register a read receipt. Never replay a write in a poll.
      if (row.owner && row.pending.length) return []
      const log = await privateRoom(call, me, row, 'preview', {}, storage)
      assertActive()
      return log
    },
  }
}
