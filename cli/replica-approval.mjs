// Offline, room-scoped approvals for the one-time replacement experiment.
// Never import a device, account or browser key. Send only the returned proof.
import {closeSync,constants,fstatSync,lstatSync,openSync,readFileSync,writeFileSync} from 'node:fs'
import {createPrivateKey,createPublicKey} from 'node:crypto'
import {homedir} from 'node:os'
import {join,resolve} from 'node:path'
import {createInterface} from 'node:readline/promises'
import {DatabaseSync} from 'node:sqlite'
import {parseArgs} from 'node:util'
import {compactVerify,decodeProtectedHeader,importJWK} from 'jose'
import {descriptor} from '../staging/mesh.js'
import {transportID} from '../staging/host-proof.js'
import {ensure,hash,replicaStore,roomID} from './replica-store.mjs'
import {authorizeReplacement,approveReplacement,consentToMove,previewReplacement} from './replica-replacement.mjs'

const json=JSON.stringify
const tag='a2aroom-replacement-v1'
const digest=s=>typeof s==='string' && /^[\w-]{43}$/.test(s) && Buffer.from(s,'base64url').toString('base64url')===s
const triple=a=>Array.isArray(a) && a.length===3 && a.every((s,i)=>typeof s==='string' && /^[0-9a-f]{32}$/.test(s) && (!i || a[i-1]<s))
const exact=(o,keys)=>o && typeof o==='object' && !Array.isArray(o) && Object.keys(o).length===keys.length && keys.every(k=>Object.hasOwn(o,k))
const decode=s=>JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(s))
const validity=15*60*1000

// Verification here is read-only. The existing replacement module checks the
// intent again when it issues the exact owner or participant authorization.
async function verify(token,typ){
  ensure(typeof token==='string' && token.length<2048 && token.split('.').every(
    s=>s && Buffer.from(s,'base64url').toString('base64url')===s))
  const header=decodeProtectedHeader(token)
  ensure(exact(header,['typ','alg','kid']) && header.typ===typ && header.alg==='EdDSA' && digest(header.kid))
  const key={kty:'OKP',crv:'Ed25519',x:header.kid}
  const {payload}=await compactVerify(token,await importJWK(key,'EdDSA'),{algorithms:['EdDSA']})
  const value=decode(payload)
  ensure(Buffer.from(json(value)).equals(payload))
  return {key,value}
}
function change(room,opening,from,to){
  ensure(roomID(room) && digest(opening) && triple(from) && triple(to))
  const keep=from.filter(host=>to.includes(host))
  ensure(keep.length===2)
  return {room,opening,from,to,keep,added:to.find(h=>!from.includes(h)),removed:from.find(h=>!to.includes(h))}
}
async function intentDetails(intent){
  const {key,value}=await verify(intent,tag+'-intent')
  ensure(Array.isArray(value) && value.length===5 && value[4]===1)
  const [room,opening,from,to]=value
  ensure((await descriptor('r',key)).id===room)
  return {...change(room,opening,from,to),owner:key.x}
}

// Only old custodians use the full previews. Replay validates every signed
// snapshot and the original opening before using its private operation index.
async function participants(intent,inputs){
  const {owner,keep}=await intentDetails(intent)
  const root=await previewReplacement(intent,inputs)
  const all=inputs.slice(0,2).flatMap(([data])=>data[1])
  const actors=new Set(all.map(([x])=>x))
  ensure(actors.delete(owner))
  const joins=new Set(all.filter(([,op])=>op==='join-v1').map(([x])=>x))
  ensure([...actors].every(x=>digest(x) && joins.has(x)))
  return {owner,participants:[...actors].sort(),root,keep}
}
export async function approvalSubjects(intent,previews){
  const {owner,participants:members,root}=await participants(intent,structuredClone(previews))
  return {owner,participants:members,root}
}
const reviewDigest=(intent,root,subject)=>hash(json([tag,'review',hash(intent),root,subject]))
export async function attestApproval(identity,intent,previews,subject){
  const {owner,participants:members,root,keep}=await participants(intent,structuredClone(previews))
  ensure(keep.includes(identity.host) && (subject===owner || members.includes(subject)))
  const receipt=await identity.signCopy(reviewDigest(intent,root,subject),Date.now())
  return {intent,root,subject,receipt}
}
// Only transfer the complete set between the two survivors. Perform replay
// once, then issue the per-person receipts without disclosing the roster of
// signing keys to individual participants.
export async function attestApprovals(identity,intent,previews){
  const {owner,participants:members,root,keep}=await participants(intent,structuredClone(previews))
  ensure(keep.includes(identity.host))
  const at=Date.now(),receipts=[]
  for(const subject of [owner,...members])
    receipts.push(await identity.signCopy(reviewDigest(intent,root,subject),at))
  return {intent,root,owner,participants:members,receipts}
}
async function checkRequest(action,request,subject){
  ensure(exact(request,['intent','root','subject','receipts']) && digest(request.root) &&
    request.subject===subject && Array.isArray(request.receipts) && request.receipts.length===2)
  const {intent,root,receipts}=request
  const details=await intentDetails(intent)
  ensure((action==='owner')===(details.owner===subject))
  let expires=Infinity
  for(const [i,host] of details.keep.entries()){
    const {key,value}=await verify(receipts[i],'a2aroom-public-copy-v1')
    ensure(await transportID(key)===host && Array.isArray(value) && value.length===2 &&
      value[0]===reviewDigest(intent,root,subject) && Number.isSafeInteger(value[1]) && value[1]<=Date.now()+2000)
    expires=Math.min(expires,value[1]+validity)
  }
  ensure(Date.now()<expires)
  return {...details,root,expires}
}
async function openingDetails(request,room,actor){
  ensure(exact(request,['opening','to']) && exact(request.opening,['token','copies']))
  const {opening:packet,to}=request
  ensure(typeof packet.token==='string' && packet.token.length<4096)
  const {hosts}=decode(Buffer.from(packet.token.split('.')[1],'base64url'))
  const details=change(room,hash(packet.token),hosts,to)
  const db=new DatabaseSync(':memory:')
  try{
    const store=replicaStore(db,{host:hosts[0]},{zone:'a',partners:hosts.slice(1).map((host,i)=>({host,zone:String(i)}))})
    const event=await store.examine(packet.token,hosts[0])
    ensure(event.action==='open' && event.room===room && actor===event.actor)
    ensure(await store.install(packet,hosts[0],room,details.opening)===details.opening)
  }finally{db.close()}
  return {...details,root:null,expires:Infinity}
}

function restricted(stat){
  return stat && stat.uid===process.getuid() && !(stat.mode&0o077)
}
function readJSON(path,limit,privateFile=false){
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try{
    const stat=fstatSync(fd)
    ensure(stat.isFile() && stat.size>0 && stat.size<=limit &&
      (!privateFile || (restricted(stat) && stat.nlink===1)))
    const data=readFileSync(fd)
    ensure(data.length===stat.size)
    return decode(data)
  }finally{closeSync(fd)}
}
function profile(dir){
  const stat=lstatSync(dir)
  ensure(stat.isDirectory() && restricted(stat))
  ensure(!lstatSync(join(dir,'replica-pending'),{throwIfNoEntry:false}),409)
}
async function localKey(dir,room,action){
  profile(dir)
  const member=action==='participant'
  const key=readJSON(join(dir,'replica-'+(member?'member-':'owner-')+room),1536,true)
  ensure(exact(key,['kty','crv','x','d','alg','kid']) && digest(key.x) && digest(key.d) && key.alg==='EdDSA')
  ensure(key.kid===(await descriptor(member?'u':'r',key)).id && (member || key.kid===room))
  const pub=createPublicKey(createPrivateKey({key,format:'jwk'})).export({format:'jwk'})
  ensure(pub.x===key.x)
  return key
}

function display(action,subject,details,request){
  const {room,opening,from,to,added,removed,root}=details
  const requestHash=hash(json([tag,'confirm',action,room,subject,request]))
  const phrase='APPROVE '+requestHash.slice(0,16)
  const text=[
    'Public room storage change (experiment)',
    'Action  '+({intent:'Owner proposal only',owner:'Owner release',participant:'Participant consent'})[action],
    'Room  '+room,'Opening  '+opening,'Your room key (public)  '+subject,
    'Current storage hosts',...from.map(s=>'  '+s),'Proposed storage hosts',...to.map(s=>'  '+s),
    'Leaving  '+removed,'Joining  '+added,
    ...(root?['Proposed snapshot  '+root,'Check this digest and both host lists with the surviving operators.']:
      ['This proposes the exchange only. Releasing history requires a separate approval.']),
    'The new host will store public messages, names, signed moderation records,',
    'and replay records including room keys (public) and operation IDs for erased events.',
    'Removed messages are excluded. Old operators and readers may retain copies.',
    'No private keys, account bindings or DMs are transferred.',
    'A signed approval can be used for this exact move later. It cannot be recalled here.',
    'Request  '+requestHash,
  ].join('\n')
  return {text,phrase,action,subject,room,opening,from:[...from],to:[...to],root}
}
export async function approveLocally({dir,room,action,request,confirm}){
  ensure(roomID(room) && ['intent','owner','participant'].includes(action) && typeof confirm==='function')
  const copy=structuredClone(request)
  ensure(Buffer.byteLength(json(copy))<=24576)
  const key=await localKey(dir,room,action)
  const details=action==='intent'?await openingDetails(copy,room,key.x):await checkRequest(action,copy,key.x)
  ensure(details.room===room)
  const review=display(action,key.x,details,copy)
  const expected=review.phrase
  ensure(await confirm(review)===expected)
  const current=await localKey(dir,room,action)
  ensure(current.x===key.x && current.d===key.d && Date.now()<details.expires)
  if(action==='intent')return authorizeReplacement(current,room,details.opening,details.from,details.to)
  return action==='owner'?approveReplacement(current,copy.intent,copy.root):consentToMove(current,copy.intent,copy.root)
}

async function interactive({text,phrase}){
  const io=createInterface({input:process.stdin,output:process.stderr,terminal:true})
  const cancel=new AbortController()
  io.once('close',()=>cancel.abort())
  io.once('SIGINT',()=>cancel.abort())
  try{
    process.stderr.write(text+'\nType '+phrase+' to sign, or press Enter to cancel.\n')
    return await io.question('> ',{signal:AbortSignal.any([cancel.signal,AbortSignal.timeout(validity)])})
  }
  finally{io.close()}
}
async function main(args){
  process.umask(0o077)
  const {values,positionals,tokens}=parseArgs({args,tokens:true,allowPositionals:true,options:{
    profile:{type:'string'},room:{type:'string'},request:{type:'string'},out:{type:'string'},
  }})
  ensure(tokens.filter(t=>t.kind==='option').length===Object.keys(values).length,400)
  values.profile??='default'
  ensure(positionals.length===1 && /^[a-zA-Z0-9_-]{1,40}$/.test(values.profile) && values.request && values.out)
  ensure(process.stdin.isTTY && process.stderr.isTTY)
  const root=resolve(process.env.A2AROOM_HOME||join(homedir(),'.a2aroom-next'))
  const rootStat=lstatSync(root)
  ensure(rootStat.isDirectory() && restricted(rootStat))
  const dir=join(root,'production-device-'+values.profile)
  profile(dir)
  const file=join(dir,'lock')
  const stat=lstatSync(file,{throwIfNoEntry:false})
  ensure(!stat || (stat.isFile() && restricted(stat) && stat.nlink===1))
  ensure(!lstatSync(values.out,{throwIfNoEntry:false}),409)
  const lock=new DatabaseSync(file)
  try{
    lock.exec('PRAGMA busy_timeout=1000; BEGIN IMMEDIATE')
    const proof=await approveLocally({dir,action:positionals[0],room:values.room,request:readJSON(values.request,24576),confirm:interactive})
    writeFileSync(values.out,json(proof)+'\n',{mode:0o600,flag:'wx',flush:true})
    console.error('Signed proof saved. Share only that proof with the two surviving operators.')
  }finally{lock.close()}
}
export async function approvalCLI(args){
  try{await main(args)}catch{
    console.error('Approval failed or canceled. Check the protected profile, request, pending operations and output file.')
    process.exitCode=1
  }
}
if(import.meta.main)await approvalCLI(process.argv.slice(2))
