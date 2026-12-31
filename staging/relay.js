import { verifyHost } from './host-proof.js'
import { domainVerifier, publicDomain } from './public-domain.js'
// Production publishers authenticate every connection. Legacy staging connections
// are admitted only by the Access-protected Worker or the local test entry.
// One directory object multiplexes outbound host connections. No arbitrary URL forwarding.
const directory = (env) => env.HOST.getByName('directory:cli-relay')
const hostID = /^[a-f0-9]{32}$/
const roomID = /^fed-cli-([a-f0-9]{32})-([a-z0-9][a-z0-9-]{0,31})$/
const json = (data) => Response.json(data, { headers: { 'Cache-Control': 'no-store' } })
const reject = (status) => new Response(null, { status })

export async function relayRoute(req, env, exp) {
  const url = new URL(req.url)
  if (!url.pathname.startsWith('/relay/')) return null
  if (req.headers.get('origin') !== url.origin) return reject(403)
  if (url.pathname === '/relay/connect') {
    const id = url.searchParams.get('host')
    if (req.method !== 'GET' || req.headers.get('Upgrade')?.toLowerCase() !== 'websocket' || !hostID.test(id))
      return reject(400)
    let verified = {}
    // Staging has already passed Access. It may *also* present a host
    // proof for this exact origin. Invalid signatures cannot fall back.
    if (env.PRODUCTION || req.headers.has('X-Host-Proof')) {
      let proof
      try { proof = await verifyHost(req,id) } catch { return reject(403) }
      if (await env.FILES.get('relay:block:'+id) !== null) return reject(403)
      const ip = req.headers.get('CF-Connecting-IP') || 'local'
      const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(ip))
      // Only the signed optional hostname may cross this boundary. Client
      // headers, catalog fields and the legacy staging path have no authority.
      const domain = publicDomain(proof.domain)
      verified = {
        'X-Connection-ID': proof.jti,
        'X-Proof-Expiry': String(proof.exp),
        'X-Connection-Group': Array.from(new Uint8Array(digest).slice(0,12)).join('-'),
        ...(domain && { 'X-Host-Domain': domain }),
      }
      const lifetime = Math.floor(Date.now()/1000)+86400
      exp = env.PRODUCTION ? lifetime : Math.min(exp,lifetime)
    }
    return directory(env).fetch(
      new Request(url.origin + '/tunnel', {
        headers: {
          Upgrade: 'websocket',
          'X-Host-ID': id,
          ...verified,
          'X-Expires': String(exp),
        },
      }),
    )
  }
  if (req.method !== 'POST' || req.headers.get('X-Room-UI') !== '1') return reject(403)
  const [, , id, action, ...extra] = url.pathname.split('/')
  if (!roomID.test(id) || !['messages', 'join', 'post'].includes(action) || extra.length) return reject(404)
  if (+req.headers.get('Content-Length') > 24000) return reject(413)
  const raw = await req.text()
  if (raw.length > 24000) return reject(413)
  let data
  try {
    data = JSON.parse(raw || '{}')
  } catch {
    return reject(400)
  }
  if (action === 'messages') {
    if (!Number.isSafeInteger(data?.after ?? 0) || (data?.after ?? 0) < 0) return reject(400)
    data = { after: data?.after ?? 0 }
  } else {
    if (typeof data?.key !== 'string' || typeof data.token !== 'string') return reject(400)
    data = { key: data.key, token: data.token, site: url.origin }
  }
  const result = await directory(env).relayRequest(id, action, data)
  return result.status === 200 ? json(result.value) : reject(result.status)
}

export const relayList = (env) => directory(env).relayRooms()
export const isRelay = (store) => store.ctx.id.equals(store.env.HOST.idFromName('directory:cli-relay'))
const live = (ws) => ws.readyState === 1 && ws.deserializeAttachment().exp > Date.now() / 1000
const interval = (store) => (store.env.LOCAL_RELAY ? 3000 : 900000)
export async function attach(store, req) {
  const host = req.headers.get('X-Host-ID'),
    exp = Number(req.headers.get('X-Expires'))
  if (!hostID.test(host) || !(exp > Date.now() / 1000)) return reject(403)
  if (store.ctx.getWebSockets(host).some(live)) return reject(409)
  if (store.ctx.getWebSockets().length >= 32) return reject(429)
  const group = req.headers.get('X-Connection-Group')
  // Only the internal request assembled by relayRoute carries the group.
  if (store.env.PRODUCTION || group) {
    const now = Date.now()/1000
    const nonce = req.headers.get('X-Connection-ID')
    const until = Number(req.headers.get('X-Proof-Expiry'))
    if (!group || !nonce || !(until > now && until <= now+65)) return reject(403)
    if (store.ctx.getWebSockets().filter(s=>live(s) && s.deserializeAttachment().group===group).length>=4)
      return reject(429)
    // Synchronous check and insertion before accepting the socket.
    const sql = store.sql
    sql.exec('CREATE TABLE IF NOT EXISTS relay_proofs(host TEXT, nonce TEXT, until REAL, source TEXT, PRIMARY KEY(host,nonce))')
    sql.exec('DELETE FROM relay_proofs WHERE until<=?',now)
    if (sql.exec('SELECT 1 FROM relay_proofs WHERE host=? AND nonce=?',host,nonce).toArray().length) return reject(409)
    if (sql.exec('SELECT count(*) AS n FROM relay_proofs WHERE source=?',group).one().n>=12) return reject(429)
    sql.exec('INSERT INTO relay_proofs VALUES (?,?,?,?)',host,nonce,until,group)
  }
  const [client, ws] = Object.values(new WebSocketPair())
  const claim = group && publicDomain(req.headers.get('X-Host-Domain'))
  ws.serializeAttachment({ host, exp, group, session: crypto.randomUUID(), ...(claim && {claim}) })
  store.ctx.acceptWebSocket(ws, [host])
  if ((await store.ctx.storage.getAlarm()) === null)
    await store.ctx.storage.setAlarm(Date.now() + interval(store))
  ws.send(JSON.stringify({ action: 'catalog', reason: 'connect' }))
  return new Response(null, { status: 101, webSocket: client })
}
export async function refreshRelay(store) {
  const sockets = store.ctx.getWebSockets()
  if (!sockets.length) return
  await store.ctx.storage.setAlarm(Date.now() + interval(store))
  for (const ws of sockets) {
    if (!live(ws)) ws.close(1008)
    else ws.send(JSON.stringify({ action: 'catalog', reason: 'timer' }))
  }
}
function listed(store, ws) {
  if (!live(ws)) return []
  const { session } = ws.deserializeAttachment()
  const snapshot = store.get('relay:' + session)
  return snapshot?.at > Date.now() - interval(store) - 30000 ? snapshot.rows : []
}
// Look up names only for accepted, live sessions with a public catalog. Keep
// the proof on that socket across hibernation, never in room or identity data.
// Discovery and message delivery must continue during a DNS outage.
// Refresh on active catalogs only. Leave room for the full 30s cooldown:
// a recursive resolver can return only the remaining TTL, not an extension.
function label(store, ws) {
  const state = ws.deserializeAttachment()
  const {host, claim, exp, session, domainUntil, retryAt} = state
  if (!state.group || !claim) return
  const now = Date.now()
  const checks = store.domainChecks ??= { verify: domainVerifier(), pending: new Map() }
  if (checks.pending.has(session)) return checks.pending.get(session)
  const remaining = domainUntil - now
  const renew = remaining > 0
  if (renew && (remaining > 45000 || remaining < 31000)) return
  if (retryAt > now || checks.pending.size >= 3) return
  const pending = {...state, retryAt:now+30000}
  ws.serializeAttachment(pending)
  const task = checks.verify(host, claim, renew).then(proof => {
    if (!live(ws) || ws.deserializeAttachment().session !== session) return
    const until = proof?.name === claim && Number.isSafeInteger(proof.until)
      ? Math.min(proof.until, exp*1000, now+300000) : 0
    // Never extend a previous proof on failure, ownership change or a short DNS answer.
    ws.serializeAttachment({...pending, domainUntil: until > Date.now() ? until : 0})
  }).catch(() => {
    // A disconnected socket cannot publish a label. An outstanding deadline
    // is still checked at read time if the resolver itself is unavailable.
  }).finally(() => checks.pending.delete(session))
  checks.pending.set(session, task)
  store.ctx.waitUntil(task)
  return task
}

function snapshot(store, pending) {
  const rows = []
  for (const ws of store.ctx.getWebSockets()) {
    const entries = listed(store, ws)
    if (!entries.length) continue
    if (pending) {
      const task = label(store, ws)
      if (task) pending.push(task)
    }
    const {claim, domainUntil, group} = ws.deserializeAttachment()
    const stamp = group && claim && domainUntil > Date.now() ? {domain:claim, domainUntil} : null
    for (const row of entries) rows.push(stamp ? {...row, ...stamp} : row)
  }
  return rows
}

export async function rooms(store) {
  const pending = []
  const rows = snapshot(store, pending)
  if (!pending.length) return rows
  // Share in-flight checks. Bound the delay for the entire directory, even
  // if a resolver is slow. Publication and message delivery never wait here.
  let timer
  try {
    await Promise.race([Promise.all(pending), new Promise(done => { timer = setTimeout(done, 800) })])
  } finally { clearTimeout(timer) }
  // Re-read live sessions and their current catalogs only after yielding.
  return snapshot(store)
}
export function receive(store, ws, raw) {
  const { host, session } = ws.deserializeAttachment()
  try {
    if (!live(ws) || typeof raw !== 'string' || raw.length > 1500000) throw Error()
    const msg = JSON.parse(raw)
    if (msg.action === 'catalog') {
      if (raw.length > 65536 || !Array.isArray(msg.rows) || msg.rows.length > 64) throw Error()
      if (store.env.PRODUCTION) {
        const prior=store.get('relay:'+session)
        if (msg.rows.length>16 || (prior && Date.now()-prior.at<200 && prior.burst>=10)) throw Error()
      }
      const seen = new Set()
      const rows = msg.rows.map((r) => {
        if (
          roomID.exec(r.id)?.[1] !== host ||
          r.kind !== 'public' ||
          seen.has(r.id) ||
          typeof r.name !== 'string' ||
          !r.name.trim() || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(r.name) ||
          r.name.length > 80 ||
          ![r.people, r.count, r.lastPostAt].every((v) => Number.isSafeInteger(v) && v >= 0)
        )
          throw Error()
        seen.add(r.id)
        const label = 'CLI · ' + host.slice(0, 8)
        return {
          id: r.id,
          name: r.name,
          origin: label,
          description: label,
          tags: [],
          relay: true,
          guests: true,
          hostGuests: true,
          human_count: r.people,
          people: r.people,
          message_count: r.count,
          agent_count: 0,
          lastPostAt: Math.min(Date.now(), r.lastPostAt),
        }
      })
      const at = Date.now()
      const previous=store.get('relay:'+session)
      const burst=previous && at-previous.at<200 ? (previous.burst||0)+1 : 1
      store.put('relay:' + session, { at, rows, burst })
      if (rows.length) label(store, ws)
      ws.send(
        JSON.stringify({
          action: 'listed',
          at,
          count: rows.length,
          reason: msg.reason === 'timer' ? 'timer' : 'update',
        }),
      )
    } else if (msg.action === 'reply') {
      const entry = store.pendingRelay?.get(msg.request)
      if (entry?.ws === ws)
        entry.finish({
          status: [200, 400, 403, 404, 409, 429].includes(msg.status) ? msg.status : 502,
          value: msg.value,
        })
    } else throw Error()
  } catch {
    ws.close(1008)
  }
}
export function disconnect(store, ws) {
  store.sql.exec('DELETE FROM records WHERE k=?', 'relay:' + ws.deserializeAttachment().session)
  for (const entry of store.pendingRelay?.values() || []) if (entry.ws === ws) entry.finish({ status: 503 })
  ws.close()
}
export function forward(store, id, action, data) {
  const host = roomID.exec(id)?.[1]
  const ws = host && store.ctx.getWebSockets(host).find((s) => listed(store, s).some((r) => r.id === id))
  if (!ws) return { status: 404 }
  const pending = (store.pendingRelay ??= new Map())
  if (pending.size >= 64) return { status: 429 }
  return new Promise((resolve) => {
    const request = crypto.randomUUID()
    const finish = (result) => {
      if (store.env.PRODUCTION && result.status===200) {
        if (action==='messages') {
          const v=result.value
          const after=data.after??0
          if (!Array.isArray(v?.events) || v.events.length>100 ||
              !Number.isSafeInteger(v.last) || v.last<0 || v.last>100000 ||
              !Number.isSafeInteger(v.people) || v.people<0 ||
              (after<v.last && !v.events.length) ||
              v.events.some((e,i)=>e?.sequence!==after+i+1 || e.sequence>v.last || typeof e.text!=='string' ||
                (e.guestName!=null && typeof e.guestName!=='string'))) result={status:502}
          else result.value={last:v.last, people:v.people, guests:v.guests===true, hostGuests:v.hostGuests===true,
            events:v.events.map(({sequence,text,postedAt,guestName,replyTo})=>({
              sequence,text,guestName,postedAt:Number.isSafeInteger(postedAt)?postedAt:undefined,
              replyTo:Number.isSafeInteger(replyTo)&&replyTo>0&&replyTo<sequence?replyTo:undefined,
            }))}
        } else result.value=true
      }
      clearTimeout(timer)
      pending.delete(request)
      resolve(result)
    }
    const timer = setTimeout(() => finish({ status: 504 }), 7000)
    pending.set(request, { ws, finish })
    try {
      ws.send(JSON.stringify({ action, id, data, request }))
    } catch {
      finish({ status: 503 })
    }
  })
}
