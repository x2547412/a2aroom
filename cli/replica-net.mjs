// One-hop extension on mutually enabled static pins. The peer wire already
// authenticates each packet, its direction, sequence and connection challenge.
import {randomUUID} from 'node:crypto'
import {lstatSync,readdirSync,readFileSync} from 'node:fs'
import {basename,dirname} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {heldMoves,checkMoveHold} from './replica-hold.mjs'
import {ensure,hash,replicaStore,roomID,validateReplicas} from './replica-store.mjs'

const codes=[400,403,404,409,429,503,504]
const status=err=>codes.includes(+err.message)?+err.message:403
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
const maxPending=24
// A physical peer can carry v1 and several moved rooms. Pace the shared
// transport together instead of multiplying the burst by the room count.
const nextTransfer=new WeakMap()

// Shared with the offline handoff. A retired room never speaks v1 again.
// Exact snapshots exclude only old votes already accounted for by used slots.
export function frozenSource(db,room){
  const rows=q=>db.prepare(q).all(room)
  const frames=rows('SELECT frame FROM replica_events WHERE room=? ORDER BY id').map(r=>JSON.parse(r.frame))
  const spent=rows('SELECT actor,op FROM replica_used WHERE room=? ORDER BY actor,op').map(r=>[r.actor,r.op])
  const pending=rows(`SELECT actor,op,id FROM replica_votes v WHERE room=? AND NOT EXISTS(
    SELECT 1 FROM replica_used u WHERE u.room=v.room AND u.actor=v.actor AND u.op=v.op) ORDER BY id`)
    .map(r=>[r.actor,r.op,r.id])
  return [frames,spent,pending]
}
export function retirementStamp(self,room,intent,frozen,at,move){
  return hash(JSON.stringify(['a2aroom-replacement-v1',self,room,intent,frozen,at,move]))+' '+at
}

// The offline tool and daemon hold the same exclusive profile lock. Capture
// the deny list before opening the mesh. A half-written or damaged fence
// must stop startup rather than revive even one old storage permission.
function retirements(db,self){
  const file=db.location?.(),rooms=new Set()
  let reserved=0
  if(!file)return {rooms,reserved}
  try {
    const prefix=basename(file)+'.retired-'
    const entries=readdirSync(dirname(file)),holds=heldMoves(db,self,entries)
    const markers=entries.filter(entry=>entry.startsWith(prefix))
    const table=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='replica_replacement'").get()
    const rows=table?db.prepare('SELECT room,self,intent,frozen,at,evidence FROM replica_replacement LIMIT 9').all():[]
    ensure(rows.length===markers.length && rows.length<=8)
    for(const {room,self:owner,intent,frozen,at,evidence} of rows){
      ensure(owner===self && roomID(room) && !rooms.has(room) && markers.includes(prefix+room))
      ensure(Number.isSafeInteger(at) && at>0 && typeof intent==='string' && intent.length<2048 &&
        typeof evidence==='string' && /^[\w-]{43}$/.test(evidence))
      const marker=file+'.retired-'+room,stat=lstatSync(marker)
      ensure(stat.isFile() && !(stat.mode&0o077) && stat.size<=60)
      ensure(readFileSync(marker,'utf8')===retirementStamp(self,room,intent,frozen,at,evidence))
      rooms.add(room)
      if(holds.has(room))checkMoveHold(db,self,room,intent,frozen,evidence)
      holds.set(room,frozen)
    }
    ensure(holds.size<=8,503)
    for(const [room,frozen] of holds){
      const data=frozenSource(db,room)
      if(data.every(part=>!part.length)){
        ensure(frozen===hash('null'))
        reserved++
      }else ensure(frozen===hash(JSON.stringify(data)))
      rooms.add(room)
    }
    return {rooms,reserved}
  }catch(cause){throw Error('503',{cause})}
}

function v1Store(raw,retired,self){
  if(!retired.size)return raw
  const check=room=>ensure(roomID(room) && !retired.has(room),404)
  const scoped=fn=>(room,...args)=>{check(room);return fn(room,...args)}
  async function examine(token,peer){
    const event=await raw.examine(token,peer)
    check(event.room)
    return event
  }
  return {...raw,
    list:peer=>raw.list(peer).filter(({room})=>!retired.has(room)),
    closed:room=>retired.has(room)||raw.closed(room),
    roster:scoped(raw.roster),inventory:scoped(raw.inventory),frame:scoped(raw.frame),
    opening:scoped(raw.opening),membership:scoped(raw.membership),view:scoped(raw.view),
    owns:scoped(raw.owns),examine,
    async endorse(token,peer=self){
      await examine(token,peer)
      return raw.endorse(token,peer)
    },
    // Incoming copies may have no expectedRoom. Check the signed event
    // immediately before even an idempotent acknowledgement is possible.
    install(packet,peer,room,id,authorize){
      return raw.install(packet,peer,room,id,event=>{check(event.room);authorize?.(event)})
    },
  }
}

export function replicaNetwork({db,identity,config,log,guardFile},generation) {
  validateReplicas(config.replicas,config.peers)
  const self=identity.host, cfg=config.replicas
  const {rooms,reserved}=retirements(db,self)
  ensure(!generation || (!rooms.size && !reserved),503)
  const raw=replicaStore(db,identity,cfg,guardFile,generation,reserved)
  const store=v1Store(raw,rooms,self)
  // Read-only evidence for recovering an already activated room. Never
  // route normal event traffic or expose the raw store through this view.
  const recovery={permitted:raw.permitted,opening:raw.opening,roster:raw.roster,
    closed:raw.closed,space:raw.reservedSpace}
  const peers=new Map(),pending=new Map()
  let stopped=false,busy=false,syncing=false
  function current(link){return !stopped && link && peers.get(link.host)===link}
  function up(link) {
    if(link.replicasV1 && !link.learned && cfg.partners.some(p=>p.host===link.host))
      peers.set(link.host,link)
  }
  function down(link) {
    if(current(link))peers.delete(link.host)
    for(const slot of pending.values())if(slot.link===link)slot.finish(503)
  }
  function send(link,id,op,data) {
    return current(link) && link.send(JSON.stringify({replicaV1:[id,op,data]}))
  }
  // A full queue is also a rejected RPC. Keep the other calls in the
  // same batch attached to allSettled if any one peer is unavailable.
  async function call(link,op,data) {
    ensure(current(link),503)
    ensure(pending.size<maxPending,429)
    return new Promise((resolve,reject)=>{
      const id=randomUUID()
      const finish=(code,result)=>{
        clearTimeout(timer)
        pending.delete(id)
        if(code===200)resolve(result)
        else reject(Error(String(code)))
      }
      const timer=setTimeout(()=>finish(504),1800)
      pending.set(id,{link,finish})
      if(!send(link,id,op,data))finish(503)
    })
  }
  async function receive(link,frame) {
    ensure(current(link) && Object.keys(frame).length===1)
    const packet=frame.replicaV1
    ensure(Array.isArray(packet) && packet.length===3)
    const [id,op,data]=packet
    ensure(typeof id==='string' && /^[0-9a-f-]{36}$/.test(id))
    if(typeof op==='number') {
      const slot=pending.get(id)
      if(!slot)return
      ensure(slot.link===link && (op===200 || codes.includes(op)))
      slot.finish(op,data)
      return
    }
    const other=link.host
    try {
      let result
      if(op==='roster')result=store.list(other)
      else if(op==='inventory')result=store.inventory(data,other)
      else if(op==='get')result=store.frame(data.room,data.id,other)
      else if(op==='ready')result=store.permitted(data) && data.includes(other) &&
        data.every(h=>h===self || peers.has(h)) && store.space()
      else if(op==='endorse'){
        const e=await store.examine(data,other)
        if(e.action==='open')ensure(e.hosts.every(h=>h===self||peers.has(h)),503)
        result=await store.endorse(data,other)
      }
      else if(op==='copy')result=await store.install(data,other)
      else throw Error('400')
      // An inventory response can count as a receipt. A snapshot may also
      // include changes from another link or background catch-up. Confirm
      // its writes before releasing any result from managed storage.
      if(db.sync)await db.sync()
      send(link,id,200,result)
    } catch(err){send(link,id,status(err),null)}
  }

  const fetching=new Map(), applying=new Map()
  // Two frames in each direction per RPC. Share the transfer budget between
  // pushes and pulls, and reserve pending slots for the other peer and votes.
  const batchSize=6
  async function pace(link) {
    const key=link.pacing??link
    const slot=Math.max(Date.now(),nextTransfer.get(key)||0)
    nextTransfer.set(key,slot+32)
    if(slot>Date.now())await sleep(slot-Date.now())
    ensure(current(link),503)
  }
  async function pull(link,room) {
    // Queue another inventory for a later read. Sharing an older snapshot
    // could miss a moderation action confirmed before the second read.
    const key=link.host+room
    const prior=fetching.get(key)
    if(prior)await prior.catch(()=>{})
    if(fetching.has(key))return pull(link,room)
    const job=download(link,room)
    fetching.set(key,job)
    try {return await job}finally{fetching.delete(key)}
  }
  async function download(link,room) {
    const ids=await call(link,'inventory',room)
    ensure(Array.isArray(ids) && ids.length>0 && ids.length<=513 &&
      new Set(ids).size===ids.length && ids.every(id=>typeof id==='string' && /^[\w-]{43}$/.test(id)))
    // Both links can advertise the same backlog. Fetch each inventory afresh,
    // but let the second transfer skip anything the first one just installed.
    while(applying.has(room))await applying.get(room).catch(()=>{})
    ensure(current(link),503)
    const job=applyDelta(link,room,ids)
    applying.set(room,job)
    try {await job}finally{applying.delete(room)}
    ensure(current(link) && store.opening(room)===ids[0] && store.roster(room)?.includes(link.host),503)
    return {link,known:new Set(ids)}
  }
  async function applyDelta(link,room,ids) {
    if(!store.opening(room)){
      await pace(link)
      const packet=await call(link,'get',{room,id:ids[0]})
      ensure(current(link),503)
      await store.install(packet,link.host,room,ids[0])
    }
    ensure(store.opening(room)===ids[0] && store.roster(room)?.includes(link.host),503)
    // Only transport is parallel. Apply the signed inventory in its original
    // order (controls, membership, posts), even if replies arrive out of order.
    const missing=ids.slice(1).filter(id=>!store.has(id))
    for(let i=0;i<missing.length && !store.closed(room);i+=batchSize){
      const batch=missing.slice(i,i+batchSize)
      const frames=await Promise.allSettled(batch.map(async id=>{
        await pace(link)
        if(!store.has(id) && !store.closed(room))return call(link,'get',{room,id})
      }))
      for(const [j,result] of frames.entries()){
        ensure(current(link),503)
        if(store.closed(room))return
        if(result.status==='rejected')throw result.reason
        if(!store.has(batch[j]))await store.install(result.value,link.host,room,batch[j])
      }
    }
  }
  // Catch up existing and previously unseen rooms. This is also how a third
  // host recovers after missing an update. Never use a learned route.
  async function sync() {
    if(syncing || stopped)return
    syncing=true
    try {
      for(const link of peers.values()) {
        try {
          const rooms=await call(link,'roster',null)
          ensure(Array.isArray(rooms) && rooms.length<=8)
          for(const {room,hosts} of rooms){
            ensure(store.permitted(hosts) && hosts.includes(link.host) && roomID(room))
            if(!store.closed(room))await pull(link,room)
          }
        }catch{if(current(link))log('replica sync unavailable')}
      }
    } finally {syncing=false}
  }
  function linksFor(hosts) {
    return hosts.map(id=>peers.get(id)).filter(current)
  }
  // Give a returning voter only the signed controls and prerequisites it
  // lacks. Never use an unverified inventory as authority to join or post.
  async function prepareVoter({link,known},event) {
    const {room,action,value}=event
    const controls=[],joins=new Map()
    let target
    for(const id of store.inventory(room,link.host)){
      if(known.has(id) || !store.has(id))continue
      const prior=await store.examine(store.frame(room,id,link.host).token,link.host)
      ensure(prior.room===room && prior.id===id)
      if(prior.action==='hide'||prior.action==='remove')controls.push(id)
      if(prior.action==='join')joins.set(prior.actor,id)
      if(action==='hide' && prior.action==='post' && id===value)target=prior
    }
    async function copy(id) {
      await pace(link)
      // Re-read after waiting. A concurrent removal can erase a queued post.
      ensure(!store.closed(room) && store.has(id),503)
      const packet=store.frame(room,id,link.host)
      ensure(await call(link,'copy',packet)===id,503)
    }
    for(let i=0;i<controls.length;i+=batchSize){
      const receipts=await Promise.allSettled(controls.slice(i,i+batchSize).map(copy))
      ensure(receipts.every(r=>r.status==='fulfilled'),503)
    }
    const actor=action==='post'?event.actor:action==='remove'?
      [...joins.keys()].find(key=>store.membership(room,key).subject===value):target?.actor
    if(joins.has(actor))await copy(joins.get(actor))
    if(target)await copy(target.id)
    return link
  }
  async function refresh(room,event) {
    const hosts=store.roster(room)
    ensure(hosts && !store.closed(room),404)
    // Every successful control operation is durable on at least two hosts.
    // Intersect that set on every read, including immediately after restart.
    const results=await Promise.allSettled(linksFor(hosts).map(link=>pull(link,room)))
    ensure(!store.closed(room),404)
    const available=results.filter(r=>r.status==='fulfilled' && current(r.value.link)).map(r=>r.value)
    ensure(available.length,503)
    if(!event)return
    const ready=await Promise.allSettled(available.map(peer=>prepareVoter(peer,event)))
    const voters=ready.filter(r=>r.status==='fulfilled' && current(r.value)).map(r=>r.value)
    ensure(voters.length,503)
    return voters
  }
  async function placement() {
    ensure(store.space(),429)
    const ids=[...peers.keys()].sort()
    for(let i=0;i<ids.length;i++)for(const b of ids.slice(i+1)) {
      const hosts=[self,ids[i],b].sort()
      if(!store.permitted(hosts))continue
      const links=linksFor(hosts)
      const replies=await Promise.allSettled(links.map(link=>call(link,'ready',hosts)))
      if(replies.length===2 && replies.every(r=>r.status==='fulfilled'&&r.value===true))return hosts
    }
    throw Error('503')
  }
  async function submit(token,authorize) {
    ensure(!busy,429)
    busy=true
    try {
      const e=await store.examine(token,self)
      const {room,hosts,id}=e
      // A visit must originate in the designated host's authenticated Web
      // adapter. CLI requests and relayed votes cannot substitute for it.
      if(e.visit)ensure(typeof authorize==='function' && self===e.visit.to)
      const opening=e.action==='open'
      const links=opening?linksFor(hosts):await refresh(room,e)
      ensure(!stopped && links.length>=(opening?2:1),503)
      if(e.visit)ensure(links.every(link=>link.replicaVisitV1),503)
      authorize?.(e)
      const copy=async packet=>{
        // This event already exists locally. Convert even a synchronous
        // queue refusal into a failed acknowledgement, never a definitive
        // client rejection that would discard the receipt.
        const receipts=await Promise.allSettled(links.map(link=>call(link,'copy',packet)))
        const durable=1+receipts.filter(r=>r.status==='fulfilled' && r.value===id).length
        ensure(!stopped && durable>=2,503)
        return {room,id,durable}
      }
      if(store.has(id))return copy(store.frame(room,id,self))
      if(opening)ensure(same(await placement(),hosts),409)
      const local=await store.endorse(token)
      authorize?.(opening?{...e,reserved:true}:e)
      const replies=await Promise.allSettled(links.map(link=>call(link,'endorse',token)))
      const vote=replies.find(r=>r.status==='fulfilled')
      if(!vote)throw replies[0].reason
      ensure(!stopped,503)
      if(opening)ensure(replies.every(r=>r.status==='fulfilled'),503)
      const packet={token,copies:opening?[local,...replies.map(r=>r.value)]:[local,vote.value]}
      ensure(await store.install(packet,self,room,id,authorize)===id,409)
      return copy(packet)
    } finally {busy=false}
  }
  async function control(op,data) {
    ensure(!stopped,503)
    if(op==='place')return placement()
    if(op==='write')return submit(data)
    if(op==='receipt') {
      const {room,id}=data
      ensure(roomID(room) && typeof id==='string' && /^[\w-]{43}$/.test(id),400)
      const hosts=store.roster(room)
      const results=await Promise.allSettled(linksFor(hosts||[]).map(link=>call(link,'inventory',room)))
      const local=!!hosts && store.inventory(room,self).includes(id)
      if(db.sync)await db.sync()
      const durable=Number(local)+results.filter(r=>r.status==='fulfilled' &&
        Array.isArray(r.value) && r.value[0]===store.opening(room) && r.value.includes(id)).length
      return {room,id,durable,confirmed:durable>=2}
    }
    if(op==='list') {
      await sync()
      const active=[]
      for(const {room,hosts} of store.list()) {
        if(store.closed(room) || !linksFor(hosts).length)continue
        try {
          await refresh(room)
          active.push({room,hosts,name:store.view(room).name})
        } catch(err){if(!['404','503'].includes(err.message))throw err}
      }
      return active
    }
    ensure(op==='read' && roomID(data),400)
    await refresh(data)
    return {...store.view(data),hosts:store.roster(data)}
  }
  // No URL, room administration, general-purpose RPC or peer access for Web.
  const browser={
    supportsVisit(room){
      const roster=store.roster(room)
      return !generation && roster && roster.every(id=>id===self || peers.get(id)?.replicaVisitV1)
    },
    list:async()=>(await control('list')).map(row=>({...row,opening:store.opening(row.room)})),
    membership(room,actor){
      ensure(!stopped && linksFor(store.roster(room)||[]).length,503)
      return store.membership(room,actor)
    },
    async read(room,actor) {
      await refresh(room)
      const {subject,joined,removed,people}=store.membership(room,actor)
      return {joined,removed,people,opening:store.opening(room),hosts:store.roster(room),events:store.view(room).events.map(({id,member,author,text,postedAt})=>
        ({id,mine:member===subject,author,text,postedAt}))}
    },
    async receipt(room,actor,id) {
      await refresh(room)
      ensure(store.owns(room,actor,id),409)
      return control('receipt',{room,id})
    },
    // Owner actions are not membership actions. Never accept a browser
    // instruction to sign a room event on the server.
    async owner(token,authorize) {
      ensure(!generation && typeof authorize==='function')
      const e=await store.examine(token,self)
      ensure(e.action==='open' || (e.action==='close' && same(store.roster(e.room),e.hosts)))
      authorize(e)
      return submit(token,authorize)
    },
    async write(token,authorize) {
      const e=await store.examine(token,self)
      ensure((e.action==='join'||e.action==='post') && same(store.roster(e.room),e.hosts))
      authorize(e)
      return submit(token,authorize)
    },
  }
  const timer=setInterval(()=>sync().catch(()=>log('replica sync failed')),10000)
  return {up,down,receive,control,sync,browser,recovery,stop(){
    stopped=true
    clearInterval(timer)
    for(const item of pending.values())item.finish(503)
    peers.clear()
  }}
}
