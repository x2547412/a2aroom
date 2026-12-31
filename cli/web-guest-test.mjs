// Real loopback hosts, isolated HTTPS origins, no product accounts or external traffic.
import assert from 'node:assert/strict'
import {randomUUID,generateKeyPairSync,sign} from 'node:crypto'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {sharedFixture,eventually} from './web-shared-fixture.mjs'
import {webConfig} from './web-host.mjs'
import {binding,browserRoom} from './web-guest.mjs'
import {descriptor} from '../staging/mesh.js'
import {SignJWT} from 'jose'
const shots=process.env.WEB_GUEST_SHOTS
const f=await sharedFixture()
const {A,B}=f.hosts
const enabled={create:true,join:true,post:true}
const save=(n,policy,hiddenGuestRooms)=>writeFileSync(n.webFile,JSON.stringify({origin:n.origin,port:n.port,browserGuests:policy,hiddenGuestRooms}),{mode:0o600})
const configure=async(name,policy,hidden)=>{
  await f.down(name)
  save(f.hosts[name],policy,hidden)
  await f.up(name)
}
const create='.directory-actions a.toolbar-button'
const joinButtons='.guest-join-actions button'
const rows='#rooms .room-row'
const open=(p,id)=>p.locator('#rooms a[href="#'+id+'"]').click()
async function layout(p,name){
  await p.evaluate(()=>document.fonts.ready)
  assert.deepEqual(await p.evaluate(()=>{
    const errors=[...window.blockedResources]
    if(document.documentElement.scrollWidth>innerWidth+1)errors.push('page width')
    for(const el of document.querySelectorAll('dialog[open] input, .brand-root, .directory-actions, .guest-join-actions button, .composer')){
      const box=el.getBoundingClientRect()
      if(box.width && (box.left<0||box.right>innerWidth+1))errors.push(el.className)
    }
    return errors
  }),[])
  if(shots){
    mkdirSync(shots,{recursive:true})
    await p.screenshot({path:join(shots,name+'.png'),animations:'disabled'})
  }
}
async function submit(p,op,button){
  const [r]=await Promise.all([p.waitForResponse(new URL('/api/'+op,p.url()).href),p.locator(button).click()])
  assert.equal(r.status(),200,op)
  return r.request().postDataJSON()
}
async function post(p,text){
  await p.locator('#action textarea').fill(text)
  const packet=await submit(p,'post','#action .send-button')
  await p.locator('.message-body').filter({hasText:text}).waitFor()
  return packet
}
const device=generateKeyPairSync('ed25519')
const key=device.publicKey.export({format:'jwk'}).x
const signature=(value,pair=device)=>sign(null,Buffer.from(value),pair.privateKey).toString('base64url')
const packet=(op,body,session='')=>{
  const content=JSON.stringify({url:A.origin+'/api/'+op,at:Date.now(),id:randomUUID(),session,body})
  return {content,key,signature:signature(content)}
}
async function status(op,body,expected,headers={},session=''){
  const r=await f.inspect('A','/api/'+op,packet(op,body,session),headers)
  assert.equal(r.status,expected,op)
  return r.data
}
const checkMembership=async(p,count)=>{
  await p.locator('.primary-nav a[href="#rooms"]').click()
  await p.locator('#rooms.room-rows').waitFor({state:'attached'})
  assert.equal(await p.locator(rows).count(),count)
}
async function guestProof(action,room,pair,fields){
  const encode=v=>Buffer.from(JSON.stringify(v)).toString('base64url')
  const iat=Math.floor(Date.now()/1000)
  const text=encode({alg:'EdDSA',typ:'room-guest+jwt'})+'.'+encode({action,iat,exp:iat+60,
    aud:'https://app.a2aroom.com/relay/'+room,jti:randomUUID(),...fields})
  const token=text+'.'+signature(text,pair)
  return {room,guest:true,proof:{key:pair.publicKey.export({format:'jwk'}).x,token},
    binding:signature(binding(A.origin,key,token),pair)}
}
try {
  const guest=generateKeyPairSync('ed25519')
  const first=await guestProof('join',A.room,guest,{name:'Reader'})
  await status('join',first,403)
  const off=await status('list',{},200)
  assert(!off.joined&&!off.browserGuests&&!off.placement)
  for(const v of [false,null,[],{create:true},{create:true,join:false},{join:'true'},{create:1},{admin:true}]){
    save(A,v)
    assert.throws(()=>webConfig(A.webFile))
  }
  await configure('A',enabled)
  await configure('B',{join:true,post:true})
  await f.connected()
  const owner=generateKeyPairSync('ed25519')
  const roomKey=(await descriptor('r',owner.publicKey.export({format:'jwk'}))).key
  const user=await descriptor('u',guest.publicKey.export({format:'jwk'}))
  const host=(await status('list',{},200)).placement
  const room=await browserRoom(A.host,roomKey.x)
  const roomProof=await new SignJWT({}).setProtectedHeader({alg:'EdDSA'}).setSubject(user.id)
    .setIssuedAt().setExpirationTime('60s').setAudience('https://app.a2aroom.com/relay/'+room).sign(owner.privateKey)
  const valid={name:'Reader',title:'Clouds',kind:'public',host,roomKey,roomProof}
  for(const [changes,code] of [[{kind:'invite'},400],[{host:B.host},400],[{title:' '},400],[{title:'x'.repeat(81)},400],
    [{roomKey:{...roomKey,d:'unexpected'}},403],[{roomProof:'invalid'},403],[{admin:true},403]]){
    await status('create',await guestProof('create',room,guest,{...valid,...changes}),code)
  }
  await status('create',await guestProof('create',B.room,guest,valid),403)
  assert.equal((await f.inspect('A')).data.rooms.length,2)
  const hidden=(await f.inspect('A')).data
  assert(!hidden.joined&&!hidden.browserGuests&&!hidden.placement)
  for(const op of ['dm','admin','withdraw','logout'])await status(op,first,403)
  await status('join',first,403,{cookie:'__Host-a2a-web=stale'})
  await status('join',first,403,{},'stale')
  await status('join',{...first,guest:false},401)
  await status('join',{...first,binding:signature('unrelated')},403)
  await status('join',{...first,room:B.room},403)
  await status('join',await guestProof('join',A.room,guest,{name:'\u202etest'}),400)
  await status('post',await guestProof('post',A.room,guest,{text:'not a member'}),403)
  await status('join',first,200)
  await status('join',await guestProof('join',B.room,guest,{name:'key reuse'}),409)
  assert.deepEqual((await status('list',{},200)).joined,[A.room])
  await status('rename',await guestProof('rename',A.room,guest,{title:'Forbidden',previous:'Lounge'}),403)
  await status('mentions',await guestProof('mentions',A.room,guest,{query:''}),200)
  const departed=await guestProof('leave',A.room,guest,{})
  await status('leave',departed,200)
  assert.deepEqual((await status('list',{},200)).joined,[])
  await status('join',first,409)
  await new Promise(resolve=>setTimeout(resolve,1100))
  await status('join',await guestProof('join',A.room,guest,{name:'Reader'}),200)
  await status('leave',departed,409)
  assert.deepEqual((await status('list',{},200)).joined,[A.room])
  const p=await f.page('A',390,'ja-JP','light')
  await p.locator(create).waitFor()
  assert.equal(await p.locator('.brand-root bdi').evaluate(el=>getComputedStyle(el).fontSize),'19px')
  await layout(p,'discover-390')
  await p.locator(create).click()
  await p.locator('dialog[open] [name=title]').fill('海辺の散歩')
  await p.locator('dialog [name=name]').fill('渚')
  assert.equal(await p.locator('.room-destination bdi').innerText(),new URL(A.origin).host)
  assert.equal(await p.locator('dialog .guest-invite').count(),1)
  assert.equal(await p.locator('dialog .link-button').last().innerText(),'ログインしてルームを作成')
  await layout(p,'create-390')
  const raw=await submit(p,'create','dialog button.primary-button')
  const request=JSON.parse(raw.content).body
  assert.match(request.room,new RegExp('^fed-cli-'+A.host+'-w-[0-9a-f]{30}$'))
  assert.equal((await f.inspect('A','/api/create',raw)).status,409)
  await status('create',request,403)
  await status('create',{...request,room:B.room},403)
  await p.locator('#action textarea').waitFor()
  const writing=await post(p,'灯台へ')
  const nextPost=Date.now()+5100
  await status('post',JSON.parse(writing.content).body,403)
  await layout(p,'created-390')
  const other=await f.page('B',320,'en-US','dark')
  await eventually(async()=>(await f.inspect('B')).data.rooms.some(r=>r.id===request.room))
  await other.reload()
  await other.locator('#rooms a[href="#'+request.room+'"]').waitFor()
  assert.equal(await other.locator(create).count(),0)
  await open(other,request.room)
  await other.locator('.message-body').filter({hasText:'灯台へ'}).waitFor()
  assert.equal(await other.locator(joinButtons).count(),1)
  await layout(other,'join-320')
  await other.locator(joinButtons).first().click()
  assert.equal(await other.locator('dialog .link-button').innerText(),'Sign in to join')
  await other.locator('dialog [name=name]').fill('Bay')
  await submit(other,'join','dialog button.primary-button')
  await post(other,'Hello from a peer')
  const history=await f.cli('A','read',request.room)
  assert.deepEqual(history.map(m=>m.text),['灯台へ','Hello from a peer'])
  assert(!JSON.stringify(history).includes(raw.key))
  await p.reload()
  await p.locator('#action textarea').waitFor()
  await p.locator('.back-to-rooms').click()
  await checkMembership(p,1)
  await f.signIn(p,'A','guest-separation@example.test')
  await checkMembership(p,0)
  assert.equal(await p.locator(create).count(),1)
  await p.locator(create).click()
  await p.locator('dialog [name=title]').fill('Garden')
  await p.locator('dialog [name=name]').fill('Ada')
  const ownerRequest=await submit(p,'create','dialog button.primary-button')
  const created=JSON.parse(ownerRequest.content).body
  assert(!created.guest && created.room!==request.room)
  await p.locator('#action textarea').waitFor()
  await p.locator('button[aria-label="ルーム設定"]').click()
  await p.locator('dialog [name=title]').fill('Garden 2')
  await submit(p,'rename','dialog button.primary-button')
  await p.locator('dialog').waitFor({state:'hidden'})
  await p.reload()
  await p.locator('button[aria-label="ルーム設定"]').waitFor()
  assert.equal(await p.locator('.room-crumb > span').textContent(),'Garden 2')
  await p.locator('.back-to-rooms').click()
  await checkMembership(p,1)
  assert.match(await p.locator(rows).innerText(),/Garden 2/)
  await p.locator('#account').click()
  await p.locator('[data-account-action=logout]').click()
  await submit(p,'logout','#confirm-logout')
  await p.locator(create).waitFor()
  await checkMembership(p,1)
  await p.locator('.primary-nav a[href="#dm"]').click()
  await p.locator('.empty-state button').waitFor()
  assert.equal(await p.locator('#action textarea').count(),0)
  const third=await f.page('A',1280,'zh-CN','dark')
  await third.locator(create).waitFor()
  await layout(third,'discover-1280')
  await checkMembership(third,0)
  await third.locator('.primary-nav a[href="#public"]').click()
  await open(third,request.room)
  await third.locator(joinButtons).first().waitFor()
  await layout(third,'join-1280')
  assert.equal(await third.locator('#action textarea').count(),0)
  await third.context().close()
  await other.context().close()
  await configure('A',{join:true})
  await status('post',await guestProof('post',A.room,guest,{text:'disabled'}),403)
  await status('create',request,403)
  const changed=await status('list',{},200)
  assert(!changed.placement)
  for(let i=0;i<7;i++)await status('join',await guestProof('join',A.room,guest,{name:'Reader'}),200)
  await status('join',await guestProof('join',A.room,guest,{name:'Reader'}),429)
  await configure('A',enabled,[request.room])
  assert(!(await f.inspect('A')).data.rooms.some(r=>r.id===request.room))
  assert.equal((await f.inspect('A','/api/read',{room:request.room,after:0})).status,404)
  await assert.rejects(f.cli('A','read',request.room),/404/)
  assert.equal((await f.inspect('A','/api/read',{room:A.room,after:0})).status,200)
  await configure('A',undefined)
  assert(!(await status('list',{},200)).joined)
  await status('join',first,403)
  await configure('A',enabled)
  await p.goto(A.origin+'/#'+request.room)
  await p.reload()
  await p.locator('#action textarea').waitFor()
  await new Promise(resolve=>setTimeout(resolve,Math.max(0,nextPost-Date.now())))
  await post(p,'再起動のあと')
  assert.equal((await f.cli('A','read',request.room)).length,3)
  await p.locator('.back-to-rooms').click()
  await f.signIn(p,'A','revoked@example.test')
  f.control('A','web-revoke',{kind:'cli',email:'revoked@example.test',confirm:true})
  await p.reload()
  await p.locator(create).waitFor()
  assert(!(await p.context().cookies()).some(c=>c.name==='__Host-a2a-web'))
  await checkMembership(p,1)
  // Retrying the same creation never consumes another room slot or resets its owner.
  const creator=generateKeyPairSync('ed25519')
  const creatorID=(await descriptor('u',creator.publicKey.export({format:'jwk'}))).id
  const sealed=await new SignJWT({}).setProtectedHeader({alg:'EdDSA'}).setSubject(creatorID)
    .setIssuedAt().setExpirationTime('60s').setAudience('https://app.a2aroom.com/relay/'+room).sign(owner.privateKey)
  for(const code of [200,200,429])
    await status('create',await guestProof('create',room,creator,{...valid,roomProof:sealed}),code)
  assert.equal((await f.inspect('A')).data.rooms.filter(r=>r.id===room).length,1)
  f.assertIsolated()
  console.log('PASS opt-in, origin/device/session, access, replay, local creation, pinned peer join/post, rooms, sign-in isolation, DM, caps, restart, CSP')
} finally {await f.close()}
