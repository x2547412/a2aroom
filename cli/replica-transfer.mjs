// Offline-only operator session. Every participating operator supplies the
// same signed intent locally under the daemon lock. No catalog-learned peers.
import {startWire} from './peer-wire.mjs'
import {ensure,hash,validateReplicas} from './replica-store.mjs'
import {attestApprovals} from './replica-approval.mjs'
import {checkRelease,checkReplacement,replacementPlan} from './replica-replacement.mjs'
import {moveChannel} from './replica-transfer-wire.mjs'

const json=JSON.stringify
const tuple=(a,n)=>Array.isArray(a) && a.length===n
const eq=(a,b)=>json(a)===json(b)
const digest=s=>typeof s==='string' && /^[\w-]{43}$/.test(s)

export async function openTransfer({identity,config,ops,intent,observe=()=>{}}){
  const p=await replacementPlan(intent),[lead,second,added]=p.order
  const self=identity.host,coordinator=self===lead
  ensure(p.to.includes(self) && config.official===false)
  validateReplicas(config.replicas,config.peers)
  const zones=new Map(config.replicas.partners.map(pin=>[pin.host,pin.zone]))
  zones.set(self,config.replicas.zone)
  ensure(p.to.every(id=>zones.has(id)) && new Set(p.to.map(id=>zones.get(id))).size===3)
  const pins=config.peers.filter(pin=>coordinator?[second,added].includes(pin.host):pin.host===lead)
  ensure(pins.length===(coordinator?2:1))
  const scope=hash(json(['a2aroom-move-channel-v1',intent]))
  const bindings=new Map()
  let stopped=false,working=false
  let snapshot,previews,subjects,frozen,reviewed
  let rpcBusy=false,closing
  const pending=new Set()
  function track(promise){
    pending.add(promise)
    const done=()=>pending.delete(promise)
    promise.then(done,done)
    return promise
  }
  // A participant can receive only the exact part needed by its role.
  // The incoming host never receives either survivor's raw log.
  function allowed(host,op){
    return ['snapshot','freeze','stage','accept'].includes(op) ||
      (host===second && (op==='attest'||op==='prepare'))
  }
  async function handle(op,value){
    ensure(!rpcBusy && !stopped && !coordinator && allowed(self,op),409)
    rpcBusy=true
    try{
      if(op==='snapshot'){
        ensure(value===null && !frozen)
        snapshot=await ops.inspect(intent)
        if(self===added)ensure(snapshot[0]===null)
        return snapshot
      }
      if(op==='attest'){
        ensure(snapshot && !frozen && tuple(value,2))
        const [first,last]=value
        previews=[first,snapshot,last]
        subjects=await attestApprovals(identity,intent,previews)
        return [subjects.root,subjects.receipts]
      }
      if(op==='prepare'){
        ensure(previews && !frozen && tuple(value,2))
        return await ops.ready(intent,value[0],previews,value[1],true)
      }
      if(op==='freeze'){
        frozen=await ops.freeze(intent,value,true)
        if(self===added)ensure(frozen[0]===null)
        return frozen
      }
      if(op==='stage'){
        ensure(frozen && tuple(value,3))
        const [seal,proofs,inputs]=value
        ensure(tuple(inputs,2))
        const evidence=self===added?inputs:[inputs[0],frozen,inputs[1]]
        const [,receipt]=await ops.stage(intent,seal,evidence,proofs)
        return receipt
      }
      ensure(op==='accept' && value?.[0]===intent)
      await ops.accept(value,p.room)
      return hash(json(value))
    }finally{rpcBusy=false}
  }
  const wire=await startWire({identity,listen:config.listen,peers:pins,replicas:config.replicas,
    onUp(link){
      ensure(!stopped && link.replicasV1 && !link.learned)
      ensure(link.send(json({moveHello:scope})),503)
    },
    onData(link,raw){
      const host=link.host
      ensure(!stopped && link.replicasV1 && !link.learned)
      const current=bindings.get(host)
      if(!current){
        ensure(raw===json({moveHello:scope}))
        const channel=moveChannel({link,scope,handler:coordinator?null:(...args)=>track(handle(...args)),
          allowed:op=>allowed(coordinator?host:self,op),
          live:()=>!stopped && bindings.get(host)?.link===link})
        bindings.set(host,{link,channel})
        return
      }
      ensure(current.link===link)
      current.channel.receive(raw)
    },
    onDown(link){
      const state=bindings.get(link.host)
      if(state?.link===link){
        bindings.delete(link.host)
        state.channel.stop()
      }
    },
  })
  function request(host,op,data){
    const connection=bindings.get(host)
    ensure(!stopped && coordinator && connection,503)
    observe({target:host,op,bytes:Buffer.byteLength(json(data))})
    return connection.channel.request(op,data)
  }
  const exclusive=run=>track(execute(run))
  async function execute(run){
    ensure(coordinator && !stopped && !working && bindings.size===2,409)
    working=true
    try{return await run()}finally{working=false}
  }
  const preview=()=>exclusive(async()=>{
    reviewed=null
    const first=await ops.inspect(intent)
    const other=await request(second,'snapshot',null)
    const last=await request(added,'snapshot',null)
    ensure(last[0]===null)
    const raw=[first,other,last]
    const {root,owner,participants,receipts}=await attestApprovals(identity,intent,raw)
    const [otherRoot,otherReceipts]=await request(second,'attest',[first,last])
    ensure(otherRoot===root && tuple(otherReceipts,receipts.length))
    reviewed={people:[owner,...participants],receipts,otherReceipts,root,raw}
    return {owner,participants,root}
  })
  const review=subject=>exclusive(async()=>{
    ensure(reviewed && digest(subject))
    const {people,receipts,otherReceipts,root}=reviewed
    const i=people.indexOf(subject)
    ensure(i>=0)
    return {intent,subject,root,receipts:[receipts[i],otherReceipts[i]]}
  })
  const prepare=(release,approvals)=>exclusive(async()=>{
    ensure(reviewed)
    const seal=release,proofs=structuredClone(approvals)
    const one=await ops.ready(intent,seal,reviewed.raw,proofs,true)
    const two=await request(second,'prepare',[seal,proofs])
    ensure(tuple(one,3)&&tuple(two,3)&&eq(one.slice(0,2),two.slice(0,2)))
    return [intent,seal,proofs,[one,two]]
  })
  // Persist the signed authorization bundle locally before explicitly
  // committing. A fresh connection may replay the same bundle after loss of
  // any reply. No timer can freeze, approve or select a different successor.
  const commit=bundle=>exclusive(async()=>{
    ensure(tuple(bundle,4)&&bundle[0]===intent)
    const [,seal,proofs,pair]=structuredClone(bundle)
    ensure(tuple(pair,2) && pair.every(row=>tuple(row,3) && row[1]===hash(json([seal,proofs]))))
    const first=await ops.freeze(intent,pair,true)
    const other=await request(second,'freeze',pair)
    const last=await request(added,'freeze',pair)
    ensure(last[0]===null)
    const [archive,local]=await ops.stage(intent,seal,[first,other,last],proofs)
    const remote=await request(second,'stage',[seal,proofs,[first,last]])
    await checkRelease(intent,seal,archive,proofs,[local,remote])
    const joined=await request(added,'stage',[seal,proofs,[archive,[local,remote]]])
    const cert=[intent,seal,[local,remote,joined],proofs]
    const state=await checkReplacement(cert)
    const id=hash(json(cert))
    ensure(state.room===p.room)
    await ops.accept(cert,p.room)
    for(const peer of [second,added])ensure(await request(peer,'accept',cert)===id)
    return {room:p.room,hosts:p.to,generation:id}
  })
  return {port:wire.port,coordinator,connected:()=>bindings.size,preview,review,prepare,commit,
    close(){
      if(!closing){
        stopped=true
        for(const {channel} of bindings.values())channel.stop()
        // A peer disconnect is not a database barrier. Finish handlers that
        // already passed authorization before the operator releases the lock.
        closing=(async()=>{
          try{await wire.close()}finally{await Promise.allSettled([...pending])}
        })()
      }
      return closing
    }}
}
