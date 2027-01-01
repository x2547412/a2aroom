// Two independent HTTPS origins, local synthetic data and a virtual passkey.
// No credentials or room proofs are logged or written to a fixture file.
import assert from 'node:assert/strict'
import {writeFileSync} from 'node:fs'
import {sharedFixture} from './web-shared-fixture.mjs'
const f=await sharedFixture()
const {A}=f.hosts
async function authenticator(page,credential) {
  const session=await page.context().newCDPSession(page)
  await session.send('WebAuthn.enable')
  const {authenticatorId}=await session.send('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',transport:'internal',
    hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true}})
  if(credential)await session.send('WebAuthn.addCredential',{authenticatorId,credential})
  return async()=>(await session.send('WebAuthn.getCredentials',{authenticatorId})).credentials[0]
}
const go=(p,hash)=>p.evaluate(h=>{location.hash=h},hash)
async function submit(p,path,selector,expected=200){
  const [response]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/api/'+path)),p.locator(selector).click()])
  assert.equal(response.status(),expected,path)
  return expected===200?response.json():null
}
async function signup(p,action){
  await go(p,'public')
  await p.locator('#account[data-signed-in=false]').click()
  const [result]=await Promise.all([
    p.waitForResponse(r=>r.url().endsWith('/api/access') && JSON.parse(r.request().postDataJSON().content).body.action===action),
    p.locator('[data-passkey='+(action==='sign'?'login':'signup')+']').click()
  ])
  assert.equal(result.status(),200)
  await p.locator('#account[data-signed-in=true]').waitFor()
  return (await result.json()).user
}
async function transfer(p,title) {
  const row=p.locator('.guest-transfer').filter({hasText:title})
  await row.locator('button').click()
  await submit(p,'claim','[data-transfer]')
  await row.waitFor({state:'detached'})
}
async function rename(p,name,status=200){
  await go(p,'settings')
  if(!await p.locator('[data-username=edit]').isVisible())await p.locator('[data-page=external]').click()
  await p.locator('[data-username=edit]').click()
  await p.locator('input[name=username]').fill(name)
  await submit(p,'username','dialog button[type=submit]',status)
  if(status===200)await p.locator('.username-setting .profile-handle').filter({hasText:'@'+name+'@'+new URL(p.url()).host}).waitFor()
  else await p.locator('dialog [role=alert]').waitFor()
}
try {
  assert(!((await f.inspect('A')).data.methods.signup))
  await f.down('A')
  writeFileSync(A.webFile,JSON.stringify({origin:A.origin,port:A.port,passkeySignup:true,
    browserGuests:{create:true,join:true,post:true}}),{mode:0o600})
  await f.up('A')
  await f.connected()
  const p=await f.page('A',390,'ja','light')
  const key=await authenticator(p)
  const errors=[]
  p.on('response',r=>{if(r.status()>=400)console.log(new URL(r.url()).pathname,r.status())})
  p.on('pageerror',e=>errors.push(e.name))
  for(const title of ['Selected owner','Keep as guest']){
    await go(p,'public')
    await p.locator('.directory-actions a.toolbar-button').click()
    await p.locator('dialog [name=title]').fill(title)
    await p.locator('dialog [name=name]').fill('Test visitor')
    await submit(p,'create','dialog button.primary-button')
    await p.locator('#action textarea').waitFor()
  }
  await go(p,'public')
  await p.locator('#rooms a[href="#'+A.room+'"]').click()
  await p.locator('.guest-join-actions button').first().click()
  await p.locator('dialog [name=name]').fill('Test member')
  await submit(p,'join','dialog button.primary-button')
  await p.locator('#action textarea').waitFor()
  const user=await signup(p,'finish-signup')
  assert.equal(user.admin,false)
  assert.equal(user.kind,'passkey')
  await go(p,'rooms')
  await p.locator('.guest-transfer').nth(2).waitFor()
  assert.equal(await p.locator('#rooms .room-row').count(),0)
  console.log('PASS registration without Google/mail, no automatic transfer')
  await transfer(p,'Selected owner')
  await transfer(p,A.title)
  assert.equal(await p.locator('.guest-transfer').count(),1)
  await rename(p,'test-user')
  await rename(p,'test-user-new')
  const saved=await key()
  await f.down('A')
  await f.up('A')
  const q=await f.page('A',320,'en','dark')
  const next=await authenticator(q,saved)
  const other=await signup(q,'sign')
  assert.equal(other.id,user.id)
  await go(q,'rooms')
  await q.locator('#rooms .room-row').nth(1).waitFor()
  assert.equal(await q.locator('#rooms .room-row').count(),2)
  assert.equal(await q.getByText('Keep as guest').count(),0)
  assert.equal(await q.locator('.guest-transfer').count(),0)
  await q.locator('#rooms .room-row').filter({hasText:'Selected owner'}).click()
  await q.locator('#action textarea').fill('Synthetic after transfer')
  await submit(q,'post','#action .send-button')
  await q.getByText('Synthetic after transfer').first().waitFor()
  assert(await q.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await rename(q,'test-user',409)
  assert.deepEqual(errors,[])
  console.log('PASS selected membership and owner, restart, new browser, signed post, old alias reserved')
  const r=await f.page('A',1280,'zh-CN','light')
  await f.signIn(r,'A','unrelated@example.test')
  await rename(r,'test-user-new',409)
  await r.keyboard.press('Escape')
  await go(r,'rooms')
  await r.locator('.empty-state').first().waitFor()
  assert.equal(await r.locator('.guest-transfer').count(),0)
  await f.signIn(await f.page('B',390,'en','light'),'B','test@example.test')
  const b=await f.page('B',390,'en','light')
  await f.signIn(b,'B','another@example.test')
  await rename(b,'test-user-new')
  f.control('A','web-revoke',{kind:'passkey',accountId:user.id,confirm:true})
  await go(q,'public')
  await q.reload()
  await q.locator('#account[data-signed-in=false]').waitFor()
  assert(await next())
  f.assertIsolated()
  console.log('PASS cross-account isolation, alias per site, revocation, no external network')
}finally{await f.close()}
