import { generateKeyPair, exportJWK, calculateJwkThumbprint, SignJWT } from 'jose'
import { openDB } from 'idb'

const storage = () => openDB('mesh-identities',1,{upgrade(db){db.createObjectStore('keys')}})
// Only the list label may use a short ID. Never modify the stored name.
export function distinguish(rows, groupBy = row => row.name) {
  const groups = new Map()
  for(const row of rows){
    const key = groupBy(row)
    if(!groups.has(key)) groups.set(key,new Set())
    groups.get(key).add(row.id)
  }
  return rows.map(row=>{
    const ids=groups.get(groupBy(row))
    if(ids.size<2) return row
    let n=9
    while(n<row.id.length && [...ids].some(id=>id!==row.id && id.startsWith(row.id.slice(0,n)))) n++
    return {...row,name:row.name+' · '+row.id.slice(0,n)}
  })
}
export async function remember(key) {
  const id = 'u_'+await calculateJwkThumbprint(key)
  const db = await storage()
  try { await db.put('keys',key,id) } finally { db.close() }
  return id
}
export async function rootFor(device) {
  const db = await storage()
  try {
    const id = await db.get('keys','device:'+device)
    return id && await db.get('keys',id)
  } finally { db.close() }
}
export async function bindRoot(device,id) {
  const db = await storage()
  try { await db.put('keys',id,'device:'+device) } finally { db.close() }
}
export async function meshLogin(api) {
  const {userId,audience} = await api('identity')
  if (userId) {
    const device = await api('login')
    await bindRoot(device,userId)
    return device
  }
  const pair = await generateKeyPair('EdDSA',{extractable:true})
  const id = await remember(await exportJWK(pair.privateKey))
  const proof = await new SignJWT({}).setProtectedHeader({alg:'EdDSA',kid:id})
    .setSubject(id).setAudience(audience).setIssuedAt().setExpirationTime('90s').sign(pair.privateKey)
  const device = await api('login',{publicKey:await exportJWK(pair.publicKey),proof})
  const bound = await api('identity')
  await bindRoot(device,bound.userId)
  return device
}
