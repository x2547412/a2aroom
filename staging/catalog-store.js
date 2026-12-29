import { Catalog, diagnosis, endpoint } from './catalog.js'
import { stable } from './mesh.js'

const lab = ['a', 'b', 'c'].map((n) => 'https://' + n + '.mesh.invalid')
const labName = (i) => 'mesh:isolated:' + i
const main = 'mesh:node'
export function save(store, s) {
  const data = JSON.stringify(s)
  store.ctx.storage.transactionSync(() => {
    const old = store.get('catalog-length') || 0
    let i = 0
    for (let start = 0; start < data.length; start += 100000)
      store.put('catalog:' + i++, data.slice(start, start + 100000))
    store.put('catalog-length', i)
    for (; i < old; i++) store.put('catalog:' + i, null)
  })
}
async function open(store) {
  const index = lab.findIndex((_, i) => labName(i) === store.ctx.id.name)
  const config =
    index >= 0
      ? { mode: 'auto', origins: lab, hosts: [new URL(lab[index]).host], observed: lab[index], seeds: [] }
      : store.env.MESH
  if (!config || (index < 0 && store.ctx.id.name !== main)) return
  const identity = await stable(store, 'mesh-node', 'n')
  const state = JSON.parse(
    Array.from({ length: store.get('catalog-length') || 0 }, (_, i) => store.get('catalog:' + i)).join('') ||
      'null',
  )
  const transport =
    index < 0
      ? (url, init) => fetch(url, init)
      : async (url, init) => {
          const target = lab.indexOf(new URL(url).origin)
          if (target < 0) throw Error()
          const req = new Request(url, init)
          return target === index ? cat.handle(req) : store.env.HOST.getByName(labName(target)).fetch(req)
        }
  const cat = new Catalog(
    { identity, privateKey: store.get('mesh-key:' + identity.id) },
    state,
    config,
    transport,
  )
  return cat
}
export async function operate(store, action, argument) {
  const cat = await open(store)
  if (!cat) return action === 'rows' ? [] : new Response(null, { status: 404 })
  if (action === 'rows') {
    if ((await store.ctx.storage.getAlarm()) === null) await store.ctx.storage.setAlarm(Date.now() + 500)
    return cat.view().filter((r) => r.host.nodeId !== cat.id)
  }
  try {
    if (action === 'http') return await cat.handle(argument)
    if (action === 'open') {
      const seed = cat.config.seeds.find((s) => s.origin === argument)
      if (cat.config.mode !== 'auto' && (!seed?.id || !cat.allowed(seed.id))) return 403
      await cat.sync(argument, seed?.id)
      await store.ctx.storage.setAlarm(Date.now() + 30000)
      return 200
    }
    if (action === 'tick') {
      await store.ctx.storage.setAlarm(Date.now() + 27000 + Math.floor(Math.random() * 6000))
      const cfg = cat.config
      // A protected consumer can pull signed indexes even when its own reverse probe is blocked.
      if (cfg.origin)
        try {
          const current = cat.s.routes[cat.id]
          if (!current || current.origin !== cfg.observed || current.gen !== cfg.generation)
            await cat.start(cfg.observed, cfg.hosts, cfg.origin, cfg.generation)
          else await cat.renew(() => null)
        } catch (e) {
          store.put('mesh-advert-status', diagnosis(e))
        }
      store.put('mesh-status', await cat.tick(argument))
      return
    }
    if (action === 'lab') {
      const index = lab.indexOf(cat.config.observed)
      if (index < 0) throw Error()
      await cat.start(lab[index], cat.config.hosts, lab[index], 1)
      if (index === 0) {
        const key = async (t) => {
          const identity = await stable(store, 'lab-' + t, t)
          return { identity, privateKey: store.get('mesh-key:' + identity.id) }
        }
        const h = await key('h'),
          r = await key('r')
        await cat.publish(h, { meshPublic: true, name: 'A' })
        await cat.publish(r, {
          meshPublic: true,
          name: 'Mesh check',
          kind: 'public',
          listed: true,
          host: h.identity.id,
          join: true,
        })
      }
      if (argument !== null) await cat.sync(lab[argument])
      return {
        node: cat.id,
        rooms: cat
          .view()
          .filter((r) => !r.offline)
          .map((r) => r.address),
        heads: Object.values(cat.s.streams).map((v) => [v.iss, v.high]),
      }
    }
  } catch (e) {
    store.put('mesh-status', [diagnosis(e)])
    if (action === 'open') return 422
    if (action !== 'tick') throw Error(diagnosis(e))
  } finally {
    save(store, cat.s)
  }
}
export async function meshRoute(req, env) {
  const url = new URL(req.url)
  if (url.pathname === endpoint && env.MESH) return env.HOST.getByName(main).fetch(req)
  if (url.pathname !== '/mesh/check') return null
  if (
    req.method !== 'POST' ||
    req.headers.get('origin') !== url.origin ||
    req.headers.get('X-Room-UI') !== '1'
  )
    return new Response(null, { status: 403 })
  // Fixed, isolated DOs. No user-supplied URL, room, credentials or data from the live directory.
  const run = (i, peer) => env.HOST.getByName(labName(i)).meshCheck(peer)
  const a = await run(0, null),
    b = await run(1, 0),
    c = await run(2, 1),
    ring = await run(0, 2)
  return Response.json({ a, b, c, ring }, { headers: { 'cache-control': 'no-store' } })
}
