// Dedicated successor session. The caller retains the exclusive profile lock
// until close() settles. No catalog, introduction, relay or browser endpoints.
import {peerEndpoint,startWire} from './peer-wire.mjs'
import {ensure,hash,roomID,validateReplicas} from './replica-store.mjs'

const json=JSON.stringify
export async function serveSuccessor({identity,config,ops,room,create=false}){
  const self=identity.host
  ensure(roomID(room) && typeof create==='boolean' && config?.official===false,400)
  const {peers,replicas,listen}=structuredClone(config)
  ensure(Array.isArray(peers) && peers.length<=8 && replicas &&
    (listen==null || listen===0 || Number.isInteger(listen) && listen>=1024 && listen<=65535),400)
  validateReplicas(replicas,peers)
  // Recover replays the locally stored certificate and archive. Never select
  // a room or successor roster from the remote side of a connection.
  const {room:verified,epoch,hosts}=await ops.recover(room)
  ensure(verified===room && epoch===1 && Array.isArray(hosts) && hosts.length===3 &&
    hosts.includes(self) && new Set(hosts).size===3)
  const partners=replicas.partners.filter(p=>hosts.includes(p.host))
  const pins=peers.filter(p=>hosts.includes(p.host))
  ensure(partners.length===2 && pins.length===2 && !pins.some(p=>p.host===self) &&
    new Set([replicas.zone,...partners.map(p=>p.zone)]).size===3)
  const scoped={zone:replicas.zone,partners}
  validateReplicas(scoped,pins)
  for(const pin of pins){
    ensure(Object.keys(pin).every(k=>k==='host'||k==='url') &&
      (pin.url===undefined?listen!=null:peerEndpoint(pin.url)),400)
  }
  const network=await ops.resume(room,{official:false,peers:pins,replicas:scoped},create)
  const {id}=network
  // A signed hello is not sufficient. Both ends must also match the exact
  // activation certificate on this connection before any storage messages.
  const hello=json({successorV1:hash(json(['a2aroom-active-v1',room,id]))})
  const active=new Map(),candidates=new Map(),pending=new Set()
  let stopped=false,closing,wire
  function track(promise){
    pending.add(promise)
    const done=()=>pending.delete(promise)
    promise.then(done,done)
    return promise
  }
  function clearCandidate(link){
    clearTimeout(candidates.get(link))
    candidates.delete(link)
  }
  function down(link){
    clearCandidate(link)
    if(active.get(link.host)===link){
      active.delete(link.host)
      network.down(link)
    }
  }
  function up(link){
    ensure(!stopped && !link.learned && link.replicasV1 && link.host!==self &&
      hosts.includes(link.host) && !candidates.has(link) && !active.has(link.host))
    ensure(link.send(hello),503)
    candidates.set(link,setTimeout(()=>link.close(),15000))
  }
  function receive(link,raw){
    ensure(!stopped && !link.learned && link.replicasV1 && typeof raw==='string')
    if(candidates.has(link)){
      ensure(raw===hello)
      clearCandidate(link)
      link.generation=id
      network.up(link)
      active.set(link.host,link)
      return
    }
    ensure(active.get(link.host)===link && Buffer.byteLength(raw)<=49152)
    return track(network.receive(link,JSON.parse(raw)))
  }
  async function invoke(action,data){
    ensure(!stopped,503)
    if(action==='read')ensure(data===room)
    else if(action==='write')ensure(typeof data==='string' && data.length<=18000,400)
    else if(action==='receipt')ensure(data?.room===room)
    else ensure(action==='list' && data==null)
    const result=await network.control(action,data)
    ensure(!stopped,503)
    if(action==='read'){
      ensure(result.room===room && json(result.hosts)===json(hosts))
      return {...result,generation:id}
    }
    if(action==='list'){
      ensure(result.length<=1 && result.every(x=>x.room===room && json(x.hosts)===json(hosts)))
    }else ensure(result.room===room)
    return result
  }
  function close(){
    if(!closing){
      stopped=true
      for(const link of active.values())down(link)
      for(const link of candidates.keys())clearCandidate(link)
      closing=(async()=>{
        try{await wire?.close()}finally{
          await Promise.allSettled([...pending])
          network.stop()
        }
      })()
    }
    return closing
  }
  try{
    ensure(typeof id==='string' && /^[\w-]{43}$/.test(id))
    wire=await startWire({identity,listen,peers:pins,replicas:scoped,onUp:up,onDown:down,onData:receive})
    return {id,port:wire.port,connected:()=>active.size,control:(op,data)=>track(invoke(op,data)),close}
  }catch(err){await close();throw err}
}
