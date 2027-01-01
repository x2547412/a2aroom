// Synthetic accounts on two independent origins. Existing OpenMLS WASM and
// encrypted IndexedDB storage. Device confirmations are simulated explicitly.
import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {openWebAuth} from './web-auth.mjs'
import {publisher} from './publisher.mjs'
import {startWire} from './peer-wire.mjs'
import {privateLane} from './dm-lane.mjs'
import {approvePair,verifyPair,verifyPairRoster,packageHash,fingerprint} from './dm-pair.mjs'
import {privateRoom} from '../ui/private.js'
import init from '../ui/mls/room_mls.js'

process.umask(0o077)
globalThis.fetch=async()=>{throw Error('Unexpected network')}
await init({module_or_path:readFileSync(new URL('../ui/official/mls.wasm',import.meta.url))})
const root=mkdtempSync(join(tmpdir(),'direct-test-'))
const group=randomUUID(), marker='synthetic-'+randomUUID()
const hash=s=>createHash('sha256').update(s).digest('base64url')
const nonce=()=>randomBytes(32).toString('base64url')
const devices=[],traffic=[]
async function make(name,role) {
  const path=join(root,name), origin='https://'+name+'.example.test'
  mkdirSync(path)
  const signer=await publisher(join(path,'key'),(file,key)=>writeFileSync(file,JSON.stringify(key)),origin)
  const auth=openWebAuth({root:path,origin})
  const db=new DatabaseSync(join(path,'web-auth.sqlite'))
  const key=await crypto.subtle.generateKey('Ed25519',false,['sign','verify'])
  const device=Buffer.from(await crypto.subtle.exportKey('raw',key.publicKey)).toString('base64url')
  const credentials={email:'same@example.test',device:hash(device),ip:'127.0.0.1'}
  const {token,user}=auth.verify({...credentials,code:auth.issue(credentials).code})
  const leaf='w_'+nonce(),storage={dbName:'test-mls-'+name}
  const subject=hash(JSON.stringify([origin,user.id,group]))
  const one={role,signer,auth,db,path,leaf,storage,enabled:true,unlocked:true,blocked:false,
    host:signer.host,origin,privateKey:key.privateKey,
    endpoint:{host:signer.host,origin,subject,device,leaf},credentials,token}
  devices.push(one)
  return one
}
const bare=(d)=>({id:group,owner:!d.role,members:[d.leaf],last:0})
async function prepare(d) {
  const {kp,signer}=await privateRoom(()=>assert.fail(),d.leaf,{...bare(d),kind:'dm'},'direct-setup',{},
    {...d.storage,directPreview:true})
  assert.deepEqual(Object.keys(signer).sort(),['algorithm','public'])
  assert.equal(signer.algorithm,0x807)
  d.endpoint.signer=Buffer.from(signer.public,'base64').toString('base64url')
  return kp
}
function lane(d) {
  const other=devices[1-d.role]
  return privateLane({db:d.db,host:d.host,origin:d.origin,role:d.role,
    partner:{host:other.host,origin:other.origin},link:d.link,
    allowed:(id,origin,link)=>d.enabled && link===d.link && id===other.host && origin===other.origin,
    authorize:(local,remote)=>{
      const {id}=d.auth.session({token:d.token,device:d.credentials.device})
      return d.unlocked && !d.blocked && remote.subject===other.endpoint.subject &&
        local.subject===hash(JSON.stringify([d.origin,id,group])) &&
        local.device===d.endpoint.device && local.leaf===d.leaf && local.signer===d.endpoint.signer
    },
  })
}
async function connect(d,port) {
  const peer=devices[1-d.role].host
  const handshake=Promise.withResolvers()
  d.ready=handshake.promise
  d.wire=await startWire({identity:d.signer,listen:port?undefined:0,
    peers:[{host:peer,...(port && {url:'ws://127.0.0.1:'+port+'/peer-v1'})}],
    onUp:link=>{d.link=link;handshake.resolve()},
    onDown:()=>{d.lane?.end();d.link=null},
    onData(link,raw){
      traffic.push(raw)
      const [op,data]=JSON.parse(raw)
      if(op==='ack')return d.wait?.resolve(data)
      if(op==='deny')return d.wait?.reject(Error('403'))
      assert.equal(op,'direct')
      try {
        const receipt=d.lane.receive(link,data)
        d.last=data
        link.send(JSON.stringify(['ack',receipt]))
      }catch{link.send(JSON.stringify(['deny',null]))}
    },
  })
  d.send=async(link,frame)=>{
    assert(!d.wait)
    const wait=d.wait=Promise.withResolvers()
    const timer=setTimeout(()=>wait.reject(Error('No reply')),3000)
    try {
      assert(link.send(JSON.stringify(['direct',frame])))
      return await wait.promise
    } finally {clearTimeout(timer);d.wait=null}
  }
}

try {
  const a=await make('east',0), b=await make('west',1)
  await prepare(a)
  const kp=await prepare(b)
  await connect(a)
  await connect(b,a.wire.port)
  await Promise.all([a.ready,b.ready])
  const started=Date.now()
  const pair={group,nonce:nonce(),started,expires:started+120000,keyPackage:await packageHash(kp),
    endpoints:devices.map(d=>d.endpoint)}
  const code=await fingerprint(pair)
  const confirm=(p,d,value=code)=>approvePair(p,d.role,d.privateKey,value)
  await assert.rejects(confirm(pair,b,'unconfirmed'),/403/)
  const signatures=[await confirm(pair,a),await confirm(pair,b)]
  const wrong=structuredClone(pair)
  wrong.endpoints[0].origin='https://different.example.test'
  await assert.rejects(verifyPair(wrong,0,signatures[0]),/403/)
  await assert.rejects(verifyPair(pair,1,signatures[0]),/403/)
  await assert.rejects(verifyPair({...pair,expires:started-1},0,signatures[0]),/403/)
  await assert.rejects(verifyPair({...pair,started:started-60000,expires:started-1},0,signatures[0]),/403/)
  await assert.rejects(verifyPair({...pair,keyPackage:nonce()},0,signatures[0]),/403/)
  for(const d of devices)d.lane=lane(d)
  const differentDevice=structuredClone(pair)
  differentDevice.endpoints[1].device=nonce()
  await assert.rejects(verifyPair(differentDevice,0,signatures[0]),/403/)
  await assert.rejects(a.lane.activate(pair,[signatures[0],signatures[0]]),/403/)
  await assert.rejects(a.lane.activate(pair,signatures.slice(0,1)),/403/)
  b.enabled=false
  await assert.rejects(b.lane.activate(pair,signatures),/403/)
  b.enabled=true;b.unlocked=false
  await assert.rejects(b.lane.activate(pair,signatures),/403/)
  b.unlocked=true
  assert.throws(()=>b.lane.read(0),/403/)
  assert.equal(traffic.length,0)
  for(const d of devices){
    await d.lane.activate(pair,signatures)
    await assert.rejects(lane(d).activate(pair,signatures),/403/)
    d.storage.verifyDMGroup=(_,status)=>verifyPairRoster(pair,status)
    d.storage.verifyInbound=(_,event)=>assert(event.action==='post' && event.author===devices[1-d.role].leaf)
  }
  // Each identifier remains independently non-reusable. Both devices
  // sign fresh, otherwise valid transcripts differing in the other IDs.
  for(const retained of ['nonce','group','keyPackage']){
    const fresh={...pair,nonce:nonce(),group:randomUUID(),keyPackage:nonce(),[retained]:pair[retained]}
    const exact=await fingerprint(fresh)
    const proofs=await Promise.all(devices.map(d=>confirm(fresh,d,exact)))
    for(const d of devices){
      await assert.rejects(lane(d).activate(fresh,proofs),/403/)
      assert.equal(d.db.prepare('SELECT count(*) n FROM direct_used').get().n,1)
    }
  }
  console.log('PASS nonce, group and package remain individually spent under fresh signatures')
  console.log('PASS pinned direct hosts, both fingerprint approvals, wrong origin/device/package, replay and locked session')
  const room=d=>({id:group,kind:'dm',intro:{id:group,waiting:false},target:b.leaf,owner:!d.role,
    self:d.leaf,members:[a.leaf,b.leaf],last:0})
  const endpoint=d=>async(path,body)=>{
    const [action,id]=path.split('/')
    assert.equal(id,group)
    if(action==='read')return d.lane.read(body.after)
    if(action==='package'){
      assert.equal(await packageHash(kp),pair.keyPackage)
      return kp
    }
    if(action==='approve')return d.lane.deliver('welcome',body.ID,body.welcome,d.send)
    assert.equal(action,'post')
    return d.lane.deliver('cipher',body.ID,body.cipher,d.send)
  }
  const run=(d,action,args,storage=d.storage)=>privateRoom(endpoint(d),d.leaf,room(d),action,args,storage)
  const invite={device:b.leaf,automatic:true}
  const replaced=structuredClone(pair)
  replaced.endpoints[1].signer=nonce()
  await assert.rejects(run(a,'approve',invite,{...a.storage,verifyDMGroup:(_,roster)=>verifyPairRoster(replaced,roster)}),/403/)
  assert.equal(traffic.length,0)
  await run(a,'approve',invite)
  const swapped=structuredClone(pair)
  swapped.endpoints[0].signer=nonce()
  await assert.rejects(run(b,'sync',{},{...b.storage,verifyDMGroup:(_,roster)=>verifyPairRoster(swapped,roster)}),/403/)
  await run(b,'sync')
  assert.throws(()=>b.lane.receive(b.link,b.last),/403/)
  assert.throws(()=>b.lane.receive({...b.link},b.last),/403/)
  const post=(d,Text)=>run(d,'post',{ID:randomUUID(),Text})
  await post(a,marker)
  assert.equal((await run(b,'sync')).at(-1).text,marker)
  await post(b,'reply-'+marker)
  assert.equal((await run(a,'sync')).at(-1).text,'reply-'+marker)
  assert.equal(traffic.length,6)
  assert(traffic.every(raw=>![marker,'@example.test',a.token,b.token,'snapshot'].some(s=>raw.includes(s))))
  for(const d of devices){
    const rows=d.db.prepare('SELECT * FROM direct_cipher').all()
    assert.equal(rows.length,3)
    assert(!JSON.stringify(rows).includes(marker))
  }
  console.log('PASS real OpenMLS Welcome and bidirectional encryption, replaced MLS keys, wrong link and replay rejected')
  if(process.argv.includes('--revoke'))b.auth.revoke({email:b.credentials.email})
  else b.blocked=true
  await assert.rejects(post(a,'blocked-'+marker),/403/)
  assert.throws(()=>b.lane.read(0),/403/)
  b.blocked=false
  assert.throws(()=>b.lane.read(0),/403/)
  assert.equal(b.db.prepare('SELECT count(*) AS n FROM direct_cipher').get().n,3)
  console.log('PASS remote '+(process.argv.includes('--revoke')?'account revocation':'block')+
    ' ends lane, no resumed send, only ciphertext on direct path and in stores')
} finally {
  for(const d of devices)await d.wire?.close()
  for(const d of devices){d.db.close();d.auth.close()}
  rmSync(root,{recursive:true,force:true})
}
