// One temporary posting key at one other custodian. A grant cannot sign
// moderation, another grant, a move, a join, or any unrelated message.
// No origin, cookie, account or device identifier enters a stored post.
import {base64url,CompactSign} from 'jose'
import {verify} from './replica-browser-approval.mjs'
import {transportID} from '../staging/host-proof.js'
import {descriptor} from '../staging/mesh.js'

const requestType='a2aroom-posting-request-v1',grantType='a2aroom-posting-grant-v1'
export const visitType='a2aroom-guest-post-v1'
const json=JSON.stringify,enc=new TextEncoder(),dec=new TextDecoder('utf-8',{fatal:true})
const hash=async v=>base64url.encode(new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(json(v)))))
const check=v=>{if(!v)throw Error('403')}
const digest=v=>typeof v==='string' && /^[\w-]{43}$/.test(v) && base64url.encode(base64url.decode(v))===v
const integer=v=>Number.isSafeInteger(v) && v>0 && v<Number.MAX_SAFE_INTEGER-1800000
const seal=async(pair,typ,value)=>new CompactSign(enc.encode(json(value)))
  .setProtectedHeader({alg:'EdDSA',typ,kid:pair.key}).sign(pair.privateKey)
const scope=async (a,b)=>hash(['a2aroom-custodian-origins-v1',a,b])
const packed=v=>base64url.encode(enc.encode(json(v)))
export function unpackPass(data){
  check(typeof data==='string' && data.length>100 && data.length<=3700 && /^[\w-]+$/.test(data))
  const pair=JSON.parse(dec.decode(base64url.decode(data)))
  check(Array.isArray(pair) && pair.length===2 && packed(pair)===data)
  return pair
}
const receipt=async token=>hash(['a2aroom-custodian-approval-v1',token])
export async function stampPass(token,signCopy){
  return packed([token,await signCopy(await receipt(token),Date.now())])
}
export async function askPass(pair,{room,hosts,opening,from,to,start,end}){
  return seal(pair,requestType,[room,hosts,opening,from,to,await scope(start,end),
    base64url.encode(crypto.getRandomValues(new Uint8Array(32))),Date.now()])
}
export async function issuePass(pair,challenge){
  check(challenge.request && pair.key!==challenge.signer)
  return seal(pair,grantType,[...challenge.value,challenge.signer,Date.now()])
}
// Live issuance/activation has a five minute window. Stored posts must
// remain independently verifiable after the authorization has expired.
export async function checkPass(data,{request=false,raw=false,live=false,start,end}={}){
  const [token,proof]=raw?[data]:unpackPass(data)
  const {key,value}=await verify(token,request?requestType:grantType)
  check(Array.isArray(value) && value.length===(request?8:10))
  const [room,hosts,opening,from,to,binding,nonce,asked,writer,issued]=value
  check(typeof room==='string' && /^r_[\w-]{43}$/.test(room) && digest(opening) && digest(nonce) &&
    digest(binding) && Array.isArray(hosts) && hosts.length===3 && hosts.every((id,i)=>
      typeof id==='string' && /^[a-f0-9]{32}$/.test(id) && (!i || hosts[i-1]<id)) &&
    from!==to && hosts.includes(from) && hosts.includes(to) && integer(asked))
  if(start!==undefined || end!==undefined)
    check(typeof start==='string' && typeof end==='string' && binding===await scope(start,end))
  if(!request)check(digest(writer) && key.x!==writer && integer(issued) &&
    issued>=asked-2000 && issued<asked+300000 && (await descriptor('r',key)).id!==room)
  const at=request?asked:issued
  if(!raw){
    const s=await verify(proof,'a2aroom-public-copy-v1')
    check(await transportID(s.key)===(request?to:from) && Array.isArray(s.value) &&
      s.value.length===2 && s.value[0]===await receipt(token) && integer(s.value[1]) &&
      s.value[1]>=at-2000 && s.value[1]<at+60000 && s.value[1]<asked+300000)
  }
  if(live)check(asked<=Date.now()+2000 && at<=Date.now()+2000 && Date.now()<asked+300000)
  return {request,room,hosts,opening,from,to,value,signer:key.x,writer,nonce,asked,issued,until:issued && issued+1800000}
}
