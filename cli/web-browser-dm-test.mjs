// Synthetic clients on two isolated HTTPS origins. All conversation crypto is
// handled by the real OpenMLS client, and the passkey exists only in Chrome's
// virtual authenticator. The public browser/peer fixture forbids external TCP.
import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import {createHash,generateKeyPairSync,randomUUID,sign} from 'node:crypto'
import {readFileSync,writeFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {build} from 'esbuild'
import init from '../ui/mls/room_mls.js'
import {beginDM,privateRoom,replenishDM} from '../ui/private.js'
import {sharedFixture} from './web-shared-fixture.mjs'
import {webConfig} from './web-host.mjs'

await init({module_or_path:readFileSync(new URL('../ui/official/mls.wasm',import.meta.url))})
const f=await sharedFixture(),{A,B}=f.hosts
const file=A.root+'/web-auth.sqlite'
const sameStatus=(res,expected,operation)=>{
  assert.equal(res.status,expected,operation+' returned '+res.status+' (expected '+expected+')')
  return res.data
}
const denied=(promise,status)=>assert.rejects(promise,e=>e.status===status)
const config=browserGuestDM=>writeFileSync(A.webFile,JSON.stringify({origin:A.origin,port:A.port,
  passkeySignup:true,browserGuestDM}),{mode:0o600})
function client(){
  const {privateKey,publicKey}=generateKeyPairSync('ed25519')
  const key=publicKey.export({format:'jwk'}).x
  function packet(op,body,session='',origin=A.origin){
    const content=JSON.stringify({url:origin+'/api/'+op,id:randomUUID(),at:Date.now(),body,session})
    return {key,content,signature:sign(null,Buffer.from(content),privateKey).toString('base64url')}
  }
  const request=(op,body,session='',cookie='',save)=>f.inspect('A','/api/'+op,packet(op,body,session),
    cookie?{cookie}:{},save)
  const status=async(action='status')=>sameStatus(await request('browser-dm',{action}),200,action).id
  const storage={dbName:'guest-test-'+randomUUID()}
  const x={packet,request,status,storage}
  x.api=async(path,body={})=>{
    const {status,data}=x.cookie?await request('dm',{path,body},x.session,x.cookie)
      :await request('browser-dm',{path,body},x.id)
    if(status!==200)throw Object.assign(Error(String(status)),{status})
    return data
  }
  x.home=()=>x.api('home')
  x.policy=enabled=>x.api('guest-dm-policy',{enabled})
  x.access=async(body,expected=200)=>sameStatus(await request('access',body,'','',cookies=>{
    const entry=cookies.find(c=>c.startsWith('__Host-a2a-web='))
    if(entry){
      x.cookie=entry.split(';')[0]
      x.session=createHash('sha256').update(x.cookie.split('=')[1]).digest('base64url')
    }
  }),expected,body.action)
  x.vault=async(body,expected=200)=>sameStatus(await request('vault',body,x.session,x.cookie),expected,body.action)
  return x
}
async function enable(x){
  x.id=await x.status('enable')
  assert(x.id && x.id===await x.status() && x.id===await x.status('enable'))
  const home=await x.home()
  assert.equal(home.guestDMs,false)
  x.me=home.me
  x.handle=home.dmHandle
  x.address=home.address
  assert.match(x.address,/^@user-[a-f0-9]{16}@/)
  assert.equal(x.address.split('@')[2],new URL(A.origin).host)
  await replenishDM(x.api,x.me,home,x.storage)
  assert.equal((await x.home()).enabled,true)
  return x
}
const row=async(x,id)=>(await x.home()).rows.find(r=>r.id===id)
const preview=async(x,id)=>privateRoom(x.api,x.me,await row(x,id),'preview',{},x.storage)
const post=async(x,id,Text)=>privateRoom(x.api,x.me,await row(x,id),'post',{ID:randomUUID(),Text},x.storage)
const begin=(x,y)=>beginDM(x.api,x.me,{kind:'dm',partner:y.address},x.storage)
const read=async(x,id)=>x.api('read/'+id,{after:0})

async function virtualPasskey(){
  const p=await f.page('A',390,'ja','light')
  const session=await p.context().newCDPSession(p)
  await session.send('WebAuthn.enable')
  await session.send('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',transport:'internal',
    hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true}})
  const credential=options=>p.evaluate(async opts=>{
    const bytes=v=>Uint8Array.from(atob(v.replace(/-/g,'+').replace(/_/g,'/')),x=>x.charCodeAt(0))
    const challenge=bytes(opts.challenge),rpId=location.hostname
    const r=opts.mode==='register'?await navigator.credentials.create({publicKey:{
      challenge,timeout:15000,rp:{id:rpId,name:rpId},user:{id:bytes(opts.handle),name:'Test',displayName:'Test'},
      pubKeyCredParams:[{type:'public-key',alg:-7}],attestation:'none',
      authenticatorSelection:{residentKey:'required',userVerification:'required'}}})
      :await navigator.credentials.get({publicKey:{rpId,challenge,timeout:15000,userVerification:'required'}})
    return r.toJSON()
  },options)
  return {p,credential}
}

// Bundle the actual browser-side Juicebox client as an in-memory, same-origin
// test module. Only the signed vault control calls go through the test signer.
async function vaultClient(p,x){
  const {outputFiles}=await build({stdin:{contents:"export {operation,pack,unpack,importKey} from './ui/backup.js'",
    resolveDir:process.cwd()},bundle:true,write:false,format:'esm'})
  await p.route('**/test-vault.js',r=>r.fulfill({contentType:'text/javascript',body:Buffer.from(outputFiles[0].contents)}))
  await p.exposeFunction('testVault',body=>x.vault(body))
  return async(write,pin)=>{
    await p.context().addCookies([{url:A.origin,name:'__Host-a2a-web',value:x.cookie.split('=')[1],
      httpOnly:true,secure:true,sameSite:'Strict'}])
    return p.evaluate(async({write,pin})=>{
      const {operation,pack,unpack,importKey}=await import('/test-vault.js')
      const {owner,generation:previous}=await window.testVault({action:'status'})
      const api=(action,args)=>window.testVault({...args,action,owner,previous})
      const {generation,secret}=await operation(api,owner,pin,write?crypto.getRandomValues(new Uint8Array(32)):null)
      const key=await importKey(secret)
      if(write){
        const code=crypto.randomUUID()+crypto.randomUUID()
        const blob=await pack({owner,generation,key,code},[])
        return (await api('vault-save',{generation,code,blob,rooms:[]})).unlocked
      }
      const {code}=await unpack(key,owner,await api('vault-read',{}))
      return (await api('vault-unlock',{code})).unlocked
    },{write,pin})
  }
}

try {
  const a=client(),b=client(),c=client()
  assert(!('browserGuestDM' in (await f.inspect('A')).data))
  sameStatus(await a.request('browser-dm',{action:'enable'}),403,'disabled')
  await f.down('A')
  config('yes')
  assert.throws(()=>webConfig(A.webFile),e=>e.status===400)
  config(true)
  await f.up('A')
  await f.connected()
  assert.equal((await f.inspect('A')).data.browserGuestDM,true)
  assert(!('browserGuestDM' in (await f.inspect('B')).data))
  sameStatus(await f.inspect('A','/api/browser-dm',{}),403,'unsigned')
  sameStatus(await f.inspect('A','/api/browser-dm',a.packet('browser-dm',{action:'enable'},'',B.origin)),403,'origin')
  const packet=a.packet('browser-dm',{action:'status'})
  assert.deepEqual(sameStatus(await f.inspect('A','/api/browser-dm',packet),200,'status'),{id:null})
  sameStatus(await f.inspect('A','/api/browser-dm',packet),409,'replay')
  sameStatus(await a.request('browser-dm',{action:'enable',id:randomUUID()}),400,'forced ID')
  sameStatus(await a.request('browser-dm',{action:'status'},'','__Host-a2a-web=invalid'),403,'account cookie')
  sameStatus(await a.request('browser-dm',{path:'home',body:{}},randomUUID()),401,'not enabled')
  await enable(a)
  await enable(b)
  await enable(c)
  sameStatus(await b.request('browser-dm',{path:'home',body:{}},a.id),401,'different device')
  for(const op of ['dm','vault','admin','username'])
    sameStatus(await a.request(op,{path:'home',body:{}},a.id),401,op)
  for(const op of ['group/list','link-log/'+randomUUID(),'link/'+randomUUID(),'vault','guest-dm-policy/extra'])
    await denied(a.api(op),403)
  console.log('PASS independent guest DM opt-in, device/origin binding, replay rejection and scope')

  await denied(begin(a,{address:b.address.replace(new URL(A.origin).host,new URL(B.origin).host)}),400)
  await denied(begin(a,b),404)
  assert(await b.policy(true))
  const id=await begin(a,b),message='secret-'+randomUUID()
  assert((await row(b,id)).partnerGuest)
  assert.equal((await row(b,id)).partnerAddress,a.address)
  assert.equal((await row(a,id)).partnerAddress,b.address)
  assert((await row(b,id)).intro.waiting)
  await post(a,id,message)
  assert.equal((await preview(b,id))[0].text,message)
  await denied(post(b,id,'no consent yet'),403)
  await denied(a.api('consent/'+id),403)
  await denied(c.api('report/'+id),404)
  await denied(read(c,id),404)
  assert.deepEqual((await c.home()).rows,[])
  await denied(b.api('report/'+id,{text:message}),400)
  assert(await b.api('report/'+id))
  assert(await b.api('report/'+id))
  assert(await b.policy(false))
  assert.deepEqual((await b.home()).rows,[])
  await denied(read(a,id),403)
  await denied(b.api('consent/'+id),403)
  assert(await b.policy(true))
  for(let i=2;i<=5;i++)await post(a,id,message+i)
  await denied(post(a,id,'sixth'),403)
  assert.equal((await preview(b,id)).length,5)
  assert(await b.api('consent/'+id))
  assert(await b.policy(false))
  await post(a,id,'accepted')
  await post(b,id,'reply')
  assert.equal((await preview(a,id)).at(-1).text,'reply')
  assert(!JSON.stringify(await read(b,id)).includes(message))
  const db=new DatabaseSync(file,{readOnly:true})
  try {
    const reports=db.prepare('SELECT * FROM web_dm_reports').all()
    assert.equal(reports.length,1)
    assert.deepEqual(Object.keys(reports[0]),['room','reporter','created'])
    assert(reports[0].room===id && reports[0].reporter===b.id)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n,0)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM joined').get().n,0)
  }finally{db.close()}
  for(const name of ['A','B']){
    const list=JSON.stringify((await f.inspect(name)).data)
    for(const value of [a.handle,b.handle,a.address,b.address,a.id,b.id,a.me,b.me,id,message])assert(!list.includes(value))
  }
  assert(!readFileSync(file).includes(Buffer.from(message)))
  console.log('PASS OpenMLS, 5 pre-consent messages, opt-out, reporting, no plaintext or public metadata')
  for(let i=0;i<5;i++)await denied(begin(c,b),404)
  await denied(begin(c,b),429)
  await f.down('A')
  await f.up('A')
  await f.connected()
  await denied(begin(c,b),429)
  assert.equal(await a.status(),a.id)
  assert.equal((await preview(a,id)).at(-1).text,'reply')
  console.log('PASS restart, existing identity and rate limits')

  await b.access({action:'browser-signup',guestDM:a.id},403)
  await a.access({action:'signup',guestDM:a.id},403)
  const {p,credential}=await virtualPasskey()
  const start=await a.access({action:'browser-signup',guestDM:a.id})
  const challenge=await a.access({action:'enroll',credential:await credential(start)})
  assert.equal(await a.status(),a.id)
  const finish={action:'finish-signup',credential:await credential(challenge)}
  const {user}=await a.access(finish)
  assert(user.id===a.id && user.kind==='passkey' && !user.admin)
  await a.access(finish,403)
  assert.equal(await a.status(),null)
  sameStatus(await a.request('browser-dm',{path:'home',body:{}},a.id),401,'retired guest')
  sameStatus(await a.request('browser-dm',{action:'enable'},'',a.cookie),403,'authenticated cookie')
  assert(!(await row(b,id)).partnerGuest)
  assert.equal((await a.home()).me,a.me)
  assert.equal((await a.home()).dmHandle,a.handle)
  assert.equal((await a.home()).address,a.address)
  assert.equal((await row(b,id)).partnerAddress,a.address)
  await denied(read(a,id),403)
  await denied(a.api('create',{partner:c.handle,intro:true}),403)
  const setup=await a.vault({action:'status'})
  assert(setup.writer && !setup.generation)
  const useVault=await vaultClient(p,a)
  assert(await useVault(true,'3491'))
  assert.equal((await preview(a,id)).at(-1).text,'reply')
  console.log('PASS explicit two-step passkey promotion, identity and MLS retained, PIN before read/write')

  const login=await a.access({action:'login'})
  assert.equal((await a.access({action:'sign',credential:await credential(login)})).user.id,a.id)
  await denied(a.home(),403)
  await denied(read(a,id),403)
  const settings=await a.api('settings')
  assert.deepEqual(Object.keys(settings).sort(),['address','blocked','blockedAddresses','dmHandle','enabled','guestDMs','me'])
  const locked=await a.vault({action:'status'})
  assert.equal(locked.unlocked,false)
  const scope={owner:locked.owner,previous:locked.generation}
  await a.vault({...scope,action:'vault-open',write:true},403)
  await a.vault({...scope,action:'vault-unlock',code:randomUUID()+randomUUID()},403)
  assert(await useVault(false,'3491'))
  await post(a,id,'after unlock')
  assert.equal((await preview(b,id)).at(-1).text,'after unlock')
  assert(await b.api('block',{partner:a.handle}))
  assert.equal((await b.home()).blockedAddresses[a.handle],a.address)
  sameStatus(await a.request('username',{username:'registered-after-guest'},a.session,a.cookie),200,'rename')
  assert.equal((await b.home()).blockedAddresses[a.handle],'@registered-after-guest@'+new URL(A.origin).host)
  await denied(read(a,id),404)
  await denied(begin(a,b),404)
  assert(await b.api('unblock',{partner:a.handle}))
  assert((await a.home()).rows.length===0)
  f.control('A','web-revoke',{kind:'passkey',accountId:a.id,confirm:true})
  await denied(a.home(),401)
  const replacement=await a.status('enable')
  assert(replacement && replacement!==a.id)
  sameStatus(await a.request('browser-dm',{path:'home',body:{}},a.id),401,'no downgrade')
  f.assertIsolated()
  console.log('PASS PIN session binding, settings isolation, unlock, block and revocation')
}finally{await f.close()}
