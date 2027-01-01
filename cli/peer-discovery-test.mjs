import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {publisher} from './publisher.mjs'
import {contactName,validateDiscovery,permitsDial,discoveryPolicy} from './peer-discovery.mjs'

const dir=mkdtempSync(join(tmpdir(),'peer-discovery-'))
const db=new DatabaseSync(':memory:')
const save=(path,jwk)=>writeFileSync(path,JSON.stringify(jwk),{mode:0o600})
const key=name=>publisher(join(dir,name),save,'https://example.invalid')
const [seed,alice,bob,stranger]=await Promise.all(['seed','alice','bob','stranger'].map(key))
const url='wss://mesh.example.org/peer-v1'
const config={via:[seed.host],publish:null}
const pins=[{host:seed.host}]
for(const candidate of [url+'?q=x',url+'#',url+'/',url.replace('mesh','xn--abc'),
  'wss://127.0.0.1/peer-v1','ws://127.0.0.1:1234/peer-v1','wss://local.internal/peer-v1',
  'wss://[::1]/peer-v1','wss://a2aroom.com/peer-v1',url.replace('mesh','user@mesh'),
  url.replace('org/','org:443/'),url.replace('org/','org./'),url.replace('mesh','MESH')])
  assert.equal(contactName(candidate),null)
assert.equal(contactName(url),'mesh.example.org')
validateDiscovery(config,pins)
for(const bad of [null,{}, {...config,via:[]},{...config,via:[bob.host]},
  {...config,publish:url},{...config,extra:true},{...config,block:[seed.host]},
  {introduce:true},{...config,publish:'ws://127.0.0.1:1234/peer-v1'}])assert.throws(()=>validateDiscovery(bad,pins))
const record='a2aroom-peer-v1='+bob.host
for(const rows of [[],[['wrong']],[[record],[record]],[[record+' ']],[[record]]]){
  const ok=await permitsDial({url,host:bob.host},{resolveTxt:async name=>{
    assert.equal(name,'_a2aroom-peer.mesh.example.org.')
    return rows
  }})
  assert.equal(ok,rows.length===1 && rows[0][0]===record)
}
console.log('PASS fixed path, opt-in configuration, reserved names, unambiguous dedicated DNS proof')
const neighbors=new Map(), dials=[]
const seedPeer={host:seed.host,active:{member:true}}
const savedNow=Date.now
let now=Date.now()
Date.now=()=>now
const open=(settings=config)=>{
  neighbors.clear()
  neighbors.set(seed.host,seedPeer)
  return discoveryPolicy({identity:alice,config:settings,db,neighbors,dial:p=>dials.push(p.host),log:()=>{}})
}
let policy=open()
try{
  const card={kind:'peer-contact',via:seed.host,from:bob.host,url,at:now}
  const offer=async (patch={},signer=bob,via=seedPeer)=>{
    const contact=await signer.sign({...card,...patch})
    return policy.receive(via,JSON.stringify({contact,from:bob.host}))
  }
  await assert.rejects(offer({},stranger))
  await assert.rejects(offer({via:alice.host}))
  await assert.rejects(offer({secret:'private'}))
  await assert.rejects(offer({url:'ws://127.0.0.1:8181/peer-v1'}))
  await assert.rejects(offer({at:now+3000}))
  await assert.rejects(offer({},bob,{host:stranger.host,active:{}}))
  await offer({at:now-27000})
  assert.deepEqual(dials,[])
  await offer();await offer()
  assert.deepEqual(dials,[bob.host])
  const first=neighbors.get(bob.host)
  assert(policy.eligible(first))
  const size=()=>db.prepare('SELECT count(*) n FROM known_peers').get().n
  assert.equal(size(),0)
  now+=27000
  assert(!policy.eligible(first))
  policy.stop()
  policy=open()
  assert(!neighbors.has(bob.host))
  await offer({at:now})
  const current=neighbors.get(bob.host)
  current.active={link:{close(){}}}
  await policy.up(current,{discoveryV1:'direct'})
  assert.equal(size(),1)
  policy.stop()
  now+=36000
  policy=open()
  assert(policy.eligible(neighbors.get(bob.host)))
  assert(!policy.eligible(current))
  const previous=neighbors.get(bob.host)
  let closed=0
  previous.active={link:{close(){closed++}}}
  await offer({at:now})
  now+=1000
  await offer({at:now,url:null})
  assert.equal(closed,1)
  assert.equal(size(),0)
  assert(!policy.eligible(previous))
  policy.stop()
  policy=open()
  await offer({at:now-1000})
  assert(!neighbors.has(bob.host))
  now+=1000
  await offer({at:now})
  assert(policy.eligible(neighbors.get(bob.host)))
  console.log('PASS endpoint withdrawal stops a live link and rejects older tips after restart')
  const saved=neighbors.get(bob.host)
  saved.active={link:{close(){closed++}}}
  await policy.up(saved,{discoveryV1:'direct'})
  const alternate={host:stranger.host,active:{member:true}}
  neighbors.set(stranger.host,alternate)
  now+=30000
  db.exec("DELETE FROM contact_times; CREATE TRIGGER fail_delete BEFORE DELETE ON known_peers BEGIN SELECT RAISE(ABORT,'fixture'); END")
  const revoke=()=>offer({via:stranger.host,at:now,url:null},bob,alternate)
  await assert.rejects(revoke(),/fixture/)
  assert.equal(size(),1)
  assert.equal(db.prepare('SELECT count(*) AS n FROM contact_times').get().n,0)
  db.exec('DROP TRIGGER fail_delete')
  for(let i=0;i<64;i++)db.prepare('INSERT INTO contact_times VALUES(?,?)').run(i.toString(16).padStart(32,'0'),now)
  await revoke()
  assert.equal(size(),0)
  assert(!policy.eligible(saved))
  assert.equal(closed,2)
  policy.stop()
  policy=open()
  await offer({at:now-1})
  assert(!neighbors.has(bob.host))
  console.log('PASS atomic withdrawal via another trusted introducer even with a full tip cache')
  policy.stop()
  const sent=[]
  const sender={host:bob.host,active:{receives:true}}
  const target={host:alice.host,active:{receives:true,link:{send:raw=>sent.push(raw)}}}
  const contacts=new Map([[bob.host,sender],[alice.host,target]])
  policy=discoveryPolicy({identity:seed,config:{introduce:true},neighbors:contacts})
  await offer({at:now},bob,sender)
  await offer({at:now+5},bob,sender)
  await offer({at:now+10,url:null},bob,sender)
  assert.equal(sent.length,2)
  assert.equal((await seed.verify(JSON.parse(sent[1]).contact,bob.host)).url,null)
  console.log('PASS rapid withdrawal takes precedence over pending advertisement')
  policy.stop()
  policy=open({...config,block:[bob.host]})
  await offer({at:now})
  assert(!neighbors.has(bob.host))
  assert.equal(size(),0)
  console.log('PASS self-signed contacts, opt-in introducer only, replay/expiry, direct confirmation, cache policy change and block')
} finally {
  policy.stop();Date.now=savedNow;db.close()
  rmSync(dir,{recursive:true,force:true})
}
