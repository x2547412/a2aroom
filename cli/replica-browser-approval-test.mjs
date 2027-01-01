// Node WebCrypto and optionally an offline Chromium/WebKit secure context.
// Only synthetic public keys, joins and signatures leave the browser.
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {CompactSign} from 'jose'
import {mint} from '../staging/mesh.js'
import {peerIdentity} from './publisher.mjs'
import {hash,replicaStore,signEvent} from './replica-store.mjs'
import {replacement,authorizeReplacement,approveReplacement} from './replica-replacement.mjs'
import {attestApproval} from './replica-approval.mjs'
import {reviewMove,signMove} from './replica-browser-approval.mjs'

const json=JSON.stringify
const engine=process.env.WEB_ISLAND_ENGINE
const nodes=await Promise.all(['a','b','c','d'].map(async zone=>{
  const identity=await peerIdentity((await mint('h')).privateKey)
  return {identity,zone,host:identity.host}
}))
const [a,b,c,d]=nodes.sort((x,y)=>x.host<y.host?-1:1)
const original=[a,b,c], survivors=[a,c], next=[a,c,d]
const hosts=original.map(n=>n.host), to=next.map(n=>n.host)
const {identity:{id:room},privateKey:owner}=await mint('r')
async function makePair(exportable=false){
  const {privateKey,publicKey}=await crypto.subtle.generateKey('Ed25519',exportable,['sign','verify'])
  return {privateKey,key:(await crypto.subtle.exportKey('jwk',publicKey)).x}
}
async function install(token,voters){
  const copies=await Promise.all(voters.map(n=>n.identity.signCopy(hash(token),Date.now())))
  await Promise.all(survivors.map(n=>n.store.install({token,copies})))
}
async function issue(intent,previews,subject){
  const [first,second]=await Promise.all(survivors.map(n=>attestApproval(n.identity,intent,previews,subject)))
  assert.equal(first.root,second.root)
  return {intent,root:first.root,subject,receipts:[first.receipt,second.receipt]}
}

let browser
async function localBrowser(){
  assert(['chromium','webkit'].includes(engine))
  const {build}=await import('esbuild')
  const {outputFiles}=await build({entryPoints:['cli/replica-browser-approval.mjs'],bundle:true,
    format:'iife',globalName:'approval',platform:'browser',write:false})
  const {chromium,webkit}=await import('playwright')
  browser=engine==='webkit'?await webkit.launch():await chromium.launch({channel:'chrome',
    args:['--host-resolver-rules=MAP * ~NOTFOUND','--disable-background-networking']})
  const p=await browser.newPage({offline:true,serviceWorkers:'block'})
  const url='https://approval.example.test/'
  await p.route('**/*',route=>route.request().url()===url?
    route.fulfill({status:200,contentType:'text/html',body:'<!doctype html><title>Review test</title>'}):route.abort())
  await p.goto(url)
  await p.addScriptTag({content:outputFiles[0].text})
  const member=await p.evaluate(async({room,hosts})=>{
    const {privateKey,publicKey}=await crypto.subtle.generateKey('Ed25519',false,['sign','verify'])
    if(privateKey.extractable)throw Error('extractable')
    const key=(await crypto.subtle.exportKey('jwk',publicKey)).x
    globalThis.memberPair={key,privateKey}
    const encode=bytes=>btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','')
    const utf8=s=>new TextEncoder().encode(s)
    const parts=[{alg:'EdDSA',typ:'a2aroom-public-event-v1',kid:key},
      {room,hosts,action:'join',value:'Browser',op:'join-v1',at:Date.now()}]
      .map(v=>encode(utf8(JSON.stringify(v)))).join('.')
    return {actor:key,token:parts+'.'+encode(await crypto.subtle.sign('Ed25519',privateKey,utf8(parts)))}
  },{room,hosts})
  await install(member.token,survivors)
  return {p,actor:member.actor}
}

process.umask(0o077)
const dir=mkdtempSync(join(tmpdir(),'browser-approval-'))
try{
  for(const n of next){
    const path=join(dir,n.zone)
    n.db=new DatabaseSync(path)
    const partners=nodes.filter(p=>p!==n).map(({host,zone})=>({host,zone}))
    n.store=replicaStore(n.db,n.identity,{zone:n.zone,partners},path+'.guard')
    n.ops=replacement(n.db,n.identity,n.store)
  }
  await install(await signEvent(owner,room,hosts,'open','Synthetic'),original)
  const opening=a.store.opening(room)
  const pair=await makePair(),actor=pair.key
  const joinEvent={room,hosts,action:'join',value:'Node WebCrypto',op:'join-v1',at:Date.now()}
  const token=await new CompactSign(new TextEncoder().encode(json(joinEvent)))
    .setProtectedHeader({alg:'EdDSA',typ:'a2aroom-public-event-v1',kid:actor}).sign(pair.privateKey)
  await install(token,survivors)
  const real=engine && await localBrowser()
  const intent=await authorizeReplacement(owner,room,opening,hosts,to)
  const previews=await Promise.all(next.map(n=>n.ops.inspect(intent)))
  const request=await issue(intent,previews,actor)
  const {root,receipts}=request
  const input={request,room,opening,hosts,actor}
  const result=await reviewMove(input)
  const {reviewHash}=result
  assert.equal(reviewHash,hash(json(['a2aroom-replacement-v1','confirm','participant',room,actor,request])))
  assert.equal(result.intentHash,hash(intent))
  assert.equal(result.root,root)
  assert.equal(result.opening,opening)
  assert.deepEqual(result.from,hosts)
  assert.deepEqual(result.to,to)
  assert.equal(result.removed,b.host)
  assert.equal(result.added,d.host)
  const proof=await signMove({...input,pair,reviewHash})
  const approvals=[{actor,proof}]
  if(real){
    const other={...input,actor:real.actor,request:await issue(intent,previews,real.actor)}
    const check=await real.p.evaluate(input=>approval.reviewMove(input),other)
    assert.deepEqual(check,await reviewMove(other))
    const consent=await real.p.evaluate(args=>approval.signMove({...args,pair:memberPair}),
      {...other,reviewHash:check.reviewHash})
    approvals.push({actor:real.actor,proof:consent})
    await assert.rejects(real.p.evaluate(args=>approval.signMove({...args,pair:memberPair}),{...input,reviewHash}))
    await assert.rejects(real.p.evaluate(args=>approval.signMove({...args,pair:memberPair}),{...other,reviewHash}))
    await assert.rejects(real.p.evaluate(input=>approval.reviewMove(input),{...other,hosts:to}))
  }
  const proofs=approvals.sort((x,y)=>x.actor<y.actor?-1:1).map(e=>e.proof)
  const seal=await approveReplacement(owner,intent,root)
  for(const n of survivors){
    await n.ops.ready(intent,seal,previews,proofs)
    await assert.rejects(n.ops.ready(intent,seal,previews,proofs.slice(1)))
  }
  console.log('PASS actual participant proofs accepted by both surviving stores, missing proof rejected ('+
    (engine?'Node + '+engine:'Node')+')')

  const ownerReview=await issue(intent,previews,owner.x)
  const stranger=await makePair()
  const flip=s=>(s[0]==='X'?'Y':'X')+s.slice(1)
  const alter=token=>{
    const [h,p,s]=token.split('.')
    return h+'.'+p+'.'+flip(s)
  }
  for(const change of [
    {room:(await mint('r')).identity.id},{opening:undefined},{opening:hash('wrong')},
    {actor:stranger.key},{actor:owner.x,request:ownerReview},{hosts:to},{hosts:hosts.toReversed()},
  ])await assert.rejects(reviewMove({...input,...change}))
  const binding=hash(json(['a2aroom-replacement-v1','review',hash(intent),root,actor]))
  for(const change of [
    {extra:false},{subject:owner.x},{root:hash('different')},{intent:alter(intent)},
    {intent:seal},{intent:'a'.repeat(2048)},{intent:intent+'='},
    {receipts:receipts.toReversed()},{receipts:[receipts[0]]},{receipts:[receipts[0],receipts[0]]},
    {receipts:[receipts[0],alter(receipts[1])]},{receipts:ownerReview.receipts},
    ...await Promise.all([b,d].map(async n=>({receipts:[receipts[0],await n.identity.signCopy(binding,Date.now())]}))),
    ...await Promise.all([-900001,10000].map(async ms=>({receipts:[receipts[0],await c.identity.signCopy(binding,Date.now()+ms)]}))),
  ])await assert.rejects(reviewMove({...input,request:{...request,...change}}))
  console.log('PASS original room, opening, roster, actor, owner, intent, signatures, snapshot, host order, age and scope verified')

  // Even a different, valid request for the same roster needs fresh review.
  const current={...input,pair,reviewHash}
  const updatedRoot=hash('updated snapshot')
  const updatedBinding=hash(json(['a2aroom-replacement-v1','review',hash(intent),updatedRoot,actor]))
  const updated={...request,root:updatedRoot,receipts:await Promise.all(survivors.map(n=>
    n.identity.signCopy(updatedBinding,Date.now())))}
  const update=await reviewMove({...input,request:updated})
  assert.notEqual(update.reviewHash,reviewHash)
  await assert.rejects(signMove({...current,request:updated}))
  const updatedProof=await signMove({...current,request:updated,reviewHash:update.reviewHash})
  const wrong=approvals.map(a=>a.actor===actor?updatedProof:a.proof)
  for(const n of survivors)await assert.rejects(n.ops.ready(intent,seal,previews,wrong))
  const exportable=await makePair(true)
  for(const change of [
    {reviewHash:undefined},{reviewHash:flip(reviewHash)},{pair:stranger},{pair:{...stranger,key:actor}},
    {pair:{...exportable,key:actor}},{pair:{key:actor,privateKey:null}},
  ])await assert.rejects(signMove({...current,...change}))
  const now=Date.now
  try{
    Date.now=()=>result.expires
    await assert.rejects(signMove(current))
  }finally{Date.now=now}
  const pending=structuredClone(input)
  const signing=signMove({...pending,pair,reviewHash})
  pending.hosts.reverse()
  pending.request.root=hash('not the approved snapshot')
  pending.request.receipts.reverse()
  assert.equal(await signing,proof)
  console.log('PASS confirmation digest, key binding, expiration at signing, non-exportability and immutable input')
}finally{
  await browser?.close()
  for(const n of next)n.db?.close()
  rmSync(dir,{recursive:true,force:true})
}
