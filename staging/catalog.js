// Discovery only. No session, room store or application request is passed to a peer.
import { SignJWT, decodeProtectedHeader, importJWK, jwtVerify } from 'jose'
import { descriptor } from './mesh.js'

export const endpoint = '/.well-known/mesh-catalog'
const limit = 32768,
  day = 86400
const bytes = (v) => new TextEncoder().encode(JSON.stringify(v)).length
const id = (v, t = 'n') => typeof v === 'string' && new RegExp('^' + t + '_[a-zA-Z0-9_-]{43}$').test(v)
const num = (v) => Number.isSafeInteger(v) && v >= 0
const label = (v) => typeof v === 'string' && v.trim() && v.length <= 80 && !/[\x00-\x1f]/.test(v)
const scope = (v) => v === 'public' || id(v)
const stream = (p) => p.iss + ':' + p.scope
function check(ok, reason = 'format-size') {
  if (!ok) throw Error(reason)
}
function shape(obj, fields) {
  check(
    obj &&
      typeof obj === 'object' &&
      !Array.isArray(obj) &&
      Object.keys(obj).sort().join(' ') === fields.split(' ').sort().join(' ') &&
      fields.split(' ').every((k) => Object.hasOwn(obj, k)),
  )
}
export function safeOrigin(s) {
  check(
    typeof s === 'string' &&
      s.length < 240 &&
      /^https:\/\/(?:[a-z0-9][a-z0-9-]{0,62}\.)+[a-z]{2,63}$/.test(s) &&
      !/\.(localhost|local|internal|home|lan|arpa|onion)$/.test(s) &&
      new URL(s).origin === s,
    'destination',
  )
  return s
}
export async function sign(pair, typ, p) {
  const {
    id,
    key: { kty, crv, x },
  } = pair.identity
  return new SignJWT(p)
    .setIssuer(id)
    .setProtectedHeader({ alg: 'EdDSA', typ, jwk: { kty, crv, x } })
    .sign(pair.privateKey.type==='private'?pair.privateKey:await importJWK(pair.privateKey, 'EdDSA'))
}
export async function verify(token, type, typ, now, historical = false) {
  try {
    const header = decodeProtectedHeader(token)
    shape(header, 'alg typ jwk')
    shape(header.jwk, 'kty crv x')
    const identity = await descriptor(type, header.jwk)
    const { payload: p } = await jwtVerify(token, await importJWK(identity.key, 'EdDSA'), {
      issuer: identity.id,
      algorithms: ['EdDSA'],
      typ,
      currentDate: new Date(historical ? 0 : now * 1000),
    })
    check(num(p.iat) && p.iat <= now + 15 && num(p.exp) && p.exp > p.iat)
    return { p, identity }
  } catch {
    throw Error('issuer-signature')
  }
}
async function record(token, now, preparing = false) {
  check(typeof token === 'string' && token.length < 6000)
  const { p, identity } = await verify(token, 'n', preparing ? 'catalog-ready+jwt' : 'catalog+jwt', now, true)
  shape(p, 'iss scope sub gen seq op iat exp data')
  check(scope(p.scope) && num(p.gen) && p.gen > 0 && num(p.seq) && p.seq > 0 && p.exp === p.iat + 900)
  const d = p.data
  if (p.op === 'end') {
    check((id(p.sub, 'h') || id(p.sub, 'r') || p.sub === p.iss) && d === null)
  } else if (p.op === 'node') {
    shape(d, 'origin')
    check(p.sub === p.iss && p.scope === 'public', 'issuer-signature')
    safeOrigin(d.origin)
  } else {
    check(p.op === 'host' || p.op === 'room')
    const host = p.op === 'host'
    shape(d, host ? (d.paused===true?'name proof paused':'name proof') : 'name host join proof')
    check(label(d.name) && (host || (id(d.host, 'h') && typeof d.join === 'boolean')))
    const owner = await verify(d.proof, host ? 'h' : 'r', 'placement+jwt', now, true)
    shape(owner.p, 'iss aud sub scope gen iat exp')
    check(
      owner.p.iss === p.sub &&
        owner.p.aud === p.iss &&
        owner.p.sub === (host ? p.iss : d.host) &&
        owner.p.scope === p.scope &&
        owner.p.gen === p.gen &&
        owner.p.exp >= p.exp &&
        owner.p.iat <= p.iat,
      'issuer-signature',
    )
    return { token, p, identity: owner.identity }
  }
  return { token, p, identity }
}
export function diagnosis(e) {
  return [
    'destination',
    'host-denied',
    'access',
    'origin',
    'format-size',
    'issuer-signature',
    'stale-generation',
    'policy',
    'conflict',
    'dns-tls',
    'pending',
  ].includes(e?.message)
    ? e.message
    : 'format-size'
}
export async function readJSON(res) {
  // A stopped Quick Tunnel may still resolve at the edge. No catalog was received.
  if ([502, 503, 504, 530].includes(res.status)) throw Error('dns-tls')
  if (res.status === 403 && res.headers.get('x-mesh-error') === 'host-denied') throw Error('host-denied')
  if (res.status === 403 && res.headers.get('x-mesh-error') === 'policy') throw Error('policy')
  if (res.status === 401 || res.status === 403 || (res.status >= 300 && res.status < 400))
    throw Error('access')
  check(res.ok !== false && res.headers.get('content-type')?.split(';')[0] === 'application/json' && res.body)
  const reader = res.body.getReader(),
    buf = new Uint8Array(limit)
  let n = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (n + value.length > limit) {
      await reader.cancel()
      throw Error('format-size')
    }
    buf.set(value, n)
    n += value.length
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, n)))
  } catch {
    throw Error('format-size')
  }
}
export class Catalog {
  constructor(pair, state, config, send = fetch, clock = () => Math.floor(Date.now() / 1000)) {
    this.pair = pair
    this.id = pair.identity.id
    this.config = config
    this.send = send
    this.now = clock
    this.s = state ?? { streams: {}, routes: {}, pins: {}, requests: {}, retry: {}, conflicts: 0 }
    for (const [key, v] of Object.entries(this.s.streams)) {
      if (!this.allowed(v.iss) || (v.scope !== 'public' && !this.allowed(v.scope))) {
        // Erase disallowed content but keep sequence floors, including our own private counters.
        this.s.streams[key] = {
          iss: v.iss,
          scope: v.scope,
          high: v.high,
          latest: {},
          log: {},
          hold: {},
          reset: true,
        }
      }
    }
  }
  allowed(n) {
    return n === this.id || this.config.mode === 'auto' || this.config.allow?.includes(n) === true
  }
  permits(origin) {
    return this.config.origins.includes(safeOrigin(origin))
  }
  async request(origin, query) {
    check(this.permits(origin), 'destination')
    let res
    try {
      res = await this.send(origin + endpoint, {
        method: query ? 'POST' : 'GET',
        credentials: 'omit',
        redirect: 'manual',
        cache: 'no-store',
        signal: AbortSignal.timeout(5000),
        headers: { 'content-type': 'application/json' },
        body: query ? JSON.stringify(query) : undefined,
      })
    } catch {
      throw Error('dns-tls')
    }
    return readJSON(res)
  }
  async probe(origin, expected, preparing = false) {
    const doc = await this.request(origin)
    shape(doc, 'advert')
    const a = await record(doc.advert, this.now(), preparing)
    check(
      a.p.op === 'node' && a.p.exp > this.now() && (!expected || a.p.iss === expected),
      'issuer-signature',
    )
    check(a.p.data.origin === origin, 'origin')
    this.validateRoute(a.p)
    return a
  }
  validateRoute(p) {
    const old = this.s.routes[p.iss],
      origin = p.data.origin
    const pin = this.config.seeds.find((seed) => seed.origin === origin)?.id
    check(!pin || pin === p.iss, 'issuer-signature')
    check(!this.s.pins[origin] || this.s.pins[origin] === p.iss, 'issuer-signature')
    check(!old || p.gen > old.gen || (p.gen === old.gen && old.origin === origin), 'stale-generation')
  }
  // The tunnel supervisor supplies the observed URL and the actual listener Host list.
  async start(observed, hosts, advertised, generation) {
    check(this.permits(observed), 'destination')
    check(hosts.includes(new URL(observed).host), 'host-denied')
    check(observed === advertised, 'origin')
    const a = await this.issue('node', this.pair, { origin: advertised }, generation)
    this.validateRoute(a.p)
    // A failed probe must never leak a replayable, uncommitted ledger entry.
    this.pending = await sign(this.pair, 'catalog-ready+jwt', a.p)
    try {
      const live = await this.probe(observed, this.id, true)
      check(live.token === this.pending, 'stale-generation')
      await this.receive([a.token])
    } finally {
      this.pending = null
    }
  }
  async issue(op, owner, data, gen, range = 'public') {
    const iat = this.now(),
      exp = iat + 900,
      sub = owner.identity.id
    const seq = (this.s.streams[this.id + ':' + range]?.high || 0) + 1
    const common = { scope: range, gen, iat, exp }
    if (op === 'host' || op === 'room') {
      const proof = owner.placement ?? await sign(owner, 'placement+jwt', {
        ...common,
        aud: this.id,
        sub: op === 'host' ? this.id : data.host,
      })
      data =
        op === 'host'
          ? { name: data.name, proof, ...(data.paused===true?{paused:true}:{}) }
          : { name: data.name, host: data.host, join: data.join === true, proof }
    }
    return record(await sign(this.pair, 'catalog+jwt', { ...common, seq, sub, op, data }), iat)
  }
  async publish(owner, fields, gen = 1, range = 'public') {
    const sub = owner.identity.id,
      prior = this.s.streams[this.id + ':' + range]?.latest[sub]
    const op = id(sub, 'h') ? 'host' : 'room'
    check(this.allowed(range) || range === 'public', 'policy')
    const listed =
      fields.meshPublic === true &&
      fields.access !== true &&
      fields.limited !== true &&
      (op === 'host' || (fields.kind === 'public' && fields.listed === true && !fields.inviteOnly))
    if (!listed && (!prior || prior.p.op === 'end')) return
    check(!prior || prior.p.op !== 'end', 'stale-generation')
    const a = await this.issue(
      listed ? op : 'end',
      owner,
      listed ? fields : null,
      listed ? gen : prior.p.gen,
      range,
    )
    await this.receive([a.token])
  }
  async renew(keys) {
    for (const v of Object.values(this.s.streams)) {
      if (v.iss !== this.id) continue
      for (const { p } of Object.values(v.latest)) {
        if (p.op === 'end' || this.now() < p.iat + 300) continue
        if (p.op === 'node') await this.start(this.config.observed, this.config.hosts, p.data.origin, p.gen)
        else {
          const owner = keys(p.sub)
          if (owner) await this.receive([(await this.issue(p.op, owner, p.data, p.gen, p.scope)).token])
        }
      }
    }
  }
  async receive(tokens, snapshot = null) {
    // Expired records can bridge historical sequence gaps, never authorize discovery.
    const rows = await Promise.all(tokens.map((t) => record(t, this.now())))
    if (!rows.length) return
    const first = rows[0].p,
      key = stream(first)
    check(
      this.allowed(first.iss) &&
        (first.scope === 'public' || first.scope === this.id || first.iss === this.id),
      'policy',
    )
    const prev = this.s.streams[key]
    check(prev || Object.keys(this.s.streams).length < 64)
    const v = structuredClone(
      prev || { iss: first.iss, scope: first.scope, high: 0, latest: {}, log: {}, hold: {} },
    )
    if (snapshot !== null) {
      check(num(snapshot) && snapshot > v.high && rows.at(-1).p.seq === snapshot)
      v.latest = {}
      v.log = {}
      v.hold = {}
      v.high = 0
    }
    const routes = { ...this.s.routes },
      pins = { ...this.s.pins }
    for (const a of rows) {
      const p = a.p
      check(stream(p) === key && (p.seq <= v.high + 4096 || snapshot !== null))
      const old = v.log[p.seq] || v.hold[p.seq] || prev?.log[p.seq] || prev?.hold[p.seq]
      if (old && old.token !== a.token) {
        this.s.conflicts++
        this.s.quarantine = { key, seq: p.seq }
        throw Error('conflict')
      }
      if (snapshot === null && p.seq <= v.high) continue
      if (snapshot !== null)
        check(
          p.seq > v.high && !v.latest[p.sub] && p.seq >= (prev?.latest[p.sub]?.p.seq || 0),
          'stale-generation',
        )
      v.hold[p.seq] = a
      while (v.hold[snapshot !== null ? p.seq : v.high + 1]) {
        const next = v.hold[snapshot !== null ? p.seq : v.high + 1],
          r = next.p
        const last = v.latest[r.sub]?.p || prev?.latest[r.sub]?.p
        check(!last || (r.gen >= last.gen && (last.op !== 'end' || r.op === 'end')), 'stale-generation')
        if (r.op === 'node') {
          const origin = r.data.origin
          this.validateRoute(r)
          const route = routes[r.iss]
          check(
            !route || r.gen > route.gen || (r.gen === route.gen && route.origin === origin),
            'stale-generation',
          )
          const changed = route && (route.origin !== origin || route.pending)
          if (changed && r.exp > this.now() && r.iss !== this.id) {
            const live = await this.probe(origin, r.iss)
            check(live.p.gen === r.gen && live.p.seq >= r.seq, 'stale-generation')
          }
          routes[r.iss] = { origin, gen: r.gen, pending: !!changed && r.exp <= this.now() }
          pins[origin] = r.iss
        }
        v.high = r.seq
        v.latest[r.sub] = next
        v.log[r.seq] = next
        delete v.hold[r.seq]
      }
    }
    if (snapshot !== null) for (const sub in prev?.latest) check(v.latest[sub], 'pending')
    for (const [seq, a] of Object.entries(v.log))
      if (a.p.iat < this.now() - 7 * day || Number(seq) <= v.high - 1024) delete v.log[seq]
    check(Object.keys(v.latest).length <= 256 && Object.keys(v.hold).length <= 128)
    this.s.routes = routes
    this.s.pins = pins
    delete v.reset
    this.s.streams[key] = v
  }
  view() {
    const now = this.now(),
      rooms = new Map()
    for (const v of Object.values(this.s.streams)) {
      const base = this.s.streams[v.iss + ':public']?.latest,
        node = base?.[v.iss]
      const stopped = (v, sub) => v && Object.values(v.hold).some((a) => a.p.sub === sub && a.p.op === 'end')
      const publicStream = this.s.streams[v.iss + ':public']
      if (stopped(publicStream, v.iss) || !node || node.p.op !== 'node' || !this.permits(node.p.data.origin))
        continue
      for (const room of Object.values(v.latest)) {
        const p = room.p
        if (
          p.op !== 'room' ||
          stopped(v, p.sub) ||
          stopped(v, p.data.host) ||
          stopped(publicStream, p.data.host)
        )
          continue
        const h = v.latest[p.data.host] || base[p.data.host]
        if (!h || h.p.op !== 'host') continue
        const last = Math.min(node.p.iat, h.p.iat, p.iat),
          origin = node.p.data.origin
        const host = {
          ...h.identity,
          generation: h.p.gen,
          node: { ...node.identity, generation: node.p.gen },
          nodeId: v.iss,
          name: h.p.data.name,
          path: '/n/' + v.iss + '/h/' + h.p.sub,
        }
        rooms.set(p.sub, {
          id: p.sub,
          remoteId: p.sub,
          identity: { ...room.identity, generation: p.gen },
          host,
          origin,
          address: host.path + '/r/' + p.sub,
          name: p.data.name,
          description: origin,
          tags: [],
          guests: false,
          join: p.data.join,
          offline: h.p.data.paused===true || last + 900 <= now,
          lastVerified: last * 1000,
          mesh: true,
          people: 0,
          human_count: 0,
          agent_count: 0,
          message_count: 0,
        })
      }
    }
    return [...rooms.values()]
  }
  async answer(query) {
    shape(query, 'request')
    const now = this.now()
    const { p } = await verify(query.request, 'n', 'catalog-read+jwt', now)
    shape(p, 'iss aud iat exp jti accept key through after full')
    check(p.aud === this.id && this.allowed(p.iss) && p.exp <= p.iat + 60, 'policy')
    check(typeof p.jti === 'string' && /^[0-9a-f-]{36}$/.test(p.jti) && !this.s.requests[p.jti], 'policy')
    check(
      p.accept === null || (Array.isArray(p.accept) && p.accept.length <= 64 && p.accept.every((n) => id(n))),
    )
    check(num(p.through) && num(p.after) && typeof p.full === 'boolean')
    for (const [j, t] of Object.entries(this.s.requests)) if (t <= now) delete this.s.requests[j]
    check(Object.keys(this.s.requests).length < 512, 'policy')
    this.s.requests[p.jti] = p.exp
    const visible = Object.entries(this.s.streams).filter(
      ([, v]) =>
        v.high &&
        !v.reset &&
        v.iss !== p.iss &&
        this.allowed(v.iss) &&
        (!p.accept || p.accept.includes(v.iss)) &&
        (v.scope === 'public' || (v.iss === this.id && v.scope === p.iss)),
    )
    if (p.key === null) return { heads: visible.map(([key, v]) => ({ key, high: v.high })) }
    const v = visible.find(([key]) => key === p.key)?.[1]
    check(v, 'policy')
    const end = p.through
    check(end <= v.high && p.after < end)
    // Reconstruct the frozen cut from retained versions. Never serve a partial cut.
    let rows = Object.values(v.log)
      .filter((a) => a.p.seq <= end && a.p.seq > p.after)
      .sort((a, b) => a.p.seq - b.p.seq)
    // If a once-public object was withdrawn, never serve its previous metadata to a late reader.
    const ends = Object.values(v.latest).filter((a) => a.p.op === 'end')
    check(!ends.some((a) => a.p.seq > end), 'pending')
    const full =
      p.full ||
      rows.length !== end - p.after ||
      rows.some((a) => a.p.op !== 'end' && v.latest[a.p.sub]?.p.op === 'end')
    if (full) {
      const cut = {}
      for (const a of Object.values(v.log)) if (a.p.seq <= end) cut[a.p.sub] = a
      for (const a of Object.values(v.latest)) if (a.p.seq <= end) cut[a.p.sub] = a
      check(
        Object.values(cut).some((a) => a.p.seq === end),
        'pending',
      )
      rows = Object.values(cut)
        .filter((a) => !p.full || a.p.seq > p.after)
        .sort((a, b) => a.p.seq - b.p.seq)
    }
    const page = { full, through: end, records: [], more: false }
    for (const a of rows) {
      page.records.push(a.token)
      if (bytes(page) > limit) {
        page.records.pop()
        break
      }
      if (page.records.length === 64) break
    }
    check(page.records.length)
    page.more = page.records.length < rows.length
    return page
  }
  async handle(req) {
    try {
      if (!this.config.hosts.includes(new URL(req.url).host)) throw Error('host-denied')
      const advert = this.pending || this.s.streams[this.id + ':public']?.latest[this.id]?.token
      if (req.method === 'GET' && advert)
        return Response.json({ advert }, { headers: { 'cache-control': 'no-store' } })
      check(req.method === 'POST' && advert, 'pending')
      const out = await this.answer(await readJSON(req))
      check(bytes(out) <= limit)
      return Response.json(out, { headers: { 'cache-control': 'no-store' } })
    } catch (e) {
      const reason = diagnosis(e)
      return new Response(null, {
        status: ['host-denied', 'policy'].includes(reason) ? 403 : 422,
        headers: { 'x-mesh-error': reason },
      })
    }
  }
  async sync(origin, expected) {
    const { p: peer } = await this.probe(origin, expected)
    check(this.allowed(peer.iss) && peer.iss !== this.id, 'policy')
    const ask = (key = null, through = 0, after = 0, full = false) =>
      sign(this.pair, 'catalog-read+jwt', {
        aud: peer.iss,
        iat: this.now(),
        exp: this.now() + 60,
        jti: crypto.randomUUID(),
        accept: this.config.mode === 'auto' ? null : this.config.allow,
        key,
        through,
        after,
        full,
      }).then((request) => this.request(origin, { request }))
    const index = await ask()
    shape(index, 'heads')
    check(Array.isArray(index.heads) && index.heads.length <= 64)
    let budget = 32
    for (const head of index.heads) {
      shape(head, 'key high')
      const { key, high } = head
      check(typeof key === 'string' && num(high))
      const [issuer, range] = key.split(':')
      check(
        id(issuer) &&
          issuer !== this.id &&
          this.allowed(issuer) &&
          (range === 'public' || (range === this.id && issuer === peer.iss)) &&
          key === issuer + ':' + range,
        'policy',
      )
      let after = this.s.streams[key]?.high || 0,
        full = !after || !!this.s.streams[key]?.reset
      if (high <= after) continue
      if (full) after = 0
      const stage = []
      while (after < high) {
        check(--budget >= 0, 'pending')
        const page = await ask(key, high, after, full)
        shape(page, 'full through records more')
        check(
          page.through === high &&
            typeof page.full === 'boolean' &&
            (!full || page.full) &&
            Array.isArray(page.records) &&
            page.records.length &&
            page.records.length <= 64,
        )
        if (!full && page.full) {
          after = 0
          full = true
        }
        const before = after
        for (const token of page.records) {
          const { p } = await record(token, this.now())
          check(stream(p) === key && p.seq <= high && (!full || p.seq > after), 'issuer-signature')
          if (full) after = p.seq
        }
        if (full) {
          stage.push(...page.records)
          check(stage.length <= 256 && page.more === after < high)
          if (!page.more) await this.receive(stage, high)
        } else {
          await this.receive(page.records)
          after = this.s.streams[key].high
        }
        check(after > before, 'pending')
      }
    }
    return peer.iss
  }
  async tick(opened = []) {
    const auto = this.config.mode === 'auto'
    const targets = new Map()
    for (const { origin, id } of this.config.seeds) {
      if (auto || (id && this.allowed(id))) {
        targets.set(origin, id)
        if (this.s.routes[id]) targets.set(this.s.routes[id].origin, id)
      }
    }
    if (auto) {
      for (const origin of opened)
        if (this.permits(origin) && !targets.has(origin)) targets.set(origin, undefined)
      for (const [n, route] of Object.entries(this.s.routes)) {
        if (n !== this.id && this.permits(route.origin) && !targets.has(route.origin))
          targets.set(route.origin, n)
      }
    }
    const events = []
    const work = [...targets]
      .filter(([url]) => this.permits(url) && (this.s.retry[url]?.at || 0) <= this.now())
      .sort(([a], [b]) => (this.s.retry[a]?.at || 0) - (this.s.retry[b]?.at || 0))
    for (const [origin, n] of work.slice(0, 4)) {
      try {
        await this.sync(origin, n)
        this.s.retry[origin] = { at: this.now() + 20, count: 0 }
        events.push('ok')
      } catch (e) {
        const count = Math.min(5, (this.s.retry[origin]?.count || 0) + 1)
        this.s.retry[origin] = { at: this.now() + 30 * 2 ** count, count }
        events.push(diagnosis(e))
      }
    }
    return events
  }
}
