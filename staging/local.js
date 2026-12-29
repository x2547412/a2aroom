import {tenancyRoute} from './tenant-store.js'
import {meshRoute} from './catalog-store.js'
import {relayRoute} from './relay'
import { origin, customOrigin } from './access'
import {discovery} from './federation'
// Miniflare entry point only. The release config points to worker.js.
import { googleGateway } from './google'
import { missing, retiredPath, serveLanding, serve } from './gateway'
import { StageHost as Host } from './host'
export class StageHost extends Host {
  constructor(ctx, env) {
    if (env.LOCAL_NOTICES) {
      env = { ...env, EMAIL: { async send(message) {
        const res = await fetch('https://mail.invalid/', { method: 'POST', body: JSON.stringify(message) })
        if (!res.ok) throw Error('mock email rejected')
        return res.json()
      } } }
    }
    super(ctx, {...env,LOCAL_MESH_FIXTURES:true})
  }
}
export default {
  async fetch(req, env) {
    if (new URL(req.url).hostname !== '127.0.0.1') return new Response(null, { status: 403 })
    if (env.CLI_KEY && req.headers.get('X-Local-Key') !== env.CLI_KEY)
      return new Response(null, { status: 403 })
    if (retiredPath(new URL(req.url).pathname)) return missing()
    if (env.LOCAL_LANDING) return serveLanding(req, env)
    if (env.LOCAL_RELAY || env.LOCAL_RELAY_FULL) {
      const relay = await relayRoute(req,env,Date.now()/1000+3600)
      if (relay) return relay
    }
    if (env.LOCAL_PAYMENTS && req.headers.get('X-Test-Payments')===env.LOCAL_PAYMENTS && !new URL(req.url).pathname.endsWith('/stripe-webhook')) {
      const who=req.headers.get('X-Test-Person')
      if(env.LOCAL_NOTICES && who==='bob' && new URL(req.url).pathname==='/login')
        await env.HOST.getByName('google:bob').registerGoogle('テスト', '', 'bob@example.invalid')
      if(['alice','bob','eve'].includes(who)) return serve(req,env,'google:'+who,Date.now()/1000+3600)
    }
    if (env.LOCAL_GUEST && req.headers.get('X-Test-Owner')===env.LOCAL_GUEST)
      return serve(req,env,'local-integration',Date.now()/1000+3600)
    if(env.LOCAL_TENANTS && new URL(req.url).pathname.startsWith('/tenancy/'))return tenancyRoute(req,env)
    if(env.LOCAL_CATALOG)return meshRoute(req,env)
    if(env.LOCAL_FEDERATION){
      const response=await discovery(req,env)
      if(response)return response
    }
    if (env.LOCAL_GOOGLE) {
      const result = await googleGateway(req, env, Date.now() / 1000 + 3600, env.LOCAL_CUSTOM_DOMAIN ? customOrigin : origin)
      // Keep the post-callback navigation on the local HTTPS test server.
      if (result.status === 303) {
        const next = new URL(result.headers.get('location'))
        if (next.origin !== (env.LOCAL_CUSTOM_DOMAIN ? customOrigin : origin)) throw Error('Unexpected callback origin')
        result.headers.set('location', next.pathname + next.search + next.hash)
      }
      return result
    }
    return serve(req, env, 'local-integration', Date.now() / 1000 + 3600)
  },
}
