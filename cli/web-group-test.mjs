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

process.umask(0o077)
globalThis.fetch=async()=>{ throw Error('Unexpected network request') }
await init({module_or_path:readFileSync(new URL('../ui/official/mls.wasm',import.meta.url))})
const origin='https://dm.example.test',ip='127.0.0.1'
mkdirSync('build',{recursive:true})
const root=mkdtempSync('build/dm-test-')
const file=join(root,'web-auth.sqlite')
let auth,db,dm
function start(){
  auth=openWebAuth({root,origin})
  db=new DatabaseSync(file)
  db.exec('PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA busy_timeout=4000')
  dm=openWebDM(db,origin,true)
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

import {groupClient,invitation} from './web-group-client.mjs'
const client=x=>groupClient((op,packet)=>{assert.equal(op,'dm');return x.api(packet.path,packet.body)},x.account.id)
const denied=async fn=>assert.rejects(fn,/40[1349]/)
try {
  start()
  const a=await enable(login('owner')), b=await enable(login('member')), c=await enable(login('other'))
  const owner=client(a),member=client(b),other=client(c)
  const second=login('owner')
  assert.equal(await client(second).list(),null)
  const room=await owner.create('Example')
  const {id}=room
  const latest=async who=>(await who.list()).find(r=>r.id===id)
  await owner.send(room,'prior-'+message)
  await denied(()=>other.read({...room,self:c.me}))
  deny(404,()=>c.api('group/read/'+id,{after:0}))
  assert.equal((await other.list()).length,0)
  const expired=await owner.issue(room)
  db.prepare('UPDATE web_groups SET expires=0').run()
  await denied(()=>member.preview(expired,origin))
  const first=await owner.issue(room)
  await owner.cancel(room)
  await denied(()=>member.preview(first,origin))
  const ticket=await owner.issue(room)
  assert.throws(()=>invitation('https://wrong.example/#join='+ticket,origin))
  const preview=await member.preview(origin+'/#join='+ticket,origin)
  await member.request(preview)
  await denied(()=>other.preview(ticket,origin))
  deny(404,()=>b.api('group/read/'+id,{after:0}))
  assert.equal((await member.list()).length,0)
  const pending=await latest(owner)
  assert.deepEqual(pending.pending,[preview.self])
  await owner.manage(pending,'approve',preview.self)
  const joined=await latest(member)
  assert.deepEqual(await member.read(joined),[])
  await denied(()=>member.issue(joined))
  await member.send(joined,message)
  assert.equal((await owner.read(await latest(owner))).at(-1).text,message)
  const third=await other.preview(await owner.issue(room),origin)
  await other.request(third)
  await owner.manage(await latest(owner),'approve',third.self)
  assert.deepEqual(await other.read(await latest(other)),[])
  await other.send(await latest(other),'next-'+message)
  assert.equal((await member.read(await latest(member))).at(-1).text,'next-'+message)
  assert.ok(!readFileSync(file).includes(Buffer.from(message)))
  assert.ok(!readFileSync(file).includes(Buffer.from(ticket.split('.')[1])))
  stop()
  start()
  assert.equal((await owner.read(await latest(owner))).length,3)
  await owner.manage(await latest(owner),'revoke',joined.self)
  deny(404,()=>b.api('group/read/'+id,{after:0}))
  assert.equal((await member.list()).length,0)
  await owner.send(await latest(owner),'after')
  assert.equal((await other.read(await latest(other))).at(-1).text,'after')
  auth.revoke({email:c.email})
  deny(401,()=>c.api('group/read/'+id,{after:0}))
  await denied(async()=>owner.send(await latest(owner),'blocked'))
  await owner.manage(await latest(owner),'revoke',third.self)
  const secondInvite=await member.preview(await owner.issue(await latest(owner)),origin)
  await member.request(secondInvite)
  await owner.send(await latest(owner),'not for returning member')
  await owner.manage(await latest(owner),'approve',secondInvite.self)
  const rejoined=await latest(member)
  const malformed=groupClient((op,packet)=>{
    const result=b.api(packet.path,packet.body)
    if(packet.path.startsWith('group/read/'))result.members.push(third.self)
    return result
  },b.account.id)
  await denied(()=>malformed.read(rejoined))
  await denied(()=>malformed.read(rejoined))
  assert(!(await member.read(rejoined)).some(m=>m.text==='not for returning member'))
  await owner.send(await latest(owner),'fresh epoch')
  assert.equal((await member.read(await latest(member))).at(-1).text,'fresh epoch')
  assert.equal((await owner.read(await latest(owner))).at(-1).text,'fresh epoch')
  const code=auth.issue({email:a.email,purpose:'withdraw'}).code
  auth.withdraw({token:a.token,device:a.device,code,confirm:true,ip})
  for(const table of ['web_groups','web_group_people','web_group_events'])
    assert.equal(db.prepare('SELECT count(*) n FROM '+table).get().n,0)
  console.log('PASS local OpenMLS private group, one-use tickets, approval, history boundary, 3 members, rekey, revocation, withdrawal, no plaintext')
}finally{stop();rmSync(root,{recursive:true,force:true})}
