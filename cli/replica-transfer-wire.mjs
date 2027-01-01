// Stop-and-wait framing on a dedicated, already authenticated peer wire.
// One operation per connection at a time, one outstanding chunk per sender.
// No HTTP targets, filenames, routes or remote method names from a manifest.
import {randomUUID} from 'node:crypto'
import {setTimeout as pause} from 'node:timers/promises'
import {ensure,hash} from './replica-store.mjs'

const block=40*1024, limit=12*1024*1024, timeout=60_000
const opcodes=new Set(['snapshot','attest','prepare','freeze','stage','accept'])
const uuid=s=>typeof s==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s)
const digest=s=>typeof s==='string' && /^[\w-]{43}$/.test(s)
const sizes={snapshot:[128,limit],attest:[limit,1024*1024],prepare:[1024*1024,4096],
  freeze:[4096,limit],stage:[limit,2048],accept:[1024*1024,128]}
const decoder=new TextDecoder('utf8',{fatal:true})
const json=JSON.stringify

// Caller always initiates. A responder may only return a result for the
// current request. Reconnects never carry partial buffers or pending RPCs.
export function moveChannel({link,scope,handler,allowed,live}){
  const caller=!handler
  let current,dead=false,seen=0,transferred=0
  const ids=new Set()
  const valid=()=>!dead && live() && !link.learned && link.replicasV1
  const send=body=>ensure(valid() && link.send(json({moveV1:[scope,...body]})),503)
  function reset(){
    const old=current
    if(old)clearTimeout(old.timer)
    current=null
    return old
  }
  function stop(){
    dead=true
    reset()?.reject?.(Error('503'))
  }
  function abort(){
    if(dead)return
    stop()
    link.close()
  }
  function start(id,op){
    ensure(!current && uuid(id) && !ids.has(id) && ids.size<20 && opcodes.has(op) && allowed(op))
    ids.add(id)
    current={id,op,timer:setTimeout(abort,timeout)}
    return current
  }
  const cap=(op,reply)=>sizes[op][Number(reply)]
  async function transmit(job){
    const t=job.tx
    const part=t.bytes.subarray(t.index*block,(t.index+1)*block)
    ensure(!t.waiting && part.length)
    t.waiting=true
    // Includes the envelope and its signed header. Stay below wire admission.
    await pause(18)
    ensure(current===job && job.tx===t && valid())
    t.sent=true
    send(['chunk',job.id,job.op,t.index,t.bytes.length,t.digest,part.toString('base64url')])
  }
  function respond(job,data){
    const bytes=Buffer.from(json(data))
    ensure(bytes.length<=cap(job.op,!caller),413)
    job.tx={bytes,index:0,digest:hash(bytes)}
    transmit(job).catch(abort)
  }
  function request(op,payload){
    return new Promise((resolve,reject)=>{
      ensure(caller && valid(),503)
      const job=start(randomUUID(),op)
      Object.assign(job,{resolve,reject})
      try{respond(job,payload)}catch(err){reset();reject(err)}
    })
  }
  function incoming(data){
    ensure(valid() && typeof data==='string' && Buffer.byteLength(data)<=56000 && ++seen<=4096)
    transferred+=Buffer.byteLength(data)
    ensure(transferred<=64*1024*1024,429)
    const frame=JSON.parse(data)
    ensure(frame && Object.keys(frame).length===1 && Array.isArray(frame.moveV1))
    const [binding,kind,id,op,index,size,bodyHash,chunk]=frame.moveV1
    ensure(binding===scope && uuid(id) && opcodes.has(op) && allowed(op))
    ensure(Number.isSafeInteger(index) && index>=0)
    if(kind==='ack'){
      const job=current,t=job?.tx
      ensure(frame.moveV1.length===5 && job?.op===op && job.id===id && t?.sent && t.index===index)
      t.index++;t.waiting=t.sent=false
      if(t.index*block<t.bytes.length)transmit(job).catch(abort)
      else if(caller)job.tx=null
      else reset()
      return
    }
    ensure(kind==='chunk' && frame.moveV1.length===8 && Number.isSafeInteger(size) &&
      size>=1 && size<=cap(op,caller) && digest(bodyHash) && index*block<size &&
      typeof chunk==='string' && chunk.length<=54614)
    const part=Buffer.from(chunk,'base64url')
    ensure(part.length===Math.min(block,size-index*block) && part.toString('base64url')===chunk)
    if(!caller && !current && index===0)start(id,op)
    const job=current
    ensure(job?.id===id && job.op===op && !job.tx && !job.processing)
    if(!job.rx)job.rx={size,bodyHash,parts:[]}
    const rx=job.rx
    ensure(rx.size===size && rx.bodyHash===bodyHash && rx.parts.length===index)
    rx.parts.push(part)
    if((index+1)*block<size){send(['ack',id,op,index]);return}
    const bytes=Buffer.concat(rx.parts)
    ensure(bytes.length===size && hash(bytes)===bodyHash)
    const result=JSON.parse(decoder.decode(bytes))
    ensure(Buffer.from(json(result)).equals(bytes))
    job.rx=null
    job.processing=true
    if(caller)ensure(Array.isArray(result) && result.length===2 && typeof result[0]==='boolean')
    send(['ack',id,op,index])
    if(caller){
      reset()
      if(result[0])job.resolve(result[1])
      else job.reject(Error('409'))
    }else{
      // Do not hold the signed wire's ordered receive loop across replies.
      Promise.resolve().then(()=>{ensure(valid());return handler(op,result)})
        .then(data=>[true,data],()=>[false,null]).then(answer=>{
          ensure(current===job && valid())
          respond(job,answer)
        }).catch(abort)
    }
  }
  function receive(raw){
    try{incoming(raw)}catch{abort()}
  }
  return {stop,request,receive}
}
