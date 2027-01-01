// Browser and server share only this public, fixed-shape transcript.
// Confirmation must be an explicit ceremony over an independent channel.
// Never let the remote host supply the user's confirmation value.
import {base64url} from 'jose'
const encoder=new TextEncoder()
const bytes=v=>encoder.encode(JSON.stringify(v))
function check(ok){if(!ok)throw Error('403')}
const fixed=(s,n)=>typeof s==='string' && /^[\w-]+$/.test(s) && base64url.decode(s).length===n &&
  base64url.encode(base64url.decode(s))===s
const uuid=s=>typeof s==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(s)
const fields=(obj,keys)=>obj && typeof obj==='object' && !Array.isArray(obj) &&
  Object.keys(obj).length===keys.length && keys.every(k=>Object.hasOwn(obj,k))
const sha=async data=>base64url.encode(new Uint8Array(await crypto.subtle.digest('SHA-256',data)))

export function side(p) {
  check(fields(p,['host','origin','subject','device','leaf','signer']) &&
    typeof p.host==='string' && /^[a-f0-9]{32}$/.test(p.host) &&
    typeof p.origin==='string' && /^https:\/\/[a-z0-9.-]+$/.test(p.origin) &&
    p.origin.length<=200 && new URL(p.origin).origin===p.origin &&
    fixed(p.subject,32) && fixed(p.device,32) && fixed(p.signer,32) &&
    typeof p.leaf==='string' && p.leaf.startsWith('w_') && fixed(p.leaf.slice(2),32))
  return [p.host,p.origin,p.subject,p.device,p.leaf,p.signer]
}
function transcript(p) {
  check(fields(p,['group','nonce','started','expires','keyPackage','endpoints']) && uuid(p.group) &&
    fixed(p.nonce,32) && fixed(p.keyPackage,32) && Number.isSafeInteger(p.started) &&
    Number.isSafeInteger(p.expires) && p.expires>p.started && p.expires-p.started<=300000 &&
    Array.isArray(p.endpoints) && p.endpoints.length===2)
  const [a,b]=p.endpoints.map(side)
  check(a.every((field,i)=>field!==b[i]))
  return ['a2aroom-direct-dm-v1',p.group,p.nonce,p.started,p.expires,p.keyPackage,a,b]
}
export function fresh(p) {
  transcript(p)
  check(p.started<=Date.now()+2000 && Date.now()<p.expires)
}
export async function packageHash(kp) {
  check(typeof kp==='string' && kp.length>=128 && kp.length<16000 && btoa(atob(kp))===kp)
  return sha(bytes(['a2aroom-direct-package-v1',kp]))
}
export async function fingerprint(p) {
  const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes(transcript(p))))
  return Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('').toUpperCase().match(/.{8}/g).join(' ')
}
const approval=(p,role)=>bytes(['a2aroom-dm-consent-v1',role,transcript(p)])
export async function approvePair(p,role,device,confirmed) {
  p=structuredClone(p)
  fresh(p)
  check((role===0 || role===1) && confirmed===await fingerprint(p))
  const signature=base64url.encode(new Uint8Array(await crypto.subtle.sign('Ed25519',device,approval(p,role))))
  await verifyPair(p,role,signature)
  return signature
}
export async function verifyPair(p,role,signature) {
  p=structuredClone(p)
  fresh(p)
  check((role===0 || role===1) && fixed(signature,64))
  const key=await crypto.subtle.importKey('raw',base64url.decode(p.endpoints[role].device),'Ed25519',false,['verify'])
  check(await crypto.subtle.verify('Ed25519',key,base64url.decode(signature),approval(p,role)))
  fresh(p)
}
// Verify the authenticated MLS membership, not just the two display labels.
export function verifyPairRoster(p,status) {
  transcript(p)
  const [owner,target]=p.endpoints
  check(status.active===true && status.memberCount===2 && fields(status.members,['owner',target.leaf]))
  for(const [label,member] of [['owner',owner],[target.leaf,target]]) {
    const leaf=status.members[label]
    check(leaf.algorithm===0x807 && leaf.public===btoa(String.fromCharCode(...base64url.decode(member.signer))))
  }
}

// This is a separate, optional consent, not a replacement for the two
// fingerprint confirmations. It never extends the lifetime of a pair.
export const pauseDeadline=p=>p.started+30*60000
function pauseInput(pair,role,request) {
  check(role===0 || role===1)
  const common=[role,transcript(pair),pauseDeadline(pair)]
  if(request===undefined)return bytes(['a2aroom-dm-offline-consent-v1',...common])
  check(fields(request,['checkpoint','nonce']) && fixed(request.checkpoint,32) && fixed(request.nonce,32))
  return bytes(['a2aroom-dm-offline-resume-v1',...common,request.checkpoint,request.nonce])
}
export async function signPause(pair,role,key,request) {
  if(!request)fresh(pair)
  const data=pauseInput(pair,role,request)
  check(Date.now()<pauseDeadline(pair))
  return base64url.encode(new Uint8Array(await crypto.subtle.sign('Ed25519',key,data)))
}
export async function verifyPause(pair,role,proof,request) {
  const data=pauseInput(pair,role,request)
  check(fixed(proof,64))
  const key=await crypto.subtle.importKey('raw',base64url.decode(pair.endpoints[role].device),'Ed25519',false,['verify'])
  check(await crypto.subtle.verify('Ed25519',key,base64url.decode(proof),data))
  check(Date.now()<pauseDeadline(pair))
}
