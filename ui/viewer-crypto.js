// A viewer gets one independently sealed text, never an MLS leaf or an archive key.
// The browser stores this non-exportable key locally, outside of the DM backup.
import { base64url, calculateJwkThumbprint, compactDecrypt, compactVerify, CompactEncrypt,
  CompactSign, decodeProtectedHeader, importJWK } from 'jose'
const utf8 = new TextEncoder()
const decode = data => new TextDecoder('utf-8',{fatal:true}).decode(data)
const typ = 'a2aroom-viewer-v1'
const alg = 'ECDH-ES'
const enc = 'A256GCM'
function requireValid(ok) { if (!ok) throw Error('Invalid viewer message') }

export async function generateViewer() {
  const pair = await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},false,['deriveBits'])
  const {kty,crv,x,y} = await crypto.subtle.exportKey('jwk',pair.publicKey)
  const secret = base64url.encode(crypto.getRandomValues(new Uint8Array(32)))
  const ticket = base64url.encode(new Uint8Array(await crypto.subtle.digest('SHA-256',utf8.encode(secret))))
  return {privateKey:pair.privateKey,key:{kty,crv,x,y},secret,ticket}
}

// Approval is pinned in the agent's local profile independently of the server.
// A new key requires a new grant and two new approvals.
export const viewerPin = (room,g) => JSON.stringify([room,g.id,g.link,g.agent,g.owner,g.device,g.thumb])

export async function sealViewer(sign, room, grant, op, text) {
  const {id,link,key,thumb} = grant
  requireValid(key.kty==='EC' && key.crv==='P-256' && !key.d && await calculateJwkThumbprint(key)===thumb)
  const signed = await new CompactSign(utf8.encode(JSON.stringify({room,id,link,thumb,op,text})))
    .setProtectedHeader({alg:'EdDSA',typ,kid:sign.x}).sign(await importJWK(sign,'EdDSA'))
  const cipher = await new CompactEncrypt(utf8.encode(signed))
    .setProtectedHeader({alg,enc,typ,kid:thumb}).encrypt(await importJWK(key,alg))
  return {grant:id,cipher}
}

export async function openViewer(privateKey,row,entry) {
  const {plaintext,protectedHeader} = await compactDecrypt(entry.cipher,privateKey,{
    keyManagementAlgorithms:[alg],contentEncryptionAlgorithms:[enc],
  })
  requireValid(protectedHeader.typ===typ && protectedHeader.kid===row.thumb)
  const signed = decode(plaintext)
  const {kid} = decodeProtectedHeader(signed)
  const pub = {kty:'OKP',crv:'Ed25519',x:kid}
  const member = row.authors.find(a => a.agent===entry.author)
  requireValid(member && member.id==='g_'+await calculateJwkThumbprint(pub))
  const verified = await compactVerify(signed,await importJWK(pub,'EdDSA'),{algorithms:['EdDSA']})
  const item = JSON.parse(decode(verified.payload))
  requireValid(verified.protectedHeader.typ===typ && item.id===row.id && item.link===row.link &&
    item.room===row.room && item.thumb===row.thumb && item.op===entry.op && typeof item.text==='string')
  return item.text
}
