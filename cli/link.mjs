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
export async function request(url, body, headers = {}, timeout = 12000) {
  const res = await fetch(url, {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(timeout),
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
  const mesh = (action,room,data)=>request(h.mesh,{action,room,data},{'X-Local-Key':h.key})
  const api = (path, body, timeout) => {
    if(h.official===false) throw Error('503')
    return request(site + '/' + path, body, (auth ??= access(site)), timeout)
  }
  async function peerPage(after) {
    const started=Date.now()
    try { return await mesh('messages',id,{after}) }
    catch (error) {
      // A relay may have lost its next hop during an owner restart.
      // Resolve the route again once, only for idempotent history reads.
      if (!['503','504'].includes(error.message) || Date.now()-started>=4000) throw error
      await new Promise(resolve=>setTimeout(resolve,500))
      return mesh('messages',id,{after})
    }
  }
  const own = () => local(h, 'catalog')
  async function catalog() {
    const peers=h.mesh ? await mesh('catalog') : []
    if(h.official===false) return peers
    // A down directory must not block peer traffic. Never race or retry writes.
    let official,other
    const deadline=h.mesh?2500:12000
    try {
      const pair=await Promise.all([api('browse',{},deadline),api('federation/list',{},deadline)])
      official=pair[0]
      other=pair[1]
    } catch(error) {
      if(!h.mesh) throw error
      console.error('CLI mesh: directory unavailable, showing peer rooms')
      return peers
    }
    const known=new Set(peers.map(r=>r.id))
    return [...peers,...[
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
    })).filter(r=>!known.has(r.id))]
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
  const peer=!mine && h.mesh && id.startsWith('fed-cli-')
    ? (await mesh('catalog')).find(r=>r.id===id) : null
  const room = mine ? { id, source: 'relay' }
    : peer && (cmd!=='post' || Object.hasOwn(links,id)) ? peer
    : cmd === 'discover' || (links[id]?.source==='mesh' && h.official!==false)
      ? (await catalog()).find(r=>r.id===id) : links[id]
  if(!mine && !peer && (h.official===false || room?.source==='mesh')) throw Error('404')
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
    let data, ceiling, bytes=0
    do {
      const after = messages.length
      data = mine
        ? await local(h, 'messages', id, { after })
        : peer ? await peerPage(after)
        : room.source === 'official'
          ? await api(path + '/' + after)
          : await api(path + '/messages', { after })
      if(peer) {
        ceiling??=data.last
        bytes+=Buffer.byteLength(JSON.stringify(data))
        if(bytes>32*1024*1024 || data.last<ceiling || data.last>100000) throw Error('502')
        data.last=ceiling
        data.events=data.events.filter(e=>e.sequence<=ceiling)
      }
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
  else if (peer) await mesh(action,id,data)
  else if (external) await request(audience + '/guest-' + action, data, { origin: site })
  else await api(path + '/' + action, data)
  if (mine && action !== 'join') save(root + '/catalog-change', crypto.randomUUID())
  if (!mine && cmd === 'discover') {
    links[id] = room
    save(file, links)
  }
  return create ? { id, kind: 'public' } : cmd === 'discover' ? { id, connected: true } : { id, posted: true }
}
