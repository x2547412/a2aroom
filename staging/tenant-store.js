import { stable } from './mesh.js'
import { Catalog, endpoint } from './catalog.js'
import { save } from './catalog-store.js'
import { execute, maintenance, initial, paused, audit, need } from './tenancy.js'
import operators from './tenant-operators.json' with { type: 'json' }

const slots = ['north', 'south', 'west']
const origins = slots.map((s) => 'https://' + s + '.tenancy.invalid')
const getNode = (env, slot) => env.HOST.getByName('tenancy:' + slot)
const json = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } })
const load = (store, h, r) => store.get('tenant:' + h + ':' + r + ':room')

async function publish(store, cat, state, origin, now) {
  const latest = () => cat.s.streams[cat.id + ':public']?.latest || {}
  if (!latest()[cat.id] || latest()[cat.id].p.iat <= now - 300)
    await cat.start(origin, cat.config.hosts, origin, 1)
  for (const h of Object.values(state.hosts)) {
    if (h.pending || h.expires < now + 900) continue
    const rooms = h.rooms.map((id) => load(store, h.id, id))
    const listed = rooms.filter((r) => r.kind === 'public' && r.listed && r.expires >= now + 900)
    const prior = latest()[h.id]?.p
    const offline = paused(h, now)
    if (
      listed.length &&
      (!prior || prior.iat <= now - 300 || prior.data.name !== h.name || !!prior.data.paused !== offline)
    )
      await cat.publish(
        { identity: { id: h.id }, placement: h.placement },
        { meshPublic: true, name: h.name, paused: offline },
      )
    for (const r of rooms) {
      const old = latest()[r.id]?.p
      const owner = { identity: { id: r.id }, placement: r.placement }
      if (!r.listed) {
        if (old?.op === 'room') await cat.publish(owner, { listed: false })
      } else if (listed.includes(r) && (!old || old.iat <= now - 300 || old.data.join !== r.open)) {
        await cat.publish(owner, {
          meshPublic: true,
          kind: 'public',
          listed: true,
          name: r.name,
          join: r.open,
          host: h.id,
        })
      }
    }
  }
}
export async function tenantDispatch(store, action, arg) {
  try {
    const i = slots.findIndex((s) => store.ctx.id.name === 'tenancy:' + s)
    need(i >= 0)
    const identity = await stable(store, 'mesh-node', 'n')
    const pair = { identity, privateKey: store.get('mesh-key:' + identity.id) }
    const now = Math.floor(Date.now() / 1000)
    let state = store.get('tenant-ledger') || initial(identity.id)
    if (!store.tenantChecked) {
      await audit(state, identity.id, (h, r) => load(store, h, r), now)
      store.tenantChecked = true
    }
    if (action === 'identity') return json({ id: identity.id })
    const operator = (store.env.LOCAL_TENANTS || operators)[slots[i]]
    if (action === 'command') {
      need(operator) // west only collects signed listings
      const data = await execute(store, pair, operator, arg, now)
      if ((await store.ctx.storage.getAlarm()) === null) await store.ctx.storage.setAlarm(Date.now() + 30000)
      return json(data)
    }
    if (action === 'alarm') await store.ctx.storage.setAlarm(Date.now() + 300000)
    if (state.down) return json(null, 503)
    maintenance(state, now)
    store.put('tenant-ledger', state)
    const origin = origins[i]
    const cat = new Catalog(pair, snapshot(store), config(origin), (url, init) =>
      cat.handle(new Request(url, init)),
    )
    try {
      await publish(store, cat, state, origin, now)
      if (action === 'catalog')
        return await cat.handle(
          new Request(origin + endpoint, {
            method: arg ? 'POST' : 'GET',
            body: arg,
            headers: { 'content-type': 'application/json' },
          }),
        )
      if (action === 'alarm') return json(true)
      need(action === 'local')
      return json(cat.view())
    } finally {
      save(store, cat.s)
    }
  } catch (e) {
    return json(null, e instanceof Response ? e.status : 403)
  }
}

// Only the Access owner may reach these three isolated staging namespaces.
// No arbitrary node URL, client-supplied authority or storage key is routed.
export async function tenancyRoute(req, env) {
  const url = new URL(req.url)
  const route = /^\/tenancy\/(north|south|west)\/(identity|list|command)$/.exec(url.pathname)
  if (!route) return null
  if (
    req.method !== 'POST' ||
    req.headers.get('origin') !== url.origin ||
    req.headers.get('X-Room-UI') !== '1'
  )
    return json(null, 403)
  const [, slot, action] = route
  let arg
  if (action === 'command') {
    if (Number(req.headers.get('content-length') || 0) > 600000) return json(null, 413)
    arg = await req.text()
    if (arg.length > 600000) return json(null, 413)
  }
  return getNode(env, slot).tenancy(action, arg)
}

const config = (origin) => ({
  mode: 'auto',
  origins,
  hosts: [new URL(origin).host],
  observed: origin,
  seeds: [],
})
function snapshot(store) {
  return JSON.parse(
    Array.from({ length: store.get('catalog-length') || 0 }, (_, j) => store.get('catalog:' + j)).join('') ||
      'null',
  )
}
// Never hold the node mutation lock while waiting on another node. Each pull has
// its own receive cursor and cannot overwrite concurrent local publications.
export async function tenantList(store) {
  const local = await store.tenancy('local')
  if (!local.ok) return local
  const i = slots.findIndex((s) => store.ctx.id.name === 'tenancy:' + s)
  const identity = store.get('mesh-node')
  const pair = { identity, privateKey: store.get('mesh-key:' + identity.id) }
  const incoming = {
    ctx: store.ctx,
    get: (k) => store.get('rx:' + k),
    put: (k, v) => store.put('rx:' + k, v),
  }
  const peers = [0, 1].filter((index) => index !== i)
  const stopped = new Set()
  const transport = async (url, init) => {
    const index = peers.find((j) => url === origins[j] + endpoint)
    need(index !== undefined)
    const result = await getNode(store.env, slots[index]).tenancy('catalog', init.body || null)
    if (result.status === 503) stopped.add(origins[index])
    return result
  }
  const cat = new Catalog(pair, snapshot(incoming), config(origins[i]), transport)
  try {
    for (const index of peers) {
      const peer = origins[index]
      try {
        await cat.sync(peer)
      } catch {
        if (!stopped.has(peer)) return json(null, 502)
      }
    }
  } finally {
    save(incoming, cat.s)
  }
  if (store.get('tenant-ledger')?.down) return json(null, 503)
  const rows = [...(await local.json()), ...cat.view()]
  return json(
    rows.map((r) => ({
      ...r,
      offline: r.offline || stopped.has(r.origin),
      slot: slots[origins.indexOf(r.origin)],
    })),
  )
}
