// A host advertises only its own public CLI rooms. The network transfers signed,
// short-lived snapshots and bounded RPCs. Routes are hints, never URLs or authority.
import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFileSync, statSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { createHash, randomUUID } from 'node:crypto'
import { local } from './link.mjs'
import { claimName, checkName } from './web-domains.mjs'
import { startWire } from './peer-wire.mjs'
import { validateDiscovery } from './peer-discovery.mjs'
import { validateReplicas } from './replica-store.mjs'
import { replicaRoutes } from './replica-routes.mjs'
import { directNetwork, validateDirect } from './dm-network.mjs'

const hostID = /^[a-f0-9]{32}$/
const roomID = /^fed-cli-([a-f0-9]{32})-[a-z0-9][a-z0-9-]{0,31}$/
const validHost = id => typeof id === 'string' && hostID.test(id)
const count = n => Number.isSafeInteger(n) && n >= 0
const fresh = (at, life) => count(at) && at <= Date.now()+2000 && at+life > Date.now()
const validPath = path => Array.isArray(path) && path.length <= 4 && path.length > 0 &&
  path.every(validHost) && new Set(path).size === path.length
const exact = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).sort().join(',') === keys && Object.keys(obj).length === keys.split(',').length
const requireValid = ok => { if (!ok) throw Error('400') }
const digest = token => createHash('sha256').update(token).digest('hex')
const lifetime = 26000

export function readConfig(path) {
  requireValid(statSync(path).isFile() && statSync(path).size <= 8192)
  const cfg = JSON.parse(readFileSync(path, 'utf8'))
  requireValid(cfg && !Array.isArray(cfg) && Object.keys(cfg).every(k=>
    ['listen','official','peers','discovery','replicas','directPreview'].includes(k)))
  requireValid(typeof cfg.official === 'boolean' && Array.isArray(cfg.peers) &&
    (cfg.peers.length > 0 || (cfg.official === true && !Object.hasOwn(cfg,'listen'))) && cfg.peers.length <= 8 && cfg.peers.every(p =>
      (exact(p,'host') && cfg.listen != null) || (exact(p,'host,url') && typeof p.url === 'string')))
  validateDiscovery(cfg.discovery,cfg.peers,cfg.listen)
  validateReplicas(cfg.replicas,cfg.peers)
  validateDirect(cfg.directPreview,cfg.peers)
  return cfg
}

export function validateSnapshot(record) {
  requireValid(exact(record,'at,from,kind,rooms,seq') && record.kind === 'catalog' &&
    validHost(record.from) && count(record.seq) && record.seq>0 && fresh(record.at,lifetime) &&
    Array.isArray(record.rooms) && record.rooms.length<=16)
  const ids = new Set()
  for (const r of record.rooms) {
    requireValid(exact(r,'guests,id,name') && typeof r.id==='string' && roomID.exec(r.id)?.[1]===record.from &&
      !ids.has(r.id) && typeof r.guests==='boolean' && typeof r.name==='string' && r.name.trim() &&
      r.name.length<=80 && !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(r.name))
    ids.add(r.id)
  }
}

export function checkOperation(action, data) {
  if (action==='messages') requireValid(exact(data,'after') && count(data.after) && data.after<=100000)
  else requireValid((action==='join'||action==='post') && exact(data,'key,token') &&
    typeof data.key==='string' && /^[\w-]{43}$/.test(data.key) && typeof data.token==='string' &&
    data.token.length<=20000 && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(data.token))
}

// Project public history at the origin and again on receipt. No user profiles,
// device identifiers, access credentials, contacts, or private room metadata.
function page(result,after) {
  requireValid(Array.isArray(result?.events) && count(result.last) && result.last<=100000 &&
    (result.last<=after || result.events.length))
  const events=[]
  let size=0
  for(const item of result.events) {
    const {sequence,guestName,postedAt,replyTo}=item
    const text=item.deleted===true?'':item.text
    requireValid(sequence===after+events.length+1 && sequence<=result.last && typeof text==='string' &&
      Buffer.byteLength(text)<=8192)
    const row={sequence,text}
    if(item.deleted===true) row.deleted=true
    else {
      if(typeof guestName==='string' && guestName.length<=100) row.guestName=guestName
      if(count(postedAt)) row.postedAt=postedAt
      if(count(replyTo) && replyTo>0 && replyTo<sequence) row.replyTo=replyTo
    }
    size+=Buffer.byteLength(JSON.stringify(row))
    if(size>56000 || events.length===64) break
    events.push(row)
  }
  requireValid(events.length || result.last<=after)
  return {last:result.last, events}
}

export function routing({db,identity,call,log}) {
  const self=identity.host
  const links=new Map(), records=new Map(), pending=new Map(), queues=new Map()
  // Remember a failed path across announcements, not across restarts. A new
  // advertisement must still provide each alternative for that exact version.
  const cooling=new Map()
  let snapshot, writing=false, stopped=false
  db.exec(`CREATE TABLE IF NOT EXISTS clocks(id TEXT PRIMARY KEY, seq INTEGER, hash TEXT, until INTEGER);
    CREATE TABLE IF NOT EXISTS requests(nonce TEXT PRIMARY KEY, until INTEGER)`)
  const get=id=>db.prepare('SELECT * FROM clocks WHERE id=?').get(id)
  const store=(msg,hash)=>db.prepare('INSERT OR REPLACE INTO clocks VALUES(?,?,?,?)')
    .run(msg.from,msg.seq,hash,msg.at+lifetime+3000)
  const active=r=>r && fresh(r.at,lifetime)
  function cleanup() {
    const now=Date.now()
    for(const [path,until] of cooling) if(until<=now) cooling.delete(path)
    for(const [host,r] of records) if(!active(r)) records.delete(host)
    db.prepare('DELETE FROM clocks WHERE until<? AND id!=?').run(now,self)
    db.prepare('DELETE FROM requests WHERE until<?').run(now)
  }
  // Cap catalog bursts on opted-in links. Two frames per advertisement,
  // one pending entry per origin. Leave the original v1 fast path untouched.
  // A local, direct route need not be available for forwarding. Both the
  // ingress and egress must authorize transit, including at queue flush.
  function advertisement(link,record) {
    if(record===snapshot)return active(record?.msg) ? [self] : null
    if(!record || record.paths.has(link.host) || record.sent.has(link) || (link.learned && !link.transit))return
    const route=paths(record).find(path=>{
      const source=links.get(path.at(-1))
      return path.length<4 && !path.includes(link.host) && (!source.learned || source.transit)
    })
    if(route)return [...route,self]
  }
  function offer(link, record) {
    const path=advertisement(link,record)
    if(!path)return
    if(!link.domainV1) {
      if(link.send(JSON.stringify({token:record.token,path})))record.sent?.add(link)
      return
    }
    const q=queues.get(link)
    const from=record===snapshot ? self : record.from
    q.waiting.add(from)
    if(q.timer) return
    // A brief coalescing window lets a cached proof finish. Never wait for
    // DNS or send a second copy of a snapshot when its label arrives later.
    if(record.checking) q.timer=setTimeout(flush,25,link,q)
    else flush(link,q)
  }
  function flush(link,q) {
    q.timer=null
    if(stopped || links.get(link.host)!==link) return
    const now=Date.now()
    if(now>=q.reset) { q.remaining=24; q.reset=now+500 }
    for(const host of q.waiting) {
      if(!q.remaining) {
        q.timer=setTimeout(flush,q.reset-now,link,q)
        break
      }
      q.waiting.delete(host)
      const own=host===self
      const record=own ? snapshot : records.get(host)
      const path=advertisement(link,record)
      if(!path) continue
      const label=record.label
      const claim=label?.binding.until>now ? label.claim : undefined
      if(link.send(JSON.stringify({token:record.token,path,claim}))) record.sent?.add(link)
      q.remaining--
    }
  }
  async function announce() {
    if(stopped || writing) return
    writing=true
    try {
      cleanup()
      const rooms=(await call('catalog')).map(({id,name,guests})=>({id,name,guests:guests===true}))
      if(stopped) return
      const msg={kind:'catalog',from:self,seq:(get(self)?.seq||0)+1,at:Date.now(),rooms}
      validateSnapshot(msg)
      const token=await identity.sign(msg)
      const hash=digest(token)
      const label=rooms.length ? await claimName(identity,hash).catch(()=>undefined) : undefined
      if(stopped) return
      store(msg,hash)
      snapshot={msg,token,label}
      for(const link of links.values()) offer(link,snapshot)
    } finally {writing=false}
  }
  function onUp(link) {
    links.set(link.host,link)
    if(link.domainV1) queues.set(link,{waiting:new Set(),reset:0})
    if(active(snapshot?.msg)) offer(link,snapshot)
    for(const r of records.values())offer(link,r)
  }
  function onDown(link) {
    if(links.get(link.host)!==link) return
    links.delete(link.host)
    clearTimeout(queues.get(link)?.timer)
    queues.delete(link)
    for(const r of records.values()) r.paths.delete(link.host)
    for(const [id,p] of pending) if(p.next===link || p.prev===link) p.finish(503)
  }
  function paths(r) {
    if(!active(r)) return []
    const now=Date.now()
    const penalty=path=>Number(cooling.get(path.join('/'))>now)
    return [...r.paths.values()].filter(path=>links.has(path.at(-1)))
      .sort((a,b)=>penalty(a)-penalty(b) || a.length-b.length || a.at(-1).localeCompare(b.at(-1)))
  }
  const best=r=>paths(r)[0]
  function status() {
    const entries=[...records.values()].filter(r=>r.rooms.length && best(r))
    return {connected:links.size, discovered:[...links.values()].filter(l=>l.learned).length, owners:entries.length,
      multipleFirstHops:entries.filter(r=>paths(r).length>1).length,
      pending:pending.size}
  }
  function list(labels=false) {
    const rows=[]
    for (const r of [snapshot?.msg,...records.values()]) {
      if(r?.from===self ? !active(r) : !best(r)) continue
      const binding=r.label?.binding
      const until=Math.min(r.at+lifetime,binding?.until)
      for (const room of r.rooms) rows.push({...room,kind:'public',source:'mesh',
        ...(labels && until>Date.now() && {domain:binding.name,domainUntil:until})})
    }
    return rows
  }
  // Validate optional metadata off the critical path. The catalog passes
  // unchanged immediately, even during a DNS outage or with a bad claim.
  function annotate(record,hash,claim) {
    if(!claim || !identity.domains?.peer || !record?.rooms.length || record.checking || record.label) return
    record.checking=true
    checkName(identity,record.from,hash,claim).then(label=>{
      if(!label || stopped || records.get(record.from)!==record) return
      if(best(record)) record.label=label
    }).catch(()=>{}).finally(()=>{record.checking=false})
  }
  function accept(link,token,path,msg,claim) {
    validateSnapshot(msg)
    requireValid(validPath(path) && path[0]===msg.from && path.at(-1)===link.host &&
      !path.includes(self))
    if(link.learned && path.length>1 && !link.transit)return
    const prior=get(msg.from), hash=digest(token)
    if(prior && prior.seq>msg.seq) return
    if(prior?.seq===msg.seq) {
      requireValid(prior.hash===hash)
      // A duplicate can add a second live return path, never renew an expiry
      // or repopulate a cache after restart.
      const r=records.get(msg.from)
      if(active(r) && !r.paths.has(link.host)) {
        r.paths.set(link.host,path)
        for(const neighbor of links.values()) offer(neighbor,r)
      }
      if(active(r)) annotate(r,hash,claim)
      return
    }
    if(!prior && db.prepare('SELECT count(*) AS n FROM clocks').get().n>=129) return
    store(msg,hash)
    const old=records.get(msg.from)
    const paths=new Map([[link.host,path]])
    // Other routes must have carried this exact snapshot to be used.
    const record={...msg,token,paths,sent:new WeakSet()}
    records.set(msg.from,record)
    for(const p of pending.values()){
      if(p.owner===msg.from && p.msg.action==='messages' && !msg.rooms.some(r=>r.id===p.msg.room))
        p.finish(404)
    }
    if(!old || old.rooms.length!==msg.rooms.length)
      log('catalog '+msg.from+' rooms '+msg.rooms.length+' hops '+path.length)
    annotate(record,hash,claim)
    for(const neighbor of links.values()) offer(neighbor,record)
  }
  function track(msg, token, next, prev, receive,timeout=8000) {
    const finish=(status,value)=>{
      clearTimeout(timer)
      pending.delete(msg.id)
      receive?.({status,value})
    }
    const timer=setTimeout(()=>finish(504),timeout)
    pending.set(msg.id,{next,prev,finish,owner:msg.path.at(-1),hash:digest(token),msg})
    if(!next.send(JSON.stringify({token,from:msg.from}))) finish(503)
  }
  async function request(room,action,data,excluded,deadline=Date.now()+10000) {
    checkOperation(action,data)
    const owner=roomID.exec(room)?.[1], record=records.get(owner)
    const candidates=paths(record).filter(r=>r.at(-1)!==excluded)
    const route=candidates[0]
    if(!route || !record.rooms.some(r=>r.id===room)) return {status:404}
    if(pending.size>=48) return {status:429}
    const msg={kind:'request',at:Date.now(),id:randomUUID(),from:self,path:[...route].reverse(),room,action,data}
    const original=links.get(msg.path[0])
    const token=await identity.sign(msg)
    if(stopped || pending.size>=48) return {status:503}
    const current=records.get(owner)
    if(!active(current) || !current.rooms.some(r=>r.id===room))return {status:404}
    // A replacement connection must advertise its own authorized path.
    const next=links.get(msg.path[0])===original &&
      current.paths.get(msg.path[0])?.join('/')===route.join('/') ? original : null
    const retry=action==='messages' && !excluded
    // Stay within the 12s local API deadline even with a silent first relay.
    const timeout=Math.min(retry && candidates.length>1 ? 4500 : 8000,deadline-Date.now())
    if(timeout<1)return {status:504}
    log('route '+action+' hops '+msg.path.length+' via '+msg.path[0])
    const result=next ? await new Promise(resolve=>track(msg,token,next,null,resolve,timeout)) : {status:503}
    if(result.status===504 || result.status===503) {
      log('route unavailable '+action+' via '+msg.path[0])
      if(cooling.size<1024) cooling.set(route.join('/'),Date.now()+15000)
      // Never retry writes or a signed rejection by the owner. Resolve the
      // current catalog again so a withdrawal wins over a late link failure.
      if(!stopped && retry && paths(records.get(owner)).some(p=>p.at(-1)!==msg.path[0]))
        return request(room,action,data,msg.path[0],deadline)
    }
    return result
  }
  async function dispatch(link,token,msg) {
    requireValid(exact(msg,'action,at,data,from,id,kind,path,room') && validPath(msg.path) &&
      !msg.path.includes(msg.from) && fresh(msg.at,10000) && typeof msg.id==='string' &&
      /^[a-f0-9-]{36}$/.test(msg.id) && typeof msg.room==='string' &&
      roomID.exec(msg.room)?.[1]===msg.path.at(-1))
    const pos=msg.path.indexOf(self)
    requireValid(pos>=0 && link.host===(pos===0 ? msg.from : msg.path[pos-1]))
    if(link.learned && !link.transit && (pos!==0 || msg.path.length!==1))return
    checkOperation(msg.action,msg.data)
    if(pending.has(msg.id) || pending.size>=48 ||
      db.prepare('SELECT count(*) AS n FROM requests').get().n>=1024) return
    if(!db.prepare('INSERT OR IGNORE INTO requests VALUES(?,?)').run(msg.id,Date.now()+40000).changes) return
    if(pos<msg.path.length-1) {
      const next=links.get(msg.path[pos+1])
      if(next?.learned && !next.transit)return
      if(next) track(msg,token,next,link)
      return
    }
    let status=200,value
    try {
      const result=await call(msg.action,msg.room,msg.data)
      value=msg.action==='messages'?page(result,msg.data.after):true
    } catch(error) {
      status=[400,401,403,404,409,429].includes(+error.message)?+error.message:502
      value=null
    }
    const response=await identity.sign({kind:'result',id:msg.id,from:self,hash:digest(token),status,value})
    link.send(JSON.stringify({token:response,from:self}))
  }
  async function onData(link,raw) {
    const envelope=JSON.parse(raw)
    const ad=exact(envelope,'path,token') || exact(envelope,'claim,path,token')
    requireValid(ad || exact(envelope,'from,token'))
    const from=ad?envelope.path?.[0]:envelope.from
    requireValid(validHost(from) && from!==self)
    const {token}=envelope
    const msg=await identity.verify(token,from)
    if(stopped || links.get(link.host)!==link) return
    if(ad) return accept(link,token,envelope.path,msg,envelope.claim)
    if(msg.kind==='request') return dispatch(link,token,msg)
    requireValid(msg.kind==='result' && exact(msg,'from,hash,id,kind,status,value'))
    const p=pending.get(msg.id)
    if(!p) return
    requireValid(p.next===link && p.owner===from && p.hash===msg.hash &&
      [200,400,401,403,404,409,429,502].includes(msg.status))
    if(p.prev) p.prev.send(raw)
    const value=msg.status===200 && p.msg.action==='messages'?page(msg.value,p.msg.data.after):true
    p.finish(msg.status,value)
  }
  return {onData,onUp,onDown,announce,list,request,status,stop(){
    stopped=true
    for (const q of queues.values()) clearTimeout(q.timer)
    for (const p of pending.values()) p.finish(503)
  }}
}

// Separate local socket. No peer can invoke this control interface or select a URL.
export async function startMesh({root,identity,h,config,webOrigin,directPause=false}) {
  const direct=config.directPreview && directNetwork(config,identity.host,webOrigin,directPause)
  const log=s=>console.error('CLI mesh '+s)
  const db=new DatabaseSync(root+'/peer-v1.sqlite')
  let copies
  const routes=routing({db,identity,call:async(action,...args)=>{
    const value=await local(h,action,...args)
    if(action==='join'||action==='post')h.catalogChanged?.()
    return value
  },log})
  let wire,timer
  const server=createServer({maxHeaderSize:4096,requestTimeout:10000},async(req,res)=>{
    const end=(status,value)=>{
      res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'})
      res.end(JSON.stringify(value??null))
    }
    if(req.method!=='POST'||req.headers['x-local-key']!==h.key||req.url!=='/call'||
      !(Number(req.headers['content-length'])<=24000)) return end(403)
    try {
      let raw=''
      for await (const data of req) raw+=data
      const {room,action,data}=JSON.parse(raw)
      if(action==='replica' && copies) {
        try{return end(200,await copies.control(room,data))}
        catch(e){return end([400,403,404,409,429,503,504].includes(+e.message)?+e.message:400)}
      }
      if(action==='status') return end(200,routes.status())
      if(action==='catalog') return end(200,routes.list(data?.labels===true))
      const result=await routes.request(room,action,data)
      end(result.status,result.value)
    } catch {end(400)}
  })
  server.maxConnections=16
  async function close() {
    clearInterval(timer)
    direct?.stop()
    const draining=copies?.stop()
    routes.stop()
    server.close()
    server.closeAllConnections()
    await wire?.close()
    await draining
    db.close()
  }
  try {
    if(config.replicas)copies=await replicaRoutes({db,identity,config,log,guardFile:root+'/replica.guard'})
    await routes.announce()
    wire=await startWire({identity,log,listen:config.listen,peers:config.peers,discovery:config.discovery,
      replicas:config.replicas,replicaRoutes:!!copies,direct,db,
      onUp(link){direct?.up(link);copies?.up(link);routes.onUp(link)},
      onDown(link){direct?.down(link);copies?.down(link);routes.onDown(link)},
      onData(link,raw){
        if(direct && link.directV1 && raw.startsWith('{"directV1":'))
          return direct.receive(link,JSON.parse(raw))
        if(copies && link.replicasV1 && (raw.includes('"replicaV1"') ||
          raw.startsWith('{"replicaRoutesV1":') || raw.startsWith('{"replicaAfterMove":')))
          return copies.receive(link,JSON.parse(raw))
        return routes.onData(link,raw)
      }})
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    timer=setInterval(()=>routes.announce().catch(()=>log('catalog unavailable')),6000)
    log('official '+(config.official?'enabled':'disabled'))
    return {url:'http://127.0.0.1:'+server.address().port+'/call',direct,replicas:copies?.browser,close}
  } catch(error) {
    await close()
    throw error
  }
}
