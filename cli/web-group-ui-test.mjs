import assert from 'node:assert/strict'
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {sharedFixture} from './web-shared-fixture.mjs'

const f=await sharedFixture()
const {A}=f.hosts
const title='Synthetic group', secret='Synthetic private message'
const faults=[]
const shot=async(page,name)=>{
  const layout=await page.evaluate(()=>[...window.blockedResources,document.documentElement.scrollWidth<=innerWidth+1])
  assert.deepEqual(layout,[true])
  if(process.env.WEB_SHARED_SHOTS)await page.screenshot({path:join(process.env.WEB_SHARED_SHOTS,name+'.png')})
}
const tab=(p,name)=>p.locator('.primary-nav a[href="#'+name+'"]').click()
async function browser(name,width){
  const p=await f.page('A',width,'en',width===320?'dark':'light')
  p.on('request',r=>{
    const b=r.postData()||''
    if(b.includes(secret) || (!r.url().endsWith('/api/dm') && (b.includes(title)||b.includes('group/'))))faults.push('private data leaked')
  })
  await f.signIn(p,'A',name+'@example.test')
  await tab(p,'dm')
  await p.locator('.independent-dm .empty-state .primary-button').click()
  await p.locator('.inbox-heading .toolbar-button').waitFor()
  await tab(p,'rooms')
  await p.reload()
  await p.locator('#rooms.room-rows').waitFor({state:'attached'})
  return p
}
try {
  await f.down('A')
  writeFileSync(A.webFile,JSON.stringify({origin:A.origin,port:A.port,browserGuests:{create:true,join:true,post:true}}),{mode:0o600})
  await f.up('A')
  const a=await browser('owner',320)
  const b=await f.page('A',1150,'en','light')
  await a.locator('.directory-actions a.toolbar-button').click()
  await a.locator('#room-kind').selectOption('invite')
  await a.locator('dialog input[name=name]').fill(title)
  await shot(a,'invite-create')
  await a.locator('dialog .primary-button').click()
  await a.locator('.composer textarea').waitFor()
  await a.locator('.app-bar button[aria-label="Room settings"]').click()
  await a.locator('dialog .outline-button').first().click()
  const link=await a.locator('dialog textarea').inputValue()
  assert.ok(link.startsWith(A.origin+'/#join='))
  await b.goto(link)
  const email='member@example.test'
  await b.locator('dialog [name=email]').fill(email)
  const {code}=f.control('A','web-code',{email})
  try{await b.locator('dialog [name=code]').fill(code)}catch{throw Error('Synthetic code unavailable')}
  await b.locator('dialog button[type=submit]').click()
  await b.getByRole('button',{name:'Enable DMs on this device'}).click()
  await b.locator('dialog input[name=invite]').waitFor()
  assert((await b.locator('dialog input[name=invite]').inputValue()).endsWith(link.split('#join=')[1]))
  await b.locator('dialog .primary-button').click()
  await b.locator('dialog strong').filter({hasText:title}).waitFor()
  await b.locator('dialog .primary-button').click()
  await b.locator('dialog [role=status]').waitFor()
  await b.keyboard.press('Escape')
  assert.equal(await b.locator('#rooms .room-row').count(),0)
  await a.locator('dialog .stage-line button').first().waitFor()
  await shot(a,'invite-review')
  await a.locator('dialog .stage-line button').first().click()
  await a.locator('dialog .stage-line').nth(1).waitFor()
  await a.locator('dialog button[aria-label="Close"]:enabled').click()
  await a.locator('dialog').waitFor({state:'detached'})
  await b.locator('#rooms .room-row').filter({hasText:title}).click()
  await b.locator('.composer textarea').fill(secret)
  await b.locator('.composer .send-button').click()
  await a.locator('.message-body').filter({hasText:secret}).waitFor()
  await b.reload()
  await b.locator('.message-body').filter({hasText:secret}).waitFor()
  await shot(b,'invite-thread')
  await a.locator('.app-bar button[aria-label="Room settings"]').click()
  await a.locator('dialog .stage-line button').click()
  await a.locator('dialog .stage-line button').click()
  await b.locator('.composer').waitFor({state:'detached'})
  assert(!(await b.locator('body').innerText()).includes(secret))
  for(const host of ['A','B'])assert(!JSON.stringify((await f.inspect(host)).data).includes(title))
  assert.deepEqual(faults,[])
  f.assertIsolated()
  console.log('PASS invitation UI, request, approval, posted ciphertext, reload, revocation, no discovery, no cross-origin, 320/1150')
} finally {await f.close()}
