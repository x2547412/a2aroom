// Exercise the CLI-only session entry with temporary identities and storage.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { SignJWT, generateKeyPair, exportJWK } from 'jose'
import { start } from '../staging/local.mjs'

const dir = mkdtempSync(tmpdir() + '/cli-session-')
const key = crypto.randomUUID()
const mf = await start(dir, undefined, key)
try {
  const origin = (await mf.ready).origin
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const url = origin + '/login'
  const { privateKey, publicKey } = await generateKeyPair('EdDSA')
  const jwk = await exportJWK(publicKey)
  const sign = (subject = '', audience = url, expiry = '30s') =>
    new SignJWT().setProtectedHeader({ alg: 'EdDSA', typ: 'cli-session+jwt', jwk })
      .setSubject(subject).setAudience(audience).setIssuedAt().setExpirationTime(expiry)
      .setJti(crypto.randomUUID()).sign(privateKey)
  async function submit(proof, expected) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { origin, 'X-Local-Key': key, 'X-Room-UI': '1', 'X-Device-Proof': proof },
    })
    assert.equal(res.status, expected)
    if (res.ok) return res.json()
  }
  await submit('', 401)
  await submit(await sign('', url + '-other'), 401)
  await submit(await sign('', url, 1), 401)
  const proof = await sign()
  const id = await submit(proof, 200)
  assert.ok(id)
  await submit(proof, 401)
  assert.equal(await submit(await sign(id), 200), id)
  console.log('PASS CLI signature required, audience, expiry, replay rejection and same device')
} finally {
  await mf.dispose()
  rmSync(dir, { recursive: true, force: true })
}
