// Real shared Web bundle, synthetic operators and HTTPS origins only.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {sharedFixture,eventually} from './web-shared-fixture.mjs'
import * as fixture from './replica-browser-move-fixture.mjs'

const f=await sharedFixture({replicas:true,successor:true})
const title='Harbor walk'
const input='#action textarea'
const row=p=>p.locator('#rooms .discover-room-link').filter({hasText:title})
const msg=(p,text)=>p.locator('#messages .message-body').filter({hasText:text})
const pages={},actors={}
const trigger='[data-storage-review]', sign='[data-storage-sign]', save='[data-storage-save]'
async function screen(p,name){
  assert.deepEqual(await p.evaluate(()=>window.blockedResources),[])
  if(process.env.WEB_DM_SHOTS)await p.screenshot({path:join(process.env.WEB_DM_SHOTS,name+'.png')})
  const overflow=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
    'dialog[open] .modal,.storage-review,.storage-review dd,.composer,.room-header')]
    .filter(e=>e.scrollWidth>e.clientWidth+1 || e.getBoundingClientRect().right>innerWidth+1)
    .map(e=>[e.tagName,e.className,e.scrollWidth,e.clientWidth,e.getBoundingClientRect().right]))
  assert.deepEqual(overflow,[],name+JSON.stringify(overflow))
}
async function visit(name){
  const p=pages[name]
  await p.evaluate(()=>history.replaceState(null,'','/#public'))
  await p.reload()
  await row(p).click()
}
async function participant(name,width,locale,mode,hosts){
  const p=pages[name]=await f.page(name,width,locale,mode)
  p.on('pageerror',err=>console.error('Browser error',name,err.message.replace(/https?:[^ ]+/g,'(test URL)').slice(0,130),err.stack?.match(/web.js:[0-9]+:[0-9]+/g)))
  await p.locator('#account[data-signed-in="false"]').waitFor()
  assert.equal(await row(p).count(),0)
  await f.signIn(p,name,name.toLowerCase()+'@example.test')
  await row(p).click()
  assert.equal(await p.locator(trigger).count(),0)
  await p.locator('#action .guest-join-actions button').click()
  await p.locator('dialog [name=name]').fill('Reader '+name)
  assert.deepEqual(await p.locator('.replica-pin').allTextContents(),hosts)
  await p.locator('dialog button.primary-button').click()
  await p.locator(input).waitFor()
  return p
}
async function send(p,text){
  await p.locator(input).fill(text)
  const [result]=await Promise.all([p.waitForResponse(r=>{
    if(!r.url().endsWith('/api/replica'))return false
    return JSON.parse(r.request().postDataJSON().content).body.action==='post'
  }),p.locator('#action .send-button').click()])
  assert.equal(result.status(),200,'signed post response')
  await msg(p,text).waitFor()
  assert.equal(await msg(p,text).locator('xpath=ancestor::*[contains(@class,"message-row")]').count(),1)
}
const upload=(p,obj)=>p.locator('dialog input[type=file]:enabled').setInputFiles({
  name:'review.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(obj))})
async function approve({name,actor,request}){
  const p=pages[name]
  actors[name]=actor
  await visit(name)
  await msg(p,'First post').waitFor()
  await p.locator(trigger).click()
  await p.locator('dialog details summary').click()
  const identifiers=await p.locator('dialog details dd').allTextContents()
  assert(identifiers[0].startsWith('r_') && identifiers[1]===actor)
  await screen(p,'request-'+name)
  await upload(p,{...request,subject:'x'.repeat(43)})
  await p.locator('dialog [role=alert]').waitFor()
  assert.equal(await p.locator(sign).count(),0)
  await upload(p,request)
  await p.locator(sign).waitFor()
  assert(await p.locator(sign).isDisabled())
  const values=await p.locator('dialog dl:first-child dd').allTextContents()
  assert.deepEqual(values,[f.hosts.C.host,f.hosts.D.host,[f.hosts.A.host,f.hosts.B.host].sort().join('\n'),request.root])
  await screen(p,'review-'+name)
  await p.locator('dialog details summary').click()
  await screen(p,'details-'+name)
  await p.keyboard.press('Escape')
  await p.locator('dialog').waitFor({state:'detached'})
  await p.locator(trigger).click()
  await upload(p,request)
  assert(await p.locator(sign).isDisabled())
  await p.locator('dialog input[type=checkbox]').check()
  await p.locator(sign).click()
  await p.locator(save).waitFor()
  await screen(p,'signed-'+name)
  const [download]=await Promise.all([p.waitForEvent('download'),p.locator(save).click()])
  assert(download.suggestedFilename()==='proof-'+actor+'.json')
  const proof=JSON.parse(readFileSync(await download.path(),'utf8'))
  await download.delete()
  assert(typeof proof==='string' && proof.length<2048)
  await p.keyboard.press('Escape')
  return proof
}
try{
  const {room,hosts}=await fixture.createReplica(f,title)
  const a=await participant('A',320,'ja','dark',hosts)
  const b=await participant('B',1100,'en','light',hosts)
  await send(a,'First post')
  await msg(b,'First post').waitFor()
  await send(b,'Before replacement')
  await msg(a,'Before replacement').waitFor()
  console.log('PASS original three-host disclosure, two independent Web participants and signed posts')
  const change=await fixture.moveReplica(f,room,approve)
  assert.deepEqual(Object.keys(actors).sort(),['A','B'])
  assert(change.room===room && change.generation.length===43)
  console.log('PASS missing approval blocked, wrong subject rejected, opt-in unchecked, Escape and two downloaded signatures accepted')
  for(const name of ['A','B']){
    const p=pages[name]
    await visit(name)
    await p.locator(input).waitFor()
    await msg(p,'First post').waitFor()
    await msg(p,'Before replacement').waitFor()
    assert.equal(await p.locator('.message-row.own').count(),1)
    assert.equal(await p.locator(trigger).count(),0)
    const net=f.hosts[name].mesh.replicas
    assert.equal(net.move(room,actors[name]).generation,change.generation)
    assert(net.membership(room,actors[name]).joined)
  }
  await send(a,'Same browser and key')
  await msg(b,'Same browser and key').waitFor()
  await send(b,'No second join')
  await msg(a,'No second join').waitFor()
  assert.equal(await a.locator('.message-row.own').count(),2)
  await screen(a,'moved-ja-320')
  await screen(b,'moved-en-1100')
  console.log('PASS activated ordinary server, original device membership, own messages and new signed posts on both survivor origins')
  await f.down('A')
  const d=await participant('D',390,'zh-CN','light',change.hosts)
  await msg(d,'No second join').waitFor()
  await send(d,'New host is active')
  await msg(b,'New host is active').waitFor()
  await screen(d,'moved-zh-390')
  await f.down('B')
  await d.locator(input).waitFor({state:'detached'})
  await msg(d,'First post').waitFor({state:'detached'})
  await assert.rejects(f.hosts.D.mesh.replicas.read(room,null),/503/)
  assert.equal((await f.inspect('D')).data.rooms.filter(r=>r.id===f.hosts.D.room).length,1)
  await f.up('A')
  await msg(d,'First post').waitFor()
  await visit('A')
  await msg(a,'New host is active').waitFor()
  await send(a,'After restart')
  await msg(d,'After restart').waitFor()
  console.log('PASS new host joined with original host down, minority hidden, local room intact, restart recovery and new majority')
  await f.up('B')
  await f.connected()
  await visit('B')
  await msg(b,'After restart').waitFor()
  await f.down('D')
  // A stale list is not a write grant. Simulate a temporarily unavailable
  // preflight on the new pair, then prove that only one POST is submitted.
  await b.evaluate(()=>{
    const send=window.fetch.bind(window)
    window.preflights=0
    window.writes=0
    window.interrupt=true
    window.fetch=async(path,options)=>{
      if(path==='/api/replica'){
        const {action}=JSON.parse(JSON.parse(options.body).content).body
        if(action==='storage' && (window.interrupt || window.preflights===3)){
          window.preflights++
          return new Response('',{status:503})
        }
        if(action==='post')window.writes++
      }
      return send(path,options)
    }
  })
  await b.locator(input).fill('Third pair')
  await b.locator('#action .send-button').click()
  await b.locator('#action [role=alert]').filter({hasText:'Nothing was sent'}).waitFor()
  assert.deepEqual(await b.evaluate(()=>[window.preflights,window.writes]),[3,0])
  await b.evaluate(()=>{window.interrupt=false})
  await send(b,'Third pair')
  assert.deepEqual(await b.evaluate(()=>[window.preflights,window.writes]),[4,1])
  console.log('PASS unavailable route rejected before submission, only read-only checks retried and one explicit post')
  await msg(a,'Third pair').waitFor()
  await f.up('D')
  await f.connected()
  await visit('D')
  await msg(d,'Third pair').waitFor()
  await eventually(async()=>Object.values(pages).length===3 && (await d.locator('.message-row.own').count())===1)
  console.log('PASS all three surviving pairs, new browser membership and signed history after restart')
  await fixture.removeReplicaMember(f,room,actors.B)
  for(const name of ['A','B','D']){
    await visit(name)
    await msg(pages[name],'After restart').waitFor()
    assert.equal(await msg(pages[name],'Third pair').count(),0)
  }
  assert.equal(await b.locator(input).count(),0)
  assert.equal(await b.locator('#action .guest-join-actions button').count(),0)
  assert.equal(await b.locator(trigger).count(),0)
  f.assertIsolated()
  console.log('PASS signed member removal suppresses posts, composer and rejoin on all origins, no external communication')
}finally{await f.close()}
