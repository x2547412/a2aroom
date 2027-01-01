// Isolated, time-limited field trial. No directory, user, operator or Web API.
// One named object owns both the fixed placement policy and its host key.
import {DurableObject} from 'cloudflare:workers'
import {peerIdentity} from '../cli/publisher.mjs'
import {replicaNetwork} from '../cli/replica-net.mjs'
import {validateReplicas,ensure} from '../cli/replica-store.mjs'
import {mint} from '../staging/mesh.js'
import {replicaDB} from './sql.mjs'
import {acceptReplicaSocket} from './wire.mjs'

const reject=status=>new Response(null,{status,headers:{'Cache-Control':'no-store'}})
function admitted(request,env) {
  const {headers:h}=request
  const start=Number(env.START_MS),end=Number(env.END_MS)
  const now=Date.now()
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) &&
    start<=now && now<end && end-start<=900000 &&
    (/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/.test(env.PEER_ORIGIN) ||
     /^http:\/\/127\.0\.0\.1:[0-9]{4,5}$/.test(env.PEER_ORIGIN)) &&
    request.url===env.PEER_ORIGIN+'/peer-v1' && request.method==='GET' &&
    h.get('Upgrade')?.toLowerCase()==='websocket' && !h.has('Origin') &&
    !h.has('Sec-WebSocket-Protocol') && !h.has('Transfer-Encoding') &&
    !h.has('Authorization') && !h.has('Cookie') && !request.body
}

export default {
  async fetch(request,env) {
    if(!admitted(request,env))return reject(404)
    try {return await env.REPLICA.getByName('trial-v1').fetch(request)}
    catch {return reject(503)}
  }
}

export class TrialPeer extends DurableObject {
  constructor(ctx,env) {
    super(ctx,env)
    this.links=new Map()
    this.sockets=new Set()
    this.attempts=[]
    ctx.blockConcurrencyWhile(async()=>{
      const replicas=JSON.parse(env.POLICY)
      validateReplicas(replicas,replicas.partners)
      ensure(replicas.partners.length===2 &&
        new Set([replicas.zone,...replicas.partners.map(p=>p.zone)]).size===3)
      this.hosts=new Set(replicas.partners.map(p=>p.host))
      const storage=ctx.storage
      // Refuse changed pins or a new trial window on an existing namespace.
      const scope=JSON.stringify([env.PEER_ORIGIN,env.POLICY,env.START_MS,env.END_MS])
      let saved=storage.kv.get('identity')
      if(saved===undefined){
        ensure(!storage.sql.exec("SELECT 1 FROM sqlite_master WHERE name LIKE 'replica_%' LIMIT 1").toArray().length)
        const {privateKey}=await mint('h')
        saved={scope,privateKey}
        storage.kv.put('identity',saved)
        await storage.sync()
      }
      ensure(saved.scope===scope)
      this.identity=await peerIdentity(saved.privateKey)
      ensure(!this.hosts.has(this.identity.host))
      this.config={replicas,peers:replicas.partners}
      this.db=replicaDB(storage,Number(env.END_MS))
    })
  }

  fetch(request) {
    if(!admitted(request,this.env))return reject(404)
    const now=Date.now()
    this.attempts=this.attempts.filter(t=>now-t<10000)
    if(this.sockets.size>=16 || this.attempts.length>=32)return reject(429)
    this.attempts.push(now)
    if(!this.network){
      this.network=replicaNetwork({identity:this.identity,db:this.db,
        config:this.config,log:msg=>console.warn(msg)})
      this.expiry=setTimeout(()=>{
        for(const c of this.sockets)c.close()
      },Number(this.env.END_MS)-now)
    }
    const [client,socket]=Object.values(new WebSocketPair())
    socket.accept()
    const connection={}
    this.sockets.add(connection)
    const onClose=()=>{
      this.sockets.delete(connection)
      if(!this.sockets.size){
        clearTimeout(this.expiry)
        this.network.stop()
        this.network=null
      }
    }
    const net=this.network
    connection.close=acceptReplicaSocket({socket,identity:this.identity,hosts:this.hosts,
      links:this.links,onClose,network:{
        up(link){net.up(link);return net.sync()},
        down:net.down,
        receive:net.receive,
      }})
    return new Response(null,{status:101,webSocket:client})
  }
}
