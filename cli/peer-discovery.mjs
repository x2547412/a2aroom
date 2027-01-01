// A pinned introducer may introduce only its own authenticated, consenting pins.
// Contacts are separate from public catalogs and never forwarded another hop.
import { Resolver } from 'node:dns/promises'
import { publicDomain } from '../staging/hostname.js'
import { createHash } from 'node:crypto'

const id = value => typeof value==='string' && /^[a-f0-9]{32}$/.test(value)
const exact = (obj,keys) => obj && typeof obj==='object' && !Array.isArray(obj) &&
  Object.keys(obj).length===keys.split(',').length && Object.keys(obj).sort().join(',')===keys
const valid = ok => { if(!ok) throw Error('Invalid peer discovery') }
const lifetime = 26000
const retain = 24*60*60*1000
const ids = (arr,max) => Array.isArray(arr) && arr.length<=max && arr.every(id) &&
  new Set(arr).size===arr.length

export function contactName(url) {
  if(typeof url!=='string' || url.length>210) return null
  const domain=publicDomain(/^wss:\/\/([a-z0-9.-]+)\/peer-v1$/.exec(url)?.[1])
  if(!domain || url!=='wss://'+domain+'/peer-v1')return null
  try {return new URL(url).hostname===domain ? domain : null} catch {return null}
}

export function validateDiscovery(cfg,peers,listen) {
  if(cfg===undefined)return
  if(exact(cfg,'introduce') && cfg.introduce===true) {
    valid(peers.length>=2)
    return
  }
  valid(cfg && ['publish,via','block,publish,via','publish,transit,via','block,publish,transit,via'].some(fields=>exact(cfg,fields)) &&
    (cfg.transit===undefined || typeof cfg.transit==='boolean') &&
    peers.length<8 && ids(cfg.via,7) && cfg.via.length>0 &&
    cfg.via.every(pin=>peers.some(p=>p.host===pin)) &&
    (cfg.block===undefined || (ids(cfg.block,64) && !cfg.block.some(pin=>peers.some(p=>p.host===pin)))) &&
    (cfg.publish===null || (listen!=null && contactName(cfg.publish))))
}

// A signed contact alone cannot direct an outbound connection. Require the
// destination operator to opt in via a dedicated DNS record on every dial.
// TLS, public-only address resolution and the signed handshake are separate.
export async function permitsDial(peer, resolver=new Resolver({timeout:1500,tries:1})) {
  const domain=contactName(peer.url)
  if(!id(peer.host) || !domain)return false
  try {
    const answers=await resolver.resolveTxt('_a2aroom-peer.'+domain+'.')
    return answers.length===1 && answers[0].join('')==='a2aroom-peer-v1='+peer.host
  } catch {return false}
}

export function discoveryPolicy({identity,config,db,neighbors,dial,log}) {
  const self=identity.host, seed=config?.introduce===true
  const pins=new Set(neighbors.keys()), latest=new Map(), cooldown=new Map()
  const via=host=>config?.via?.includes(host)
  const allowed=host=>id(host) && host!==self && !pins.has(host) && !config?.block?.includes(host)
  let stopped=false
  const scope=createHash('sha256').update(JSON.stringify([self,config,[...pins].sort()])).digest('hex')
  // Cache only a peer authenticated directly by a fresh two-way handshake.
  // A tip, a catalog or an unverified IP never becomes a remembered pin.
  if(db && config?.via) {
    db.exec('CREATE TABLE IF NOT EXISTS known_peers(host TEXT PRIMARY KEY, via TEXT, url TEXT, scope TEXT, until INTEGER); CREATE TABLE IF NOT EXISTS contact_times(host TEXT PRIMARY KEY, at INTEGER)')
    db.prepare('DELETE FROM contact_times WHERE at<=?').run(Date.now()-lifetime)
    db.prepare('DELETE FROM known_peers WHERE scope!=? OR until<=? OR until>?').run(scope,Date.now(),Date.now()+retain)
    for(const row of db.prepare('SELECT * FROM known_peers ORDER BY until DESC LIMIT 8').all()){
      if(neighbors.size>=8)break
      if(allowed(row.host) && via(row.via) && (row.url===null?!!config.publish:contactName(row.url)))
        neighbors.set(row.host,{host:row.host,url:row.url,via:row.via,until:row.until,confirmed:true,retry:500})
    }
  } else if(db && db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='known_peers'").get()){
    db.exec('DELETE FROM known_peers')
  }
  function eligible(peer) {
    return !stopped && !!peer && neighbors.get(peer.host)===peer &&
      (!peer.via || peer.until>Date.now())
  }
  function hello(peer) {
    if(peer.via)return {discoveryV1:'direct',transit:config.transit===true}
    if(seed)return {discoveryV1:'introduce'}
    return via(peer.host)?{discoveryV1:'request'}:{}
  }
  function remember(peer) {
    if(!db || !peer.via || !peer.active)return
    const now=Date.now()
    if(peer.confirmed && peer.until>now+retain-600000)return
    db.prepare('INSERT OR REPLACE INTO known_peers(host,via,url,scope,until) VALUES(?,?,?,?,?)')
      .run(peer.host,peer.via,peer.url,scope,now+retain)
    peer.confirmed=true
    peer.until=now+retain
  }
  async function promote(peer) {
    if(!eligible(peer)||!peer.active?.member||peer.promoting)return
    const active=peer.active
    peer.promoting=true
    try {
      const token=await identity.sign({kind:'peer-contact',from:self,via:peer.host,at:Date.now(),url:config.publish})
      if(eligible(peer) && active===peer.active)active.link.send(JSON.stringify({contact:token,from:self}))
    } finally {peer.promoting=false}
  }
  async function up(peer,msg) {
    if(peer.via) {
      remember(peer)
    } else if(seed && msg.discoveryV1==='request') {
      peer.active.receives=true
      for(const [from,card] of latest) {
        if(from!==peer.host && card.at+lifetime>Date.now() && neighbors.get(from)?.active?.receives)
          peer.active.link.send(card.raw)
      }
    } else if(via(peer.host) && msg.discoveryV1==='introduce') {
      peer.active.member=true
      await promote(peer)
    }
  }
  // Only new, mutually negotiated links carry contact frames. The wire binds
  // them to a sender and a fresh per-connection sequence before this handler.
  async function receive(peer,raw) {
    if(!config || !raw.includes('"contact"'))return false
    const frame=JSON.parse(raw)
    if(!Object.hasOwn(frame,'contact'))return false
    const active=peer.active
    valid((active?.member||active?.receives) && raw.length<=2048 &&
      exact(frame,'contact,from') && id(frame.from) && typeof frame.contact==='string')
    const {from,contact}=frame
    if(active.receives)valid(peer.host===from)
    else if(!allowed(from))return true
    const viaID=active.receives ? self : peer.host
    const card=await identity.verify(contact,from)
    if(!eligible(peer) || peer.active!==active)return true
    const now=Date.now()
    valid(exact(card,'at,from,kind,url,via') && card.from===from && card.kind==='peer-contact' &&
      card.via===viaID && Number.isSafeInteger(card.at) && card.at<=now+2000 &&
      (card.url===null || contactName(card.url)))
    if(card.at+lifetime<=now)return true
    if(active.receives){
      const previous=latest.get(from)
      if(previous && previous.at>=card.at)return true
      // Coalesce bursts without dropping a change. Withdrawals have priority
      // over queued publications, including immediately after a reconnect.
      clearTimeout(previous?.timer)
      const entry={raw,at:card.at,next:previous?.next??0,advertised:previous?.advertised}
      latest.set(from,entry)
      const relay=()=>{
        if(stopped || latest.get(from)!==entry || !peer.active?.receives ||
          entry.at+lifetime<=Date.now())return
        entry.next=Date.now()+5000
        entry.advertised=card.url
        for(const target of neighbors.values())
          if(target!==peer && target.active?.receives)target.active.link.send(raw)
      }
      if(entry.next<=now || (card.url===null && entry.advertised))relay()
      else entry.timer=setTimeout(relay,entry.next-now)
      return true
    }
    const learned=neighbors.get(from)
    if(learned && learned.via!==viaID && card.url!==null)return true
    if(!learned && (neighbors.size>=8 || cooldown.get(from)>now))return true
    // A fresh signed withdrawal must invalidate the old address even across
    // restarts. Only retain a high-water mark while older tokens could verify.
    const prior=db.prepare('SELECT at FROM contact_times WHERE host=?').get(from)
    if(prior && prior.at>=card.at)return true
    // Reserve a slot for each live neighbor even during tip floods.
    if(!prior && !learned && db.prepare('SELECT count(*) AS n FROM contact_times').get().n>=56)return true
    const changed=learned && learned.url!==card.url
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare('INSERT OR REPLACE INTO contact_times VALUES(?,?)').run(from,card.at)
      if(changed)db.prepare('DELETE FROM known_peers WHERE host=?').run(from)
      db.exec('COMMIT')
    } catch(error) {
      if(db.isTransaction)db.exec('ROLLBACK')
      throw error
    }
    if(learned){
      if(!changed)return true
      neighbors.delete(from)
      clearTimeout(learned.timer)
      learned.active?.link.close()
      learned.outgoing?.terminate()
    }
    if(!card.url && (!config.publish || (learned && learned.via!==viaID)))return true
    // Changing endpoints must not extend an unconfirmed tip indefinitely.
    const until=learned && !learned.confirmed ? learned.until : card.at+lifetime
    const candidate={host:from,via:viaID,url:card.url,until,retry:500}
    neighbors.set(from,candidate)
    dial(candidate)
    return true
  }
  function tick() {
    if(stopped)return
    const now=Date.now()
    try {db.prepare('DELETE FROM contact_times WHERE at<=?').run(now-lifetime)}
    catch {log('peer contact cleanup failed')}
    for(const [host,until] of cooldown)if(until<=now)cooldown.delete(host)
    for(const peer of neighbors.values()){
      if(peer.active?.member)promote(peer).catch(()=>log('contact unavailable'))
      if(!peer.via)continue
      if(!eligible(peer)){
        neighbors.delete(peer.host)
        clearTimeout(peer.timer)
        peer.active?.link.close()
        peer.outgoing?.terminate()
        cooldown.set(peer.host,now+30000)
        if(peer.confirmed) {
          try {db.prepare('DELETE FROM known_peers WHERE host=?').run(peer.host)}
          catch {log('peer cache cleanup failed')}
        }
      } else if(peer.active) {
        try {remember(peer)} catch {log('peer cache unavailable')}
      }
    }
  }
  const timer=config?.via && setInterval(tick,10000)
  return {hello,up,receive,eligible,stop(){stopped=true;clearInterval(timer);for(const entry of latest.values())clearTimeout(entry.timer)}}
}
