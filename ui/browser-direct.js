import {SignJWT,base64url,calculateJwkThumbprint,exportJWK,generateKeyPair} from 'jose'
import {openDB} from 'idb'
import {remember} from './mesh'

// Separate from public-room visitor keys, MCP signing identities and accounts.
// A passive status check never mints a key, registers a guest or signs in.
const open=()=>openDB('browser-dm',1,{upgrade(db){db.createObjectStore('device')}})
const unauthorized=()=>Object.assign(Error('401'),{status:401})
const lock=f=>navigator.locks.request('browser-dm-identity',f)
async function stored() {
  const db=await open()
  try{return await db.get('device','current')} finally{db.close()}
}
async function write(entry) {
  const db=await open()
  try{
    if(entry)await db.put('device',entry,'current')
    else await db.delete('device','current')
  }finally{db.close()}
}
async function signed(entry,path,body={}) {
  const url=location.origin+'/browser-dm'
  const issued=Math.floor(Date.now()/1000)
  const token=await new SignJWT({path,device:entry.id||'',body})
    .setProtectedHeader({alg:'EdDSA',typ:'browser-dm+jwt'})
    .setAudience(url).setIssuedAt(issued).setExpirationTime(issued+60).setJti(crypto.randomUUID())
    .sign(entry.privateKey)
  const result=await fetch(url,{method:'POST',redirect:'error',credentials:'same-origin',
    headers:{'Content-Type':'application/json','X-Room-UI':'1'},
    body:JSON.stringify({key:entry.key,token}),signal:AbortSignal.timeout(20000)})
  if(!result.ok)throw Object.assign(Error(String(result.status)),{status:result.status})
  return result.json()
}
export async function browserStatus() {
  const entry=await stored()
  if(!entry?.id)return null
  try{
    const status=await signed(entry,'status')
    return status?.id===entry.id && status.handle===entry.handle ? status : null
  }catch(e){if(e.status===401)return null;throw e}
}
export function browserEnable(){
  return lock(async()=>{
    let entry=await stored()
    if(entry?.id){
      const active=await signed(entry,'status')
      if(active)return active
      // Only a signed status explicitly confirming a spent binding permits
      // replacement. A timeout or a refusal must never overwrite an identity.
      entry=null
    }
    if(!entry) {
      const pair=await generateKeyPair('EdDSA',{extractable:true})
      const key=await exportJWK(pair.publicKey)
      entry={key:key.x,privateKey:pair.privateKey,handle:'@u_'+await calculateJwkThumbprint(key)}
      await write(entry)
    }
    const result=await signed(entry,'enable')
    if(result?.handle!==entry.handle || !result.id)throw unauthorized()
    await write({...entry,id:result.id})
    return result
  })
}
export async function browserCall(id,path,body={}) {
  const entry=await stored()
  if(!id || id!==entry?.id)throw unauthorized()
  return signed(entry,path,body)
}

// Opt-in enrollment only. Browser-specific actions never fall through to a
// normal signup on an older Worker. Never sign for a pre-existing passkey.
export function browserSignup(call,id) {
  let entry,created,challenge,credential
  return async input=>{
    const {action}=input
    if(action==='signup'){
      entry=await stored()
      if(!id || entry?.id!==id || created)throw unauthorized()
      created=await call({action:'browser-signup',guest:{device:id,key:entry.key}})
      if(created?.browser!==id || !created.handle)throw unauthorized()
      return created
    }
    if(action==='enroll' && created && !challenge){
      credential=input.credential.id
      const next=await call({...input,action:'browser-enroll'})
      if(next?.browser!==id || !next.challenge)throw unauthorized()
      challenge=next.challenge
      return next
    }
    if(action!=='finish-signup'||!challenge||input.credential.id!==credential)throw unauthorized()
    return lock(async()=>{
      const active=await stored()
      if(active?.id!==id || active.key!==entry.key)throw unauthorized()
      const message=JSON.stringify(['a2aroom/browser-dm/claim/v1',location.origin,id,entry.key,
        created.handle,challenge,credential])
      const proof=base64url.encode(new Uint8Array(await crypto.subtle.sign('Ed25519',entry.privateKey,new TextEncoder().encode(message))))
      challenge=''
      // Preserve the existing MLS storage namespace. Only the public key and
      // proof leave the device. The account vault can back up this root later.
      if('@'+await remember(await exportJWK(entry.privateKey))!==entry.handle)throw unauthorized()
      const result=await call({...input,action:'browser-finish-signup',proof})
      if(!result?.ok || result.browser!==id)throw unauthorized()
      await write(null)
      return result
    })
  }
}
