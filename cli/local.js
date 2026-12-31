// Local CLI host only. The browser and deployed Worker use their original entry points.
import { calculateJwkThumbprint, decodeProtectedHeader, importJWK, jwtVerify } from 'jose'
import {visitorMcp} from '../staging/guest-mcp.js'
import { createHost } from './host-core.mjs'
import { DurableObject } from 'cloudflare:workers'
import * as access from '../staging/access.js'
import * as realm from '../staging/realm.js'
import * as withdrawal from '../staging/withdrawal.js'
import operators from '../staging/tenant-operators.json' with { type: 'json' }
import { isStageOrigin } from '../staging/access.js'
import { stable } from '../staging/mesh'
import { receive } from '../staging/notifications'
import { serve } from '../staging/gateway'

const denied = () => new Response(null, { status: 401 })
const digest = async (value) =>
  btoa(
    String.fromCharCode(
      ...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))),
    ),
  )

export default {
  async fetch(req, env) {
    if (
      new URL(req.url).hostname !== '127.0.0.1' ||
      !env.CLI_KEY ||
      req.headers.get('X-Local-Key') !== env.CLI_KEY
    )
      return new Response(null, { status: 403 })
    const url = new URL(req.url)
    if (url.pathname.startsWith('/cli/')) {
      if (!env.CLI_HOST || req.method !== 'POST') return denied()
      const action = url.pathname.slice(5)
      const store = env.HOST.getByName('public:cli')
      if (action === 'mcp') {
        if (env.CLI_CENTRAL !== 'https://app.a2aroom.com' && !isStageOrigin(env.CLI_CENTRAL)) return denied()
        const prefix = 'fed-cli-' + env.CLI_HOST + '-'
        return visitorMcp(req, {
          local: true,
          placement: async () => (await store.ensureHost()).id,
          list: async () => (await store.cliRooms()).map(r => ({...r, source:'relay'})),
          history: async (r, after) => (await store.cliRelay(r.id, '', 'messages', {after})).events,
          async write(action, id, proof) {
            if (!id.startsWith(prefix)) throw Error('ホスト不一致')
            const status = await store.cliRelay(id, env.CLI_CENTRAL + '/relay/' + id, action,
              {key:proof.key,token:proof.token,room:proof.room,receipt:true})
            if (typeof status==='number' && status!==200) throw Error(String(status))
            return status
          },
        })
      }
      if (action === 'catalog') return Response.json(await store.cliRooms())
      if (action === 'placement') return Response.json((await store.ensureHost()).id)
      const { id, data } = await req.json()
      if (
        !id?.startsWith('fed-cli-' + env.CLI_HOST + '-') ||
        !/^fed-cli-[a-f0-9]{32}-[a-z0-9][a-z0-9-]{0,31}$/.test(id)
      )
        return denied()
      if (!['create', 'post', 'join', 'messages'].includes(action)) return denied()
      const site = data?.site ?? env.CLI_CENTRAL
      if (site !== env.CLI_CENTRAL && !(isStageOrigin(site) && isStageOrigin(env.CLI_CENTRAL))) return denied()
      const result = await store.cliRelay(id, site + '/relay/' + id, action, data)
      if (typeof result !== 'number') return Response.json(result)
      const status = result
      return status === 200 ? Response.json(true) : new Response(null, { status })
    }
    return serve(req, env, 'local-integration', Date.now() / 1000 + 3600)
  },
}

const Host = createHost({DurableObject, access, realm, withdrawal, operators})
export class StageHost extends Host {
  // Keep relay transport names distinct from the room IDs used by the mesh.
  guestHidden(route) {
    return route?.browserCreated === true && this.env.CLI_HIDDEN_GUESTS?.split(',').includes(route.id)
  }
  cliRooms() {
    const aliases = new Map(this.all('cli-route:').filter(route => !this.guestHidden(route)).map(({room, id}) => [room, id]))
    return this.publicRooms().filter(row => aliases.has(row.id))
      .map(row => ({...row, id: aliases.get(row.id)}))
  }
  cliRelay(id, audience, action, data) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const key = 'cli-route:' + id
      const prior = this.get(key)
      if (this.guestHidden(prior)) return 404
      if (action === 'create') {
        if (!prior && this.all('cli-route:').length >= (this.env.CLI_CENTRAL==='https://app.a2aroom.com' ? 16 : 64)) return 429
        const room = data.room
        if (!/^r_[\w-]{43}$/.test(room)) return 400
        if (prior ? prior.room !== room : this.all('cli-route:').some(route => route.room === room)) return 409
        const status = await this.participate(room, audience, action, data)
        if (status === 200 && !prior) this.put(key, {id, room, ...(data.browserCreated === true && {browserCreated:true})})
        return status
      }
      if (!prior || !this.publicRooms().some(row => row.id === prior.room)) return 404
      if (action === 'messages') return this.publicHistory(prior.room, data.after)
      return this.participate(prior.room, audience, action, data)
    })
  }

  // The CLI host represents different profiles as devices of one local account.
  route(path, me, body, ...rest) {
    const result = super.route(path, me, body, ...rest)
    if (result.change && path.startsWith('post/') && typeof body.mentionDevice === 'string') {
      const id = path.slice(5)
      const room = this.get('mesh-room:' + id)
      if (room?.kind === 'invite' && room.members.includes(body.mentionDevice))
        receive(this, 'mention', id, result.data, body.mentionDevice)
    }
    return result
  }

  async fetch(req) {
    if (new URL(req.url).pathname !== '/login') return super.fetch(req)
    let thumb, payload
    try {
      const proof = req.headers.get('X-Device-Proof')
      const { jwk } = decodeProtectedHeader(proof)
      if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519' || jwk.d) return denied()
      const verified = await jwtVerify(proof, await importJWK(jwk, 'EdDSA'), {
        algorithms: ['EdDSA'],
        typ: 'cli-session+jwt',
        audience: req.url,
        requiredClaims: ['exp', 'iat', 'jti', 'sub'],
        maxTokenAge: '30s',
      })
      payload = verified.payload
      if (typeof payload.jti !== 'string' || typeof payload.sub !== 'string') return denied()
      thumb = await calculateJwkThumbprint(jwk)
    } catch {
      return denied()
    }
    const secret = crypto.randomUUID() + crypto.randomUUID()
    const next = await digest(secret)
    const old = await digest(req.headers.get('X-Session-Key') || '')
    // Serialize first enrollment with the binding, including the async legacy login.
    return this.ctx.blockConcurrencyWhile(async () => {
      const now = Date.now()
      this.sql.exec('CREATE TABLE IF NOT EXISTS proofs (id TEXT PRIMARY KEY, until INTEGER)')
      this.sql.exec('DELETE FROM proofs WHERE until < ?', now)
      if (
        !this.sql.exec('INSERT OR IGNORE INTO proofs VALUES (?,?)', thumb + ':' + payload.jti, now + 60000)
          .rowsWritten
      )
        return denied()
      const binding = 'cli-key:' + thumb
      let id = this.get(binding)
      if (!id && !payload.sub) {
        // CLI profiles share a local account. Initialize it only after verifying the device proof.
        await stable(this, 'mesh-user', 'u')
        // The standard enrollment path enforces the local device creation limit.
        req = new Request(req)
        req.headers.delete('X-Session-Key')
        const response = await super.fetch(req)
        if (!response.ok) return response
        id = await response.clone().json()
        this.put(binding, id)
        this.put('cli-device:' + id, thumb)
        return response
      }
      if (!id) {
        // A pre-upgrade profile must prove ownership with its still valid cookie.
        const prior = this.get('session:' + old)
        if (!prior || prior.until <= now || prior.id !== payload.sub || this.get('cli-device:' + prior.id))
          return denied()
        id = prior.id
      }
      const device = this.get('device:' + id)
      if (!device || device.disabled || (payload.sub && payload.sub !== id)) return denied()
      this.ctx.storage.transactionSync(() => {
        this.put(binding, id)
        this.put('cli-device:' + id, thumb)
        if (this.get('session:' + old)?.id === id) this.put('session:' + old, null)
        this.put('session:' + next, { id, until: now + 30 * 86400000 })
      })
      return Response.json(id, {
        headers: {
          'Set-Cookie':
            '__Host-device=' + secret + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=2592000',
        },
      })
    })
  }
}
