// Simulate the revocation boundary with real Web sessions, votes, and disk
// checkpoints. The two test stores do not aggregate votes over the network.
import assert from 'node:assert/strict'
import {sign} from 'node:crypto'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {mint} from '../staging/mesh.js'
import {publisher} from './publisher.mjs'
import {hash,replicaStore,signEvent} from './replica-store.mjs'
import {replicaWeb} from './replica-web.mjs'
import {openWebAuth} from './web-auth.mjs'
import {replicaBinding} from './web-guest.mjs'

process.umask(0o077)
const root=mkdtempSync(join(tmpdir(),'recover-join-'))
const origin='https://a.example.test'
const save=(file,value)=>writeFileSync(file,JSON.stringify(value),{mode:0o600})
let auth,db,disks=[]
async function run(){
  const nodes=await Promise.all(['a','b','c'].map(zone=>publisher(join(root,zone),save,origin)))
  const hosts=nodes.map(n=>n.host).sort()
  const owner=await mint('r'), actor=await mint('u'), browser=await mint('u')
  const room=owner.identity.id, key=browser.privateKey.x, device=hash(key)
  const input={email:'visitor@example.test',ip:'127.0.0.1',device}
  let stores,web,account,session,user,oldPacket,recentPacket
  const issue=()=>auth.verify({...input,code:auth.issue(input).code})
  async function init(interrupt){
    auth=openWebAuth({root,origin})
    db=new DatabaseSync(join(root,'web-auth.sqlite'))
    stores=nodes.slice(0,2).map((n,i)=>{
      const file=join(root,n.host)
      const disk=new DatabaseSync(file)
      disks.push(disk)
      return replicaStore(disk,n,{zone:String(i),partners:nodes.flatMap((p,j)=>
        j===i?[]:[{host:p.host,zone:String(j)}])},file+'.guard')
    })
    const login=issue()
    if(account)assert.equal(account,login.user.id)
    account=login.user.id
    session=hash(login.token)
    user=()=>auth.session({token:login.token,device})
    const replicas={async write(token,authorize){
      const event=await stores[0].examine(token,nodes[0].host)
      authorize(event)
      const packet={token,copies:await Promise.all(stores.map(s=>s.endorse(token)))}
      if(interrupt){
        oldPacket=packet
        auth.revoke(input)
      }else recentPacket=packet
      const id=await stores[0].install(packet,nodes[0].host,room,event.id,authorize)
      assert.equal(await stores[1].install(packet),id)
      return id
    }}
    web=replicaWeb({db,auth,host:nodes[0].host,origin,replicas})
  }
  const send=(token,grant=session)=>{
    const binding=sign(null,Buffer.from(replicaBinding(origin,grant,key,token)),
      {key:actor.privateKey,format:'jwk'}).toString('base64url')
    return web.handle({account,device,key,user,session,body:{room,action:'join',token,binding}})
  }
  await init(true)
  const open=await signEvent(owner.privateKey,room,hosts,'open','Test room')
  const copies=await Promise.all(nodes.map(n=>n.signCopy(hash(open),Date.now())))
  for(const store of stores)await store.install({token:open,copies})
  const previous=session
  const old=await signEvent(actor.privateKey,room,hosts,'join','Taylor',undefined,Date.now()-20000)
  const id=(await stores[0].examine(old,nodes[0].host)).id
  await assert.rejects(send(old),/401/)
  assert(oldPacket)
  for(const s of stores)assert(!s.has(id))
  close()
  await init(false)
  assert.notEqual(session,previous)
  const next=await signEvent(actor.privateKey,room,hosts,'join','Taylor')
  assert.notEqual(old,next)
  await assert.rejects(send(next,previous),/403/)
  await assert.rejects(send(await signEvent(actor.privateKey,room,hosts,'join','Changed')),/409/)
  await assert.rejects(send(await signEvent(actor.privateKey,room,hosts,'join','Taylor',undefined,Date.now()-70000)),/403/)
  assert.equal(await send(next),id)
  const member=stores[0].membership(room,actor.privateKey.x).subject
  const remove=await signEvent(owner.privateKey,room,hosts,'remove',member)
  const approvals=await Promise.all(stores.map(s=>s.endorse(remove)))
  for(const s of stores){
    await assert.rejects(s.install({token:next,copies:[oldPacket.copies[0],recentPacket.copies[1]]}),/403/)
    assert.equal(await s.install(oldPacket),id)
    assert.equal(s.membership(room,actor.privateKey.x).people,1)
    await s.install({token:remove,copies:approvals})
    assert.equal(await s.install(oldPacket),null)
    assert.equal(await s.install(recentPacket),null)
    assert.deepEqual(s.membership(room,actor.privateKey.x),{subject:member,people:0,joined:false,removed:true})
  }
  await assert.rejects(send(await signEvent(actor.privateKey,room,hosts,'join','Taylor')),/403/)
  console.log('PASS two real reservations, session revoked before commit, restart, fresh sign-in, same membership only, no mixed approvals or resurrection')
}
function close(){
  for(const disk of disks)disk.close()
  disks=[]
  db?.close();auth?.close()
  db=auth=null
}
try{await run()}finally{close();rmSync(root,{recursive:true,force:true})}
