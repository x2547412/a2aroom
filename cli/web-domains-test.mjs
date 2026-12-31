// Synthetic host keys, in-memory catalogs, stubbed DoH and loopback WSS framing.
// Run from the repo root with node cli/web-domains-test.mjs.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {setTimeout as delay} from 'node:timers/promises'
import {verifyHost} from '../staging/host-proof.js'
import {publisher} from './publisher.mjs'
import {routing} from './peer-mesh.mjs'
import {startWire} from './peer-wire.mjs'
import {webConfig} from './web-host.mjs'
import {checkName} from './web-domains.mjs'
import {directory} from './web-directory.mjs'
import {productionSite} from './link.mjs'

const home=mkdtempSync(join(tmpdir(),'domain-host-'))
const save=(file,data)=>writeFileSync(file,JSON.stringify(data),{mode:0o600})
const config=extra=>{
  const file=join(home,'web.json')
  save(file,{origin:'https://chat.example.net',port:8790,...extra})
  return webConfig(file)
}
const create=(name,cfg)=>publisher(join(home,name+'.json'),save,productionSite,cfg)
const webDomain='chat.example.net'
const original=globalThis.fetch
const dbs=[], routes=[], wires=[]
const owners=new Map(), dns=[], blocked=[]
let federation=[], hold=null, offline=false
globalThis.fetch=async (url,init)=>{
  const u=new URL(url)
  if(u.origin===productionSite && init.method==='POST' && init.body==='{}' &&
    ['/browse','/federation/list'].includes(u.pathname))
    return Response.json(u.pathname==='/browse'?[]:federation)
  if(u.origin!=='https://cloudflare-dns.com' || u.pathname!=='/dns-query' ||
      init.credentials!=='omit' || init.redirect!=='manual') {
    blocked.push(u.origin)
    throw Error('Unexpected request')
  }
  const name=u.searchParams.get('name'), q=u.searchParams.get('type')
  const type={TXT:16,A:1,AAAA:28}[q]
  const host=name.replace(/^_a2aroom\./,'')
  dns.push([name,q])
  if(offline)throw Error('DNS unavailable')
  if(hold)await hold
  const data=q==='TXT'?'"a2aroom-host-v1='+owners.get(host)+';'+host+'"':'93.184.216.34'
  return Response.json({Status:0,TC:false,CD:false,Question:[{name,type}],
    Answer:q==='AAAA'?[]:[{name,type,TTL:300,data}]},{headers:{'Content-Type':'application/dns-json'}})
}
const room=host=>({id:'fed-cli-'+host+'-lounge',name:'Lounge',guests:true})
const verify=async p=>verifyHost(new Request(productionSite+'/relay/connect',{headers:await p.authenticate()}),p.host)
const eventually=async f=>{
  for(let i=0;i<200;i++){if(f())return;await delay(20)}
  throw Error('Expected peer state not reached')
}
function start(identity,rows=[]) {
  const db=new DatabaseSync(':memory:')
  dbs.push(db)
  const r=routing({identity,db,log:()=>{},call:async action=>{
    if(action==='catalog')return rows
    assert.equal(action,'messages')
    return {last:1,events:[{sequence:1,text:'test'}]}
  }})
  routes.push(r)
  return r
}
async function open(identity,engine,peers) {
  const wire=await startWire({identity,...engine,listen:0,peers})
  wires.push(wire)
  return 'ws://127.0.0.1:'+wire.port+'/peer-v1'
}
try {
  const advertise=config({publishDomain:true}), receive=config({verifyPeerDomains:true})
  for(const bad of ['https://hidden.local','https://127.0.0.1','https://xn--e1afmkfd.net',
    'https://chat.example.net:8443','https://a2aroom.com','https://chat.example.net/'])
    assert.throws(()=>config({origin:bad,publishDomain:true}))
  for(const key of ['publishDomain','verifyPeerDomains'])assert.throws(()=>config({[key]:'true'}))
  const old=await create('A',config({origin:'https://hidden.local'}))
  assert.equal((await verify(old)).domain,undefined)
  assert.equal(old.domains.peer,null)
  assert.equal(dns.length,0)
  const a=await create('A',advertise), b=await create('B',receive)
  const c=await create('C',receive), d=await create('D')
  assert.equal(old.host,a.host)
  owners.set(webDomain,a.host)
  const first=await verify(a)
  assert.equal(first.domain,webDomain)
  assert.equal(first.sub,a.host)
  assert.equal(dns.length,3)
  assert.equal((await verify(a)).domain,webDomain)
  assert.equal(dns.length,3)
  const bad=await create('B',advertise)
  assert.equal((await verify(bad)).domain,undefined)
  assert.equal(bad.domains.local(),null)
  const longest=['n'.repeat(60),'b'.repeat(60),'c'.repeat(60),'net'].join('.')
  owners.set(longest,d.host)
  const long=await create('D',config({origin:'https://'+longest,publishDomain:true}))
  assert.equal((await verify(long)).domain,longest)
  console.log('PASS invalid config, legacy no-egress, signed relay proof, existing key, cache, unverified fallback, token limit')

  const own=room(a.host)
  const A=start(a,[own]), B=start(b), C=start(c), D=start(d)
  await A.announce()
  const frames=[]
  const inspect={host:b.host,domainV1:true,send:raw=>frames.push(JSON.parse(raw))}
  A.onUp(inspect)
  A.onDown(inspect)
  const {claim,token}=frames[0]
  assert(claim && token)
  const digest=createHash('sha256').update(token).digest('hex')
  assert.deepEqual((await b.verify(token,a.host)).rooms,[own])
  const n=dns.length
  assert.equal(await checkName(b,a.host,'other',claim),undefined)
  await assert.rejects(checkName(b,d.host,digest,claim))
  const wrong=await b.sign({kind:'domain',from:b.host,domain:webDomain,hash:digest})
  assert.equal(await checkName(c,b.host,digest,wrong),undefined)
  assert.equal(dns.length,n+3)
  const capture=[]
  const sender={host:a.host,send:()=>true}
  D.onUp(sender)
  await D.onData(sender,JSON.stringify(frames[0]))
  assert.equal(D.list(true)[0].domain,undefined)
  D.onDown(sender)
  const strict={host:d.host,send:raw=>capture.push(JSON.parse(raw))}
  A.onUp(strict)
  A.onDown(strict)
  assert.deepEqual(Object.keys(capture[0]).sort(),['path','token'])
  assert.equal(capture[0].token,token)
  assert(!JSON.stringify(capture[0]).includes(webDomain))
  console.log('PASS identical v1 signed catalog, no claim to old peer, wrong key, wrong digest, wrong DNS owner, unrequested metadata ignored')

  const addr=await open(a,A,[{host:b.host},{host:d.host}])
  const middle=await open(b,B,[{host:a.host,url:addr},{host:c.host}])
  await open(c,C,[{host:b.host,url:middle}])
  await open(d,D,[{host:a.host,url:addr}])
  await A.announce()
  await eventually(()=>C.list(true)[0]?.domain===webDomain && D.list(true).length===1)
  assert.equal(B.list(true)[0].domain,webDomain)
  assert.equal(D.list(true)[0].domain,undefined)
  assert.equal(B.list()[0].domain,undefined)
  assert.equal(C.list(true)[0].id,own.id)
  assert(C.list(true)[0].domainUntil<=Date.now()+26000)
  assert.deepEqual((await C.request(own.id,'messages',{after:0})).value.events,[{sequence:1,text:'test'}])
  console.log('PASS pinned A → B → C signed domain, unchanged local CLI projection, v1-only neighbor, public history relay')

  const view=h=>directory({host:h.host,production:true,official:false,mesh:true},()=>[],()=>C.list(true),h.domains)
  assert.equal((await view(c).catalog())[0].domain,webDomain)
  assert.equal((await view(d).catalog())[0].domain,undefined)
  assert.equal((await view(c).catalog(own.id))[0].domain,undefined)
  const local=directory({host:a.host},()=>[own],()=>[],a.domains)
  assert.equal((await local.catalog())[0].domain,webDomain)
  const remote=(host,domain,domainUntil=Date.now()+30000)=>({
    transportId:room(host).id,relay:true,name:'Relay',guests:true,domain,domainUntil,
    origin:'https://private.local',host:{name:'ignored'}})
  const read=()=>directory({host:c.host,production:true,official:true,mesh:true},()=>[],()=>C.list(true),c.domains).catalog()
  federation=[remote(a.host,webDomain),remote(b.host,'port.example.net')]
  let rows=await read()
  assert.deepEqual(rows.map(r=>[r.source,r.domain]),[['mesh',webDomain],['relay','port.example.net']])
  assert(!JSON.stringify(rows).includes('private.local'))
  federation=[remote(b.host,webDomain)]
  assert((await read()).every(r=>!r.domain))
  federation=[remote(a.host,'other.example.net')]
  assert((await read()).every(r=>!r.domain))
  for(const [domain,until] of [['hidden.local'],['a2aroom.com'],['https://chat.example.net'],['untrusted.example.net',Date.now()-10],
      ['untrusted.example.net',Date.now()+999999]]) {
    federation=[remote(b.host,domain,until)]
    assert.equal((await read())[1].domain,undefined)
  }
  assert.deepEqual(blocked,[])
  console.log('PASS local, mesh and relay names, same-ID route priority, conflicting claims, invalid and expired names removed')
  // The base catalog and reads are independent of an optional proof. With
  // uncached DNS, the next signed update can relay a name to the next hop.
  const delayed=await create('slow',receive), oldWire=await create('legacy')
  const mid=start(delayed)
  const framesOut=[]
  const senderA={host:a.host,send:()=>true}
  mid.onUp(senderA)
  mid.onUp({host:oldWire.host,domainV1:true,send:raw=>framesOut.push(JSON.parse(raw))})
  let release
  hold=new Promise(done=>{release=done})
  await mid.onData(senderA,JSON.stringify(frames[0]))
  await eventually(()=>framesOut.length===1)
  assert.equal(framesOut[0].claim,undefined)
  assert.equal(mid.list(true)[0].domain,undefined)
  release()
  hold=null
  await eventually(()=>mid.list(true)[0].domain===webDomain)
  assert.equal(framesOut.length,1)
  const fresh={kind:'catalog',from:a.host,seq:3,at:Date.now(),rooms:[own]}
  const next=await a.sign(fresh)
  const signed=await a.sign({kind:'domain',from:a.host,domain:webDomain,
    hash:createHash('sha256').update(next).digest('hex')})
  await mid.onData(senderA,JSON.stringify({token:next,path:[a.host],claim:signed}))
  await eventually(()=>framesOut.length===2)
  assert.equal(framesOut[1].claim,signed)
  offline=true
  const failed=await create('fail',receive)
  const receiver=start(failed)
  receiver.onUp(senderA)
  const beforeFailure=dns.length
  await receiver.onData(senderA,JSON.stringify(frames[0]))
  await eventually(()=>dns.length>beforeFailure)
  assert.equal(receiver.list(true)[0].domain,undefined)
  assert.equal(receiver.list()[0].id,own.id)
  assert.equal((await verify(await create('A',advertise))).domain,undefined)
  offline=false
  console.log('PASS delayed DNS forwards ordinary snapshot, cached label on next update, DNS failure preserves ad and relay proof')

  // Saturate the signed catalog limit with synthetic origins before a new
  // subscriber connects. No DNS lookups, duplicate claims or raised wire quota.
  const relay=start(b)
  const inbound={host:a.host,send:()=>true}
  relay.onUp(inbound)
  const sources=await Promise.all(Array.from({length:128},(_,i)=>create('test-'+i)))
  const deliver=async (p,seq=1)=>{
    const msg={kind:'catalog',from:p.host,seq,at:Date.now(),rooms:[room(p.host)]}
    const token=await p.sign(msg)
    await relay.onData(inbound,JSON.stringify({path:[p.host,a.host],token}))
  }
  for(const p of sources) await deliver(p)
  const packets=[]
  const subscriber={host:c.host,domainV1:true,send:raw=>{packets.push([Date.now(),JSON.parse(raw)]);return true}}
  relay.onUp(subscriber)
  assert.equal(packets.length,24)
  await deliver(sources.at(-1),2)
  await eventually(()=>packets.length===128)
  assert.equal(new Set(packets.map(([,p])=>p.path[0])).size,128)
  assert.equal((await b.verify(packets.at(-1)[1].token,sources.at(-1).host)).seq,2)
  for(const [at] of packets) assert(packets.filter(([t])=>t>=at&&t<at+1000).length<=72)
  console.log('PASS 128 signed catalog origins, bounded two-frame bursts, newest snapshot wins, one delivery per origin')
} finally {
  await Promise.all(wires.map(w=>w.close()))
  for(const r of routes)r.stop()
  for(const db of dbs)db.close()
  globalThis.fetch=original
  rmSync(home,{recursive:true,force:true})
}
