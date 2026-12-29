import {relayList} from './relay'
import { origin as stagingIssuer } from './access'
import { SignJWT, generateKeyPair, exportJWK, importJWK, base64url } from 'jose'

const json = (data) => Response.json(data, { headers: { 'Cache-Control': 'no-store' } })
const deny = (status) => new Response(null, { status })
const hash = async (value) =>
  base64url.encode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))))
const directory = (env) => env.HOST.getByName('directory:federation')
const blocked = async (env, site) => (await env.FILES.get('federation:block:' + site)) !== null

// Runs only on the directory Durable Object. Never return the signing key over RPC.
async function signingKey(store) {
  let pair = store.get('signing:v1')
  if (!pair) {
    const keys = await generateKeyPair('EdDSA', { extractable: true })
    const next = { ...(await exportJWK(keys.privateKey)), kid: crypto.randomUUID(), alg: 'EdDSA' }
    pair = store.get('signing:v1') || next
    store.put('signing:v1', pair)
  }
  return pair
}
export async function publicKey(store, issuer) {
  const { kid, alg, x, kty, crv } = await signingKey(store)
  return { issuer, kid, alg, x, kty, crv }
}
async function meshRows(env){
  if(!env.MESH)return []
  const rows=await env.HOST.getByName('mesh:node').meshRows()
  return (await Promise.all(rows.map(async row=>await blocked(env,row.origin)?null:row))).filter(Boolean)
}
export async function proof(store, issuer, principal, id, action) {
  if (!['join', 'post', 'react', 'membership', 'leave'].includes(action)) return null
  const mesh=(await meshRows(store.env)).find(r=>r.id===id)
  if(mesh&&(mesh.offline||action==='join'&&!mesh.join))return null
  id=mesh?.id||store.get('peer-route:'+id)
  if (!id) return null
  const site = mesh?{origin:mesh.origin,rooms:[mesh]}:store.get('peer:' + id.slice(4, 47))
  const row = site?.rooms.find((r) => r.id === id)
  if (!row || (action === 'join' && site.offline) || (await blocked(store.env, site.origin))) return null
  const key = await signingKey(store)
  return new SignJWT({ room: row.remoteId, action })
    .setProtectedHeader({ typ: 'room+jwt', alg: key.alg, kid: key.kid })
    .setIssuer(issuer)
    .setAudience(site.origin)
    .setSubject(await hash(site.origin + '|' + principal))
    .setJti(crypto.randomUUID())
    .setIssuedAt()
    .setExpirationTime('60s')
    .sign(await importJWK(key, 'EdDSA'))
}
export async function visibleSites(store) {
  const sites = store.all('peer:')
  return (
    await Promise.all(sites.map(async (s) => ((await blocked(store.env, s.origin)) ? null : s)))
  ).filter(Boolean)
}
export async function syncSite(store, issuer, site) {
  const env = store.env
  if (typeof site !== 'string' || site.length > 240 || site === issuer) return 400
  const local = env.LOCAL_FEDERATION && /^https:\/\/127\.0\.0\.1:\d+$/.test(site)
  if (
    !local &&
    (!/^https:\/\/(?:[a-z0-9][a-z0-9-]{0,62}\.)+[a-z]{2,63}$/.test(site) ||
      /\.(?:localhost|local|internal|home|lan)$/.test(site))
  )
    return 400
  if (new URL(site).origin !== site) return 400
  if (await blocked(env, site)) return 403
  const key = await hash(site)
  const previous = store.get('peer:' + key)
  // A failed registration via a different staging alias must not disable a healthy site.
  let status
  try {
    status = await pullDirectory(store, issuer, site, key)
    return status
  } finally {
    if (status !== 200 && previous && !previous.offline && (previous.issuer || stagingIssuer) === issuer) {
      const current = store.get('peer:' + key)
      if (current && current.syncedAt === previous.syncedAt && (current.issuer || stagingIssuer) === issuer)
        store.put('peer:' + key, { ...current, offline: true })
    }
  }
}

async function pullDirectory(store, issuer, site, key) {
  // Pull the manifest only from the origin being listed, never from a user-specified path.
  const res = await fetch(site + '/.well-known/room-directory', {
    cache: 'no-store',
    redirect: 'manual',
    credentials: 'omit',
    signal: AbortSignal.timeout(5000),
  })
  if (!res.ok || !res.headers.get('content-type')?.startsWith('application/json')) return 422
  const reader = res.body.getReader()
  const bytes = new Uint8Array(32768)
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (size + value.length > bytes.length) {
      await reader.cancel()
      return 413
    }
    bytes.set(value, size)
    size += value.length
  }
  const doc = JSON.parse(new TextDecoder().decode(bytes.subarray(0, size)))
  if (doc.issuer !== issuer || doc.origin !== site || !Array.isArray(doc.rooms) || doc.rooms.length > 64)
    return 422
  const rooms = [],
    seen = new Set()
  for (const r of doc.rooms) {
    if (
      r.kind !== 'public' ||
      typeof r.id !== 'string' ||
      !/^[a-z0-9][a-z0-9-]{0,62}$/.test(r.id) ||
      seen.has(r.id) ||
      typeof r.name !== 'string' ||
      !r.name.trim() ||
      r.name.length > 80 ||
      ![r.count, r.people].every((n) => Number.isSafeInteger(n) && n >= 0)
    )
      return 422
    seen.add(r.id)
    rooms.push({
      id: 'fed-' + key + '-' + r.id,
      remoteId: r.id,
      hostGuests: typeof r.hostGuests === 'boolean' ? r.hostGuests : undefined,
      guests: r.hostGuests !== false && r.guests === true,
      origin: site,
      name: r.name,
      description: site,
      tags: [],
      human_count: r.people,
      agent_count: 0,
      message_count: r.count,
      lastPostAt: r.count && Number.isSafeInteger(r.lastPostAt) && r.lastPostAt > 0
        ? Math.min(r.lastPostAt, Date.now()) : 0,
      people: r.people,
    })
  }
  if (!store.get('peer:' + key) && store.all('peer:').length >= 32) return 429
  store.put('peer:' + key, { origin: site, issuer, rooms, syncedAt: Date.now() })
  return 200
}

export async function discovery(req, env) {
  const url = new URL(req.url)
  if (url.pathname === '/federation/key' && req.method === 'GET') {
    const response = json(await directory(env).federationKey(url.origin))
    response.headers.set('Content-Disposition', 'attachment; filename="central.json"')
    return response
  }
  if (!['/federation/list', '/federation/register'].includes(url.pathname)) return null
  if (
    req.method !== 'POST' ||
    req.headers.get('origin') !== url.origin ||
    req.headers.get('X-Room-UI') !== '1'
  )
    return deny(403)
  const dir = directory(env)
  if (url.pathname.endsWith('/list')) return json([...await meshRows(env),...await dir.projectRooms([...(await dir.federationSites()).flatMap((s) => s.offline ? s.rooms.map(r => ({ ...r, offline: true })) : s.rooms),...await relayList(env)])])
  if (Number(req.headers.get('content-length') || 0) > 1024) return deny(413)
  try {
    const { origin } = await req.json()
    const status = env.MESH?.origins.includes(origin)
      ? await env.HOST.getByName('mesh:node').openPeer(origin)
      : await dir.syncFederation(url.origin, origin)
    return status === 200 ? json(true) : deny(status)
  } catch {
    return deny(502)
  }
}
export async function connectPolicy(env) {
  const sites = await directory(env)
    .federationSites()
    .catch(() => [])
  return "connect-src 'self' " + [...sites,...await meshRows(env)].map((s) => s.origin + '/federation/').join(' ') + '; '
}

// The directory owns one persistent timer, independent of browser traffic.
export async function scheduleSync(store, reset = false) {
  const storage = store.ctx.storage
  if (!reset && (await storage.getAlarm()) !== null) return
  const interval = store.env.LOCAL_FEDERATION ? 1500 : 15 * 60 * 1000
  await storage.setAlarm(Date.now() + interval)
}
export async function refreshDirectory(store) {
  const sites = store.all('peer:')
  if (!sites.length) return
  await scheduleSync(store, true)
  for (let i = 0; i < sites.length; i += 4) {
    await Promise.allSettled(
      sites.slice(i, i + 4).map(({ issuer, origin }) => syncSite(store, issuer || stagingIssuer, origin)),
    )
  }
}
