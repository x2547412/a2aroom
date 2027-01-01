// Two live HTTPS origins, two pin-enabled peer hosts and separate browser
// contexts. No provider credentials, delivery services or production data.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {eventually,sharedFixture} from './web-shared-fixture.mjs'
import {setupPIN} from './web-pin-fixture.mjs'
import {directNetwork,validateDirect} from './dm-network.mjs'
const enabled='b'.repeat(32),pin={host:enabled,origin:'https://b.example.org'}
for(const origin of ['https://127.0.0.1','https://a2aroom.com','http://b.example.org','https://b.example.org/path','https://private.local'])
  assert.throws(()=>validateDirect([{...pin,origin}],[pin]))
assert.throws(()=>validateDirect([pin],[]))
const network=directNetwork({peers:[pin],directPreview:[pin]},'a'.repeat(32),'https://a.example.org')
assert(!network.accepts(enabled,undefined))
assert(!network.accepts(enabled,[pin.origin,'https://wrong.example.org']))
network.up({learned:true,host:enabled,directV1:true})
assert.deepEqual(network.list(),[])
network.stop()
console.log('PASS explicit pinned origins, asymmetric or missing permission and learned links rejected')
const marker='private-'+randomUUID()
const pause=process.argv.includes('--pause')
const linked=process.argv.includes('--linked')
assert(!(pause && linked),'Run one direct scenario at a time')
const f=await sharedFixture({direct:true,directPause:pause,directLinked:pause || linked})
const failures=[]
const item=(page,name)=>page.locator('[data-direct='+name+']')
const chat='.chat-inner .message-body'
const field='.composer textarea'
const openDB=name=>new DatabaseSync(join(f.hosts[name].root,'web-auth.sqlite'),{readOnly:true})
// Use the synthetic browser's existing non-exportable signing key. All
// credentials and request envelopes stay inside this isolated browser.
async function probe(page,op='peers',group) {
  return page.evaluate(async({op,group})=>{
    const get=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})
    const db=await get(indexedDB.open('independent-web',1))
    const {key,privateKey}=await get(db.transaction('keys').objectStore('keys').get('device'))
    db.close()
    async function packet(path,body,session=''){
      const content=JSON.stringify({url:location.origin+path,id:crypto.randomUUID(),at:Date.now(),body,session})
      const sig=await crypto.subtle.sign('Ed25519',privateKey,new TextEncoder().encode(content))
      return JSON.stringify({key,content,signature:btoa(String.fromCharCode(...new Uint8Array(sig)))
        .replaceAll('+','-').replaceAll('/','_').replaceAll('=','')})
    }
    const request=(path,body)=>fetch(path,{method:'POST',body,headers:{'content-type':'application/json','x-room-ui':'1'}})
    const list=await request('/api/list',await packet('/api/list',{}))
    if(!list.ok)return [list.status]
    const {session}=await list.json()
    const wire=await packet('/api/direct',{op,group},session)
    return [(await request('/api/direct',wire)).status,(await request('/api/direct',wire)).status]
  },{op,group})
}
async function account(name,email,width,lang,theme,original) {
  const page=await f.page(name,width,lang,theme)
  page.on('request',r=>{
    const body=r.postData()||''
    if((r.url()+body).includes(marker))failures.push('plaintext in HTTP request')
    if(r.url().endsWith('/api/direct') && (/snapshot|privateKey|@example\.test/.test(body)))failures.push('credentials in direct body')
  })
  page.on('response',async r=>{
    if(!r.url().includes('/api/'))return
    try{
      const data=await r.text()
      if(data.includes(marker))failures.push('plaintext in HTTP response')
      if(r.url().endsWith('/api/list') && data.includes('keyPackage'))failures.push('pair in catalog')
    }catch{/* document closed */}
  })
  const id=await f.signIn(page,name,email)
  await page.locator('.primary-nav a[href="#dm"]').click()
  await page.locator('form.dm-pin').waitFor()
  assert.equal(await item(page,'open').count(),0)
  assert.deepEqual(await probe(page),[403,409])
  if(original){
    assert.equal(id,original)
    const form=page.locator('form.dm-pin[data-step=restore]')
    const unlock=async pin=>{
      await form.locator('[name=pin]').fill(pin)
      await form.locator('button[type=submit]').click()
    }
    await unlock('1111')
    await form.locator('[role=alert]').waitFor()
    assert(!(await page.locator('body').innerText()).includes(marker))
    assert.deepEqual(await probe(page),[403,409])
    await unlock('8172')
  }else await setupPIN(page)
  await item(page,'open').waitFor()
  assert.deepEqual(await probe(page),[200,409])
  return {page,id}
}
async function layout(p,title){
  assert.deepEqual(await p.evaluate(()=>window.blockedResources),[])
  assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1 &&
    [...document.querySelectorAll('dialog[open] .modal,.direct-form,.chat-panel,.composer')].every(el=>
      el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().left>=-1 && el.getBoundingClientRect().right<=innerWidth+1)),title)
  if(process.env.WEB_DM_SHOTS)await p.screenshot({animations:'disabled',path:join(process.env.WEB_DM_SHOTS,title+'.png')})
}
async function background(p,hidden){
  await p.evaluate(value=>{
    if(value)Object.defineProperty(document,'hidden',{value:true,configurable:true})
    else delete document.hidden
    document.dispatchEvent(new Event('visibilitychange'))
  },hidden)
}
async function invite(a,b,switchApps=false){
  await item(a,'open').click()
  await item(a,'offer').click()
  const token=await item(a,'ticket').innerText()
  if(switchApps){
    await background(a,true)
    await item(a,'ticket').waitFor({state:'detached'})
    assert(!(await a.locator('body').textContent()).includes(token))
    await background(a,false)
    assert.equal(await item(a,'ticket').innerText(),token)
  }
  await item(b,'open').click()
  await item(b,'input').fill(token)
  await item(b,'match').click()
  return token.split('.')[0]
}
async function approve(p){
  assert(await item(p,'confirm').isDisabled())
  await p.locator('.direct-check input').first().check()
  if(pause)await p.locator('.direct-check input').nth(1).check()
  await item(p,'confirm').click()
  await item(p,'confirm').waitFor({state:'detached'})
}
async function send(p,suffix){
  await p.locator(field).fill(marker+suffix)
  await p.locator('.composer .send-button').click()
  await p.locator(chat).filter({hasText:marker+suffix}).waitFor()
}
async function openPair(a,b,shots){
  const group=await invite(a,b)
  const left=await item(a,'fingerprint').textContent()
  assert(left.length===71 && left===await item(b,'fingerprint').textContent())
  if(shots){await layout(a,'fingerprint-320');await layout(b,'fingerprint-1100')}
  await approve(a)
  assert.equal(await a.locator(field).count(),0)
  assert.deepEqual(await probe(a,'read',group),[403,409])
  for(const n of ['A','B']){
    const db=openDB(n)
    try{assert.equal(db.prepare('SELECT count(*) AS n FROM direct_cipher').get().n,0)}
    finally{db.close()}
  }
  await approve(b)
  for(const p of [a,b])await p.locator(field).waitFor()
  return group
}
async function linkedTest(){
  // Start with a real, accepted local DM. Only it is eligible for vault
  // recovery, never the cross-server sessions below.
  const email='original@example.test'
  const {page:a,id}=await account('A',email,320,'ja','dark')
  const {page:other,id:otherID}=await account('A','contact@example.test',1100,'en','light')
  const {page:b,id:remoteID}=await account('B',email,1100,'en','light')
  assert.equal(new Set([id,otherID,remoteID]).size,3)
  await other.locator('.inbox-heading button[aria-label="Your username"]').click()
  const handle=await other.locator('dialog .profile-handle button span').textContent()
  await other.keyboard.press('Escape')
  await a.locator('.directory-actions a[href="#create"]').click()
  await a.locator('dialog input').fill(handle)
  await a.locator('dialog textarea').fill(marker+'local')
  await a.locator('dialog button[type=submit]').click()
  await other.locator('.dm-preview').filter({hasText:marker+'local'}).waitFor()
  await other.locator('.independent-dm .room-row').click()
  await other.locator('.dm-consent button').click()
  await a.locator(field).waitFor()
  const countForUser=table=>{
    assert(['local_rooms','web_dm_restore'].includes(table))
    const db=openDB('A')
    try{
      const rows=table==='local_rooms'?'local_rooms JOIN local_vault USING(generation)':'web_dm_restore'
      return db.prepare('SELECT count(*) n FROM '+rows+' JOIN web_dm_devices USING(leaf) WHERE account=?').get(id).n
    }finally{db.close()}
  }
  await eventually(()=>countForUser('local_rooms')===1)
  await a.locator('.back-to-rooms').click()
  const first=await openPair(a,b,false)
  await send(b,'primary-only')
  await a.locator(chat).filter({hasText:marker+'primary-only'}).waitFor()
  const {page:d}=await account('A',email,390,'zh-CN','dark',id)
  assert.equal(countForUser('web_dm_restore'),1)
  await d.locator('.dm-preview').filter({hasText:marker+'local'}).waitFor()
  assert.equal(await d.locator('.directory-actions a[href="#create"]').count(),0)
  assert(!(await d.locator('body').innerText()).includes(marker+'primary-only'))
  assert.deepEqual(await probe(d,'status',first),[403,409])
  assert.deepEqual(await probe(d,'end',first),[403,409])
  await item(d,'open').click()
  const denied=d.waitForResponse(r=>r.url().endsWith('/api/direct') &&
    JSON.parse(r.request().postDataJSON().content).body.op==='offer')
  await item(d,'offer').click()
  assert.equal((await denied).status(),409)
  await d.locator('dialog [role=alert]').waitFor()
  await d.keyboard.press('Escape')
  await send(a,'still-live')
  await b.locator(chat).filter({hasText:marker+'still-live'}).waitFor()
  console.log('PASS distinct accounts by origin, real vault link, wrong PIN, foreign session and simultaneous offer denied')
  await a.locator('.back-to-rooms').click()
  await b.locator('dialog [role=alert]').waitFor()
  await b.keyboard.press('Escape')
  const next=await openPair(d,b,false)
  assert.notEqual(first,next)
  assert.equal(await item(d,'pause').count(),0)
  assert.deepEqual(await probe(a,'status',next),[403,409])
  assert.deepEqual(await probe(d,'status',first),[403,409])
  for(const p of [d,b])assert.equal(await p.locator(chat).count(),0)
  await send(d,'secondary')
  await b.locator(chat).filter({hasText:marker+'secondary'}).waitFor()
  await send(b,'new-reply')
  await d.locator(chat).filter({hasText:marker+'new-reply'}).waitFor()
  for(const p of [d,b])assert.equal(await p.locator(chat).count(),2)
  await layout(d,'linked-390')
  assert.equal(countForUser('local_rooms'),1)
  console.log('PASS linked browser uses a fresh two-party fingerprint ceremony and keys, no previous history, replies both ways')
  f.control('A','web-revoke',{email,kind:'cli',confirm:true})
  await d.locator(field).waitFor({state:'detached'})
  await b.locator(field).waitFor({state:'detached'})
  assert.equal(countForUser('web_dm_restore'),0)
  for(const p of [a,d])assert.deepEqual(await probe(p,'status',next),[401])
  for(const p of [a,d,b])assert(!(await p.locator('body').innerText()).includes(marker+'secondary'))
  assert.deepEqual(await probe(b,'status',next),[403,409])
  for(const name of ['A','B']){
    const db=openDB(name)
    try{assert.equal(db.prepare('SELECT count(*) n FROM direct_cipher').get().n,0)}
    finally{db.close()}
  }
  assert.deepEqual(failures,[])
  f.assertIsolated()
  console.log('PASS account revocation removes linked grant and both cipher stores, no plaintext transport or external access')
}
async function interruptTransition(page,action,op){
  let drops=0
  const path='**/api/direct'
  const fail=async route=>{
    if(JSON.parse(route.request().postDataJSON().content).body.op===op){
      drops++
      await route.abort('failed')
    }else await route.continue()
  }
  await page.route(path,fail)
  try{
    await item(page,action).click()
    await page.locator('.direct-form [role=alert]').waitFor()
    assert.equal(drops,1)
    assert(!(await page.locator('body').textContent()).includes(marker))
  }finally{await page.unroute(path,fail)}
  await page.reload()
  await item(page,'open').click()
  await item(page,'resume').waitFor()
}
async function pauseTest(){
  const {page:a}=await account('A','a@example.test',320,'ja','dark')
  const {page:b}=await account('B','b@example.test',1100,'en','light')
  const group=await openPair(a,b,true)
  await send(b,'before')
  await a.locator(chat).filter({hasText:marker+'before'}).waitFor()
  await layout(a,'pause-320')
  await a.route('**/api/direct',async route=>{
    if(JSON.parse(route.request().postDataJSON().content).body.op==='pause')
      await new Promise(resolve=>setTimeout(resolve,5300))
    await route.continue()
  })
  await item(a,'pause').click()
  await item(a,'open').waitFor()
  await a.unroute('**/api/direct')
  assert(!(await a.locator('body').textContent()).includes(marker))
  await a.context().setOffline(true)
  try{
    await send(b,'during')
    await send(b,'offline')
    await item(b,'pause').click()
    await item(b,'open').waitFor()
  }finally{await a.context().setOffline(false)}
  await a.reload()
  await item(a,'open').waitFor()
  await item(a,'open').click()
  await item(a,'resume').waitFor()
  assert(!(await a.locator('body').textContent()).includes(marker))
  await layout(a,'resume-320')
  assert.deepEqual(await probe(a,'read',group),[403,409])
  await interruptTransition(a,'resume','challenge')
  await item(a,'resume').click()
  for(const suffix of ['before','during','offline'])
    await a.locator(chat).filter({hasText:marker+suffix}).waitFor()
  assert.equal(await a.locator(chat).count(),3)
  assert.deepEqual(await probe(a,'challenge',group),[403,409])
  await send(a,'after')
  await item(b,'open').click()
  await item(b,'resume').click()
  await b.locator(chat).filter({hasText:marker+'after'}).waitFor()
  assert.equal(await b.locator(chat).count(),4)
  await item(b,'pause').click()
  await item(b,'open').click()
  await interruptTransition(b,'discard','end')
  await item(b,'discard').click()
  await item(b,'open').waitFor()
  await a.locator('dialog [role=alert]').waitFor()
  for(const n of ['A','B']){
    const db=openDB(n)
    try{assert.equal(db.prepare('SELECT count(*) n FROM direct_cipher').get().n,0)}
    finally{db.close()}
  }
  assert.deepEqual(failures,[])
  f.assertIsolated()
  console.log('PASS explicit dual consent, slow pause, real offline browser, dual pause, dropped challenge and discard retry, reload, single resume, 2 messages delivered, reply, discard and empty stores')
}
try{
  if(linked)await linkedTest()
  else if(pause)await pauseTest()
  else{
  const {page:a}=await account('A','a@example.test',320,'ja','dark')
  const {page:b}=await account('B','b@example.test',1100,'en','light')
  // A failed home poll unmounts DirectSession. Recovery must return to
  // the inbox, even if the server is back before its peer connection.
  await item(b,'open').click()
  await item(b,'offer').waitFor()
  let reopened=false
  const detect=r=>{
    if(r.url().endsWith('/api/direct') && JSON.parse(r.postDataJSON().content).body.op==='peers')reopened=true
  }
  b.on('request',detect)
  const offline=Promise.withResolvers()
  const interrupt=async route=>{
    if(JSON.parse(route.request().postDataJSON().content).body.path!=='home')return route.continue()
    await route.fulfill({status:502,body:''})
    offline.resolve()
  }
  await b.route('**/api/dm',interrupt)
  try{
    await Promise.race([offline.promise,b.waitForTimeout(8000).then(()=>{throw Error('Missing inbox poll')})])
    await b.locator('.direct-form').waitFor({state:'detached'})
  }finally{await b.unroute('**/api/dm',interrupt)}
  await item(b,'open').or(item(b,'offer')).waitFor()
  b.off('request',detect)
  assert(!reopened,'DirectSession reopened automatically after a failed inbox poll')
  assert(await item(b,'open').isVisible() && !await b.locator('dialog[open]').count())
  console.log('PASS failed inbox poll returns to inbox without reopening peer selection')
  const declined=await invite(a,b)
  assert.equal(await item(a,'fingerprint').textContent(),await item(b,'fingerprint').textContent())
  await a.locator('.direct-check input').check()
  await b.keyboard.press('Escape')
  await a.locator('dialog [role=alert]').waitFor({timeout:7000})
  assert.equal(await item(a,'confirm').count(),0)
  assert.equal(await item(a,'fingerprint').count(),0)
  assert.deepEqual(await probe(a,'status',declined),[403,409])
  await a.keyboard.press('Escape')
  console.log('PASS an unsigned fingerprint is dismissed when the other participant cancels')
  await invite(a,b)
  assert.equal(await item(a,'fingerprint').textContent(),await item(b,'fingerprint').textContent())
  // Simulate the server's expired invitation response while the user clicks
  // confirm. A stale checkbox must never cause a signature to be submitted.
  const release=Promise.withResolvers()
  const op=r=>r.url().endsWith('/api/direct') && JSON.parse(r.postDataJSON().content).body.op
  const checkConsent=r=>{if(op(r)==='confirm')failures.push('confirmation after denial')}
  a.on('request',checkConsent)
  const checking=a.waitForRequest(r=>op(r)==='status')
  await a.route('**/api/direct',async route=>{
    await release.promise
    await route.fulfill({status:403,body:''})
  },{times:1})
  try{
    await checking
    await a.locator('.direct-check input').check()
    await item(a,'confirm').click()
    assert(await item(a,'confirm').isDisabled())
  }finally{release.resolve()}
  for(const p of [a,b]){
    await p.locator('dialog [role=alert]').waitFor({timeout:7000})
    assert.equal(await item(p,'confirm').count(),0)
    await p.keyboard.press('Escape')
  }
  a.off('request',checkConsent)
  assert.deepEqual(failures,[])
  console.log('PASS simulated expiry during confirmation closes both dialogs without sending approval')
  const firstGroup=await invite(a,b,true)
  assert.equal(await item(a,'fingerprint').textContent(),await item(b,'fingerprint').textContent())
  await b.locator('.direct-check input').check()
  await background(b,true)
  await item(b,'fingerprint').waitFor({state:'detached'})
  await background(b,false)
  assert.equal(await item(b,'fingerprint').textContent(),await item(a,'fingerprint').textContent())
  assert(await item(b,'confirm').isDisabled())
  console.log('PASS unsigned invitation survives simulated app switch, same pairing and fresh explicit consent required')
  await Promise.all([approve(a),approve(b)])
  for(const p of [a,b])await p.locator(field).waitFor()
  await send(a,'0')
  await b.locator(chat).filter({hasText:marker+'0'}).waitFor()
  await f.down('B')
  await a.locator(field).waitFor({state:'detached'})
  await f.up('B')
  await f.connected()
  await b.locator(field).waitFor({state:'detached'})
  for(const p of [a,b]){
    assert(!(await p.locator('body').textContent()).includes(marker))
    assert.deepEqual(await probe(p,'status',firstGroup),[403,409])
    // A failed list refresh may have unmounted the inbox entirely. Wait
    // for the actual failure dialog or the clean inbox before pressing
    // Escape. The old session must be denied in either case.
    const ended=p.locator('dialog[open] [role=alert]')
    await ended.or(item(p,'open')).waitFor()
    if(await ended.isVisible())await p.keyboard.press('Escape')
    await item(p,'open').waitFor()
  }
  console.log('PASS simultaneous confirmations, peer restart, no resumed session or visible history, fresh consent required')
  const {page:lost}=await account('B','lost@example.test',390,'ja','dark')
  await openPair(a,lost,false)
  // A browser that disappears without a final authenticated "end" request.
  await lost.route('**/api/direct',r=>r.abort())
  await lost.close()
  await a.locator('dialog [role=alert]').waitFor({timeout:42000})
  for(const n of ['A','B']){
    const db=openDB(n)
    try{assert.equal(db.prepare('SELECT count(*) AS n FROM direct_cipher').get().n,0)}
    finally{db.close()}
  }
  await a.keyboard.press('Escape')
  console.log('PASS lost browser lease expires, peer polling cannot prolong the closed side, both ciphertext stores cleared')
  await openPair(a,b,false)
  await background(b,true)
  await b.locator(field).waitFor({state:'detached'})
  await background(b,false)
  await item(b,'open').waitFor()
  await a.locator('dialog [role=alert]').waitFor()
  await a.keyboard.press('Escape')
  console.log('PASS active chat does not resume after visibility loss')
  await openPair(a,b,true)
  await send(a,'1')
  await b.locator(chat).filter({hasText:marker+'1'}).waitFor()
  await send(b,'2')
  await a.locator(chat).filter({hasText:marker+'2'}).waitFor()
  for(const p of [a,b])assert.equal(await p.locator('.message-meta time').count(),2)
  await layout(a,'thread-320')
  await layout(b,'thread-1100')
  for(const n of ['A','B']){
    const db=openDB(n)
    try{
      const rows=db.prepare('SELECT * FROM direct_cipher').all()
      assert(rows.length===3 && !JSON.stringify(rows).includes(marker))
      assert.equal(db.prepare('SELECT count(*) AS n FROM web_dm_rooms').get().n,0)
      const {data}=await f.inspect(n)
      assert(!data.directPreview && data.rooms.length===2 && !JSON.stringify(data).includes(marker))
    }finally{db.close()}
  }
  console.log('PASS independent login, PIN, invite, matching fingerprints, no early chat, mutual approval, OpenMLS sends both ways and catalog isolation')
  await item(b,'block').click()
  await item(b,'deny').click()
  await item(b,'open').waitFor()
  await a.locator(field).waitFor({state:'detached'})
  await a.locator('dialog [role=alert]').waitFor()
  await a.keyboard.press('Escape')
  await invite(a,b)
  await b.locator('dialog [role=alert]').waitFor()
  await a.locator('dialog [role=alert]').waitFor()
  assert.equal(await item(b,'fingerprint').count(),0)
  await b.keyboard.press('Escape')
  await a.keyboard.press('Escape')
  console.log('PASS stored host-scoped block survives new group, nonce and conversation keys and closes both dialogs')
  const {page:c}=await account('B','c@example.test',390,'zh-CN','dark')
  const otherGroup=await openPair(a,c,false)
  assert.deepEqual(await probe(b,'status',otherGroup),[403,409])
  await send(a,'3')
  await c.locator(chat).filter({hasText:marker+'3'}).waitFor()
  await layout(c,'thread-390')
  assert(!(await c.locator('body').textContent()).includes(marker+'1'))
  f.control('B','web-revoke',{email:'c@example.test',kind:'cli',confirm:true})
  await c.locator(field).waitFor({state:'detached'})
  await a.locator(field).waitFor({state:'detached'})
  for(const p of [a,b,c])assert(!(await p.locator('body').textContent()).includes(marker))
  for(const n of ['A','B']){
    const db=openDB(n)
    try{assert.equal(db.prepare('SELECT count(*) n FROM direct_cipher').get().n,0)}
    finally{db.close()}
  }
  assert.deepEqual(failures,[])
  f.assertIsolated()
  console.log('PASS third account isolated, CLI revocation tears down both ends, no external requests, no CSP violations, JA EN ZH 320 390 1100')
  }
}finally{await f.close()}
