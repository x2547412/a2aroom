import { base64url, calculateJwkThumbprint, exportJWK, generateKeyPair, importJWK, jwtVerify } from 'jose'

export async function descriptor(type, {kty, crv, x}) {
  if (!['n','h','u','r'].includes(type) || kty !== 'OKP' || crv !== 'Ed25519') throw Error('key type')
  if(typeof x!=='string' || !/^[\w-]{43}$/.test(x) || base64url.encode(base64url.decode(x))!==x)
    throw Error('non-canonical Ed25519 public key')
  const key = { kty, crv, x }
  const id = type + '_' + await calculateJwkThumbprint(key, 'sha256')
  return { id, generation: 1, key: {...key, kid:id, alg:'EdDSA'} }
}

// Private node/host/room material stays in the owning Durable Object.
export async function mint(type) {
  const pair = await generateKeyPair('EdDSA', {extractable:true})
  const identity = await descriptor(type, await exportJWK(pair.publicKey))
  return {identity, privateKey: {...await exportJWK(pair.privateKey),kid:identity.id,alg:'EdDSA'}}
}

export async function stable(store, slot, type) {
  const prior = store.get(slot)
  if (prior) return prior
  const {identity,privateKey} = await mint(type)
  return store.ctx.storage.transactionSync(()=>{
    const existing = store.get(slot)
    if (existing) return existing
    store.put('mesh-key:'+identity.id, privateKey)
    store.put(slot, identity)
    return identity
  })
}

export async function placement(store, slot, name) {
  const node = await stable(store,'mesh-node','n')
  const host = await stable(store,'mesh-host:'+slot,'h')
  return {...host, name, node, nodeId:node.id, path:'/n/'+node.id+'/h/'+host.id}
}

export function address(host, id) {
  return host.path + '/r/' + id
}

export async function enroll(body, audience) {
  const identity = await descriptor('u',body.publicKey)
  const key = await importJWK(identity.key,'EdDSA')
  await jwtVerify(body.proof,key,{algorithms:['EdDSA'], audience, subject:identity.id,
    requiredClaims:['iat','exp'],maxTokenAge:90})
  return identity
}

// Directory-local references for publishers that still speak the federation transport.
// Never assert these keys authenticate an external operator.
export async function externalRefs(store, rows) {
  const groups = new Map()
  const result = []
  const owners = new Map()
  const claim = (name, source) => {
    if (!owners.has(name)) owners.set(name, source)
    else if (owners.get(name) !== source) owners.set(name, null)
  }
  for (const row of rows) {
    const source = row.relay ? row.id.slice(0,40) : row.origin
    if (row.relay) {
      if (row.domain) claim(row.domain, source)
    } else claim(new URL(row.origin).hostname, source)
    let host = groups.get(source)
    if (!host) {
      const node=await stable(store,'peer-node:'+source,'n')
      const h=await stable(store,'peer-host:'+source,'h')
      host={...h,node,nodeId:node.id,name:row.origin,path:'/n/'+node.id+'/h/'+h.id,projection:true}
      groups.set(source,host)
    }
    const identity=await stable(store,'peer-room:'+row.id,'r')
    if (!row.relay && !store.get('peer-route:'+identity.id)) store.put('peer-route:'+identity.id,row.id)
    result.push({...row,host,identity,...(row.relay?{transportId:row.id}:{}),id:identity.id,address:address(host,identity.id)})
  }
  // A DNS name is presentation metadata, never a storage key or a route.
  // Suppress collisions (including legacy publishers) and proofs that
  // expired while the directory created its own stable identities.
  const now = Date.now()
  for (const row of result) {
    if (!row.relay || !row.domain) continue
    if (Number.isSafeInteger(row.domainUntil) && row.domainUntil > now &&
        row.domainUntil <= now+300000 && owners.get(row.domain) === row.transportId.slice(0,40))
      row.host = {...row.host, name:row.domain}
    else {
      delete row.domain
      delete row.domainUntil
    }
  }
  return result
}
