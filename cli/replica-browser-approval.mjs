// Participant side of replica-approval.mjs. A review file contains only this
// actor's receipts. A signing key must come from the existing local room slot.
import {base64url,compactVerify,CompactSign,importJWK} from 'jose'
import {transportID} from '../staging/host-proof.js'
import {descriptor} from '../staging/mesh.js'

const tag='a2aroom-replacement-v1', validity=15*60*1000
const json=JSON.stringify, encoder=new TextEncoder(), decoder=new TextDecoder('utf-8',{fatal:true})
const hash=async s=>base64url.encode(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(s))))
const digest=s=>typeof s==='string' && /^[\w-]{43}$/.test(s) && base64url.encode(base64url.decode(s))===s
const tuple=(a,n)=>Array.isArray(a) && a.length===n && Object.keys(a).length===n
const compact=s=>typeof s==='string' && s.length<2048
const roster=a=>tuple(a,3) && a.every((s,i)=>typeof s==='string' && /^[a-f0-9]{32}$/.test(s) && (!i || a[i-1]<s))
const exact=(o,keys)=>o && typeof o==='object' && !Array.isArray(o) &&
  Object.keys(o).length===keys.length && keys.every(k=>Object.hasOwn(o,k))
function ensure(ok){if(!ok)throw Error('403')}

export async function verify(token,typ){
  ensure(compact(token))
  const segments=token.split('.')
  ensure(segments.length===3 && segments.every(s=>s && base64url.encode(base64url.decode(s))===s))
  const header=JSON.parse(decoder.decode(base64url.decode(segments[0])))
  ensure(exact(header,['alg','typ','kid']) && header.alg==='EdDSA' && header.typ===typ &&
    digest(header.kid) && base64url.encode(json(header))===segments[0])
  const key={kty:'OKP',crv:'Ed25519',x:header.kid}
  const {payload}=await compactVerify(token,await importJWK(key,'EdDSA'),{algorithms:['EdDSA']})
  const value=JSON.parse(decoder.decode(payload))
  ensure(base64url.encode(json(value))===segments[1])
  return {key,value}
}

// All four pins must come from the original room and device, never from
// the imported file. The successor certificate does not exist at review time.
export async function reviewMove({request,room,hosts,opening,actor}){
  ensure(exact(request,['intent','root','subject','receipts']) && digest(request.root) &&
    digest(actor) && request.subject===actor && compact(request.intent) &&
    tuple(request.receipts,2) && request.receipts.every(compact) &&
    typeof room==='string' && digest(opening) && roster(hosts))
  const copy=structuredClone(request), original=[...hosts]
  const {intent,root,subject,receipts}=copy
  const {key,value}=await verify(intent,tag+'-intent')
  ensure(tuple(value,5) && value[0]===room && value[1]===opening && value[4]===1 &&
    key.x!==subject && (await descriptor('r',key)).id===room)
  const [,,from,to]=value
  ensure(roster(from) && json(from)===json(original) && roster(to))
  const keep=from.filter(h=>to.includes(h))
  ensure(keep.length===2)
  const intentHash=await hash(intent)
  const binding=await hash(json([tag,'review',intentHash,root,subject]))
  let expires=Infinity
  for(const [i,host] of keep.entries()){
    const receipt=await verify(receipts[i],'a2aroom-public-copy-v1')
    const payload=receipt.value
    ensure(await transportID(receipt.key)===host && tuple(payload,2) && payload[0]===binding &&
      Number.isSafeInteger(payload[1]) && payload[1]>0 && payload[1]<=Date.now()+2000)
    expires=Math.min(expires,payload[1]+validity)
  }
  const reviewHash=await hash(json([tag,'confirm','participant',room,subject,copy]))
  ensure(Date.now()<expires)
  return {room,opening,from,to,added:to.find(h=>!from.includes(h)),removed:from.find(h=>!to.includes(h)),
    root,expires,subject,intentHash,reviewHash}
}

// Call only after explicit confirmation of the displayed review. Re-read the
// local session, permission, pending receipt and room key before calling.
export async function signMove({pair,reviewHash,...input}){
  const {key,privateKey}=pair
  ensure(key===input.actor && privateKey instanceof CryptoKey && privateKey.type==='private' &&
    !privateKey.extractable && privateKey.algorithm.name==='Ed25519' && privateKey.usages.includes('sign'))
  const details=await reviewMove(input)
  ensure(details.reviewHash===reviewHash && Date.now()<details.expires)
  const typ=tag+'-participant'
  const token=await new CompactSign(encoder.encode(json([details.intentHash,details.root])))
    .setProtectedHeader({alg:'EdDSA',typ,kid:key}).sign(privateKey)
  // Do not release a proof if the stored public and private keys disagree.
  await verify(token,typ)
  ensure(Date.now()<details.expires)
  return token
}
