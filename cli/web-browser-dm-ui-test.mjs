// Browser guests on one isolated loopback server. No mail, production accounts,
// real passkeys or public rooms are used for the conversation.
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {randomUUID} from 'node:crypto'
import {writeFileSync} from 'node:fs'
import {sharedFixture} from './web-shared-fixture.mjs'
import {setupPIN} from './web-pin-fixture.mjs'

const f=await sharedFixture()
const {A}=f.hosts
async function open(width,dark){
  const p=await f.page('A',width,'ja',dark?'dark':'light')
  const cdp=await p.context().newCDPSession(p)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',transport:'internal',
    hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true}})
  await p.locator('.primary-nav a[href="#dm"]').click()
  return p
}

const marker='fictional-'+randomUUID().slice(0,8)+'-'
const start='[data-guest-dm=start]', contact='.inbox-heading button.toolbar-button', policy='[data-guest-dm=incoming]'
const sender='.composer textarea',row='.room-row',preview='.dm-preview'
const create='.directory-actions a[href="#create"]'
async function idle(p){
  await p.locator(contact).waitFor()
  assert.equal(await p.locator(start+', form.dm-pin, dialog[open]').count(),0)
  assert.equal(await p.locator('.empty-state [role=status]').textContent(),'まだDMはありません。')
  await p.locator('.empty-state small').waitFor()
  await layout(p)
  if(process.env.WEB_DM_SHOTS)await p.screenshot({animations:'disabled',path:process.env.WEB_DM_SHOTS+'/lazy-host-'+p.viewportSize().width+'.png'})
  const search=p.getByRole('searchbox')
  await search.fill('draft')
  await p.getByRole('button',{name:'検索をクリア'}).click()
  await p.locator(create).click()
  const to=p.getByLabel('相手のユーザーネーム')
  assert.equal(await to.getAttribute('placeholder'),'@username')
  for(const address of ['bad!', '@name@another.invalid', '@dm_'+'a'.repeat(24), '@u_'+'b'.repeat(43), '@name@@']){
    await to.fill(address)
    await p.locator('dialog textarea').fill(marker)
    assert(await p.locator('dialog button[type=submit]').isDisabled())
  }
  await to.fill('@short-name')
  assert(await p.locator('dialog button[type=submit]').isEnabled())
  await to.fill('invalid!')
  await p.locator('dialog textarea').fill(marker)
  assert(await p.locator('dialog button[type=submit]').isDisabled())
  await p.keyboard.press('Escape')
  await p.locator('dialog[open]').waitFor({state:'hidden'})
  await p.reload()
  await p.locator(contact).waitFor()
  await noKeys(p)
}
async function noKeys(p){
  assert.deepEqual(await p.evaluate(async()=>(await indexedDB.databases()).map(x=>x.name)
    .filter(n=>n==='a2aroom-mls'||n.startsWith('independent-dm-mls:'))),[])
}
async function entry(p){
  await p.locator('.empty-state button').click()
  const id=await p.locator('dialog .profile-handle button span').textContent()
  assert.match(id,/^@[a-z0-9-]{3,32}@/)
  assert.equal(id.split('@')[2],new URL(p.url()).host.replace(/^app\.a2aroom\.com$/,'a2aroom.com'))
  assert.equal(await p.locator('dialog textarea[readonly]').count(),0)
  await layout(p)
  if(process.env.WEB_DM_SHOTS)await p.screenshot({animations:'disabled',path:process.env.WEB_DM_SHOTS+'/username-host.png'})
  assert.equal(await p.locator(policy).isChecked(),false)
  await p.locator(policy).click()
  await p.locator('dialog[open]').waitFor({state:'hidden'})
  return id
}
async function layout(p){
  assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1 &&
    [...document.querySelectorAll('dialog[open] .modal,.composer,.chat-scroll,.inbox')].every(e=>{
      const r=e.getBoundingClientRect()
      return r.left>=-1 && r.right<=innerWidth+1
    })))
}
const seen=(p,n)=>p.locator('.chat-inner .message-body').filter({hasText:marker+n}).first().waitFor()
async function post(p,n){
  await p.locator(sender).fill(marker+n)
  await p.locator('.composer .send-button').click()
  await seen(p,n)
}
try{
  assert(!(await f.inspect('A')).data.browserGuestDM)
  await f.down('A')
  writeFileSync(A.webFile,JSON.stringify({origin:A.origin,port:A.port,passkeySignup:true,browserGuestDM:true}),{mode:0o600})
  await f.up('A')
  await f.connected()
  const a=await open(320,true),b=await open(390,false)
  const requests=[],actions=[]
  for(const p of [a,b])p.on('request',r=>{
    requests.push(r.postData()||'')
    if(new URL(r.url()).pathname==='/api/browser-dm')actions.push(JSON.parse(r.postDataJSON().content).body.action)
  })
  await Promise.all([idle(a),idle(b)])
  const enables=()=>actions.filter(action=>action==='enable').length
  assert.equal(enables(),0)
  const second=await entry(b)
  await b.reload()
  await b.locator(contact).click()
  assert.equal(await b.locator('dialog .profile-handle button span').textContent(),second)
  assert(await b.locator(policy).isChecked())
  await b.keyboard.press('Escape')
  await b.locator('dialog[open]').waitFor({state:'hidden'})
  await a.locator(create).click()
  await a.locator('dialog input').fill(second)
  await a.locator('dialog textarea').fill(marker+1)
  await layout(a)
  await noKeys(a)
  assert.equal(enables(),1)
  await a.keyboard.press('Escape')
  await a.locator('dialog[open]').waitFor({state:'hidden'})
  await noKeys(a)
  console.log('PASS idle visit, search, wrong site and obsolete IDs, draft, cancel and reload without DM keys or registration')
  await a.locator(create).click()
  await a.locator('dialog input').fill(second)
  await a.locator('dialog textarea').fill(marker+1)
  if(process.env.WEB_DM_SHOTS)await a.screenshot({animations:'disabled',path:process.env.WEB_DM_SHOTS+'/compose-host.png'})
  const submit=a.locator('dialog button[type=submit]')
  // Only fail the first setup request. A failed setup must not consume the draft.
  await a.route('**/api/browser-dm', r=>r.fulfill({status:503,body:''}),{times:1})
  await submit.click()
  await a.locator('dialog [role=alert]').waitFor()
  assert.equal(await a.locator('dialog input').inputValue(),second)
  assert.equal(await a.locator('dialog textarea').inputValue(),marker+1)
  assert(await submit.isEnabled())
  assert.equal(await b.locator(row).count(),0)
  await submit.click()
  await seen(a,1)
  assert(!/@(dm|g|u)_/.test(await a.locator('body').innerText()))
  assert.equal(await a.locator('.chat-inner .message-body').filter({hasText:marker+1}).count(),1)
  console.log('PASS setup failure preserves recipient and message, manual retry sends exactly once')
  assert.equal(enables(),2)
  console.log('PASS username on demand and first send without an extra activation step')
  await b.locator(preview).filter({hasText:marker}).waitFor()
  await b.locator(row).click()
  await seen(b,1)
  assert.equal(await b.locator(sender).count(),0)
  for(let n=2;n<=5;n++){await delay(550);await post(a,n)}
  await seen(b,5)
  await a.locator(sender).waitFor({state:'hidden'})
  await layout(a)
  await b.locator('.dm-consent button').click()
  await post(b,6)
  await seen(a,6)
  await a.reload()
  await a.locator(preview).filter({hasText:marker+6}).waitFor()
  assert.equal(await a.locator(start).count(),0)
  await layout(a)
  console.log('PASS opt-in, five before approval, reply, reload and encrypted preview')
  await a.locator('#account[data-signed-in=false]').click()
  await a.locator('[data-passkey=signup]').click()
  await a.locator('[data-guest-dm=transfer]').waitFor()
  await layout(a)
  await a.locator('[data-guest-dm=transfer]').click()
  await a.locator('form.dm-pin[data-step=start]').waitFor()
  assert.equal(await a.locator(row).count(),0)
  await setupPIN(a)
  await a.locator(preview).filter({hasText:marker+6}).waitFor()
  await a.locator(row).click()
  await seen(a,1)
  await post(a,7)
  await seen(b,7)
  assert(!requests.some(text=>text.includes(marker)))
  await b.locator('button[aria-label="通報とブロック"]').click()
  await b.getByText('この会話を通報',{exact:true}).click()
  await b.getByText('通報する',{exact:true}).click()
  await b.getByText('通報を受け付けました。',{exact:true}).waitFor()
  await b.getByText('ブロック',{exact:true}).click()
  await b.locator(contact).waitFor()
  await b.locator(row).waitFor({state:'detached'})
  f.assertIsolated()
  console.log('PASS explicit passkey transfer, PIN, same conversation, report and block')
} finally {await f.close()}
