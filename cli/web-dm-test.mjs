// Isolated integration test: real web-auth, browser OpenMLS WASM and in-memory
// IndexedDB. No SMTP, published rooms, local host process or relay required.
import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import init from '../ui/mls/room_mls.js'
import {beginDM,privateRoom,replenishDM} from '../ui/private.js'
import {openWebAuth} from './web-auth.mjs'
import {foldHistory,changeControl} from '../ui/message-controls.js'
import {openWebDM} from './web-dm.mjs'
import {independentDM} from './web-dm-client.mjs'

process.umask(0o077)
globalThis.fetch=async()=>{ throw Error('Unexpected network request') }
await init({module_or_path:readFileSync(new URL('../ui/official/mls.wasm',import.meta.url))})
const origin='https://dm.example.test',ip='127.0.0.1'
globalThis.location=new URL(origin)
mkdirSync('build',{recursive:true})
const root=mkdtempSync('build/dm-test-')
const file=join(root,'web-auth.sqlite')
let auth,db,dm
function start(){
  auth=openWebAuth({root,origin})
  db=new DatabaseSync(file)
  db.exec('PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA busy_timeout=4000')
  dm=openWebDM(db,origin)
}
function stop(){ db?.close();auth?.close() }
const proof=()=>randomBytes(32).toString('base64url')
function login(name,device=proof()){
  const email=name+'@example.test'
  const {token,user:account}=auth.verify({email,device,ip,code:auth.issue({email}).code})
  const user=()=>auth.session({token,device})
  const saved={}
  const api=(path,body={})=>{
    saved[path.split('/')[0]]=structuredClone(body)
    return dm({account,device,user,packet:{path,body}})
  }
  const home=()=>api('home')
  const storage={dbName:'dm-test-'+account.id+'-'+device}
  return {home,api,saved,storage,account,email,device,user,token}
}
async function enable(x){
  const home=x.home()
  x.me=home.me
  x.handle=home.dmHandle
  await replenishDM(x.api,x.me,home,x.storage)
  assert.equal(x.home().enabled,true)
  assert.equal(x.home().dmStock,null)
  return x
}
const row=(x,id)=>x.home().rows.find(r=>r.id===id)
const open=(x,id,options=x.storage)=>privateRoom(x.api,x.me,row(x,id),'preview',{},options)
const post=(x,id,Text)=>privateRoom(x.api,x.me,row(x,id),'post',{ID:randomUUID(),Text},x.storage)
const begin=(x,y)=>beginDM(x.api,x.me,{kind:'dm',partner:y.handle},x.storage)
const deny=(status,fn)=>assert.throws(fn,e=>e.status===status)
const message='ONLY-IN-TEST-CLIENT-'+randomUUID()

try {
  // Existing accounts without any DM tables can still be revoked.
  auth=openWebAuth({root,origin})
  auth.revoke({email:login('legacy').email})
  auth.close()
  start()
  const a=await enable(login('a')),b=await enable(login('b')),c=await enable(login('c'))
  const second=login('a')
  deny(403,second.home)
  deny(401,()=>auth.session({token:a.token,device:second.device}))
  deny(401,()=>dm({...a,account:b.account,packet:{path:'home',body:{}}}))
  const moved=openWebDM(db,'https://other.example.test')
  deny(403,()=>moved({...a,packet:{path:'home',body:{}}}))
  assert.equal(a.api('stock',a.saved.stock),false)
  const fresh=login('fresh'),home=fresh.home()
  assert.equal(home.enabled,false)
  deny(400,()=>fresh.api('stock',{...b.saved.stock,version:home.dmStock.version}))
  deny(403,()=>fresh.api('create',{partner:b.handle,intro:true}))
  deny(404,()=>a.api('create',{partner:home.dmHandle,intro:true}))
  deny(400,()=>a.api('create',{partner:b.email,intro:true}))
  deny(400,()=>a.api('create',{partner:b.handle,intro:true,target:c.me}))
  deny(400,()=>a.api('create',{partner:b.handle,intro:false}))
  deny(400,()=>a.api('home',{includeAll:true}))
  const previous=b.home().address
  assert.equal(previous,'@'+auth.accountName(b)+'@dm.example.test')
  assert.equal(auth.accountName(b,'Beta-20'),'beta-20')
  const create=partner=>a.api('create',{partner,intro:true})
  for(const target of ['@beta-20@other.example.test','@beta-20@dm.example.test:1234',
    '@beta-20@dm.example.test@dm.example.test','@beta-20@','@@beta-20','@bad_name'])deny(400,()=>create(target))
  deny(404,()=>create(a.home().address))
  deny(404,()=>create(previous))
  deny(409,()=>auth.accountName(c,previous.split('@')[1]))
  assert.equal(b.home().dmStock,null)
  const id=await beginDM(a.api,a.me,{kind:'dm',partner:'@Beta-20@DM.EXAMPLE.TEST'},a.storage)
  assert.equal(await begin(a,b),id) // a previous client still has its fixed reference
  assert.equal(create('@beta-20'),id)
  assert.equal(row(b,id).partner,a.handle)
  assert.equal(row(a,id).partnerAddress,'@beta-20@dm.example.test')
  assert.equal(row(b,id).partnerAddress,a.home().address)
  auth.accountName(b,'beta-21')
  deny(404,()=>create('@beta-20'))
  deny(409,()=>auth.accountName(c,'beta-20'))
  assert.equal(create('@beta-21'),id)
  assert.equal(row(a,id).partnerAddress,b.home().address)
  assert.equal(row(a,id).target,b.me)
  assert.equal(row(b,id).intro.waiting,true)
  assert.equal(b.home().dmStock.remaining,1)
  assert.equal(a.api('approve/'+id,a.saved.approve),1)
  deny(403,()=>a.api('package/'+id,{device:b.me}))
  deny(403,()=>b.api('approve/'+id,a.saved.approve))
  deny(403,()=>a.api('consent/'+id))
  for(const action of ['read','consent','post','approve','package'])
    deny(404,()=>c.api(action+'/'+id))
  assert.equal(c.home().rows.length,0)
  assert.ok(!JSON.stringify(a.home()).includes('@example.test'))
  const key=b.saved.stock.keys[0]
  deny(409,()=>b.api('stock',{version:b.home().dmStock.version,keys:[{...key,id:randomUUID()}]}))
  await enable(b)

  await post(a,id,message)
  const frame=a.saved.post
  deny(403,()=>a.api('post/'+id,{...frame,reaction:true}))
  assert.equal(a.api('post/'+id,frame).sequence,2)
  deny(409,()=>b.api('post/'+id,frame))
  deny(409,()=>a.api('post/'+id,{...frame,ID:randomUUID()}))
  deny(409,()=>a.api('post/'+id,{...frame,after:2,ID:randomUUID()}))
  deny(400,()=>a.api('post/'+id,{...frame,Text:message}))
  deny(400,()=>a.api('post/'+id,{...frame,cipher:message}))
  const wrongGroup=Buffer.from(frame.cipher,'base64')
  wrongGroup[5]^=1
  deny(400,()=>a.api('post/'+id,{...frame,cipher:wrongGroup.toString('base64')}))
  assert.ok(!JSON.stringify(b.api('read/'+id,{after:0})).includes(message))
  // Corruption in transit is rejected by the unmodified MLS receiver and
  // cannot advance its persisted ratchet. The original event remains usable.
  const corrupted=(path,body)=>{
    const response=b.api(path,body)
    if(path==='read/'+id){
      const e=response.events.find(event=>event.action==='post')
      const bytes=Buffer.from(e.cipher,'base64')
      bytes[bytes.length-1]^=1
      e.cipher=bytes.toString('base64')
    }
    return response
  }
  await assert.rejects(open({...b,api:corrupted},id))
  assert.equal((await open(b,id))[0].text,message)
  await assert.rejects(open(b,id,c.storage),/端末の鍵/)
  await assert.rejects(post(b,id,'too early'),e=>e.status===403)
  for(let i=2;i<=5;i++)await post(a,id,message+i)
  await assert.rejects(post(a,id,'sixth'),e=>e.status===403)
  assert.equal((await open(b,id)).length,5)
  assert.equal(b.api('consent/'+id),true)
  await post(b,id,'accepted')
  assert.equal((await open(a,id)).at(-1).text,'accepted')
  await post(a,id,message+'6')
  assert.equal((await open(b,id)).at(-1).text,message+'6')
  assert.equal(db.prepare('SELECT count(*) AS n FROM joined').get().n,0)
  assert.ok(!readFileSync(file).includes(Buffer.from(message)))
  assert.ok(!readFileSync(file).includes(Buffer.from(a.token)))
  assert.ok(!readFileSync(file).includes(Buffer.from(a.device)))
  stop()
  start()
  assert.equal((await open(b,id)).length,7)
  auth.logout(a)
  deny(401,a.home)
  const again=await enable(login('a',a.device))
  assert.equal(again.me,a.me)
  assert.equal((await open(again,id)).length,7)
  const control=(who,Text)=>privateRoom(who.api,who.me,row(who,id),'post',{ID:randomUUID(),Text,reaction:true},who.storage)
  const count=row(b,id).messageCount
  await post(again,id,'[reply:v1:2]quoted')
  await control(b,'[reaction:v1:2:👍]')
  const replyLog=foldHistory(await open(again,id),again.me)
  assert.equal(replyLog.at(-1).replyTo,2)
  assert.equal(replyLog[0].reactions['👍'],1)
  assert.equal(row(b,id).messageCount,count+1)
  const {reaction,...mutated}=b.saved.post
  deny(409,()=>b.api('post/'+id,mutated))
  await assert.rejects(control(b,changeControl(2,'not mine',0)),/403/)
  await control(again,changeControl(2,message+' revised',0))
  const edited=foldHistory(await open(b,id),b.me)
  assert.equal(edited[0].text,message+' revised')
  await control(again,changeControl(2,null,edited[0].revision))
  assert.equal(foldHistory(await open(b,id),b.me)[0].deleted,true)
  assert.equal(row(b,id).messageCount,count+1)
  assert.ok(!readFileSync(file).includes(Buffer.from(message)))
  console.log('PASS encrypted reply, reaction, author-only edit/delete, counts, consent and replay')
  b.api('block',{partner:again.handle})
  assert.equal(b.home().blocked[0],again.handle)
  auth.accountName(again,'renamed-contact')
  assert.equal(b.home().blockedAddresses[again.handle],'@renamed-contact@dm.example.test')
  deny(404,()=>b.api('create',{partner:'@renamed-contact',intro:true}))
  deny(404,()=>again.api('create',{partner:b.home().address,intro:true}))
  assert.equal(again.home().rows.length,0)
  deny(404,()=>again.api('read/'+id,{after:0}))
  deny(404,()=>again.api('create',{partner:b.handle,intro:true}))
  again.api('unblock',{partner:b.handle})
  deny(404,()=>again.api('create',{partner:b.handle,intro:true}))
  b.api('unblock',{partner:again.handle})
  const next=await begin(again,b)
  assert.notEqual(next,id)
  await post(again,next,'new')
  assert.equal((await open(b,next)).length,1)
  auth.revoke({email:again.email})
  deny(401,again.home)
  deny(401,second.home)
  deny(404,()=>b.api('read/'+next,{after:0}))
  const replacement=await enable(login('a'))
  assert.notEqual(replacement.me,a.me)
  assert.equal(replacement.handle,a.handle)
  assert.equal(replacement.home().rows.length,0)
  deny(404,()=>replacement.api('read/'+next,{after:0}))
  const last=await begin(b,replacement)
  await post(b,last,'replacement')
  assert.equal((await open(replacement,last)).length,1)
  auth.withdraw({...replacement,ip,confirm:true,code:auth.issue({email:replacement.email,purpose:'withdraw'}).code})
  deny(401,replacement.home)
  assert.equal(b.home().rows.length,0)
  assert.equal(db.prepare('SELECT count(*) AS n FROM web_dm_events').get().n,0)
  const registered=await enable(login('a',replacement.device))
  assert.notEqual(registered.handle,replacement.handle)
  deny(404,()=>b.api('create',{partner:'@renamed-contact',intro:true}))
  deny(409,()=>auth.accountName(registered,'renamed-contact'))
  assert.notEqual(registered.account.id,replacement.account.id)
  deny(404,()=>registered.api('read/'+last,{after:0}))
  deny(404,()=>b.api('create',{partner:replacement.handle,intro:true}))
  const ghost=c.api('create',{partner:registered.handle,intro:true})
  const ghostID=row(c,ghost).intro.id
  db.prepare('UPDATE web_dm_rooms SET updated=0 WHERE id=?').run(ghost)
  const renewed=await begin(registered,c)
  assert.notEqual(renewed,ghost)
  assert.notEqual(row(c,renewed).intro.id,ghostID)
  deny(404,()=>c.api('package/'+ghost,{device:registered.me}))
  await post(registered,renewed,'initial')
  registered.api('block',{partner:c.handle})
  registered.api('unblock',{partner:c.handle})
  deny(404,()=>registered.api('create',{partner:c.handle,intro:true}))
  const reopened=await begin(c,registered)
  await post(c,reopened,'new request from recipient')
  assert.equal((await open(registered,reopened)).length,1)
  registered.api('consent/'+reopened)
  for(let n=1;n<30;n++)await post(c,reopened,'repeat '+n)
  await assert.rejects(post(c,reopened,'throttled'),e=>e.status===429)
  for(let n=1;n<=21;n++)await post(registered,reopened,'back '+n)
  const page=c.api('read/'+reopened,{after:0})
  assert.equal(page.events.length,50)
  assert.equal(page.last,52)
  assert.equal((await open(c,reopened)).at(-1).text,'back 21')
  const d=login('d'),d2=login('d')
  d.home()
  await enable(d2)
  deny(403,d.home)
  db.prepare('UPDATE web_dm_keys SET expires=0 WHERE leaf=?').run(d2.me)
  deny(404,()=>c.api('create',{partner:d2.handle,intro:true}))
  assert.equal(d2.home().dmStock.remaining,4)
  await enable(d2)
  assert.equal(d2.home().dmStock,null)
  console.log('PASS local names, domain rejection, legacy interoperability, renamed contacts, stable blocks and withdrawal')

  const sender=login('named-sender'),recipient=await enable(login('named-recipient'))
  auth.accountName(recipient,'before-change')
  let rename=true
  const client=independentDM((op,{path,body},anonymous,session)=>{
    assert(op==='dm' && !anonymous && session===sender.token)
    const result=sender.api(path,body)
    if(path==='create' && rename) {
      rename=false
      auth.accountName(recipient,'after-change')
    }
    return result
  },sender.account.id,sender.token,()=>assert.fail('unexpected lock'))
  sender.storage=client.storage
  await enable(sender)
  const send=partner=>client.send({partner,text:'hello',op:randomUUID()})
  await assert.rejects(send('@before-change@other.example.test'),/400/)
  await assert.rejects(send(recipient.handle),/400/)
  assert.equal(sender.home().rows.length,0)
  await assert.rejects(send('@before-change'),/403/)
  assert(!sender.saved.approve && !sender.saved.post)
  await assert.rejects(send('@before-change'),/404/)
  const {id:sent}=await send('@After-Change')
  assert.equal((await open(recipient,sent))[0].text,'hello')
  auth.accountName(recipient,'third-change')
  await assert.rejects(send('@after-change'),/404/)
  assert.equal((await send('@third-change@dm.example.test')).id,sent)
  assert.equal((await open(recipient,sent)).length,2)
  client.stop()
  console.log('PASS local browser checks recipient before Welcome and post, handles rename during send, retains OpenMLS pair')
  console.log('PASS independent DM: real OpenMLS, five-message consent, isolation, restart, block, revoke, withdrawal')
} finally {
  stop()
  rmSync(root,{force:true,recursive:true})
}
