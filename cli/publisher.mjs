import { readFileSync, existsSync } from 'node:fs'
import { importJWK, SignJWT, jwtVerify, decodeProtectedHeader } from 'jose'
import { webDomains } from './web-domains.mjs'
import { mint } from '../staging/mesh.js'
import { transportID } from '../staging/host-proof.js'
import { copySigner } from './replica-store.mjs'

export async function publisher(file,save,site,cfg) {
  if (!existsSync(file)) save(file,(await mint('h')).privateKey)
  const jwk=JSON.parse(readFileSync(file,'utf8'))
  const key=await importJWK(jwk,'EdDSA')
  const peer=await peerIdentity(jwk,key)
  const host=peer.host,domains=webDomains(cfg,host)
  return {...peer,domains,
    async authenticate() {
      const binding=await domains.refresh()
      const extra=binding?.until>Date.now()?{domain:binding.name}:{}
      const token=await new SignJWT(extra)
        .setProtectedHeader({alg:'EdDSA',typ:'a2aroom-host+jwt'}).setSubject(host)
        .setAudience(site+'/relay/connect').setJti(crypto.randomUUID())
        .setIssuedAt().setExpirationTime('60s').sign(key)
      if(token.length>1024)throw Error('400')
      return {'X-Host-Key':jwk.x,'X-Host-Proof':token}
    }
  }
}

// Storage-only peers have no domain publisher or official relay capability.
export async function peerIdentity(jwk,privateKey) {
  const host=await transportID(jwk)
  const key=privateKey??await importJWK(jwk,'EdDSA')
  const typ='a2aroom-peer-v1+jwt'
  return {host,
    signCopy:copySigner(key,jwk.x),
    sign: body => new SignJWT({body}).setProtectedHeader({alg:'EdDSA',typ,kid:jwk.x})
      .setIssuer(host).setIssuedAt().setExpirationTime('35s').sign(key),
    async verify(token,expectedHost) {
      if(typeof token!=='string' || token.length>126000 || !/^[a-f0-9]{32}$/.test(expectedHost))
        throw Error('403')
      const header=decodeProtectedHeader(token)
      if(header.typ!==typ || header.alg!=='EdDSA' || Object.keys(header).length!==3) throw Error('403')
      const raw={kty:'OKP',crv:'Ed25519',x:header.kid}
      if(await transportID(raw)!==expectedHost) throw Error('403')
      const {payload}=await jwtVerify(token,await importJWK(raw,'EdDSA'),{
        issuer:expectedHost,typ,algorithms:['EdDSA'],clockTolerance:2,maxTokenAge:35,requiredClaims:['iat','exp']
      })
      if(payload.exp!==payload.iat+35 || payload.body?.from!==expectedHost || Object.keys(payload).length!==4)
        throw Error('403')
      return payload.body
    },
  }
}
