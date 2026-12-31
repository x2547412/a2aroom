// Local HTTPS + real WebAuthn via a disposable Chromium authenticator.
// No credentials, email, or traffic to real sites.
import assert from 'node:assert/strict'
import {sharedFixture} from './web-shared-fixture.mjs'
import {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'

const f=await sharedFixture()
const message='synthetic-'+randomUUID()
const account='alice@example.test'
const errors=[]
const root=f.hosts.A.root
const a=await f.page('A',320,'en','dark')
const b=await f.page('A',390,'ja','light')
const d=await f.page('A',1280,'zh-CN','light')
const c=await f.page('A',390,'en','dark')
for(const p of [a,b,c,d]){
  p.on('request',r=>{if(r.postDataBuffer()?.includes(message))errors.push('plaintext')})
  p.on('response',r=>{if(r.status()>=400) console.log(new URL(r.url()).pathname.split('/')[1],r.status())})
}
async function go(p,hash) {
  await p.evaluate(hash=>{location.hash=hash},hash)
}
async function security(p) {
  await go(p,'settings')
  await p.locator('[data-page=security]').click()
  await p.locator('[data-page=recovery]').waitFor()
  assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
}
async function enable(p) {
  await go(p,'dm')
  await p.locator('.independent-dm .empty-state .primary-button').click()
  await p.locator('.inbox-heading button.toolbar-button').click()
  const handle=await p.locator('dialog textarea[readonly]').inputValue()
  await p.keyboard.press('Escape')
  await p.locator('dialog').waitFor({state:'detached'})
  return handle
}
async function login(p){
  await p.locator('#account[data-signed-in=false]').click()
  const [response]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/api/access') &&
    JSON.parse(r.request().postDataJSON().content).body.action==='sign'),p.locator('[data-passkey=login]').click()])
  assert.equal(response.status(),200)
  return (await response.json()).user
}
async function logout(p){
  await go(p,'public')
  await p.locator('#account').click()
  await p.locator('[data-account-action=logout]').click()
  await p.locator('#confirm-logout').click()
  await p.locator('#account[data-signed-in="false"]').waitFor()
}
async function restore(p,pin) {
  await p.locator('[data-vault] [name=pin]').fill(pin)
  await p.locator('[data-vault] button[type=submit]').click()
}
try{
  const session=await a.context().newCDPSession(a)
  await session.send('WebAuthn.enable')
  await session.send('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',transport:'internal',
    hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true}})
  const id=await f.signIn(a,'A',account,true)
  await security(a)
  await a.locator('[data-passkey=manage]').click()
  await a.getByRole('button',{name:'Remove sign-in passkey'}).waitFor()
  await logout(a)
  const user=await login(a)
  assert.equal(user.id,id)
  assert.equal(user.admin,false)
  await a.locator('#account[data-signed-in=true]').waitFor()
  console.log('PASS independent passkey registration, discoverable login, CLI admin not inherited')
  await f.signIn(b,'A','bob@example.test')
  await enable(a)
  const bob=await enable(b)
  await a.locator('.directory-actions a[href="#create"]').click()
  await a.locator('dialog input').fill(bob)
  await a.locator('dialog textarea').fill(message)
  await a.locator('dialog button[type=submit]').click()
  await b.locator('.dm-preview').filter({hasText:message}).waitFor()
  await b.locator('.independent-dm .room-row').click()
  await b.locator('.dm-consent button').click()
  await b.locator('.composer textarea').waitFor()
  await a.locator('.composer textarea').waitFor()
  await security(a)
  await a.locator('[data-page=recovery]').click()
  await a.locator('[data-save-history]').click()
  const pin='6351'
  await a.locator('[data-vault] [name=pin]').fill(pin)
  await a.locator('[data-vault] [name=again]').fill(pin)
  await a.locator('[data-vault] button[type=submit]').click()
  await a.locator('[data-vault] [role=status]').waitFor()
  assert.equal(await a.locator('[data-vault] [role=status]').innerText(),'History saved.')
  assert.equal(await f.signIn(d,'A',account),id)
  await security(d)
  await d.locator('[data-page=recovery]').click()
  await restore(d,'1111')
  await d.locator('[data-vault] [role=status]').waitFor()
  assert.equal(await d.locator('body').getByText(message).count(),0)
  await restore(d,pin)
  await d.locator('[data-vault] summary').click()
  await d.getByText(message).waitFor()
  assert.equal(await d.locator('.composer').count(),0)
  assert.equal(await d.locator('[data-save-history]').count(),0)
  assert(await d.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await f.signIn(c,'A','charlie@example.test')
  await security(c)
  await c.locator('[data-page=recovery]').click()
  await c.getByText('Save history on the original device first.').waitFor()
  assert.equal(await c.locator('[name=pin]').count(),0)
  const inspect=()=>{
    const db=new DatabaseSync(root+'/web-auth.sqlite',{readOnly:true})
    try {
      const rows=db.prepare('SELECT * FROM local_vault').all()
      assert(!JSON.stringify(rows).includes(message))
      return rows.length
    } finally{db.close()}
  }
  assert.equal(inspect(),1)
  let pending=false
  await d.route('**/api/dm',async route=>{
    const body=JSON.parse(route.request().postDataJSON().content).body
    if(body.path.startsWith('link-log/')){
      const db=new DatabaseSync(root+'/web-auth.sqlite',{readOnly:true})
      try{
        pending=db.prepare('SELECT COUNT(*) n FROM local_prepared').get().n===1 &&
          db.prepare('SELECT COUNT(*) n FROM web_dm_restore').get().n===0
      } finally {db.close()}
    }
    await route.continue()
  })
  await d.locator('[data-link-dm]').click()
  await d.locator('.independent-dm .room-row').click()
  assert(pending)
  await d.locator('.composer textarea').fill(message+' linked')
  await d.locator('.composer .send-button').click()
  await b.locator('.chat-inner').getByText(message+' linked').waitFor()
  await b.locator('.composer textarea').fill(message+' peer')
  await b.locator('.composer .send-button').click()
  await d.locator('.chat-inner').getByText(message+' peer').waitFor()
  await go(a,'dm')
  await a.locator('.independent-dm .room-row').click()
  await a.locator('.chat-inner').getByText(message+' peer').waitFor()
  await a.locator('.chat-inner').getByText(message+' linked').waitFor()
  await a.locator('.composer textarea').fill(message+' primary')
  await a.locator('.composer .send-button').click()
  await d.locator('.chat-inner').getByText(message+' primary').waitFor()
  console.log('PASS external MLS join, replies on linked, original and peer devices')
  await security(d)
  await d.getByText('此浏览器保存了关联的私信密钥。').waitFor()
  await go(d,'dm')
  await d.locator('.independent-dm .room-row').click()
  await d.locator('.composer textarea').waitFor()
  assert.deepEqual(errors,[])
  console.log('PASS real DM ciphertext, PIN recovery on a different browser, invalid PIN and foreign account denied')
  f.control('A','web-revoke',{kind:'cli',email:account,confirm:true})
  assert.equal(inspect(),0)
  const retired=new DatabaseSync(root+'/web-auth.sqlite',{readOnly:true})
  for(const table of ['local_rooms','local_prepared','web_dm_restore','login_credentials','local_resume','local_share'])
    assert.equal(retired.prepare('SELECT COUNT(*) n FROM '+table).get().n,0)
  retired.close()
  await d.locator('.composer textarea').waitFor({state:'detached'})
  assert(!await d.getByText(message).count())
  f.assertIsolated()
  console.log('PASS revocation removes PIN archive and both sessions')
}finally{await f.close()}
