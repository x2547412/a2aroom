import { Response } from 'miniflare'
import assert from 'node:assert/strict'
import { generateKeyPair, exportJWK, SignJWT } from 'jose'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { start } from './local.mjs'

const { privateKey, publicKey } = await generateKeyPair('RS256')
const jwk = await exportJWK(publicKey)
const origin = 'http://127.0.0.1',
  client = 'fixture'
const oidc = {
  client,
  secret: 'fixture',
  issuer: 'https://issuer.invalid',
  auth: 'https://issuer.invalid/auth',
  token: 'https://issuer.invalid/token',
  jwks: 'https://issuer.invalid/jwks',
}
let nonce, subject, issuer
const service = await start(
  mkdtempSync(tmpdir() + '/oidc-'),
  async (req) => {
    const u = new URL(req.url)
    if (u.pathname.endsWith('jwks') || u.pathname.endsWith('certs')) return Response.json({ keys: [jwk] })
    if (u.hostname === 'open.tiktokapis.com') return Response.json({ open_id: subject })
    const id_token = await new SignJWT({ nonce })
      .setProtectedHeader({ alg: 'RS256' })
      .setSubject(subject)
      .setIssuer(issuer)
      .setAudience(client)
      .setExpirationTime('2m')
      .sign(privateKey)
    return Response.json({ id_token })
  },
  null,
  Object.fromEntries(['TIKTOK', 'CHATGPT'].map((n) => [n + '_OAUTH', JSON.stringify(oidc)])),
)
try {
  for (const provider of ['tiktok', 'chatgpt']) {
    let cookie = '',
      device = ''
    const request = async (path, status = 200) => {
      const callback = path.startsWith('link/')
      const res = await service.dispatchFetch(origin + '/' + path, {
        method: callback ? 'GET' : 'POST',
        redirect: 'manual',
        headers: { origin, cookie, 'X-Room-Session': device, 'X-Room-UI': '1' },
      })
      assert.equal(res.status, status, path.split('?')[0])
      if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0]
      if (status === 200) return res.json()
    }
    const begin = async (action) => {
      const u = new URL(await request(action + '/' + provider))
      nonce = u.searchParams.get('nonce')
      issuer = oidc.issuer
      return 'link/callback?code=fixture&state=' + u.searchParams.get('state')
    }
    device = await request('login')
    await request('home')
    subject = 'owner'
    const callback = await begin('oauth')
    await request(callback + 'x', 400)
    await request(callback, 302)
    await request(callback, 400)
    assert((await request('home')).links.includes(provider))
    cookie = ''
    device = ''
    subject = 'wrong'
    await request(await begin('signin'), 400)
    subject = 'owner'
    await request(await begin('signin'), 303)
    device = await request('login')
    await request('unlink/' + provider)
    await request('signin/' + provider, 403)
    console.log('PASS mock link, state, replay, subject, fresh sign-in, unlink', provider)
  }
} finally {
  await service.dispose()
}
