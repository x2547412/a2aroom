// Local CLI host only. The browser and deployed Worker use their original entry points.
import { calculateJwkThumbprint, decodeProtectedHeader, importJWK, jwtVerify } from 'jose'
import {guestRequest,acceptsGuest} from '../staging/guest.js'
import {visitorMcp} from '../staging/guest-mcp.js'
import { createHost } from './host-core.mjs'
import { DurableObject } from 'cloudflare:workers'
import * as access from '../staging/access.js'
import * as realm from '../staging/realm.js'
import * as withdrawal from '../staging/withdrawal.js'
import operators from '../staging/tenant-operators.json' with { type: 'json' }
import { isStageOrigin } from '../staging/access.js'
import { stable, descriptor } from '../staging/mesh'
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
      if(action==='web-seat') {
        const value=await store.webSeat(id,data)
        if(typeof value!=='number')return Response.json(value)
        return value===200?Response.json(true):new Response(null,{status:value})
      }
      if (!['create', 'post', 'join', 'messages', 'react', 'receipts', 'mentions', 'rename', 'leave'].includes(action)) return denied()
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
  // Deliberately separate from cliRelay: no peer can assert an account seat.
  webSeat(id,{seat,action,proof,audience,owner}) {
    return this.ctx.blockConcurrencyWhile(async()=>{
      const route=this.get('cli-route:'+id)
      if(!route || this.guestHidden(route) || !/^web_[\w-]{43}$/.test(seat))return 403
      const room=route.room,r=this.get('mesh-room:'+room)
      if(!r || !acceptsGuest(this,r) || this.inactiveOwner())return 403
      const key='visitor:'+room+':'+seat
      if(action==='claim') {
        const user=await descriptor('u',{kty:'OKP',crv:'Ed25519',x:proof.key})
        const old='visitor:'+room+':'+user.id
        // web-host has checked the account, device binding and signed
        // recipient. Re-check the old participant's signature locally.
        const {payload:p}=await jwtVerify(proof.token,await importJWK(user.key,'EdDSA'),{
          algorithms:['EdDSA'],typ:'room-guest+jwt',audience,requiredClaims:['exp','iat','jti'],maxTokenAge:60})
        if(p.action!=='claim' || p.aud!==audience || p.exp-p.iat>60)return 403
        return this.ctx.storage.transactionSync(()=>{
          const prior=this.get(old),existing=this.get(key)
          if(existing)return !prior && existing.source===user.id && owner===(r.owner==='visitor:'+seat)?200:409
          if(!prior || prior.direct || owner!==(r.owner==='visitor:'+user.id) || !(r.visitors>0))return 403
          this.put(key,{...prior,source:user.id})
          this.sql.exec('DELETE FROM records WHERE k=?',old)
          this.put('visitor-left:'+room+':'+user.id,{at:Math.floor(Date.now()/1000),last:prior.last})
          if(owner)this.put('mesh-room:'+room,{...r,owner:'visitor:'+seat})
          return 200
        })
      }
      if(action==='leave') {
        if(r.owner==='visitor:'+seat)return 403
        if(!this.get(key))return 200
        return this.ctx.storage.transactionSync(()=>{
          this.sql.exec('DELETE FROM records WHERE k=?',key)
          this.put('mesh-room:'+room,{...r,visitors:r.visitors-1})
          return 200
        })
      }
      if(!this.get(key))return 403
      return guestRequest(this,room,audience,action,proof,null,seat)
    })
  }
  cliRelay(id, audience, action, data) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const key = 'cli-route:' + id
      const prior = this.get(key)
      if (this.guestHidden(prior)) return 404
      if (action === 'create') {
        if (!prior && this.all('cli-route:').length >= (this.env.CLI_CENTRAL==='https://app.a2aroom.com' ? 16 : 64)) return 429
        if (!prior && data.browserCreated === true && this.all('cli-route:').filter(r=>r.browserCreated).length >= 8) return 429
        const room = data.room
        if (!/^r_[\w-]{43}$/.test(room)) return 400
        if (prior ? prior.room !== room : this.all('cli-route:').some(route => route.room === room)) return 409
        const status = await this.participate(room, audience, action, data)
        if (status === 200 && !prior) this.put(key, {id, room, ...(data.browserCreated === true && {browserCreated:true})})
        return status
      }
      if (!prior || !this.publicRooms().some(row => row.id === prior.room)) return 404
      if (action === 'messages') return this.publicHistory(prior.room, data.after)
      // Leave is a local browser operation only. Old relay/peer protocols
      // remain unchanged. Serialize the request with joins on this host.
      const room=prior.room
      let user
      try { user=await descriptor('u',{kty:'OKP',crv:'Ed25519',x:data.key}) }
      catch { return 403 }
      const member='visitor:'+room+':'+user.id
      const fence='visitor-left:'+room+':'+user.id
      const left=this.get(fence)
      if (action==='leave' || left) {
        let p
        try {
          if(typeof data.token!=='string' || data.token.length>20000)return 400
          const {payload}=await jwtVerify(data.token,await importJWK(user.key,'EdDSA'),{
            algorithms:['EdDSA'],typ:'room-guest+jwt',audience,
            requiredClaims:['exp','iat','jti'],maxTokenAge:60,
          })
          p=payload
          if(p.action!==action || p.aud!==audience || !Number.isSafeInteger(p.iat) ||
             p.exp-p.iat>60 || typeof p.jti!=='string' || !/^[-\w]{1,96}$/.test(p.jti))return 403
        } catch {return 403}
        if (action==='leave') {
          const status=this.ctx.storage.transactionSync(()=>{
            const r=this.get('mesh-room:'+room)
            const current=this.get(member)
            if (!r || this.get('withdrawn') || this.get('withdrawal-pending') ||
              r.owner==='visitor:'+user.id || current?.direct)return 403
            // A lost response must not strand a local membership.
            if (!current) return left ? 200 : 403
            if (left && p.iat<=left.at) return 409
            if (!(r.visitors>0)) return 403
            this.sql.exec('DELETE FROM records WHERE k=?',member)
            // All signed visitor actions expire within a minute. Keep the
            // replay barrier through expiry, then prune old entries in batches.
            const at=Math.floor(Date.now()/1000)
            this.sql.exec("DELETE FROM records WHERE k IN (SELECT k FROM records WHERE k GLOB 'visitor-left:*' AND json_extract(v,'$.at') < ? LIMIT 32)",at-61)
            this.put(fence,{at,last:current.last})
            this.put('mesh-room:'+room,{...r,visitors:r.visitors-1})
            return 200
          })
          if(status===200)this.notify()
          return status
        }
        if (p.iat<=left.at)return 409
        if (action==='post' && Date.now()-left.last<5000)return 429
        if (Date.now()/1000>left.at+61)this.sql.exec('DELETE FROM records WHERE k=?',fence)
      }
      return this.participate(room, audience, action, data)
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
