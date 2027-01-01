// Run after building the independent app. The shared fixture uses fresh
// loopback hosts, disallows external connections and removes all test data.
import assert from 'node:assert/strict'
import {setupPIN} from './web-pin-fixture.mjs'
import {randomUUID} from 'node:crypto'
import {readFileSync,readdirSync} from 'node:fs'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {sharedFixture} from './web-shared-fixture.mjs'

const marker='synthetic-DM-'+randomUUID()
const email='alice@example.test'
const requests=[]
const handlePattern=/^@[a-z0-9-]{3,32}@[^@]+$/
const contact='.inbox-heading button.toolbar-button'
const newDM='.directory-actions a[href="#create"]'
const dm='.primary-nav a[href="#dm"]'
const row='.independent-dm .room-row'
const chat='.chat-inner .message-body'
const address='dialog .profile-handle button span'
const outbox='.composer textarea'
const faults=[]
const f=await sharedFixture()

async function layout(page,title) {
  const report=await page.evaluate(()=>{
    const width=document.documentElement.clientWidth
    const elements=document.querySelectorAll('.independent-dm .inbox,dialog[open] .modal,.chat-panel,.composer,.dm-consent,.chat-scroll')
    return {csp:window.blockedResources,fit:document.documentElement.scrollWidth<=width+1 &&
      Array.from(elements).every(el=>el.scrollWidth<=el.clientWidth+1 &&
        el.getBoundingClientRect().left>=-1 && el.getBoundingClientRect().right<=width+1)}
  })
  assert.deepEqual(report.csp,[])
  assert(report.fit,'horizontal overflow at '+title)
  if(process.env.WEB_DM_SHOTS)await page.screenshot({animations:'disabled',path:join(process.env.WEB_DM_SHOTS,title+'.png')})
}

async function browser(host,user,width,language,theme,enabled=true) {
  const p=await f.page(host,width,language,theme)
  p.on('request',r=>{
    const path=new URL(r.url()).pathname,body=r.postData()||''
    if((body+r.url()).includes(marker))faults.push('plaintext in request')
    if(path!=='/api/dm' && (body+r.url()).includes('@dm_'))faults.push('contact outside DM route')
    if(path==='/api/dm'){
      const action=JSON.parse(JSON.parse(body).content).body
      requests.push(action.path.split('/')[0])
      if(action.path.startsWith('post/') && !action.body.cipher)faults.push('missing ciphertext')
    }
  })
  p.on('response',async r=>{
    const path=new URL(r.url()).pathname
    if(!path.startsWith('/api/') || r.status()!==200)return
    try {
      const wire=await r.text()
      if(wire.includes(marker))faults.push('plaintext in response')
      if(path!=='/api/dm' && wire.includes('@dm_'))faults.push('contact outside DM route')
    } catch { /* browser reloaded or closed */ }
  })
  const account=await f.signIn(p,host,user)
  await p.locator(dm).click()
  if(!enabled)return {p,account}
  await setupPIN(p)
  await p.locator(contact).click()
  await layout(p,language+'-contact-'+width)
  const handle=await p.locator(address).textContent()
  assert(handlePattern.test(handle))
  assert.equal(handle.split('@')[2],new URL(p.url()).host)
  assert.equal(await p.locator('dialog textarea[readonly]').count(),0)
  await p.keyboard.press('Escape')
  await p.locator('dialog').waitFor({state:'detached'})
  return {p,handle,account}
}
async function start(p,handle,label) {
  await p.locator(newDM).click()
  await p.locator('dialog input').fill(handle)
  await p.locator('dialog textarea').fill(marker+' '+label)
  await layout(p,'compose-'+label)
  await p.locator('dialog button[type=submit]').click()
}
async function seen(p,label) {
  await p.locator(chat).filter({hasText:marker+' '+label}).waitFor()
}
async function reply(p,label) {
  await p.locator(outbox).fill(marker+' '+label)
  await p.locator('.composer .send-button').click()
  await seen(p,label)
}
async function sealed(p,account) {
  return p.evaluate(async account=>{
    const name='independent-dm-mls:'+account
    if(!(await indexedDB.databases()).some(d=>d.name===name))return false
    function done(r){return new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})}
    const db=await done(indexedDB.open(name))
    try {
      const rows=await done(db.transaction('states').objectStore('states').getAll())
      return rows.length>0 && rows.every(r=>r.key instanceof CryptoKey &&
        r.key.algorithm.name==='AES-GCM' && !r.key.extractable && r.data instanceof ArrayBuffer &&
        Object.keys(r).sort().join()==='data,iv,key')
    } finally { db.close() }
  },account)
}
// Deterministically delay one real poll across a simulated visibility change.
// A stale poll may neither reveal its old preview nor lock the new client.
async function suspendedPoll(p) {
  let hold,release
  const held=new Promise(resolve=>{hold=resolve})
  const resume=new Promise(resolve=>{release=resolve})
  const url='**/api/dm'
  let first=true
  const delay=async route=>{
    if(!first)return route.continue()
    first=false
    hold()
    await resume
    await route.continue()
  }
  await p.route(url,delay)
  try {
    await Promise.race([held,p.waitForRequest(request=>request.url().endsWith('/api/dm'))])
    await p.evaluate(()=>{
      Object.defineProperty(document,'hidden',{value:true,configurable:true})
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await p.locator('.independent-dm .chat-panel').waitFor({state:'detached'})
    assert(!(await p.locator('body').innerText()).includes(marker))
    await p.evaluate(()=>{
      delete document.hidden
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await p.locator(row).filter({hasText:marker+' sixth'}).waitFor()
    const late=p.waitForResponse(r=>r.url().endsWith('/api/dm'))
    release()
    await late
    await p.locator(row).click()
    await seen(p,'sixth')
  } finally {
    release()
    await p.unroute(url,delay)
  }
}
async function logout(p) {
  await p.locator('#account').click()
  await p.locator('[data-account-action=logout]').click()
  await p.locator('#confirm-logout').click()
  await p.locator('#account[data-signed-in="false"]').waitFor()
  assert(!(await p.locator('body').innerText()).includes(marker))
}
async function serverState(handles) {
  for(const name of ['A','B']) {
    const {root}=f.hosts[name]
    const catalog=await f.inspect(name)
    assert.equal(catalog.status,200)
    const body=JSON.stringify(catalog.data)
    assert(!body.includes(marker)&&handles.every(h=>!body.includes(h)))
    for(const file of readdirSync(root).filter(n=>n.startsWith('web-auth.sqlite'))) {
      assert(!readFileSync(join(root,file)).includes(Buffer.from(marker)))
    }
  }
  const db=new DatabaseSync(join(f.hosts.A.root,'web-auth.sqlite'),{readOnly:true})
  try {
    assert.equal(db.prepare('SELECT count(*) n FROM joined').get().n,0)
    const messages=db.prepare('SELECT event FROM web_dm_events ORDER BY seq').all().map(row=>JSON.parse(row.event))
    assert.equal(messages.length,8)
    assert.equal(messages[0].action,'approve')
    assert(messages.slice(1).every(event=>event.action==='post'&&event.cipher&&!event.text))
  } finally { db.close() }
  assert.deepEqual(faults,[])
  f.assertIsolated()
}

try {
  const {p:a,handle:alice,account:first}=await browser('A',email,320,'en','dark')
  const {p:b,handle:bob,account:second}=await browser('A','bob@example.test',390,'ja','light')
  const {p:c,handle:third}=await browser('A','charlie@example.test',1100,'zh-CN','dark')
  assert.equal(new Set([alice,bob,third]).size,3)
  assert.equal(await c.locator('html').getAttribute('lang'),'zh-Hans')
  console.log('Three synthetic accounts enabled local OpenMLS DMs')
  await start(a,bob.slice(0,bob.lastIndexOf('@')),'first')
  await seen(a,'first')
  await b.locator('.dm-preview').filter({hasText:marker}).waitFor()
  await b.locator(row+' time').waitFor()
  await layout(b,'pending-list')
  await b.locator(row).click()
  await seen(b,'first')
  assert.equal(await b.locator(outbox).count(),0)
  await layout(b,'pending-incoming')
  await layout(a,'pending-outgoing')
  for(let n=2;n<5;n++)await reply(a,'msg'+n)
  // The proxy successfully accepted the fifth frame, then the connection
  // dropped before its receipt reached the app. Reading must not retry it.
  await a.evaluate(()=>{
    const original=window.fetch
    window.fetch=async(url,options)=>{
      const result=await original(url,options)
      if(url==='/api/dm' && result.ok && JSON.parse(JSON.parse(options.body).content).body.path.startsWith('post/')){
        window.fetch=original
        window.lostTestAck=true
        throw new TypeError('Simulated lost response')
      }
      return result
    }
  })
  await reply(a,'msg5')
  assert(await a.evaluate(()=>window.lostTestAck))
  await a.locator(outbox).waitFor({state:'detached'})
  await seen(b,'msg5')
  assert.equal(await b.locator(chat).count(),5)
  assert.equal(requests.filter(x=>x==='post').length,5)
  assert.equal(await c.locator(row).count(),0)
  assert(!(await c.locator('body').innerText()).includes(marker))
  await b.locator('.dm-consent button').click()
  await reply(b,'accepted')
  await seen(a,'accepted')
  await reply(a,'sixth')
  await seen(b,'sixth')
  await layout(a,'accepted')
  await layout(b,'received')
  assert(await sealed(a,first))
  assert(await sealed(b,second))
  await serverState([alice,bob,third])
  console.log('Five before consent, bidirectional afterward, sealed local records and no plaintext in requests or server state')
  await suspendedPoll(a)
  await b.locator('#post-8 .post-more').click()
  assert.equal(await b.locator('.post-actions .post-delete').count(),0)
  await b.locator('.post-emojis button').first().click()
  await a.locator('#post-8 .reaction-counts button').waitFor()
  await a.locator('#post-8 .post-more').click()
  await a.locator('.post-actions button').filter({hasText:'Reply'}).click()
  await reply(a,'quoted')
  await b.locator('.reply-context').waitFor()
  await a.locator('#post-10 .post-more').click()
  await a.locator('.post-actions button').filter({hasText:'Edit'}).click()
  await a.locator('.change-post textarea').fill(marker+' updated')
  await a.locator('.change-post [type=submit]').click()
  await seen(b,'updated')
  await layout(b,'quoted-edit')
  await a.locator('#post-10 .post-more').click()
  await a.locator('.post-delete').click()
  await a.locator('.change-post [type=submit]').click()
  await b.locator('#post-10 .post-deleted').waitFor()
  assert.equal(await b.locator('#post-10 .post-more').count(),0)
  assert.deepEqual(faults,[])
  console.log('PASS consent, peer edit exclusion, reaction, reply, edit and delete across two browser contexts')
  await a.reload()
  await a.locator(row).filter({hasText:'This message was deleted.'}).waitFor()
  await a.locator('.discover-search input').fill('nobody')
  assert.equal(await a.locator(row).count(),0)
  await a.locator('.discover-search input').fill(bob)
  await a.locator(row).click()
  await seen(a,'accepted')
  await a.locator('.back-to-rooms').click()
  await logout(a)
  const after=await f.signIn(a,'A',email)
  assert.equal(after,first)
  await a.locator(dm).click()
  await a.locator(row).filter({hasText:'This message was deleted.'}).waitFor()
  const {p:d}=await browser('A',email,390,'en','light',false)
  const form=d.locator('form.dm-pin[data-step=restore]')
  await form.locator('[name=pin]').fill('1111')
  await form.locator('button[type=submit]').click()
  await form.locator('[role=alert]').waitFor()
  assert(!(await d.locator('body').innerText()).includes(marker))
  assert.equal(await d.locator(row).count(),0)
  await form.locator('[name=pin]').fill('8172')
  await form.locator('button[type=submit]').click()
  await d.locator(row).click()
  await seen(d,'sixth')
  await d.locator('#post-10 .post-deleted').waitFor()
  assert(await sealed(d,first))
  await d.reload()
  await d.locator(row).waitFor()
  console.log('PASS automatic PIN backup, linked browser unlock, reload and deleted messages')
  const {p:e,handle:elsewhere,account:other}=await browser('B',email,390,'en','light')
  assert(first!==other && elsewhere!==alice)
  await e.locator(newDM).click()
  await e.locator('dialog input').fill(bob)
  await e.locator('dialog textarea').fill(marker+' cross-host')
  assert(await e.locator('dialog button[type=submit]').isDisabled())
  assert.equal(await e.locator(row).count(),0)
  await e.keyboard.press('Escape')
  console.log('Reload, search, logout, same-device restore, second-device PIN enforcement and domain separation passed')
  await a.locator(row).click()
  await seen(a,'sixth')
  await a.getByRole('button',{name:'Report and block'}).click()
  await a.getByRole('button',{name:'Report conversation'}).click()
  const [report]=await Promise.all([
    a.waitForRequest(req=>req.url().endsWith('/api/dm') &&
      JSON.parse(req.postDataJSON().content).body.path.startsWith('report/')),
    a.getByRole('button',{name:'Submit report'}).click(),
  ])
  assert.deepEqual(JSON.parse(report.postDataJSON().content).body.body,{})
  await a.getByText('Report submitted.').waitFor()
  await a.locator('dialog').getByRole('button',{name:'Block',exact:true}).click()
  await a.locator(contact).waitFor()
  await b.locator(contact).waitFor()
  assert.equal(await b.locator(row).count(),0)
  await start(b,alice,'blocked')
  await b.locator('dialog [role=alert]').waitFor()
  await b.keyboard.press('Escape')
  await a.locator('#account').click()
  // Open the account details before the settings route knows whether
  // this device is enrolled. The username must appear only once.
  await a.evaluate(()=>{
    const original=window.fetch
    const waiting=new Promise(resolve=>{
      window.resumeList=()=>{
        window.fetch=original
        delete window.resumeList
        resolve()
      }
    })
    window.fetch=async(url,options)=>{
      if(url==='/api/list')await waiting
      return original(url,options)
    }
  })
  try {
    await a.locator('[data-account-action=settings]').click()
    await a.locator('[data-page=external]').click()
    await a.locator('.settings-page p[role=status]').waitFor()
    assert.equal(await a.locator('.settings-page textarea').count(),0)
  } finally {await a.evaluate(()=>window.resumeList())}
  const username=a.locator('.settings-page .profile-handle button span')
  assert.equal(await username.textContent(),alice)
  assert.equal(await username.count(),1)
  assert.equal(await a.locator('.settings-page textarea').count(),0)
  await layout(a,'account-username')
  await a.locator('.back-to-rooms').click()
  await a.locator('[data-page=security]').click()
  await a.locator('.settings-page h2').waitFor()
  await a.locator('.back-to-rooms').click()
  await a.locator('[data-page=safety]').click()
  await a.locator('section[aria-labelledby=blocked-users] button').waitFor()
  await layout(a,'settings-privacy')
  await a.locator('section[aria-labelledby=blocked-users] button').click()
  await a.locator('section[aria-labelledby=blocked-users] p').waitFor()
  await a.locator('.back-to-rooms').click()
  await a.locator('.back-to-rooms').click()
  await a.locator(contact).waitFor()
  assert.equal(await a.locator(row).count(),0)
  await start(a,bob,'again')
  await seen(a,'again')
  assert.equal(await a.locator(chat).count(),1)
  await b.locator(row).filter({hasText:marker+' again'}).waitFor()
  f.control('A','web-revoke',{email,kind:'cli',confirm:true})
  await a.locator('#account[data-signed-in="false"]').waitFor()
  await b.locator(row).waitFor({state:'detached'})
  assert(!(await a.locator('body').innerText()).includes(marker))
  assert.equal(await c.locator(row).count(),0)
  await b.locator('#account').click()
  await b.locator('[data-account-action=settings]').click()
  await b.locator('[data-page=withdraw]').click()
  const {code}=f.control('A','web-code',{email:'bob@example.test',purpose:'withdraw'})
  try { await b.locator('dialog input[name=code]').fill(code) }
  catch { throw Error('Could not fill synthetic withdrawal code') }
  await b.locator('dialog input[name=confirm]').fill('DELETE')
  await b.locator('dialog button[type=submit]').click()
  await b.locator('#account[data-signed-in="false"]').waitFor()
  assert(await b.evaluate(async id=>!(await indexedDB.databases()).some(d=>['independent-dm-mls:'+id,'independent-dm-vault:'+id].includes(d.name)),second))
  assert(second!==await f.signIn(b,'A','bob@example.test'))
  await b.locator(dm).click()
  await b.locator('form.dm-pin[data-step=start]').waitFor()
  assert.equal(await b.locator(row).count(),0)
  for(const p of [a,b,c,d,e])assert.deepEqual(await p.evaluate(()=>window.blockedResources),[])
  assert.deepEqual(faults,[])
  f.assertIsolated()
  console.log('PASS independent DM browser: report without message, block, unblock with fresh history, active session revocation, withdrawal erasure and new account, 320/390/1100px, ja/en/zh-Hans')
} finally {
  await f.close()
}
