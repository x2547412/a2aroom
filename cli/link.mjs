import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { descriptor, mint } from '../staging/mesh.js'
import { SignJWT, generateKeyPair, exportJWK, importJWK } from 'jose'
import { origin } from '../staging/access.js'

export const productionSite = 'https://app.a2aroom.com'
export function central() {
  const local = process.env.A2AROOM_TEST_RELAY
  if (local && !/^http:\/\/127\.0\.0\.1:\d+$/.test(local)) throw Error('403')
  return local || origin
}
export function access(site) {
  if (site === productionSite || site !== origin) return {}
  try {
    const token = execFileSync('cloudflared', ['access', 'token', '--app=' + site], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 8000,
    }).trim()
    if (!/^[\w.-]+$/.test(token)) throw Error()
    return { Cookie: 'CF_Authorization=' + token }
  } catch {
    throw Error('Access')
  }
}
export async function request(url, body, headers = {}) {
  const res = await fetch(url, {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(12000),
    headers: {
      origin: new URL(url).origin,
      'X-Room-UI': '1',
      'Content-Type': 'application/json',
      ...headers,
    },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw Error(String(res.status >= 300 && res.status < 400 ? 401 : res.status))
  return res.json()
}
export function local(h, action, id, data) {
  return request(h.private + '/cli/' + action, { id, data }, { 'X-Local-Key': h.key })
}

export async function linked({ cmd, id, arg, post, h, dir, root, save, profile, connected }) {
  const site = h.production ? productionSite : central()
  if (site !== h.central) throw Error('403')
  let auth
  const api = (path, body) => request(site + '/' + path, body, (auth ??= access(site)))
  const own = () => local(h, 'catalog')
  async function catalog() {
    const [official, other] = await Promise.all([api('browse'), api('federation/list')])
    return [
      ...official.map((r) => ({ ...r, id: 'stage-' + r.id, source: 'official' })),
      ...other.map((r) => ({ ...r, id: r.transportId || r.id, source: r.relay ? 'relay' : 'external' })),
    ].map(({ id, name, source, origin, remoteId, guests }) => ({
      id,
      name,
      source,
      origin,
      remoteId,
      guests,
      kind: 'public',
    }))
  }
  if (cmd === 'catalog') return catalog()
  const file = dir + '/links'
  const links = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
  if (cmd === 'rooms')
    return [
      ...connected.map((id) => ({ id, kind: 'public' })),
      ...(await own()).map((r) => ({ ...r, kind: 'public' })),
      ...Object.values(links),
    ]
  const create = cmd === 'create-public'
  if (create) {
    if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id) || !arg.trim() || arg.length > 80 || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(arg)) throw Error('400')
    id = 'fed-cli-' + h.host + '-' + id
  }
  const mine = id.startsWith('fed-cli-' + h.host + '-')
  const room = mine
    ? { id, source: 'relay' }
    : cmd === 'discover'
      ? (await catalog()).find((r) => r.id === id)
      : links[id]
  if (!room) throw Error('404')
  if (!mine && cmd === 'discover' && !room.guests) throw Error('403')
  const external = room.source === 'external'
  const path = room.source === 'official' ? 'browse/' + id.slice(6) : 'relay/' + id
  if (external && (!/^https:\/\/[a-z0-9.-]+$/.test(room.origin) || !/^[-a-z0-9]+$/.test(room.remoteId)))
    throw Error('403')
  const audience = external ? room.origin + '/federation/' + room.remoteId : site + '/' + path
  if (cmd === 'read') {
    const messages = []
    if (external) {
      const r = await fetch(audience + '/messages', { redirect: 'error', signal: AbortSignal.timeout(10000) })
      if (!r.ok) throw Error(String(r.status))
      return (await r.json()).messages
    }
    let data
    do {
      const after = messages.length
      data = mine
        ? await local(h, 'messages', id, { after })
        : room.source === 'official'
          ? await api(path + '/' + after)
          : await api(path + '/messages', { after })
      if (!data.events.length && after < data.last) throw Error('502')
      messages.push(...data.events.map((m) => ({ ...m, author: m.guestName || '参加者' })))
    } while (messages.length < data.last)
    return messages
  }
  const action = create ? 'create' : cmd === 'discover' ? 'join' : 'post'
  const keyFile = dir + '/public-' + id
  if (!existsSync(keyFile)) {
    const pair = await generateKeyPair('EdDSA', { extractable: true })
    save(keyFile, await exportJWK(pair.privateKey))
  }
  const jwk = JSON.parse(readFileSync(keyFile, 'utf8'))
  const fields = {}
  let roomId
  if (create) {
    const file = dir + '/room-key-' + id
    if (!existsSync(file)) save(file, (await mint('r')).privateKey)
    const key = JSON.parse(readFileSync(file, 'utf8'))
    const room = await descriptor('r', key)
    roomId = room.id
    fields.host = await local(h, 'placement')
    fields.kind = 'public'
    fields.title = arg
    fields.roomKey = room.key
    fields.roomProof = await new SignJWT({}).setProtectedHeader({alg:'EdDSA'})
      .setSubject((await descriptor('u', jwk)).id).setAudience(audience)
      .setIssuedAt().setExpirationTime('60s').sign(await importJWK(key,'EdDSA'))
  }
  const token = await new SignJWT({
    action,
    ...fields,
    ...(post ? { text: post.Text } : { name: profile }),
  })
    .setProtectedHeader({ typ: 'room-guest+jwt', alg: 'EdDSA' })
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime('60s')
    .setJti(post?.ID || crypto.randomUUID())
    .sign(await importJWK(jwk, 'EdDSA'))
  const data = { key: jwk.x, token, ...(create && {room: roomId}) }
  if (mine) await local(h, action, id, data)
  else if (external) await request(audience + '/guest-' + action, data, { origin: site })
  else await api(path + '/' + action, data)
  if (mine && action !== 'join') save(root + '/catalog-change', crypto.randomUUID())
  if (!mine && cmd === 'discover') {
    links[id] = room
    save(file, links)
  }
  return create ? { id, kind: 'public' } : cmd === 'discover' ? { id, connected: true } : { id, posted: true }
}
