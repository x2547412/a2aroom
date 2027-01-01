// Three local trusted storage hosts. No production resources, users or DNS.
import assert from 'node:assert/strict'
import {generateKeyPairSync,randomUUID,sign} from 'node:crypto'
import {join} from 'node:path'
import {readFileSync,writeFileSync} from 'node:fs'
import {sharedFixture,eventually} from './web-shared-fixture.mjs'
import {request} from './link.mjs'
import {replicaCommand} from './replica-command.mjs'
import {signEvent} from './replica-store.mjs'
import {replicaBinding} from './web-guest.mjs'
import {mint} from '../staging/mesh.js'

const visits=process.argv.includes('--visit')
const f=await sharedFixture({replicas:true,visits})
const local=(name,...args)=>{
  const {h,root}=f.hosts[name]
  return replicaCommand({h,args,dir:join(root,'device'),save:(path,data)=>writeFileSync(path,JSON.stringify(data),{mode:0o600})})
}
const title='Shared in three places'
const input='#action textarea'
const link=p=>p.locator('#rooms .discover-room-link').filter({hasText:title})
const text=(p,t)=>p.locator('#messages .message-body').filter({hasText:t})
const screen=async(p,name)=>{
  assert.deepEqual(await p.evaluate(()=>window.blockedResources),[])
  assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1 &&
    [...document.querySelectorAll('dialog[open] .modal,.composer,.chat-panel,#rooms,.replica-pin')]
      .every(e=>e.scrollWidth<=e.clientWidth+1 && e.getBoundingClientRect().right<=innerWidth+1)),name)
  if(process.env.WEB_DM_SHOTS)await p.screenshot({animations:'disabled',path:join(process.env.WEB_DM_SHOTS,name+'.png')})
}
async function reader(name,width,locale,theme,account){
  const p=await f.page(name,width,locale,theme)
  await p.locator('#account[data-signed-in="false"]').waitFor()
  assert.equal(await link(p).count(),0)
  await f.signIn(p,name,account+'@example.test')
  await link(p).waitFor()
  await link(p).click()
  return p
}
async function joinRoom(p,name){
  await p.locator('#action .guest-join-actions button').click()
  assert.equal(await p.locator('.replica-pin').count(),3)
  assert.deepEqual((await p.locator('.replica-pin').allTextContents()).sort(),Object.values(f.hosts).map(h=>h.host).sort())
  await p.locator('dialog [name=name]').fill(name)
  await screen(p,'join-'+p.viewportSize().width)
  await p.locator('dialog button.primary-button').click()
  await p.locator(input).waitFor()
}
async function forbidden(room,hosts){
  const A=f.hosts.A
  const device=generateKeyPairSync('ed25519')
  const key=device.publicKey.export({format:'jwk'}).x
  let session='',cookie=''
  function packet(op,body){
    const content=JSON.stringify({url:A.origin+'/api/'+op,id:randomUUID(),at:Date.now(),body,session})
    return {key,content,signature:sign(null,Buffer.from(content),device.privateKey).toString('base64url')}
  }
  const call=p=>f.inspect('A','/api/replica',p,{cookie})
  const read={room,action:'read'}
  assert.equal((await call(packet('replica',read))).status,401)
  const email='approval@example.test'
  const {code}=f.control('A','web-code',{email})
  const login=await f.inspect('A','/api/login',packet('login',{email,code}),{},c=>{cookie=c[0].split(';')[0]})
  assert.equal(login.status,200)
  assert.equal((await call(packet('replica',read))).status,403)
  session=(await f.inspect('A','/api/list',packet('list',{}),{cookie})).data.session
  const req=packet('replica',read)
  assert.equal((await call(req)).status,200)
  assert.equal((await call(req)).status,409)
  for(const action of ['place','close','remove','write','open','hide','list','storage']){
    assert.equal((await call(packet('replica',{action,room}))).status,403)
  }
  for(const target of [A.room,'https://elsewhere.invalid','../admin','private']){
    assert.equal((await call(packet('replica',{action:'read',room:target}))).status,400)
  }
  const guest=await mint('u')
  for(const action of ['join','post']){
    const token=await signEvent(guest.privateKey,room,hosts,action,'test')
    const binding=sign(null,Buffer.from(replicaBinding(A.origin,session,action==='join'?'unrelated':key,token)),
      {key:guest.privateKey,format:'jwk'}).toString('base64url')
    assert.equal((await call(packet('replica',{action,room,token,binding}))).status,403)
  }
  f.control('A','web-revoke',{email,kind:'cli',confirm:true})
  assert.equal((await call(packet('replica',read))).status,401)
  console.log('PASS anonymous, missing session, replay, wrong browser binding, foreign room, unjoined writes, owner actions and revoked account rejected')
}
async function routeTest(room){
  const a=await reader('A',320,'ja','dark','first')
  const b=await reader('B',390,'zh-CN','light','second')
  const c=await reader('C',1200,'en','light','observer')
  const route=(p,name)=>p.locator('[data-route='+name+']')
  const open=async(p,peer)=>{
    await p.locator('[data-replica-route]').click()
    if(peer){
      await route(p,'site').selectOption(f.hosts[peer].host)
      assert.equal(await route(p,'link').getAttribute('href'),f.hosts[peer].origin+'/#replica-'+room)
    }
  }
  const send=async(p,line)=>{
    await p.locator('dialog[open]').waitFor({state:'detached'})
    await p.locator(input).click()
    await p.locator(input).fill(line)
    assert.equal(await p.locator(input).inputValue(),line)
    await p.locator('#action .send-button').click()
    await text(p,line).waitFor()
  }
  const check=async(p,name)=>{
    await route(p,name).or(p.locator('dialog [role=alert]')).waitFor()
    assert.equal(await p.locator('dialog [role=alert]').count(),0,name)
  }
  await joinRoom(a,'River')
  await send(a,'Before the outage')
  await text(c,'Before the outage').waitFor()
  await open(b,'A')
  await route(b,'request').click()
  await check(b,'output')
  const requestCode=await route(b,'output').inputValue()
  await screen(b,'visit-request-390')
  await open(a,'B')
  await route(a,'input').fill(requestCode)
  assert(await route(a,'grant').isDisabled())
  await a.locator('.storage-consent input').check()
  await screen(a,'visit-consent-320')
  await route(a,'grant').click()
  await check(a,'output')
  const grant=await route(a,'output').inputValue()
  await a.keyboard.press('Escape')
  await open(c,'A')
  await route(c,'request').click()
  await check(c,'output')
  await route(c,'input').fill(grant)
  await route(c,'accept').click()
  await c.locator('dialog [role=alert]').waitFor()
  await c.keyboard.press('Escape')
  await route(b,'input').fill(grant)
  let attempts=0
  const intercept=async r=>{
    if(JSON.parse(r.request().postDataJSON().content).body.action==='acceptVisit' && ++attempts===1)
      await r.abort('failed')
    else await r.continue()
  }
  await b.route('**/api/replica',intercept)
  try{
    await route(b,'accept').click()
    await b.locator('dialog [role=alert]').waitFor()
    assert.equal(attempts,1)
    assert.equal(await b.locator(input).count(),0)
    await route(b,'accept').click()
    await b.locator(input).waitFor()
    assert.equal(attempts,2)
  }finally{await b.unroute('**/api/replica',intercept)}
  console.log('PASS interrupted activation retains its device key, no automatic retry, explicit completion')
  await b.reload()
  await b.locator(input).waitFor()
  assert.equal(await b.locator('[data-replica-close],[data-storage-review]').count(),0)
  await f.down('A')
  await new Promise(resolve=>setTimeout(resolve,5100))
  await send(b,'After the outage')
  await text(c,'After the outage').waitFor()
  await screen(c,'visit-survivor-1200')
  const {events}=await local('B','read',room)
  assert.equal(events.length,2)
  assert.equal(events[0].member,events[1].member)
  assert(events.every(e=>e.author==='River'))
  await open(b)
  await route(b,'end').click()
  await route(b,'confirm-end').click()
  await b.locator(input).waitFor({state:'detached'})
  await f.up('A')
  await f.connected()
  await a.reload()
  await text(a,'After the outage').waitFor()
  await a.locator(input).waitFor()
  assert.deepEqual((await local('A','read',room)).events,events)
  for(const n of ['A','B','C'])
    assert.equal(readFileSync(join(f.hosts[n].root,'replica.guard'),'utf8')[32],'^')
  await f.down('B')
  await f.up('B')
  await f.connected()
  assert.deepEqual((await local('B','read',room)).events,events)
  await b.reload()
  await text(b,'After the outage').waitFor()
  assert.equal(await b.locator(input).count(),0)
  console.log('PASS all copies retain the visit storage floor and restarting the alternate preserves history without reactivating access')
  for(const n of ['A','B','C']){
    const anonymous=(await f.inspect(n)).data
    assert(!JSON.stringify(anonymous).includes(grant) && !JSON.stringify(anonymous).includes(room))
  }
  f.assertIsolated()
  console.log('PASS two independent logins, explicit approval, wrong destination refused, same author and signed history after outage, end and recovery')
}
try{
  // A catalog can converge through an indirect path before all storage
  // links are up. Wait on the read-only placement check, never retry create.
  const {h}=f.hosts.A
  await eventually(async()=>{
    try{
      const ids=await request(h.mesh,{action:'replica',room:'place'},{'X-Local-Key':h.key})
      assert.deepEqual(ids,Object.values(f.hosts).map(n=>n.host).sort())
      return true
    }catch(err){if(err.message!=='503')throw err;return false}
  })
  const {room,durable}=await local('A','create',title)
  assert.equal(durable,3)
  await forbidden(room,(await local('B','read',room)).hosts)
  for(const n of ['A','B','C']){
    assert(!(await f.inspect(n)).data.rooms.some(r=>r.name===title))
    assert.equal((await f.inspect(n,'/api/read',{room:'replica-'+room,after:0})).status,400)
  }
  if(visits)await routeTest(room)
  else{
  await f.down('A')
  const b=await reader('B',320,'ja','dark','bob')
  const c=await reader('C',1100,'en','light','cara')
  await joinRoom(b,'Bob')
  await joinRoom(c,'Cara')
  const one='#1 plain text only'
  await b.evaluate(()=>{
    const send=window.fetch.bind(window)
    window.savedResponses=[]
    window.fetch=async(url,options)=>{
      const posting=url==='/api/replica' && JSON.parse(JSON.parse(options.body).content).body.action==='post'
      if(posting && window.simulateLostRequest)throw Error('No route')
      const result=await send(url,options)
      if(posting){
        window.savedResponses.push(result.status)
        await result.body.cancel()
        throw Error('Lost reply')
      }
      return result
    }
  })
  await b.locator(input).fill(one)
  await b.locator('#action .send-button').click()
  await b.locator('#action [role=alert]').waitFor()
  assert.deepEqual(await b.evaluate(()=>window.savedResponses),[200])
  await b.locator('#action .send-button').click()
  await text(b,one).waitFor()
  await text(c,one).waitFor()
  assert.deepEqual(await b.evaluate(()=>window.savedResponses),[200])
  assert.equal(await b.locator(input).inputValue(),'')
  const two='From the other survivor'
  await c.locator(input).fill(two)
  await c.locator('#action .send-button').click()
  await text(b,two).waitFor()
  assert.equal(await b.locator('.message-row.own').count(),1)
  await screen(b,'survivors-320')
  await screen(c,'survivors-1100')
  for(const [page,label] of [[b,'会話内を検索'],[c,'Search conversation']]){
    await page.getByRole('button',{name:label,exact:true}).click()
    const query=page.locator('.thread-search input')
    await query.fill('＃１')
    const selected=page.locator('#messages [data-search-hit] .message-body')
    await selected.filter({hasText:one}).waitFor()
    await query.fill('survivor')
    await selected.filter({hasText:two}).waitFor()
    assert(!page.url().includes('survivor'))
    await query.press('Escape')
    await query.waitFor({state:'detached'})
    assert.equal(await selected.count(),0)
  }
  console.log('PASS local search follows signed event IDs, full-width query, Escape and no query in the URL')
  await b.evaluate(()=>{window.simulateLostRequest=true})
  await b.locator(input).fill('Never transmitted')
  await b.locator('#action .send-button').click()
  await b.locator('#action [role=alert]').waitFor()
  await b.locator('#action .send-button').click()
  const forget=b.locator('[data-forget-replica]')
  await forget.waitFor()
  await b.keyboard.press('Escape')
  await forget.waitFor({state:'detached'})
  await b.locator('#action .send-button').click()
  await forget.click()
  await forget.waitFor({state:'detached'})
  const remaining=await b.evaluate(async()=>{
    const all=req=>new Promise((ok,fail)=>{req.onsuccess=()=>ok(req.result);req.onerror=()=>fail(req.error)})
    const db=await all(indexedDB.open('independent-web'))
    const keys=await all(db.transaction('keys').objectStore('keys').getAllKeys())
    db.close()
    return keys.some(k=>Array.isArray(k) && k[1]?.startsWith('replica-pending:'))
  })
  assert(!remaining)
  assert.equal(await b.locator(input).inputValue(),'Never transmitted')
  await b.locator(input).fill('')
  assert.equal((await local('C','read',room)).events.length,2)
  console.log('PASS lost request, keep and explicitly forget local receipt without discarding draft or resubmitting')
  await c.reload()
  await c.locator(input).waitFor()
  await c.locator('.room-header .back-to-rooms').click()
  await c.locator('.primary-nav a[href="#rooms"]').click()
  await c.locator('#rooms button.room-row').filter({hasText:title}).click()
  await text(c,two).waitFor()
  console.log('PASS owner down, two independent Web origins, disclosed storage, membership, bidirectional posts, literal #1, uncertain receipt deduplication, Rooms and reload')
  await f.down('C')
  await b.locator(input).waitFor({state:'detached'})
  await text(b,two).waitFor({state:'detached'})
  await assert.rejects(local('B','read',room),/503/)
  await f.up('A')
  await eventually(async()=>{try{return (await local('A','read',room)).events.length===2}catch{return false}})
  const records=(await local('A','read',room)).events
  assert.deepEqual(records.map(e=>e.text),[one,two])
  const a=await reader('A',390,'zh-CN','dark','al')
  await text(a,two).waitFor()
  assert.equal(await a.locator(input).count(),0)
  await screen(a,'returned-390')
  await text(b,one).waitFor()
  // A removed actor still has to review storage of their anti-replay
  // markers. A pending local receipt must not require another write.
  await b.locator(input).fill('Unsent when removed')
  await b.locator('#action .send-button').click()
  await b.locator('#action [role=alert]').waitFor()
  await local('A','remove',room,records[0].member)
  await b.locator(input).waitFor({state:'detached'})
  await text(b,one).waitFor({state:'detached'})
  await text(b,two).waitFor()
  const review=b.locator('[data-storage-review]')
  await review.click()
  await forget.waitFor()
  await b.keyboard.press('Escape')
  await forget.waitFor({state:'detached'})
  await review.click()
  await forget.click()
  await forget.waitFor({state:'detached'})
  await review.click()
  await b.locator('dialog .storage-review button.outline-button:enabled').waitFor()
  await b.keyboard.press('Escape')
  assert.equal(await b.locator(input).count(),0)
  assert.deepEqual(await b.evaluate(()=>window.savedResponses),[200])
  console.log('PASS removed participant may keep or forget an uncertain receipt for storage review without resubmission or rejoining')
  await f.up('C')
  await f.connected()
  await text(c,two).waitFor()
  await text(c,one).waitFor({state:'detached'})
  await local('A','close',room)
  for(const p of [a,b,c])await text(p,two).waitFor({state:'detached'})
  f.assertIsolated()
  console.log('PASS minority fail-closed, original host recovery, signed removal, stale member suppression, closure, three separate browser contexts, no external connections')
  }
}finally{await f.close()}
