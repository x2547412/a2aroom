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
async function entry(p,accept){
  await p.locator(start).waitFor()
  assert.equal(await p.locator('form.dm-pin').count(),0)
  await p.locator(start).click()
  await p.locator(contact).click()
  const id=await p.locator('dialog textarea[readonly]').inputValue()
  assert.equal(await p.locator(policy).isChecked(),false)
  if(accept)await p.locator(policy).click()
  else await p.keyboard.press('Escape')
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
  const requests=[]
  for(const p of [a,b])p.on('request',r=>requests.push(r.postData()||''))
  const first=await entry(a,false),second=await entry(b,true)
  assert.notEqual(first,second)
  await a.locator('.directory-actions a[href="#create"]').click()
  await a.locator('dialog input').fill(second)
  await a.locator('dialog textarea').fill(marker+1)
  await layout(a)
  await a.locator('dialog button[type=submit]').click()
  await seen(a,1)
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
