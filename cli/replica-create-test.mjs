import assert from 'node:assert/strict'
import {join} from 'node:path'
import {sharedFixture} from './web-shared-fixture.mjs'

const f=await sharedFixture({replicas:true,creation:'admins'})
const title='Three test sites'
const create='.directory-actions a[href="#create"]'
const start='form[data-replica-create]'
const button=start+' button.primary-button'
const link=p=>p.locator('#rooms .discover-room-link').filter({hasText:title})
const id=value=>value.slice('#replica-'.length)
async function screen(p,name){
  assert.deepEqual(await p.evaluate(()=>window.blockedResources),[])
  assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1 &&
    [...document.querySelectorAll('dialog[open] .modal,.replica-pin,.chat-panel,header.app-bar')]
      .every(e=>e.scrollWidth<=e.clientWidth+1 && e.getBoundingClientRect().right<=innerWidth+1)),name)
  if(process.env.WEB_DM_SHOTS)await p.screenshot({animations:'disabled',path:join(process.env.WEB_DM_SHOTS,name+'.png')})
}
try{
  const a=await f.page('A',320,'ja-JP','dark')
  const b=await f.page('B',1280,'en-US','light')
  await a.locator('#account[data-signed-in="false"]').waitFor()
  assert.equal(await a.locator(create).count(),0)
  await f.signIn(b,'B','observer@example.test')
  assert.equal(await b.locator(create).count(),0)
  await f.signIn(a,'A','owner@example.test',true)
  await a.locator(create).click()
  await a.locator(start+' [name=title]').fill(title)
  assert.deepEqual((await a.locator(start+' .replica-pin').allTextContents()).sort(),Object.values(f.hosts).map(h=>h.host).sort())
  assert(await a.locator(button).isDisabled())
  await screen(a,'placement-320')
  await a.locator(start+' input[type=checkbox]').check()
  const attempts=[]
  a.on('request',r=>{
    if(r.url().endsWith('/api/replica') && JSON.parse(r.postDataJSON().content).body.action==='open')attempts.push(1)
  })
  await a.evaluate(()=>{
    const send=window.fetch.bind(window)
    window.fetch=async(url,options)=>{
      const response=await send(url,options)
      if(url==='/api/replica' && JSON.parse(JSON.parse(options.body).content).body.action==='open'){
        window.lastOpening=response.status
        await response.body.cancel()
        throw Error('Lost reply')
      }
      return response
    }
  })
  await a.locator(button).click()
  await a.locator(start+' [role=status]+small .replica-pin').waitFor()
  assert.equal(await a.evaluate(()=>window.lastOpening),200)
  await a.reload()
  await a.locator(create).click()
  await a.locator(start+' [role=status]+small .replica-pin').waitFor()
  await a.locator(button).click()
  await a.locator('[data-replica-close]').waitFor()
  const room=id(new URL(a.url()).hash)
  assert.match(room,/^r_[\w-]{43}$/)
  assert.equal(attempts.length,1)
  console.log('PASS signed placement, disclosed pins, consent, lost reply, reload and receipt without resubmission')
  const reload=async p=>{await p.reload();await p.locator('#account[data-signed-in="true"]').waitFor()}
  await reload(b)
  await link(b).click()
  assert.equal(await b.locator('[data-replica-close]').count(),0)
  await b.locator('#action .guest-join-actions button').click()
  await b.locator('dialog [name=name]').fill('Test user')
  await b.locator('dialog button.primary-button').click()
  await b.locator('#action textarea').waitFor()
  await f.down('A')
  await b.locator('#action textarea').fill('Surviving pair')
  await b.locator('#action .send-button').click()
  await b.locator('#messages .message-body').filter({hasText:'Surviving pair'}).waitFor()
  await screen(b,'survivors-1280')
  console.log('PASS web opening survives creator outage and accepts participant posts')
  await f.up('A')
  await f.connected()
  await a.reload()
  await a.locator('#messages .message-body').filter({hasText:'Surviving pair'}).waitFor()
  await a.locator('[data-replica-close]').click()
  await a.locator('dialog button.outline-button').click()
  await a.locator('[data-replica-close]').click()
  await a.locator('dialog button.primary-button').click()
  await a.waitForURL(url=>!url.hash.includes(room))
  await reload(b)
  await b.locator('.independent-note').filter({hasText:'Room unavailable'}).waitFor()
  assert.equal(await link(b).count(),0)
  f.assertIsolated()
  console.log('PASS recovered history, closure cancel, signed closure and no external connection')
}finally{await f.close()}
