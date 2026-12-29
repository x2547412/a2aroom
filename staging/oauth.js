// Optional staging-only clients. Access is still required for every callback.
import { jwtVerify, createRemoteJWKSet } from 'jose'
import { origin, isStageOrigin } from './access'
const siteFor = site => isStageOrigin(site) ? site : origin
const names = ['tiktok', 'chatgpt']
function config(env, name) {
  if (!names.includes(name)) return
  const raw = env[name.toUpperCase() + '_OAUTH']
  if (!raw) return
  const o = JSON.parse(raw)
  if (!o.client || !o.secret) return
  if (name === 'tiktok')
    return {
      ...o,
      auth: 'https://www.tiktok.com/v2/auth/authorize/',
      token: 'https://open.tiktokapis.com/v2/oauth/token/',
    }
  if ([o.auth, o.token, o.issuer, o.jwks].every((s) => s?.startsWith('https://'))) return o
}
export const providers = (env) => names.filter((name) => config(env, name))
export async function begin(host, site, sid, name, login = false, cookie) {
  const o = config(host.env, name)
  site = siteFor(site)
  const callback = site + '/link/callback'
  if (!o) throw new Response(null, { status: 404 })
  if (login && !host.get('link:' + name)) throw new Response(null, { status: 403 })
  const state = crypto.randomUUID(),
    nonce = crypto.randomUUID(),
    verifier = crypto.randomUUID() + crypto.randomUUID()
  const challenge = btoa(
    String.fromCharCode(
      ...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))),
    ),
  )
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
  const u = new URL(o.auth)
  u.search = new URLSearchParams({
    redirect_uri: callback,
    state,
    response_type: 'code',
    ...(name === 'tiktok'
      ? { client_key: o.client, scope: 'user.info.basic' }
      : {
          client_id: o.client,
          nonce,
          scope: 'openid',
          code_challenge: challenge,
          code_challenge_method: 'S256',
        }),
  })
  host.put('oauth:' + sid, { site, name, login, nonce, state, verifier, until: Date.now() + 300000 })
  return Response.json(u.href, {
    headers: { 'Cache-Control': 'no-store', ...(cookie ? { 'Set-Cookie': cookie } : {}) },
  })
}
export async function finish(host, sid, url) {
  const pending = host.get('oauth:' + sid)
  if (
    !pending || pending.site !== siteFor(url.origin) ||
    pending.until < Date.now() ||
    pending.state !== url.searchParams.get('state') ||
    !url.searchParams.get('code')
  )
    throw Error()
  host.put('oauth:' + sid, null)
  const { site, name, nonce, verifier } = pending
  const callback = site + '/link/callback'
  const o = config(host.env, name)
  const res = await fetch(o.token, {
    method: 'POST',
    redirect: 'manual',
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: url.searchParams.get('code'),
      redirect_uri: callback,
      client_secret: o.secret,
      ...(name === 'tiktok' ? { client_key: o.client } : { client_id: o.client, code_verifier: verifier }),
    }),
  })
  if (!res.ok) throw Error()
  const data = await res.json()
  let subject
  if (name === 'tiktok') subject = data.open_id
  else {
    const { payload } = await jwtVerify(data.id_token, createRemoteJWKSet(new URL(o.jwks)), {
      issuer: o.issuer,
      audience: o.client,
      requiredClaims: ['exp', 'sub'],
    })
    if (payload.nonce !== nonce) throw Error()
    subject = payload.sub
  }
  if (typeof subject !== 'string' || !subject) throw Error()
  if (pending.login) {
    if (host.get('link:' + name) !== subject) throw Error()
    return { login: true, name }
  }
  if (host.get('link:' + name) && host.get('link:' + name) !== subject) throw Error()
  if (!host.get('session:' + sid)?.until || host.get('session:' + sid).until < Date.now()) throw Error()
  host.put('link:' + name, subject)
  return Response.redirect(site + '/?linked=1')
}
