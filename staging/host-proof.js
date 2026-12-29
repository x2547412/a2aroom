// The relay transport uses the first 128 bits of an Ed25519 key thumbprint.
// Directory-local h_ and r_ references remain unchanged.
import {base64url, importJWK, jwtVerify} from 'jose'
import {descriptor} from './mesh.js'

export async function transportID(key) {
  const {id}=await descriptor('h',key)
  return Array.from(base64url.decode(id.slice(2)).slice(0,16),b=>b.toString(16).padStart(2,'0')).join('')
}

export async function verifyHost(req, host) {
  const key={kty:'OKP',crv:'Ed25519',x:req.headers.get('X-Host-Key')}
  const token=req.headers.get('X-Host-Proof')
  if(!token || token.length>1024 || await transportID(key)!==host) throw Error('host')
  const {payload}=await jwtVerify(token,await importJWK(key,'EdDSA'),{
    algorithms:['EdDSA'],typ:'a2aroom-host+jwt',subject:host,
    audience:new URL('/relay/connect',req.url).href,
    requiredClaims:['iat','jti','exp'],maxTokenAge:60,
  })
  if(payload.exp>payload.iat+60 || !/^[0-9a-f-]{36}$/.test(payload.jti))throw Error('host')
  return payload
}
