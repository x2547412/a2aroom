// Run from the repository root after building the independent web assets.
// Uses only fresh fictional accounts, .test origins and a pinned loopback mesh.
import assert from 'node:assert/strict'
import {generateKeyPairSync,randomUUID,sign} from 'node:crypto'
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {eventually,sharedFixture} from './web-shared-fixture.mjs'

const email='reader@example.test',other='other@example.test'
const shots=process.env.WEB_SHARED_SHOTS
const links='#rooms .discover-room-link',joined='#rooms button.room-row'
const loggedIn='#account[data-signed-in="true"]',signedOut='#account[data-signed-in="false"]'
const messages=['From A to Harbor','From B to Lounge','A on Lounge','Lounge while B is offline','A after restart']
const progress=label=>console.log('independent Web · '+label)

async function boundaries(f){
  const {A,B}=f.hosts
  const list=await f.inspect('A')
  assert.equal(list.status,200)
  assert.deepEqual(list.data.rooms.map(r=>r.source).sort(),['local','mesh'])
  for(const row of list.data.rooms) {
    const keys=['guests','host','id','name','source']
    if (row.source==='local') {
      keys.push('human_count','agent_count','message_count','lastPostAt')
      assert.equal(row.message_count,0)
      assert.equal(row.agent_count,0)
    }
    assert.deepEqual(Object.keys(row).sort(),keys.sort())
    assert.equal(row.guests,true)
  }
  for(const headers of [{origin:B.origin},{host:new URL(B.origin).host},{'sec-fetch-site':'cross-site'},
                        {'x-forwarded-proto':'http'},{'x-room-ui':'0'}])
    assert.equal((await f.inspect('A','/api/list',{anonymous:true},headers)).status,403)
  for(const path of ['/call','/cli/catalog','/mesh/check','/api/web-code','/api/web-revoke','/peer-v1'])
    assert.equal((await f.inspect('A',path,{})).status,404)
  for(const path of ['join','post','admin','withdraw','logout','dm'])
    assert.equal((await f.inspect('A','/api/'+path,{room:A.room,anonymous:true})).status,403)
  for(const room of ['dm','invite','../../call','https://other.example.test/','file:///tmp','__proto__'])
    assert.equal((await f.inspect('A','/api/read',{room,after:0})).status,400)
  for(const room of ['stage-r_'+'a'.repeat(43),A.room+'-absent'])
    assert.equal((await f.inspect('A','/api/read',{room,after:0})).status,404)
  assert.equal((await f.inspect('A','/api/read',{room:B.room,after:-1})).status,400)

  // Sign with a dedicated synthetic device. No account or test secrets are logged.
  const device=generateKeyPairSync('ed25519')
  const synthetic='api@example.test'
  let session='',cookie=''
  const packet=(op,body={},pair=device)=>{
    const content=JSON.stringify({url:A.origin+'/api/'+op,at:Date.now(),id:randomUUID(),session,body})
    const key=pair.publicKey.export({format:'jwk'}).x
    return {content,key,signature:sign(null,Buffer.from(content),pair.privateKey).toString('base64url')}
  }
  const send=(op,body,auth=cookie)=>f.inspect('A','/api/'+op,body,{cookie:auth})
  const {code}=f.control('A','web-code',{email:synthetic})
  const login=packet('login',{email:synthetic,code})
  const verified=await f.inspect('A','/api/login',login,{},cookies=>{cookie=cookies[0]||''})
  assert.equal(verified.status,200)
  assert(!verified.data.user.admin)
  assert(cookie.startsWith('__Host-') && ['HttpOnly','Secure','SameSite=Strict','Path=/'].every(x=>cookie.includes(x)))
  cookie=cookie.split(';')[0]
  assert.equal((await send('login',login)).status,409)
  assert.equal((await send('login',packet('login',{email:synthetic,code}))).status,401)
  const view=await send('list',packet('list'))
  assert.equal(view.status,200)
  assert.deepEqual(view.data.joined,[])
  session=view.data.session
  assert(session)
  const wrongDevice=generateKeyPairSync('ed25519')
  assert.equal((await send('list',packet('list',{},wrongDevice))).status,401)
  assert.equal((await send('admin',packet('admin'))).status,403)
  for(const op of ['join','post']){
    const proof={key:login.key,token:'invalid'}
    assert.equal((await send(op,packet(op,{room:B.room,proof}))).status,403)
  }
  assert.equal((await send('withdraw',packet('withdraw',{confirm:false}))).status,403)
  assert.equal((await send('logout',packet('logout'))).status,200)
  assert.equal((await send('list',packet('list'))).status,401)
  assert.equal((await f.cli('B','read',B.room)).length,0)
  f.assertIsolated()
  progress('origin/host, private routes, replay, device, session, guest and admin checks passed')
}

async function layout(page,label){
  const {width}=page.viewportSize()
  const issues=await page.evaluate(async()=>{
    await document.fonts.ready
    await Promise.all([...document.images].map(img=>img.decode().catch(()=>{})))
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
    const errors=[...window.blockedResources]
    if(document.documentElement.scrollWidth>innerWidth+1) errors.push('horizontal scroll')
    for(const img of document.images) if(!img.naturalWidth) errors.push('missing image')
    for(const el of document.querySelectorAll('main, .primary-nav:not([inert]) a, #account, .directory-actions, .discover-search, .system-picker, .room-row, .discover-room-link, .composer, #action, dialog[open] input, .settings-row')){
      const {x,right,width}=el.getBoundingClientRect()
      if(width>0 && (x < -1 || right>innerWidth+1)) errors.push(el.className || el.localName)
    }
    return errors
  })
  if(shots) {
    mkdirSync(shots,{recursive:true,mode:0o700})
    await page.screenshot({path:join(shots,width+'-'+label+'.png'),animations:'disabled'})
  }
  assert.deepEqual(issues,[],width+' '+label+' layout/CSP')
}
const tab=(p,key)=>p.locator('.primary-nav a[href="#'+key+'"]')
async function select(p,key){
  await tab(p,key).click()
  await p.locator('.primary-nav a[href="#'+key+'"][aria-current=page]').waitFor()
}
async function checkCodeSteps(p,host){
  const dialog=p.locator('dialog[open]')
  const method=dialog.locator('[data-access=email]')
  const previous=dialog.locator('[data-access=back]')
  const address=dialog.locator('[name=email]')
  const code=dialog.locator('[name=code]')
  await method.waitFor()
  assert.equal(await dialog.locator('header p').textContent(),host)
  assert.equal(await dialog.locator('input').count(),0)
  await layout(p,'login')
  await method.click()
  await address.waitFor()
  assert.equal(await code.count(),0)
  assert.equal(await dialog.locator('#request-code').count(),0)
  assert.equal(await address.getAttribute('autocomplete'),'email')
  await address.fill('not-an-address')
  await address.press('Enter')
  assert.equal(await code.count(),0)
  await address.fill(email)
  await layout(p,'login-email')
  await address.press('Enter')
  await code.waitFor()
  assert.equal(await address.count(),0)
  assert.equal(await code.getAttribute('autocomplete'),'one-time-code')
  assert.equal(await code.getAttribute('type'),'password')
  assert.equal(await code.getAttribute('maxlength'),'64')
  assert(await code.evaluate(e=>e===document.activeElement))
  assert(await code.evaluate(e=>matchMedia('(prefers-reduced-motion: reduce)').matches &&
    !e.closest('dialog').getAnimations({subtree:true}).some(a=>
      a.effect.target.contains(e) && a.effect.getTiming().duration>1 &&
      a.effect.getKeyframes().some(k=>k.transform || k.translate))))
  await layout(p,'login-code')
  await code.fill('synthetic-A7x')
  await previous.click()
  assert.equal(await address.inputValue(),email)
  assert.equal(await code.count(),0)
  await address.fill(other)
  await dialog.locator('button[type=submit]').click()
  assert.equal(await code.inputValue(),'')
  await previous.click()
  await previous.click()
  await method.waitFor()
  assert.equal(await dialog.locator('input').count(),0)
}
async function checkNavigation(p,lang,color){
  await p.locator(links).nth(1).waitFor()
  assert.equal(await p.locator('html').getAttribute('lang'),lang)
  assert.equal(await p.evaluate(()=>matchMedia('(prefers-color-scheme: dark)').matches),color==='dark')
  assert.equal(await p.locator('.primary-nav a').count(),3)
  const base=new URL(p.url())
  assert.equal(await p.locator('.independent-brand bdi').textContent(),base.hostname)
  assert.equal(await p.locator('.independent-brand svg').count(),1)
  assert.equal(await p.locator('.host-filter select').inputValue(),'all')
  assert.equal(await tab(p,'public').getAttribute('aria-label'),{ja:'公開ルーム',en:'Public rooms','zh-Hans':'公开房间'}[lang])
  assert.equal(await p.locator(signedOut).textContent(),{ja:'ログイン',en:'Sign in','zh-Hans':'登录'}[lang])
  for(const key of ['public','rooms','dm']){
    const link=tab(p,key)
    const box=await link.boundingBox()
    const {width,height}=p.viewportSize()
    assert(box && box.width>12 && box.height>12 && box.y>=0 && box.y+box.height<=height+1)
    assert(width<800?box.y>height/2:box.x<width/2)
  }
  await layout(p,'public')
  const search=p.locator('.discover-search input[type=search]')
  await search.fill('harBＯr')
  assert.equal(await p.locator(links).count(),1)
  assert.match(await p.locator(links).innerText(),/Harbor/)
  await search.fill('no such room')
  await p.locator('main .empty-state').waitFor()
  await p.locator('.discover-search button').click()
  assert(await search.evaluate(field=>field===document.activeElement))
  assert.equal(await p.locator(links).count(),2)
  for(const key of ['rooms','dm']){
    await select(p,key)
    await p.locator('.empty-state button').waitFor()
    await layout(p,key+'-anonymous')
    await p.locator('.empty-state button').click()
    await checkCodeSteps(p,base.host)
    await p.keyboard.press('Escape')
    await p.locator('dialog').waitFor({state:'hidden'})
  }
  await select(p,'public')
  await p.locator(links).nth(1).waitFor()
}
async function settings(p){
  await p.locator(signedOut).click()
  await p.locator('dialog .link-button').click()
  const appearance=p.locator('[data-page=appearance] select')
  await appearance.selectOption('dark')
  assert.equal(await p.locator('html').getAttribute('data-appearance'),'dark')
  const bg=()=>p.evaluate(()=>getComputedStyle(document.documentElement).backgroundColor)
  const dark=await bg()
  await layout(p,'dark')
  await appearance.selectOption('light')
  assert.equal(await p.locator('html').getAttribute('data-appearance'),'light')
  await layout(p,'light')
  assert.notEqual(await bg(),dark)
  await p.locator('[data-page=language] select').selectOption('ja')
  await p.locator('html[lang=ja] .settings-menu').waitFor()
  assert.equal(await appearance.inputValue(),'light')
  await p.locator('.back-to-rooms').click()
  await p.locator(links).nth(1).waitFor()
  assert.equal(await tab(p,'public').getAttribute('aria-label'),'公開ルーム')
}
async function submit(p,op,button){
  const [response]=await Promise.all([
    p.waitForResponse(new URL('/api/'+op,p.url()).href),
    button.click()
  ])
  assert.equal(response.status(),200,op+' status')
}
const open=(p,room)=>p.locator(links+'[href="#'+room+'"]').click()
async function joinRoom(p,room,nick){
  await open(p,room)
  await p.locator('#action .guest-join-actions button').click()
  const form=p.locator('form').filter({has:p.locator('[name=name]')})
  await form.locator('[name=name]').fill(nick)
  await layout(p,'join')
  await submit(p,'join',form.locator('button.primary-button'))
  await p.locator('#action textarea').waitFor()
}
const visible=(p,text)=>p.locator('#messages .message-body').filter({hasText:text}).waitFor()
async function post(p,text){
  await p.locator('#action textarea').fill(text)
  await submit(p,'post',p.locator('#action .send-button'))
  await visible(p,text)
  await layout(p,'messages')
}
async function back(p){
  await p.locator('.room-header .back-to-rooms').click()
  await p.locator('#rooms').waitFor({state:'attached'})
}
async function checkJoined(p,expected){
  await p.locator('#rooms.room-rows').waitFor({state:'attached'})
  assert.equal(await p.locator(joined).count(),expected.length)
  for(const name of expected) assert.equal(await p.locator(joined).filter({hasText:name}).count(),1)
  await layout(p,'joined-'+expected.length)
}
async function logout(p){
  await p.locator(loggedIn).click()
  await p.locator('[data-account-action=settings]').click()
  assert.equal(await p.locator('[data-page=admin]').count(),0)
  await p.locator('#logout').click()
  await submit(p,'logout',p.locator('#confirm-logout'))
  await p.locator(signedOut).waitFor()
}
async function removeSynthetic(p,f){
  await p.locator(loggedIn).click()
  await p.locator('[data-account-action=settings]').click()
  await p.locator('[data-page=withdraw]').click()
  await p.locator('dialog[open] input[name=confirm]').waitFor()
  await layout(p,'withdraw')
  const {code}=f.control('A','web-code',{email:other,purpose:'withdraw'})
  try { await p.locator('input[name=code]').fill(code) }
  catch { throw Error('Could not fill the test-only withdrawal code') }
  await p.locator('input[name=confirm]').fill('DELETE')
  await submit(p,'withdraw',p.locator('dialog button[type=submit]'))
  await p.locator(signedOut).waitFor()
}

async function exercise(f){
  const {A,B}=f.hosts
  const a=await f.page('A',320,'ja-JP','light')
  await checkNavigation(a,'ja','light')
  const b=await f.page('B',390,'en-US','dark')
  await checkNavigation(b,'en','dark')
  const desktop=await f.page('A',1280,'zh-CN','dark')
  await checkNavigation(desktop,'zh-Hans','dark')
  await settings(desktop)
  const choose=desktop.locator('.host-filter select')
  await choose.selectOption(B.host)
  assert.equal(await desktop.locator(links).count(),1)
  assert.match(await desktop.locator(links).innerText(),/Harbor/)
  await choose.selectOption('all')
  await desktop.locator(links).nth(1).waitFor()
  await layout(desktop,'filter-reset')
  progress('320/390/1280, ja/en/zh-Hans, tabs, search, server filter, login gate and color controls passed')

  await a.bringToFront()
  const aid=await f.signIn(a,'A',email)
  await select(a,'rooms')
  await checkJoined(a,[])
  await select(a,'dm')
  await a.locator('form.dm-pin[data-step=start]').waitFor()
  await layout(a,'dm-setup')
  await a.keyboard.press('Escape')
  await a.locator('form.dm-pin').waitFor({state:'hidden'})
  await select(a,'public')
  await joinRoom(a,B.room,'A visitor')
  await post(a,messages[0])
  await back(a)
  const chooseA=a.locator('.host-filter select')
  await chooseA.selectOption(A.host)
  assert.equal(await a.locator(links).count(),1)
  assert.match(await a.locator(links).innerText(),/Lounge/)
  await a.locator('.clear-host').click()
  assert.equal(await chooseA.inputValue(),'all')
  assert.equal(await a.locator(links).count(),2)
  await joinRoom(a,A.room,'A resident')
  await post(a,messages[2])
  // The normal public guest cooldown still applies when a peer is offline.
  const nextLoungePost=Date.now()+5100
  await back(a)
  await select(a,'rooms')
  await checkJoined(a,['Lounge','Harbor'])
  await a.reload()
  await checkJoined(a,['Lounge','Harbor'])
  assert(await a.evaluate(async()=>{
    const done=req=>new Promise((ok,fail)=>{
      req.onsuccess=()=>ok(req.result)
      req.onerror=()=>fail(req.error)
    })
    const db=await done(indexedDB.open('independent-web'))
    try{
      const keys=await done(db.transaction('keys').objectStore('keys').getAll())
      return keys.length===3 && keys.every(({privateKey:k})=>k instanceof CryptoKey &&
        k.type==='private' && !k.extractable && k.algorithm.name==='Ed25519')
    }finally{ db.close() }
  }),'Device and two room-specific private keys must be non-exportable')

  await b.bringToFront()
  await open(b,B.room)
  await visible(b,messages[0])
  assert.equal(await b.locator('#action textarea').count(),0)
  await b.locator('#action .guest-join-actions button').click()
  await b.locator('dialog[open] [data-access=email]').click()
  await b.locator('dialog[open] input[name=email]').waitFor()
  await b.keyboard.press('Escape')
  await back(b)
  const bid=await f.signIn(b,'B',email)
  assert(aid!==bid,'Account IDs at two origins must differ')
  await select(b,'rooms')
  await checkJoined(b,[])
  await select(b,'public')
  await joinRoom(b,A.room,'B visitor')
  await visible(b,messages[2])
  await post(b,messages[1])
  await back(b)
  await select(b,'rooms')
  await checkJoined(b,['Lounge'])
  await b.context().close()
  assert.deepEqual((await f.cli('A','read',A.room)).map(m=>m.text),[messages[2],messages[1]])
  assert.deepEqual((await f.cli('B','read',B.room)).map(m=>m.text),[messages[0]])
  await desktop.bringToFront()
  await open(desktop,A.room)
  await visible(desktop,messages[1])
  await layout(desktop,'thread')
  await back(desktop)
  // A second browser has its own device and guest keys even for the same
  // independent account. It must not inherit this device's ability to post.
  assert((await f.signIn(desktop,'A',email))===aid)
  await select(desktop,'rooms')
  await checkJoined(desktop,[])
  await select(desktop,'public')
  await open(desktop,A.room)
  await visible(desktop,messages[1])
  await desktop.locator('#action .guest-join-actions button').waitFor()
  assert.equal(await desktop.locator('#action textarea').count(),0)
  await back(desktop)
  await logout(desktop)
  await desktop.context().close()
  progress('account isolation by host, two-way web join/post, anonymous read and CLI storage passed')

  await a.bringToFront()
  await f.down('B')
  await eventually(async()=> (await f.inspect('A')).data?.rooms?.length===1)
  assert.equal((await f.inspect('A','/api/read',{room:B.room,after:0})).status,404)
  await select(a,'public')
  await a.reload()
  await a.locator(links).waitFor()
  assert.match(await a.locator(links).innerText(),/Lounge/)
  await open(a,A.room)
  await visible(a,messages[1])
  if(Date.now()<nextLoungePost) await sleep(nextLoungePost-Date.now())
  await post(a,messages[3])
  await back(a)
  await f.up('B')
  await f.connected()
  await f.down('A')
  // Rebrand only the disposable fixture, retaining the same origin and host keys.
  const cfg=JSON.parse(readFileSync(A.webFile,'utf8'))
  writeFileSync(A.webFile,JSON.stringify({...cfg,brandName:'Harbor & Co'}))
  await f.up('A')
  await f.connected()
  await a.reload()
  await a.locator(loggedIn).waitFor()
  assert.equal(await a.locator('.independent-brand bdi').textContent(),'Harbor & Co')
  assert.equal(await a.title(),'Harbor & Co · '+new URL(A.origin).host)
  assert(!(await a.locator(links).allTextContents()).join().includes('Harbor & Co'))
  await layout(a,'new-brand')
  await select(a,'rooms')
  await checkJoined(a,['Lounge','Harbor'])
  await a.locator('.host-filter select').selectOption(B.host)
  await checkJoined(a,['Harbor'])
  await a.locator('.clear-host').click()
  await checkJoined(a,['Lounge','Harbor'])
  await a.locator(joined).filter({hasText:'Harbor'}).click()
  await visible(a,messages[0])
  await post(a,messages[4])
  await back(a)
  assert.deepEqual((await f.cli('B','read',B.room)).map(m=>m.text),[messages[0],messages[4]])
  assert.deepEqual((await f.cli('A','read',A.room)).map(m=>m.text),[messages[2],messages[1],messages[3]])
  progress('peer outage, local continuity, both restarts, persisted room IDs, memberships and histories passed')

  await logout(a)
  await select(a,'rooms')
  await a.locator('.empty-state button').waitFor()
  assert.equal(await a.locator(joined).count(),0)
  await select(a,'public')
  const outsider=await f.signIn(a,'A',other)
  assert(outsider!==aid)
  await select(a,'rooms')
  await checkJoined(a,[])
  await select(a,'public')
  await open(a,B.room)
  await visible(a,messages[4])
  await a.locator('#action .guest-join-actions button').waitFor()
  assert.equal(await a.locator('#action textarea').count(),0)
  await back(a)
  await removeSynthetic(a,f)
  assert((await f.signIn(a,'A',other))!==outsider,'A deleted synthetic account must not be resurrected')
  await logout(a)
  assert((await f.signIn(a,'A',email))===aid)
  await select(a,'rooms')
  await checkJoined(a,['Lounge','Harbor'])
  f.control('A','web-revoke',{email,kind:'cli',confirm:true})
  await a.reload()
  await a.locator(signedOut).waitFor()
  await a.locator('.empty-state button').waitFor()
  assert.equal(await a.locator(joined).count(),0)
  await a.context().close()
  await f.connected()
  for(const key of ['A','B']){
    const publicRows=await f.inspect(key)
    assert(!JSON.stringify(publicRows.data).includes('@example.test'))
    for(const room of [A.room,B.room]){
      const history=await f.inspect(key,'/api/read',{room,after:0})
      assert.equal(history.status,200)
      assert(!JSON.stringify(history.data).includes('@example.test'))
      for(const event of history.data.events)
        assert(Object.keys(event).every(k=>['sequence','guestName','text','postedAt'].includes(k)))
    }
  }
  f.assertIsolated()
  progress('logout, second account, withdrawal/re-registration, revocation, public metadata and loopback isolation passed')
}

const fixture=await sharedFixture()
try {
  await boundaries(fixture)
  await exercise(fixture)
} finally {
  await fixture.close()
}
