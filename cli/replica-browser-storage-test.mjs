// Exercise the pin and receipt transactions without a browser profile.
import assert from 'node:assert/strict'
import {indexedDB} from 'fake-indexeddb'
import {mint} from '../staging/mesh.js'
import {peerIdentity} from './publisher.mjs'
import {hash} from './replica-store.mjs'
import {authorizeReplacement} from './replica-replacement.mjs'
import {storageFor} from './replica-browser-storage.mjs'

const db=await new Promise((resolve,reject)=>{
  const req=indexedDB.open('isolated')
  req.onupgradeneeded=()=>req.result.createObjectStore('keys')
  req.onsuccess=()=>resolve(req.result)
  req.onerror=()=>reject(req.error)
})
function store(fn,write=false){
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('keys',write?'readwrite':'readonly')
    const result=fn(tx.objectStore('keys'))
    tx.oncomplete=()=>resolve(result?.result)
    tx.onabort=()=>reject(tx.error??Error('409'))
  })
}
const {identity:{id:room},privateKey:owner}=await mint('r')
const {privateKey,publicKey}=await crypto.subtle.generateKey('Ed25519',false,['sign','verify'])
const actor=(await crypto.subtle.exportKey('jwk',publicKey)).x
const pair={privateKey,key:actor}
const peers=await Promise.all(Array.from({length:4},async()=>peerIdentity((await mint('h')).privateKey)))
const hosts=peers.map(p=>p.host).sort()
const from=hosts.slice(0,3),to=hosts.slice(1)
const view={user:{id:'user'},session:'synthetic',host:hosts[1]}
const opening=hash('opening'),root=hash('root'),generation=hash('generation')
const original={id:'replica-'+room,opening,source:'replica',hosts:from,reviewable:true,joined:true}
const moved={...original,hosts:to,generation,reviewable:false}
const intent=await authorizeReplacement(owner,room,opening,from,to)
const digest=hash(JSON.stringify(['a2aroom-replacement-v1','review',hash(intent),root,actor]))
const receipts=await Promise.all(hosts.slice(1,3).map(id=>peers.find(p=>p.host===id).signCopy(digest,Date.now())))
const request={subject:actor,root,intent,receipts}
let binding={reviewable:true,actor,hosts:from,opening,joined:true,removed:false}
let revoked=false
const client=(row=original)=>storageFor(view,row,async (path,body)=>{
  assert.equal(path,'replica')
  assert(body.room===room && ['storage','read'].includes(body.action))
  if(revoked)throw Error('401')
  return structuredClone(binding)
},store)
const old=client(), successor=client(moved)
const {keySlot,pendingSlot}=old
const put=(id,value)=>store(s=>s.put(value,id),true)
const del=id=>store(s=>s.delete(id),true)
const pending=()=>store(s=>s.get(pendingSlot))
const local={id:hash('event'),op:'new'}
try{
  await put(keySlot,pair)
  const attempts=await Promise.allSettled([old.authorize(pair,true),old.authorize(pair,true)])
  assert(attempts.some(r=>r.status==='fulfilled'))
  for(const r of attempts)if(r.status==='rejected')assert(r.reason instanceof Error)
  const hold=await old.authorize(pair,false)
  const competing=await Promise.allSettled([hold(local),hold({...local,op:'other'})])
  assert.equal(competing.filter(r=>r.status==='fulfilled').length,1)
  assert.equal(competing.find(r=>r.status==='rejected').reason.message,'409')
  const first=await old.review().catch(err=>err)
  assert.equal(first.message,'uncertain')
  await put(pendingSlot,{...local,op:'different'})
  await assert.rejects(first.discardLocalReceipt(),/409/)
  assert.equal((await pending()).op,'different')
  binding.removed=true
  binding.joined=false
  const choice=await old.review().catch(err=>err)
  revoked=true
  await assert.rejects(choice.discardLocalReceipt(),/401/)
  assert(await pending())
  revoked=false
  await choice.discardLocalReceipt()
  assert(!await pending())
  console.log('PASS one receipt per concurrent attempt, safe conflict, exact discard and revoked device denial')

  const review=await old.review(request)
  binding.reviewable=false
  await assert.rejects(old.review(request),/409/)
  await assert.rejects(review.approve(),/409/)
  await old.authorize(pair,false)
  binding.reviewable=true
  revoked=true
  await assert.rejects(review.approve(),/401/)
  revoked=false
  await hold(local)
  await assert.rejects(review.approve())
  await del(pendingSlot)
  const approval=await review.approve()
  assert.equal(approval.actor,actor)
  await assert.rejects(hold(local),/409/)
  assert(!await pending())
  console.log('PASS pending operation and revoked session prevent signing, removed signer retains only the consent path')

  binding={...binding,hosts:to,generation,move:{intent,root,generation,proof:approval.proof}}
  await assert.rejects(successor.authorize(pair,false))
  binding.joined=true
  binding.removed=false
  for(const override of [{intent:'other'},{root:hash('stale')},{generation:hash('wrong')},{proof:null}]){
    const originalMove=binding.move
    binding.move={...originalMove,...override}
    await assert.rejects(successor.authorize(pair,false))
    binding.move=originalMove
  }
  const stale=await old.authorize(pair,false)
  const active=await successor.authorize(pair,false)
  await assert.rejects(stale(local),/409/)
  await assert.rejects(old.authorize(pair,false))
  await assert.rejects(client({...moved,generation:hash('another')}).authorize(pair,false))
  await del(keySlot)
  await assert.rejects(active(local),/409/)
  assert(!await pending())
  console.log('PASS binding, removal, missing proof, different root/intent/generation, stale tab, downgrade and missing key rejected')

  await store(s=>s.clear(),true)
  await put(keySlot,pair)
  await assert.rejects(successor.authorize(pair,false))
  await client({...original,joined:false}).authorize(pair,true)
  const fresh=client({...moved,joined:false})
  await assert.rejects(fresh.authorize(pair,true))
  binding={hosts:to,opening,generation,canStart:true,joined:false,removed:false}
  await fresh.authorize(pair,true)
  await assert.rejects(old.authorize(pair,true))
  console.log('PASS failed original join can explicitly join approved new placement only after fresh eligibility check')
}finally{db.close()}
