import {browser,guardBrowser,incoming,excluded,blockedPair,waitingOff,preference,flagDM} from './browser-policy.js'
import {ownerViewer,agentViewer,disclosures,clearRoomViewers,encryptionTargets,storeViewerCopies} from './viewers.js'
import { inboxSummary } from './inbox'
import { recordAgentTransfer } from './payments.js'
import { readAgentArchive, writeAgentArchive } from './agent-archive'
import {linkDevice,side} from './device-link.js'
// Private directory and inbox index, used only by the dedicated DM object.
// Account sessions and signed guest requests use disjoint identity namespaces.
const requireDM = (ok, status = 403) => {
  if (!ok) throw new Response(null, { status })
}

// Same limits as public guest posts. Apply after deduplication inside
// the transaction so rejected writes never consume a sequence number.
function limit(store, key, interval, count) {
  const now = Date.now()
  const recent = (store.get(key) || []).filter(t => now-t < 60000)
  requireDM(recent.length < count && (!recent.length || now-recent.at(-1) >= interval),429)
  store.put(key,[...recent,now])
}

const guest = id => id.startsWith('g_')
const accepts = (store,id) => store.get('accept-guest-dm:'+id) ?? true
import {address} from './mesh.js'
// Only single-use MLS KeyPackages are published. With backup enabled the
// private half is sealed by the client for its linked browsers. Reserve in the same
// transaction as room creation; a retry must never consume a second package.
const reserveSize = 8
function stock(store, handle) {
  const saved = store.get('dm-stock:'+handle)
  if (!saved) return {version:'initial', keys:[]}
  return Date.now()<saved.until ? saved : {version:saved.version, keys:[]}
}
function reserveIntro(store, target, pool) {
  const key = pool.keys.shift()
  if (key.wrapped) store.put('dm-wrap:'+target+':'+key.id,{generation:pool.generation,wrapped:key.wrapped})
  store.put('dm-stock:'+target, {...pool,version:crypto.randomUUID()})
  return {
    target: pool.device,
    pending: {[pool.device]:key.package},
    intro: {id:key.id,waiting:true},
  }
}

// Only an unanswered guest invitation has no existing MLS group. Its sender
// can finish the usual Welcome handshake on reconnect once a key is available.
// Never change an accepted, closed, blocked or already negotiated channel.
function resumeInvitation(store, room, blocked) {
  if (!room.guestDM || room.closed || room.intro || room.target || room.last!==0 ||
      room.count!==0 || room.members.length!==1 || room.members[0]!==room.owner ||
      Object.keys(room.pending).length) return
  const {sender, recipient} = room
  if (store.get('guest-request:'+sender+':'+recipient)!==room.id ||
      (guest(sender) && !accepts(store,recipient))) return
  const keys = stock(store,recipient)
  if (!keys.keys.length || blocked.includes(keys.device) ||
      (store.get('dm-denied:'+recipient)||[]).includes(room.owner)) return
  Object.assign(room,reserveIntro(store,recipient,keys))
  store.put('mesh-room:'+room.id,room)
}

function replenish(store,handle,who,body) {
  const current=stock(store,handle)
  if (current.version!==body.version) return {data:false}
  if(body.generation) {
    requireDM(body.keys?.length===reserveSize)
    current.keys=[]
    delete current.until
  } else requireDM(!current.generation && (!current.keys.length || current.device===who))
  requireDM(Array.isArray(body.keys) && body.keys.length && body.keys.length+current.keys.length<=reserveSize,400)
  const keys=[...current.keys]
  for (const item of body.keys) {
    requireDM(typeof item?.id==='string' && /^[a-f0-9-]{36}$/.test(item.id) &&
      typeof item.package==='string' && item.package.length<24000 && item.package.length%4===0 && /^[A-Za-z0-9+/]+={0,2}$/.test(item.package) &&
      atob(item.package).startsWith('\x00\x01'),400)
    requireDM(!store.get('dm-used-key:'+handle+':'+item.id),409)
    store.put('dm-used-key:'+handle+':'+item.id,true)
    if(body.generation) requireDM(typeof item.wrapped==='string' && item.wrapped.startsWith('eyJ') && item.wrapped.length<32000,400)
    keys.push({id:item.id,package:item.package,...(body.generation && {wrapped:item.wrapped})})
  }
  store.put('dm-stock:'+handle,{device:who,keys,generation:body.generation,version:crypto.randomUUID(),until:current.until || Date.now()+7*86400000})
  return {data:true}
}
export function direct(store, principal, device, path, body, blocked, fresh, prepared) {
  const handle=device.userId
  if(device.browser) {
    guardBrowser(store,principal,device,path,body)
  } else if (device.guest) {
    requireDM(!principal && handle === device.id && /^g_[\w-]{43}$/.test(handle))
    requireDM(!('Text' in body || 'text' in body))
    if ('payment' in body) {
      // A browser guest has no registered MCP handle, even with a valid signature.
      requireDM(path.startsWith('post/') && body.payment && device.agentHandle &&
        store.get('agent-dm:'+device.agentHandle)===handle && store.get('dm-agent:'+handle)===device.agentHandle)
      device={...device,payer:device.agentHandle}
    }
    if (path==='bind') {
      const alias = device.agentHandle
      requireDM(alias && alias===body.handle)
      const registered = store.get('agent-dm:'+alias)
      const previous = store.get('dm-agent:'+handle)
      requireDM((!registered || registered===handle) && (!previous || previous===alias),409)
      if (!registered) {
        store.put('agent-dm:'+alias,handle)
        store.put('dm-agent:'+handle,alias)
        store.put('guest-dm:'+handle,true)
      }
      return {data:{handle:alias}}
    }
    const alias = store.get('dm-agent:'+handle)
    if (path==='backup') {
      requireDM(alias && alias===device.agentHandle && store.get('agent-dm:'+alias)===handle)
      return writeAgentArchive(store,alias,body)
    }
    if (alias && !['home','read','package'].includes(path.split('/')[0])) {
      const {version} = readAgentArchive(store,alias,{})
      if (version) requireDM(alias===device.agentHandle && version===body.archiveVersion, 412)
      delete body.archiveVersion
    }
    if (/^(pair|unpair|(?:viewers|propose|allow|withdraw)\/r_[\w-]{43})$/.test(path))
      return agentViewer(store,device,path,body,prepared)
    if (!store.get('guest-dm:'+handle)) {
      requireDM(path==='home')
      store.put('guest-dm:'+handle,true)
    }
    if (path==='create') requireDM(Object.keys(body).every(k=>k==='partner'||k==='intro'))
  } else {
    requireDM(!store.get('retired-member:'+handle) && !browser(store,handle))
    requireDM(principal && /^u_[\w-]{43}$/.test(handle))
    const bound=store.get('principal:'+handle)
    requireDM(!bound || bound===principal)
    if (!bound) {
      store.put('principal:'+handle, principal)
      store.put('handle:'+principal, handle)
    }
    if (path.startsWith('viewer/')) return ownerViewer(store,device,path,body,prepared)
    if (path==='guest-dm-policy') {
      requireDM(typeof body.enabled==='boolean',400)
      store.put('accept-guest-dm:'+handle,body.enabled)
      return {change:true}
    }
  }
  if(!device.guest && ['guest-incoming','dm-block','dm-unblock'].includes(path))return preference(store,handle,path,body)
  let who = device.id
  if (path==='stock') {
    requireDM(!body.generation)
    return replenish(store,handle,who,body)
  }
  if(path==='linked-stock') {
    requireDM(!device.guest && device.archive===body.generation)
    return replenish(store,handle,who,body)
  }
  if (path === 'home') {
    const pool=stock(store,handle)
    const remaining=pool.device && pool.device!==who ? 0 : reserveSize-pool.keys.length
    const dmStock=!pool.generation && remaining ? {remaining,version:pool.version} : null
    if (!device.guest) {
      const denied=store.get('dm-denied:'+handle) || []
      if (JSON.stringify(denied)!==JSON.stringify(blocked)) store.put('dm-denied:'+handle,blocked)
    }
    const rows = [], invites = [], waiting=[]
    const dmPool=!device.guest && device.backup ? {
      generation:pool.generation,version:pool.version,count:pool.keys.length,waiting,
    } : undefined
    for (const id of store.all('inbox:' + handle + ':')) {
      const r = store.get('mesh-room:' + id)
      if(r.dmBlocked || waitingOff(store,r) || (device.browser && (!r.intro || r.closed)))continue
      const who=side(r,device.id)
      const owner = r.sender === handle && r.owner === who
      // A published stock identifies an intro-capable sender device.
      if (owner && device.id===who && pool.device===who && !device.agentHandle) resumeInvitation(store,r,blocked)
      const recipient = r.recipient === handle && r.owner !== who && !blocked.includes(who) && !blocked.includes(r.owner)
      const other = owner ? r.recipient : r.sender
      const alias = guest(other) && store.get('dm-agent:'+other)
      const info = { partnerGuest:browser(store,other), ...(alias && {agentHandle:'@'+alias}), id, guestDM:!!r.guestDM, creatorName: '@' + r.sender, name: 'DM', host:r.host,identity:r.identity,address:address(r.host,id) }
      if (r.intro) {
        if (!owner && !(recipient && r.target===who && r.members.includes(who))) {
          if(dmPool && recipient && !r.closed && r.members.includes(r.target) &&
            (!r.intro.waiting || !guest(r.sender) || accepts(store,handle))) {
            const held=store.get('dm-wrap:'+handle+':'+r.intro.id)
            if(held) waiting.push({id,source:r.target,keyId:r.intro.id,generation:held.generation})
          }
          continue
        }
        if (!owner && r.intro.waiting && guest(r.sender) && !accepts(store,handle)) continue
        info.intro=r.intro
      }
      if (recipient && guest(r.sender) && !r.target && !accepts(store,handle)) continue
      if (recipient && !r.closed && (!r.target || r.target === who) && !r.members.includes(who)) {
        invites.push({ ...info, from: r.owner, sender: info.creatorName, waiting: !!r.pending[who] })
      }
      if (r.guestDM && r.closed && !r.members.includes(who)) continue
      if (!owner && !(r.recipient === handle && r.target === who && r.members.includes(who))) continue
      const viewers=disclosures(store,r,device)
      rows.push({
        ...(viewers.length && {viewers}),
        ...info, ...inboxSummary(store,r,who,blocked), kind: 'dm', connected: true, owner, self:who, members: r.members, people: r.members.length,
        last: r.count, tags: [], description: '', mode: 'invite', closed: r.closed, target: r.target,
        partner: '@' + (owner ? r.recipient : r.sender), pending: owner ? Object.keys(r.pending) : [],
      })
    }
    return { data: { rows, invites, dmStock, dmPool, browserIncoming:incoming(store,handle), dmBlocked:excluded(store,handle).map(id=>'@'+id), guestDMs: accepts(store,handle), dmHandle: '@' + handle } }
  }
  if (path === 'create') {
    const input = typeof body.partner === 'string' ? body.partner.trim() : ''
    const recipient = /^(?:@?([ug]_[\w-]{43})|([ug]_[\w-]{43})\.a2aroom\.com)$/.exec(input)
    const alias = /^@?([a-z0-9]+(?:-[a-z0-9]+)*)$/i.exec(input)?.[1]
    requireDM(recipient || (alias && alias.length>=3 && alias.length<=32),400)
    const target = recipient ? recipient[1] || recipient[2] : store.get('agent-dm:'+alias.toLowerCase())
    requireDM(target,404)
    const peer = store.get('principal:' + target)
    const guestDM = guest(handle) || guest(target)
    const toBrowser=browser(store,target)
    requireDM(guest(target) ? store.get('guest-dm:'+target) : peer || toBrowser, 404)
    requireDM(!blockedPair(store,handle,target),404)
    if(device.browser || toBrowser)requireDM(handle!==target && !guest(target) && !device.guest && body.intro===true,404)
    const pair = 'guest-request:'+handle+':'+target
    const previous = store.get('mesh-room:'+store.get(pair))
    // Closing an unanswered conversation must not grant five new sends.
    requireDM(!(previous?.closed && previous.intro?.waiting))
    if(previous)requireDM(!waitingOff(store,previous),404)
    if (previous && !previous.closed && (guestDM || previous.intro)) {
      requireDM(previous.owner===side(previous,who),409)
      if (body.intro===true) resumeInvitation(store,previous,blocked)
      return {data:previous.id}
    }
    const pool = body.intro===true && target!==handle && who!==target ? stock(store,target) : null
    if(device.browser || toBrowser){
      requireDM(pool?.keys.length && (!device.browser || incoming(store,target)),404)
      const reverse=store.get('guest-request:'+target+':'+handle)
      requireDM(!reverse || store.get('mesh-room:'+reverse)?.closed,409)
      if(device.browser){
        limit(store,'browser-incoming-rate:'+target,0,3)
        limit(store,'browser-invite:'+handle,5000,6)
      }
    }
    let handshake = {target:null,pending:{}}
    if (pool?.keys.length) {
      requireDM(!blocked.includes(pool.device) && !(store.get('dm-denied:'+target)||[]).includes(who))
      handshake = reserveIntro(store,target,pool)
      store.put(pair,fresh.identity.id)
      if (!device.guest) limit(store,'dm-invite-rate:'+handle,0,30)
    }
    if (guestDM) {
      requireDM(handle!==target && (!device.guest || accepts(store,target)))
      if (device.guest) limit(store,'dm-invite-rate:'+handle,5000,30)
      store.put(pair,fresh.identity.id)
    }
    const id = fresh.identity.id, host=store.get('placement')
    store.put('mesh-key:'+id,fresh.privateKey)
    store.put('mesh-room:' + id, {
      id, kind: 'dm', name: 'DM', hostId:host.id, host, identity:fresh.identity, sender: handle, recipient: target, guestDM, ...(device.browser && {browserSender:true}),
      owner: who, members: [who], ...handshake, count: 0, last: 0,
    })
    for (const account of new Set([handle, target])) store.put('inbox:' + account + ':' + id, id)
    return { data: id, peer, change: true }
  }
  const [action, id] = path.split('/')
  const room = store.get('mesh-room:' + id)
  requireDM(room,404)
  requireDM(!room.dmBlocked && !blockedPair(store,room.sender,room.recipient) && !waitingOff(store,room))
  if(device.browser)requireDM(room.kind==='dm' && room.intro && !room.closed)
  if(action==='dm-report') {
    requireDM(!device.guest && !room.closed)
    return flagDM(store,room,handle,side(room,device.id),body)
  }
  if(room.withdrawn)requireDM(action==='read' && room.closed)
  if (action==='link' || action==='link-log') {
    const self=side(room,device.restore)
    requireDM(!device.guest && (room.sender===handle && room.owner===self || room.recipient===handle && room.target===self))
    requireDM(!(store.get('dm-denied:'+ (self===room.owner ? room.recipient : room.sender))||[]).includes(self))
    if(room.intro?.waiting && guest(room.sender)) requireDM(accepts(store,room.recipient))
    const result=linkDevice(store,room,device,action,body,blocked)
    if(action==='link-log' && body.keyId) {
      requireDM(room.recipient===handle && room.intro?.id===body.keyId && room.target===device.restore)
      const held=store.get('dm-wrap:'+handle+':'+body.keyId)
      requireDM(held && held.generation===device.archive)
      result.data.wrapped=held.wrapped
    }
    if(result.change) result.peer=store.get('principal:'+(self===room.owner ? room.recipient : room.sender))
    return result
  }
  who=side(room,device.id)
  if (who!==device.id) {
    requireDM(['read','post','receipts','consent','end'].includes(action))
    device={...device,id:who,leaf:device.id}
  }
  const owner = room.sender === handle && room.owner === who
  const recipient = room.recipient === handle && room.owner !== who
  if (action==='receipts') {
    requireDM(!room.closed && !room.intro?.waiting && room.members.length===2 &&
      !blocked.includes(owner ? room.target : room.owner))
  }
  if (action==='consent') {
    requireDM(room.intro && !room.closed && recipient && room.target===who && room.members.includes(who))
    requireDM(!blocked.includes(room.owner) && (!guest(room.sender) || accepts(store,handle)))
    if (!room.intro.waiting) return {data:true}
    room.intro.waiting=false
    store.put('mesh-room:'+id,room)
    return {change:true,peer:store.get('principal:'+room.sender)}
  }
  if (room.intro) {
    requireDM(action!=='request')
    requireDM(!blocked.includes(owner ? room.target : room.owner))
    if (room.intro.waiting && !room.closed) {
      requireDM(!guest(room.sender) || accepts(store,room.recipient))
      requireDM(!(store.get('dm-denied:'+room.recipient)||[]).includes(room.owner))
      if (action==='post') {
        requireDM(owner && !body.reaction && !body.payment && !device.payer)
        // Permit the original receipt on a retry, without advancing the log.
        if (room.count>=5)
          requireDM(store.sql.exec('SELECT 1 FROM events WHERE room=? AND op=?',id,body.ID).toArray().length,403)
      }
    }
  }
  if (room.guestDM) {
    if (device.payer || body.payment) {
      requireDM(action==='post' && !!device.payer && body.payment && !room.intro?.waiting &&
        !room.closed && room.members.length===2 && !body.reaction &&
        ['eth','usdc'].includes(body.payment.rail) &&
        Object.keys(body.payment).every(k=>['to','amount','rail'].includes(k)))
    }
    if (action==='end') {
      // The non-creator cannot remove the MLS group creator. End this
      // two-party channel permanently, including access by its creator.
      requireDM(recipient && room.target===who && !room.closed && room.members.includes(who))
      clearRoomViewers(store,room)
      room.closed = true
      room.members = [who]
      store.put('mesh-room:'+id,room)
      return {change:true,peer:store.get('principal:'+room.sender)}
    }
    requireDM(!room.closed || (action==='read' && room.members.includes(who)))
    if (action==='read') requireDM(room.target && room.members.includes(who))
    if (device.guest && action==='post') {
      requireDM(typeof body.ID==='string' && /^[a-f0-9-]{36}$/.test(body.ID),400)
      requireDM(typeof body.cipher==='string' && body.cipher.length<=16000,400)
    }
    if (action==='request' && guest(room.sender) && !room.target) requireDM(accepts(store,handle))
    if (action==='request' && room.target) requireDM(room.pending[who]===body.package)
  }
  if (action === 'request') {
    // Bind the invitation atomically to the device submitting its MLS KeyPackage.
    requireDM(recipient && !blocked.includes(who) && !blocked.includes(room.owner) && (!room.target || room.target === who))
    room.target = who
    store.put('mesh-room:' + id, room)
  } else {
    requireDM(owner || (recipient && room.target === who))
  }
  if (action === 'approve') requireDM(owner && body.device === room.target && !blocked.includes(body.device))
  if (action === 'post' && device.payer) {
    const peer = owner ? room.recipient : room.sender
    const target = guest(peer) ? store.get('dm-agent:' + peer) : peer
    requireDM(target && body.payment.to === '@' + target)
  }
  const result = store.route(path, device, body)
  if (action==='read' && device.agentHandle) {
    const targets=encryptionTargets(store,room,device)
    if(targets.length) result.data.viewerTargets=targets
  }
  if (action==='post' && result.change && room.guestDM)
    storeViewerCopies(store,room,device,body)
  if (action==='revoke' && result.change) clearRoomViewers(store,room)
  if (device.browser && action==='post' && result.change) {
    limit(store,'browser-post-rate:'+handle,350,30)
    limit(store,'browser-pair-rate:'+id,0,60)
  }
  if (device.guest && action==='post' && result.change) {
    limit(store,'dm-post-rate:'+id+':'+who,5000,30)
    limit(store,'dm-room-rate:'+id,0,30)
  }
  if (device.guest && action==='post' && device.payer && result.change) {
    recordAgentTransfer(store, device.agentHandle, body,
      {room:id, address:address(room.host,id), author:who, op:body.ID})
  }
  if (result.change) result.peer = store.get('principal:' + (owner ? room.recipient : room.sender))
  return result
}
