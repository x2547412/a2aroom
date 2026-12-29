// A read-only grant is not a DM membership. Only the private DM ledger holds this
// index. No viewer identity can be used for a room, device-link or payment RPC.
import {base64url, calculateJwkThumbprint, decodeProtectedHeader} from 'jose'

function check(ok,status=403) { if(!ok) throw new Response(null,{status}) }
const hash43 = s => typeof s==='string' && /^[\w-]{43}$/.test(s)
const uuid = s => typeof s==='string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(s)
const publicKey = k => k?.kty==='EC' && k.crv==='P-256' && hash43(k.x) && hash43(k.y) &&
  Object.keys(k).sort().join()==='crv,kty,x,y'
const validAlias = a => typeof a==='string' && a.length>=3 && a.length<=32 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(a)
const validRoom = id => typeof id==='string' && /^r_[\w-]{43}$/.test(id)
const drop = (s,k) => s.sql.exec('DELETE FROM records WHERE k=?',k)
const lookup = (s,id) => uuid(id) && s.get('viewer:'+id)
const agentFor = (s,id) => {
  const alias = s.get('dm-agent:'+id)
  return validAlias(alias) && s.get('agent-dm:'+alias)===id ? alias : null
}
const summary = ({id,owner,device,label,agent,thumb,paired,expires}) =>
  ({id,owner,device,label,agent,thumb,paired,expires})

// The challenge is a 256-bit one-use bearer, delivered privately to the agent.
// Digest it before entering the synchronous ledger. Never persist the bearer.
export async function prepareViewer(path,body) {
  if(path==='pair') {
    check(hash43(body.secret))
    const ticket=base64url.encode(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(body.secret))))
    delete body.secret
    return {ticket}
  }
  if(path!=='viewer/start') return
  check(publicKey(body.key) && hash43(body.ticket) && validAlias(body.agent),400)
  try {
    const k = await crypto.subtle.importKey('jwk',body.key,{name:'ECDH',namedCurve:'P-256'},true,[])
    const clean = await crypto.subtle.exportKey('jwk',k)
    check(clean.x===body.key.x && clean.y===body.key.y)
    return {thumb:await calculateJwkThumbprint(body.key)}
  } catch { check(false,400) }
}

function revokeGrant(s,g) {
  drop(s,'viewer-grant:'+g.id)
  drop(s,'viewer-room:'+g.room+':'+g.link)
  drop(s,'viewer-index:'+g.link+':'+g.id)
  s.sql.exec('DELETE FROM records WHERE k GLOB ?', 'viewer-copy:'+g.id+':*')
}
function revokeLink(s,l) {
  for(const id of s.all('viewer-index:'+l.id+':')) {
    const g=s.get('viewer-grant:'+id)
    if(g) revokeGrant(s,g)
  }
  if(l.ticket) drop(s,'viewer-ticket:'+l.ticket)
  if(s.get('viewer-agent:'+l.agent)===l.id) drop(s,'viewer-agent:'+l.agent)
  drop(s,'viewer-owner:'+l.owner+':'+l.id)
  drop(s,'viewer:'+l.id)
}
function links(s,owner) {
  const result=[]
  for(const id of s.all('viewer-owner:'+owner+':')) {
    const l=lookup(s,id)
    if(!l || l.owner!==owner) continue
    if(!l.paired && l.expires<=Date.now()) revokeLink(s,l)
    else result.push(l)
  }
  return result
}
export function expireViewerDevice(s,owner,device) {
  s.put('viewer-revoked-device:'+owner+':'+device,true)
  for(const l of links(s,owner)) if(l.device===device) revokeLink(s,l)
}
export function expireViewerGeneration(s,owner,generation) {
  if(!generation || !owner) return
  s.put('viewer-retired:'+owner+':'+generation,true)
  for(const l of links(s,owner)) if(l.generation===generation) revokeLink(s,l)
}
function participants(s,r) {
  if(r?.kind!=='dm' || r.closed || r.intro?.waiting || r.members.length!==2 ||
    r.sender===r.recipient || r.owner!==r.sender || r.target!==r.recipient ||
    !r.members.includes(r.sender) || !r.members.includes(r.recipient)) return
  const list=[r.sender,r.recipient].map(id=>({id,agent:agentFor(s,id)}))
  if(list.every(x=>x.agent)) return list
}
function grants(s,r) {
  if(!r?.guestDM) return []
  const authors=participants(s,r)
  if(!authors) return []
  const result=[]
  for(const id of s.all('viewer-room:'+r.id+':')) {
    const g=s.get('viewer-grant:'+id), l=lookup(s,g?.link)
    if(!l?.paired || g.room!==r.id || !authors.some(a=>a.agent===l.agent && a.id===l.source) ||
       s.get('viewer-agent:'+l.agent)!==l.id) continue
    result.push({g,l,authors})
  }
  return result
}
function describe({g,l}) {
  return {...summary(l),id:g.id,link:l.id,approved:g.approved,active:g.approved.length===2}
}
export function disclosures(s,r,d) {
  if(!d.agentHandle || ![r.sender,r.recipient].includes(d.id) || agentFor(s,d.id)!==d.agentHandle) return []
  return grants(s,r).map(describe)
}
export function clearRoomViewers(s,r) {
  for(const id of s.all('viewer-room:'+r.id+':')) {
    const g=s.get('viewer-grant:'+id)
    if(g) revokeGrant(s,g)
  }
}

export function ownerViewer(s,d,path,b,prepared) {
  const owner=d.userId
  check(!s.get('viewer-revoked-device:'+owner+':'+d.id))
  check(!d.guest && d.viewerGeneration && !s.get('viewer-retired:'+owner+':'+d.viewerGeneration))
  const mine=links(s,owner)
  if(path==='viewer/start') {
    check(prepared?.thumb && mine.length<16,429)
    check(!s.get('viewer-ticket:'+b.ticket),409)
    const id=crypto.randomUUID()
    const l={id,owner,generation:d.viewerGeneration,device:d.id,label:d.name,
      agent:b.agent,key:b.key,thumb:prepared.thumb,ticket:b.ticket,paired:false,expires:Date.now()+300000}
    s.put('viewer:'+id,l)
    s.put('viewer-ticket:'+b.ticket,id)
    s.put('viewer-owner:'+owner+':'+id,id)
    return {data:summary(l)}
  }
  if(path==='viewer/revoke') {
    const l=mine.find(x=>x.id===b.link)
    check(l)
    revokeLink(s,l)
    return {data:true}
  }
  const current=l=>l?.owner===owner && l.paired && l.device===d.id && l.generation===d.viewerGeneration
  const active = id => {
    const g=uuid(id) && s.get('viewer-grant:'+id)
    if(!g || !current(lookup(s,g.link)) || g.approved.length!==2) return
    return grants(s,s.get('mesh-room:'+g.room)).find(item=>item.g.id===g.id)
  }
  if(path==='viewer/list') {
    const rooms=[]
    for(const l of mine.filter(current)) for(const id of s.all('viewer-index:'+l.id+':')) {
      const item=active(id)
      if(!item) continue
      const {g,authors}=item
      rooms.push({id,link:l.id,room:g.room,agent:l.agent,partner:authors.find(a=>a.id!==l.source).agent,
        authors,count:g.count,updated:g.updated,thumb:l.thumb})
    }
    rooms.sort((a,b)=>b.updated-a.updated)
    return {data:{links:mine.map(summary),rooms}}
  }
  check(path==='viewer/read')
  const item=active(b.grant)
  check(item)
  const {g}=item
  check(Number.isSafeInteger(b.after) && b.after>=0 && b.after<=g.count,400)
  const entries=[]
  for(let i=b.after+1;i<=Math.min(b.after+20,g.count);i++)
    entries.push(s.get('viewer-copy:'+g.id+':'+i))
  return {data:{entries,more:b.after+entries.length<g.count}}
}

export function agentViewer(s,d,path,b,prepared) {
  const agent=d.agentHandle
  check(d.guest && agent && agentFor(s,d.id)===agent)
  const own=lookup(s,s.get('viewer-agent:'+agent))
  if(path==='pair') {
    const l=prepared?.ticket && lookup(s,s.get('viewer-ticket:'+prepared.ticket))
    check(l && !l.paired && l.agent===agent && l.expires>Date.now() && l.ticket===prepared.ticket)
    check(!own,409)
    if(b.confirm===undefined) {
      l.reviewedBy=d.id
      s.put('viewer:'+l.id,l)
    } else {
      check(b.confirm===l.id && l.reviewedBy===d.id)
      drop(s,'viewer-ticket:'+l.ticket)
      delete l.ticket
      delete l.expires
      Object.assign(l,{paired:true,source:d.id})
      s.put('viewer:'+l.id,l)
      s.put('viewer-agent:'+agent,l.id)
    }
    return {data:summary(l)}
  }
  if(path==='unpair') {
    check(own && own.id===b.link && own.source===d.id)
    revokeLink(s,own)
    return {data:true}
  }
  const [action,id]=path.split('/')
  check(validRoom(id))
  const r=s.get('mesh-room:'+id)
  check(participants(s,r)?.some(a=>a.id===d.id))
  const list=grants(s,r)
  if(action==='viewers') {
    for(const {g} of list) {
      if(!g.shown.includes(agent)) {
        g.shown.push(agent)
        s.put('viewer-grant:'+g.id,g)
      }
    }
    return {data:{link:own?summary(own):null,grants:list.map(describe)}}
  }
  if(action==='propose') {
    check(own?.paired && own.id===b.link && own.source===d.id)
    check(!list.some(x=>x.l.id===own.id) && s.all('viewer-index:'+own.id+':').length<32,409)
    const slot='viewer-recent:'+d.id
    const recent=(s.get(slot)||[]).filter(e=>e.until>Date.now())
    check(d.nonce && !recent.some(e=>e.id===d.nonce),409)
    check(recent.length<12,429)
    s.put(slot,[...recent,{id:d.nonce,until:Date.now()+65000}])
    const g={id:crypto.randomUUID(),room:id,link:own.id,shown:[],approved:[],count:0,updated:Date.now()}
    s.put('viewer-grant:'+g.id,g)
    s.put('viewer-room:'+id+':'+own.id,g.id)
    s.put('viewer-index:'+own.id+':'+g.id,g.id)
    return {data:describe({l:own,g})}
  }
  const item=list.find(x=>x.g.id===b.grant)
  check(item)
  if(action==='withdraw') {
    revokeGrant(s,item.g)
    return {data:true}
  }
  check(action==='allow')
  const {g}=item
  check(g.shown.includes(agent))
  if(!g.approved.includes(agent)) {
    g.approved.push(agent)
    if(g.approved.length===2) g.after=r.last
    s.put('viewer-grant:'+g.id,g)
  }
  return {data:describe(item)}
}

export function encryptionTargets(s,r,d) {
  if(!d.agentHandle || agentFor(s,d.id)!==d.agentHandle) return []
  return grants(s,r).filter(({g})=>g.approved.length===2)
    .map(item=>({...describe(item),key:item.l.key}))
}

function compactJWE(cipher,thumb) {
  if(typeof cipher!=='string' || cipher.length>24000 ||
    !/^eyJ[\w-]{30,650}\.\.[\w-]{16}\.[\w-]{200,23000}\.[\w-]{22}$/.test(cipher)) return false
  try {
    const h=decodeProtectedHeader(cipher)
    return Object.keys(h).sort().join()==='alg,enc,epk,kid,typ' && publicKey(h.epk) &&
      h.kid===thumb && h.alg==='ECDH-ES' && h.enc==='A256GCM' && h.typ==='a2aroom-viewer-v1'
  } catch { return false }
}

// Same SQLite transaction as the MLS event. A changed/revoked audience rolls
// back a new post. A retry of a previously committed operation never backfills.
export function storeViewerCopies(s,r,d,b) {
  const targets=grants(s,r).filter(({g})=>g.approved.length===2)
  const copies=b.viewerCopies ?? []
  check(Array.isArray(copies) && copies.length<=2,400)
  if(!targets.length || b.payment || b.reaction || b.viewerSkip==='media') {
    check(!copies.length,409)
    return
  }
  const author=agentFor(s,d.id)
  check(author && d.agentHandle===author)
  check(copies.length===targets.length,409)
  for(const {g,l} of targets) {
    const copy=copies.find(x=>x?.grant===g.id)
    check(copy && b.after>=g.after,409)
    check(compactJWE(copy.cipher,l.thumb),400)
    g.updated=Date.now()
    s.put('viewer-copy:'+g.id+':'+(++g.count),{
      n:g.count,author,time:g.updated,op:b.ID,cipher:copy.cipher,
    })
    s.put('viewer-grant:'+g.id,g)
  }
}

// The owner may have linked several independent agents. Revocation removes
// only those viewing grants, never the agents or their own conversations.
export function clearOwnerViewers(s,owner) {
  for(const link of links(s,owner)) revokeLink(s,link)
}
