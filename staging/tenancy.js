import { sign, verify } from './catalog.js'
const day = 86400,
  GiB = 2 ** 30
export const defaults = {
  hosts: 10,
  perOwner: 2,
  bytes: GiB,
  available: 16 * GiB,
  rooms: 32,
  file: 256 * 1024,
  transfer: 16 * 1024 * 1024,
  parallel: 4,
  applications: 8,
}
const size = (v) => new TextEncoder().encode(JSON.stringify(v)).length
const valid = (id, type) => typeof id === 'string' && new RegExp('^' + type + '_[a-zA-Z0-9_-]{43}$').test(id)
const integer = (n) => Number.isSafeInteger(n) && n > 0
const title = (s) => typeof s === 'string' && s.trim() && s.length <= 80 && !/[\x00-\x1f]/.test(s)
const uuid = (s) => typeof s === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(s)
const values = Object.values
const quota = (condition) => need(condition, 429)
export function need(ok, status = 403) {
  if (!ok) throw new Response(null, { status })
}
const binary = (s) =>
  typeof s === 'string' && s.length > 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(s) && btoa(atob(s)) === s
function match(obj, keys) {
  need(
    obj &&
      typeof obj === 'object' &&
      !Array.isArray(obj) &&
      Object.keys(obj).every((k) => keys.split(' ').includes(k)),
  )
}
async function auth(token, type, typ, now, historical = false) {
  try {
    return (await verify(token, type, typ, now, historical)).p
  } catch {
    need(false)
  }
}
async function placement(row, type, node, parent, now, restart = false) {
  need(
    valid(node, 'n') &&
      valid(row.owner, 'u') &&
      valid(row.id, type) &&
      row.parent === parent &&
      (type === 'h' ? parent === node : valid(parent, 'h')),
  )
  const grant = await auth(row.grant, type, 'tenant-owner+jwt', now, restart)
  const proof = await auth(row.placement, type, 'placement+jwt', now, restart)
  match(proof, 'iss aud sub scope gen iat exp')
  for (const p of [grant, proof]) need(p.iss === row.id && p.sub === parent && p.aud === node && p.gen === 1)
  need(grant.owner === row.owner && proof.scope === 'public' && proof.exp === grant.exp)
  return proof.exp
}
function notify(h, reason, now, deadline = null) {
  h.notice = { reason, at: now, deadline, export: '室所有者は export で履歴と添付を取得できます。' }
}
export function maintenance(state, now) {
  for (const [id, h] of Object.entries(state.hosts)) {
    if (h.pending) {
      if (now >= h.pending) delete state.hosts[id]
      continue
    }
    for (const [op, job] of Object.entries(h.jobs)) if (job.until <= now) delete h.jobs[op]
    if (h.departing) continue
    if (!h.checkAt && now - h.managed >= 90 * day) {
      h.checkAt = now
      notify(h, '管理操作が90日ありません。継続意思を確認してください。', now, now + 7 * day)
    }
    if (h.checkAt && !h.deadline && now >= h.checkAt + 7 * day) {
      h.deadline = now + 30 * day
      notify(h, '継続確認に応答がないため新規書込みを停止します。', now, h.deadline)
    }
  }
  for (const [j, until] of Object.entries(state.replay)) if (until <= now) delete state.replay[j]
  for (const [owner, rate] of Object.entries(state.rates)) if (rate.until <= now) delete state.rates[owner]
}
export const paused = (h, now) =>
  !!(h.block || h.departing || h.expires <= now || (h.deadline && h.deadline <= now))
function confirm(h, now) {
  h.managed = now
  delete h.checkAt
  delete h.deadline
  if (!h.departing) delete h.notice
}
const total = (state) => values(state.hosts).reduce((sum, h) => sum + h.capacity, 0)
const reserved = (h) => values(h.jobs).reduce((sum, r) => sum + r.bytes, 0)
const admission = (h) => ({
  host: h.id,
  owner: h.owner,
  capacity: h.capacity,
  direct: h.direct,
  parent: h.parent,
})
function policy(s) {
  const hosts = values(s.hosts).filter((h) => !h.direct)
  quota(
    hosts.length <= s.limits.hosts &&
      hosts.every((h) => hosts.filter((other) => other.owner === h.owner).length <= s.limits.perOwner),
  )
  quota(
    values(s.hosts).every((h) => h.capacity <= s.limits.bytes) &&
      total(s) <= Math.floor(s.limits.available * 0.8),
  )
}
export async function audit(s, node, load, now) {
  need(s.node === node && valid(node, 'n'))
  policy(s)
  const rooms = new Set()
  for (const [id, h] of Object.entries(s.hosts)) {
    need(id === h.id && h.expires === (await placement(h, 'h', node, node, now, true)))
    if (h.pending) continue
    const grant = await auth(h.receipt, 'n', 'tenant-admission+jwt', now, true)
    need(
      grant.iss === node &&
        grant.aud === node &&
        Object.entries(admission(h)).every(([k, v]) => grant[k] === v),
    )
    for (const rid of h.rooms) {
      const r = load(id, rid)
      need(r && r.id === rid && !rooms.has(rid))
      rooms.add(rid)
      need(r.expires === (await placement(r, 'r', node, id, now, true)))
    }
  }
}
export function initial(node) {
  return { node, mode: 'approval', limits: { ...defaults }, hosts: {}, rates: {}, replay: {}, down: false }
}

// One node is one serialized transaction coordinator. Only the host-bound closure
// constructs room, object, idempotency and job keys. There is no unscoped scan.
export async function execute(store, pair, operator, token, now) {
  const node = pair.identity.id
  const p = await auth(token, 'u', 'tenant-action+jwt', now)
  need(p.aud === node && p.exp - p.iat <= 90 && uuid(p.jti) && p.args && typeof p.args === 'object')
  const { iss: user, action: act, args: x } = p
  const admin = user === operator
  const s = store.get('tenant-ledger') || initial(node)
  need(s.node === node)
  if (s.down) need(admin && act === 'resume', 503)
  maintenance(s, now)
  need(!s.replay[p.jti], 409)
  const writes = new Map()
  const read = (k) => (writes.has(k) ? writes.get(k) : store.get(k))
  function finish(data) {
    s.replay[p.jti] = p.exp
    store.ctx.storage.transactionSync(() => {
      for (const [key, value] of writes) store.put(key, value)
      store.put('tenant-ledger', s)
    })
    return data
  }
  if (act === 'configure') {
    need(admin)
    match(x, 'mode limits')
    need(['free', 'approval'].includes(x.mode))
    for (const [key, n] of Object.entries(x.limits || {})) {
      need(Object.hasOwn(defaults, key) && integer(n) && n <= defaults[key])
      s.limits[key] = n
    }
    s.mode = x.mode
    policy(s)
    return finish(s.limits)
  }
  if (act === 'stop' || act === 'resume') {
    need(admin)
    s.down = act === 'stop'
    return finish({ down: s.down })
  }
  if (act === 'allocations') {
    need(admin)
    return finish({
      reserved: total(s),
      hosts: values(s.hosts).map((h) => ({ ...admission(h), pending: h.pending || false })),
    })
  }
  async function allocate(h) {
    need(!s.down && h.parent === node && h.expires > now)
    policy(s)
    // The node signs the allocation, never the host grant or the room placement.
    h.receipt = await sign(pair, 'tenant-admission+jwt', {
      ...admission(h),
      aud: node,
      iat: now,
      exp: h.expires,
    })
    delete h.pending
    h.managed = now
  }
  if (['apply', 'import', 'direct'].includes(act)) {
    match(x, 'host parent grant placement name capacity')
    need((act === 'direct') === admin && x.parent === node && title(x.name) && integer(x.capacity))
    const h = {
      id: x.host,
      parent: node,
      grant: x.grant,
      placement: x.placement,
      owner: user,
      direct: admin,
      name: x.name,
      capacity: x.capacity,
      used: 0,
      rooms: [],
      jobs: {},
    }
    h.expires = await placement(h, 'h', node, node, now)
    const old = s.hosts[h.id]
    if (old) {
      need(old.owner === user && old.capacity === h.capacity && act === 'apply' && old.grant === h.grant, 409)
      return finish({ host: old.id, pending: !!old.pending })
    }
    const rate = (s.rates[user] ??= { count: 0, until: now + 3600 })
    quota(++rate.count <= s.limits.applications)
    s.hosts[h.id] = h
    policy(s)
    if (admin || s.mode === 'free') await allocate(h)
    else h.pending = now + day
    return finish({ host: h.id, pending: !!h.pending })
  }
  need(valid(x.host, 'h'))
  const h = s.hosts[x.host]
  need(h && h.parent === node)
  if (act === 'approve' || act === 'reject') {
    need(admin && h.pending && x.owner === h.owner)
    if (act === 'reject') delete s.hosts[h.id]
    else await allocate(h)
    return finish(true)
  }
  need(!h.pending)
  const owner = h.owner === user
  if (['isolate', 'suspend', 'release', 'evict', 'offer'].includes(act)) {
    need(admin)
    if (act === 'evict') {
      h.departing = true
      notify(h, '退去通知', now, now + 30 * day)
    } else if (act === 'offer') notify(h, 'エクスポートを提供しています。', now)
    else h.block = act === 'release' ? null : act
    return finish(true)
  }
  if (act === 'status') {
    need(owner)
    return finish({
      ...admission(h),
      used: h.used,
      reserved: reserved(h),
      paused: paused(h, now),
      notice: h.notice || null,
      move: h.move
        ? {
            target: h.move.target,
            ready: h.rooms.every((id) => h.move.approved.includes(id)),
            executed: false,
          }
        : null,
    })
  }
  if (act === 'leave') {
    need(owner)
    h.departing = true
    h.jobs = {}
    notify(h, '退去申請を受け付けました。', now)
    return finish(true)
  }
  if (act === 'confirm' || act === 'settings') {
    need(owner && !h.departing)
    if (act === 'settings') {
      match(x, 'host name')
      need(title(x.name))
      h.name = x.name
    }
    confirm(h, now)
    return finish(true)
  }
  if (act === 'requestMove') {
    match(x, 'host target')
    need(owner && valid(x.target, 'n') && x.target !== node)
    await audit(s, node, (host, id) => read('tenant:' + host + ':' + id + ':room'), now)
    h.move = { target: x.target, approved: [] }
    return finish({ executed: false })
  }
  need(valid(x.room, 'r'))
  const prefix = 'tenant:' + h.id + ':' + x.room + ':'
  function get(key) {
    return read(prefix + key)
  }
  function set(key, value) {
    writes.set(prefix + key, value)
  }
  const room = get('room')
  const writable = () => need(!paused(h, now) && (!room || room.expires > now), 423)
  const space = (n) => quota(h.used + reserved(h) + n <= h.capacity)
  if (act === 'create') {
    match(x, 'host room name owner grant placement kind')
    need(owner && valid(x.owner, 'u') && title(x.name) && ['public', 'private'].includes(x.kind))
    writable()
    quota(h.rooms.length < s.limits.rooms)
    const r = {
      id: x.room,
      parent: h.id,
      grant: x.grant,
      placement: x.placement,
      owner: x.owner,
      name: x.name,
      kind: x.kind,
      listed: false,
      open: false,
      seq: 0,
      people: 1,
    }
    r.expires = await placement(r, 'r', node, h.id, now)
    need(!room && !values(s.hosts).some((t) => t.rooms.includes(x.room)), 409)
    const cost = size(r) + 128
    space(cost)
    h.used += cost
    h.rooms.push(r.id)
    set('room', r)
    confirm(h, now)
    return finish({ address: '/n/' + node + '/h/' + h.id + '/r/' + r.id })
  }
  need(room && room.parent === h.id && room.id === x.room && h.rooms.includes(room.id))
  const owns = room.owner === user
  if (act === 'approveMove') {
    need(owns && h.move && h.move.target === x.target)
    if (!h.move.approved.includes(room.id)) h.move.approved.push(room.id)
    return finish({ executed: false })
  }
  if (act === 'policy') {
    need(owns && typeof x.open === 'boolean' && typeof x.listed === 'boolean')
    if (x.open || x.listed) {
      writable()
      need(room.kind === 'public' && !room.withdrawn)
    }
    if (room.listed && !x.listed) room.withdrawn = true
    room.open = x.open
    room.listed = x.listed
    set('room', room)
    return finish(true)
  }
  if (act === 'invite') {
    need(owns && valid(x.user, 'u') && x.user !== operator)
    writable()
    if (!get('member:' + x.user) && x.user !== room.owner) {
      space(128)
      room.people++
      set('room', room)
      h.used += 128
      set('member:' + x.user, true)
    }
    return finish(true)
  }
  if (act === 'join') {
    writable()
    need(!admin && room.kind === 'public' && room.open && room.listed)
    if (!get('member:' + user) && !owns) {
      space(128)
      room.people++
      set('room', room)
      h.used += 128
      set('member:' + user, true)
    }
    return finish({ joined: true })
  }
  need(owns || get('member:' + user) === true)
  if (act === 'export') need(owns)
  else need(h.block !== 'isolate' && h.block !== 'suspend', 423)
  if (act === 'read' || act === 'export') {
    const after = x.after ?? 0
    need(Number.isSafeInteger(after) && after >= 0 && after <= room.seq)
    const events = []
    for (let i = after + 1; i <= room.seq && events.length < 16; i++) {
      const event = get('event:' + i)
      need(event?.room === room.id && event.host === h.id && event.sequence === i)
      if (act === 'export' && event.attached) event.attachment = get('object:' + i)
      events.push(event)
      if (size(events) > 400000) {
        events.pop()
        break
      }
    }
    return finish({
      room: room.id,
      host: h.id,
      events,
      people: room.people,
      last: room.seq,
      owner: room.owner,
    })
  }
  if (act === 'attachment' || act === 'cached') {
    need(integer(x.sequence) && x.sequence <= room.seq)
    const event = get('event:' + x.sequence)
    need(event?.host === h.id && event.room === room.id && event.sequence === x.sequence)
    if (act === 'cached') {
      const cache = (store.tenantCache ??= new Map())
      const key = prefix + 'event:' + x.sequence
      if (!cache.has(key)) {
        if (cache.size >= 16) cache.delete(cache.keys().next().value)
        cache.set(key, event)
      }
      return finish(cache.get(key))
    }
    need(event.attached)
    return finish(get('object:' + x.sequence))
  }
  need(uuid(x.op))
  const receipt = get('receipt:' + x.op)
  if (receipt) {
    need(receipt.user === user && ['reserve', 'post'].includes(act))
    if (act === 'post') {
      const old = get('event:' + receipt.sequence)
      need(
        old?.body === x.body &&
          (old.attached ? get('object:' + receipt.sequence) : null) === (x.attachment ?? null),
        409,
      )
    }
    return finish(receipt)
  }
  writable()
  const job = h.jobs[x.op]
  if (job) need(job.user === user && job.room === room.id && job.host === h.id)
  if (act === 'cancel') {
    need(job)
    delete h.jobs[x.op]
    return finish(true)
  }
  if (!h.window || h.window.until <= now) h.window = { until: now + day, bytes: 0 }
  if (act === 'reserve') {
    need(integer(x.bytes))
    if (job) {
      need(job.bytes === x.bytes, 409)
      return finish(job)
    }
    space(x.bytes)
    quota(values(h.jobs).length < s.limits.parallel)
    return finish((h.jobs[x.op] = { user, room: room.id, host: h.id, bytes: x.bytes, until: now + 600 }))
  }
  need(act === 'post')
  match(x, 'host room op body attachment reserved')
  if (x.reserved) need(job, 409)
  const file = x.attachment ?? null
  if (file !== null) {
    need(binary(file))
    quota(atob(file).length <= s.limits.file)
  }
  if (room.kind === 'private') {
    // OpenMLS uses the 45-byte room ID as GroupId. Validate the public framing
    // only; authenticated decryption remains on the recipient's device.
    const prefix = String.fromCharCode(0, 1, 0, 2, room.id.length) + room.id
    for (const part of file === null ? [x.body] : [x.body, file])
      need(binary(part) && atob(part).startsWith(prefix) && atob(part).length > prefix.length + 16)
  } else need(typeof x.body === 'string' && x.body.trim())
  quota(size(x.body) <= 32768)
  const ack = { user, node, host: h.id, room: room.id, op: x.op, sequence: room.seq + 1 }
  const event = { ...ack, body: x.body, attached: file !== null, at: now }
  const cost = size(event) + size(file) + size(ack)
  if (job) {
    quota(job.bytes >= cost)
    delete h.jobs[x.op]
  } else quota(values(h.jobs).length < s.limits.parallel)
  space(cost)
  quota(h.window.bytes + cost <= s.limits.transfer)
  h.used += cost
  h.window.bytes += cost
  room.seq++
  set('room', room)
  set('event:' + room.seq, event)
  set('receipt:' + x.op, ack)
  if (file !== null) set('object:' + room.seq, file)
  return finish(ack)
}
