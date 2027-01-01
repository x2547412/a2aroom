// Serve already activated successors alongside the original public replica
// protocol. No administrative operation, seed or transfer on this wire.
import {readdirSync} from 'node:fs'
import {basename,dirname} from 'node:path'
import {stampPass} from './replica-pass.mjs'
import {peerEndpoint} from './peer-wire.mjs'
import {replicaNetwork} from './replica-net.mjs'
import {replacement} from './replica-replacement.mjs'
import {ensure,hash,roomID} from './replica-store.mjs'

const json=JSON.stringify
const digest=s=>typeof s==='string' && /^[\w-]{43}$/.test(s)
const hint=(from,to,room,id)=>hash(json(['a2aroom-served-replica-v1',from,to,room,id]))

// replicaNetwork has checked all retirement markers, frozen sources and
// reserved capacity. Never fall back to a v1 room if its evidence is missing.
function activated(db){
  const file=db.location()
  const table=name=>db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)
  const rows=table('replica_activation')?
    db.prepare('SELECT room,phase FROM replica_activation LIMIT 9').all():[]
  const retired=new Set(table('replica_replacement')?
    db.prepare('SELECT room FROM replica_replacement LIMIT 9').all().map(r=>r.room):[])
  ensure(rows.length<=8 && rows.every(({room,phase})=>roomID(room) && retired.has(room) &&
    ['live','pending'].includes(phase)),503)
  const prefix=basename(file)+'.successor-'
  for(const name of readdirSync(dirname(file))){
    if(!name.startsWith(prefix))continue
    const room=name.slice(prefix.length,prefix.length+45)
    // Partial seeds belong to a retired slot too. Never import them.
    ensure(roomID(room) && retired.has(room),503)
  }
  return rows.filter(r=>r.phase==='live').map(r=>r.room)
}

// This is only a routing hint. Each store verifies type, signature, room,
// roster and (for moved events) generation before the local grant is invoked.
function target(token){
  ensure(typeof token==='string' && token.length<=18000,400)
  let room
  try{room=JSON.parse(Buffer.from(token.split('.')[1],'base64url')).room}
  catch{throw Error('400')}
  ensure(roomID(room),400)
  return room
}

export async function replicaRoutes(options){
  const {db,identity,config,log}=options
  const self=identity.host,base=replicaNetwork(options)
  const moved=new Map(),links=new Map(),pending=new Set()
  let stopped=false,closing
  const task=async fn=>{
    ensure(!stopped,503)
    ensure(pending.size<96,429)
    const value=await fn()
    ensure(!stopped,503)
    return value
  }
  function track(fn){
    const promise=task(fn)
    pending.add(promise)
    const done=()=>pending.delete(promise)
    promise.then(done,done)
    return promise
  }
  function down(link){
    base.down(link)
    const state=links.get(link)
    links.delete(link)
    if(state)for(const {net,peer} of state.ready.values())net.down(peer)
  }
  function stop(){
    if(!closing){
      stopped=true
      for(const link of links.keys())down(link)
      base.stop()
      closing=Promise.allSettled([...pending]).then(()=>{
        for(const net of moved.values())net.stop()
      })
    }
    return closing
  }
  try{
    const rooms=activated(db)
    if(rooms.length && config.official===false){
      const ops=replacement(db,identity,base.recovery)
      // Match the operator's loopback-only trial. URL-less listener pins are
      // allowed. Unrelated static WSS pins retain their ordinary v1 service.
      const peers=config.peers.filter(p=>{
        const shape=Object.keys(p).sort().join()
        return shape==='host'?config.listen!=null:
          shape==='host,url' && peerEndpoint(p.url) && p.url.startsWith('ws://127.0.0.1:')
      })
      const protectedStamp=db.prepare('SELECT stamp FROM replica_guard WHERE singleton=1').get()?.stamp
      for(const room of rooms){
        try{
          // Guarded transfers leave a hold on each survivor, but not on
          // the incoming host. The base store already checked each marker.
          ensure(protectedStamp?.startsWith(self+'~') || protectedStamp?.startsWith(self+'^'),503)
          if(base.recovery.opening(room))
            ensure(db.prepare('SELECT 1 FROM replica_move_hold WHERE room=?').get(room),503)
          const net=await ops.resume(room,{...config,peers},false)
          moved.set(room,net)
        }catch{
          // The original room is permanently fenced. Keep unrelated rooms
          // available when a successor is damaged or its pins were withdrawn.
          log('activated replica unavailable; check local evidence and pins')
        }
      }
    }else if(rooms.length)log('activated replica requires the official directory to be disabled')
  }catch(err){await stop();throw err}

  function up(link){
    ensure(!stopped,503)
    base.up(link)
    if(!link.replicaRoutesV1 || link.learned || !link.replicasV1)return
    // The hello only negotiates capability. Even opaque roster hints go out
    // *after* mutual authentication, only to the new, pinned custodians.
    const expected=new Map(),outgoing=[]
    for(const [room,net] of moved){
      if(!net.hosts.includes(link.host) || self===link.host)continue
      expected.set(hint(link.host,self,room,net.id),net)
      outgoing.push(hint(self,link.host,room,net.id))
    }
    if(!outgoing.length)return
    ensure(!links.has(link) && link.send(json({replicaRoutesV1:outgoing.sort()})),503)
    links.set(link,{expected,ready:new Map()})
  }
  async function receive(link,frame){
    if(Object.hasOwn(frame,'replicaV1'))return base.receive(link,frame)
    ensure(!link.learned && link.replicasV1 && link.replicaRoutesV1 && Object.keys(frame).length===1)
    const state=links.get(link)
    if(Object.hasOwn(frame,'replicaRoutesV1')){
      const hints=frame.replicaRoutesV1
      ensure(Array.isArray(hints) && hints.length>0 && hints.length<=8 &&
        hints.every((s,i)=>digest(s)&&(!i||s>hints[i-1])))
      // A valid but unshared hint (e.g. a partner is not yet active) grants
      // no access, and must not break ordinary rooms on the same connection.
      if(!state)return
      ensure(state.expected)
      for(const value of hints){
        const net=state.expected.get(value)
        if(!net)continue
        // All rooms share the same physical link and catch-up budget.
        const peer={host:link.host,generation:net.id,pacing:link,
          send:raw=>!stopped && links.has(link) && link.send(raw)}
        net.up(peer)
        state.ready.set(net.id,{net,peer})
      }
      state.expected=null
      return
    }
    const packet=frame.replicaAfterMove
    ensure(Array.isArray(packet) && packet.length===2 && digest(packet[0]))
    const route=state?.ready.get(packet[0])
    ensure(route)
    return route.net.receive(route.peer,frame)
  }
  const select=room=>moved.get(room)?.browser??base.browser
  const browser={
    // Use the same isolated profile required by the operator console.
    // Ordinary v1 device binding remains available in other profiles.
    canReview:config.official===false && config.peers.every(p=>
      p.url===undefined ? config.listen!=null : peerEndpoint(p.url) && p.url.startsWith('ws://127.0.0.1:')),
    list:()=>track(async()=>{
      const successors=Array.from(moved.values(),async net=>{
        try{return await net.browser.list()}
        catch{log('activated replica list unavailable');return []}
      })
      const rows=(await Promise.all([base.browser.list(),...successors])).flat()
      ensure(rows.length<=8 && new Set(rows.map(r=>r.room)).size===rows.length,503)
      return rows
    }),
    placement:()=>track(()=>base.control('place')),
    successor:room=>moved.has(room),
    supportsVisit:room=>!stopped && !moved.has(room) && base.browser.supportsVisit(room),
    partner:id=>config.replicas.partners.some(p=>p.host===id),
    stamp:(room,token)=>track(()=>{
      ensure(!moved.has(room) && base.browser.supportsVisit(room),503)
      return stampPass(token,identity.signCopy)
    }),
    owner:(token,authorize)=>track(()=>{
      ensure(!moved.has(target(token)))
      return base.browser.owner(token,event=>{
        ensure(!stopped,503)
        authorize(event)
      })
    }),
    membership(room,actor){
      ensure(!stopped,503)
      return select(room).membership(room,actor)
    },
    move(room,actor){
      ensure(!stopped,503)
      return moved.get(room)?.browser.move(room,actor)??null
    },
    read:(room,actor)=>track(()=>select(room).read(room,actor)),
    receipt:(room,actor,id)=>track(()=>select(room).receipt(room,actor,id)),
    write:(token,authorize)=>track(()=>select(target(token)).write(token,event=>{
      ensure(!stopped,503)
      authorize(event)
    })),
  }
  // CLI v1 commands never select a generation from a server response. The
  // separate, explicit operator session retains successor administration.
  return {up,down,receive:(link,frame)=>track(()=>receive(link,frame)),browser,
    control:(...args)=>track(()=>base.control(...args)),stop}
}
