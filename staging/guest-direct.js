// A guest can reach only the direct-message inbox. No account session,
// public-room identity, invitations, billing or backup routes are inherited.
import { importJWK, jwtVerify } from 'jose'
import { descriptor } from './mesh.js'

export async function guestDirect(req, env, path) {
  const reject = status => new Response(null, {status})
  if (!/^(?:home|create|stock|(?:request|package|approve|post|read|receipts|revoke|end|consent)\/r_[\w-]{43})$/.test(path))
    return reject(403)
  const raw = await req.text()
  if (raw.length > 450000) return reject(413)
  let proof
  try {proof=JSON.parse(raw)} catch {return reject(400)}
  return signedDirect(env,path,req.url.split('?')[0],proof)
}

export async function signedDirect(env,path,audience,proof,agentHandle) {
  const reject = status => new Response(null, {status})
  let handle, body, nonce
  try {
    const {key, token} = proof
    const identity = await descriptor('u', {kty:'OKP',crv:'Ed25519',x:key})
    const result = await jwtVerify(token, await importJWK(identity.key,'EdDSA'), {
      audience, algorithms:['EdDSA'], typ:'guest-dm+jwt',
      maxTokenAge:60, requiredClaims:['iat','exp','jti'],
    })
    const p = result.payload
    if (p.exp-p.iat>60 || typeof p.jti!=='string' || !/^[a-f0-9-]{36}$/.test(p.jti)) return reject(403)
    handle = 'g_' + identity.id.slice(2)
    nonce = p.jti
    body = p.body
    if (!body || typeof body !== 'object' || Array.isArray(body)) return reject(400)
  } catch { return reject(403) }
  // Binding requires both the registered MCP account and a device signature
  // scoped to this specific public handle. The browser cannot call bind.
  if (path==='bind' && (!agentHandle || body.handle!==agentHandle)) return reject(403)
  const ledger = env.HOST.getByName('private:dm')
  const result = await ledger.directMessage(null, {id:handle,userId:handle,guest:true,agentHandle,nonce}, path, body, [])
  if (result.status) return reject(result.status)
  if (result.change && result.peer) {
    const peer = env.HOST.getByName(result.peer)
    if (path==='create') await peer.receiveNotice('invite')
    else if (path.startsWith('post/') && !body.reaction) await peer.receiveNotice('dm')
    else await peer.notify()
  }
  return Response.json(result.data ?? true, {headers:{'Cache-Control':'no-store'}})
}
