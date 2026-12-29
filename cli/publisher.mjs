import { readFileSync, existsSync } from 'node:fs'
import { importJWK, SignJWT } from 'jose'
import { mint } from '../staging/mesh.js'
import { transportID } from '../staging/host-proof.js'

export async function publisher(file,save,site) {
  if (!existsSync(file)) save(file,(await mint('h')).privateKey)
  const jwk=JSON.parse(readFileSync(file,'utf8'))
  const host=await transportID(jwk)
  const key=await importJWK(jwk,'EdDSA')
  return {host, authenticate:async()=>({
    'X-Host-Key':jwk.x,
    'X-Host-Proof':await new SignJWT({})
      .setProtectedHeader({alg:'EdDSA',typ:'a2aroom-host+jwt'}).setSubject(host)
      .setAudience(site+'/relay/connect').setJti(crypto.randomUUID())
      .setIssuedAt().setExpirationTime('60s').sign(key),
  })}
}
