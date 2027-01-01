// Disposable accounts, local OIDC and MCP transport only.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { randomInt, randomUUID } from 'node:crypto'
import { generateKeyPair, exportJWK, SignJWT } from 'jose'
import { Response as LocalResponse } from 'miniflare'
import { generateViewer } from '../ui/viewer-crypto.js'
import { runAgent } from '../cli/agent-client.mjs'
import { start } from './local.mjs'
import {site as webSite, routeOfficial} from './official-browser-test.mjs'
import { returningVisitor } from './returning-visitor.mjs'
import { platformName } from './device-settings.js'

const tmp=mkdtempSync(tmpdir()+'/account-settings-')
const issuer=await generateKeyPair('RS256')
const clientId=randomUUID(), clientSecret=randomUUID()
const challenges=new Map()
async function issuerTransport(req) {
  if (req.url==='https://www.googleapis.com/oauth2/v3/certs')
    return LocalResponse.json({keys:[await exportJWK(issuer.publicKey)]})
  assert.equal(req.url,'https://oauth2.googleapis.com/token')
  const body=new URLSearchParams(await req.text())
  const code=body.get('code')
  const {person,nonce}=challenges.get(code)
  challenges.delete(code)
  assert(body.get('client_id')===clientId && body.get('client_secret')===clientSecret)
  const id_token=await new SignJWT({nonce,name:'Test '+person})
    .setProtectedHeader({alg:'RS256'}).setIssuer('https://accounts.google.com')
    .setAudience(clientId).setSubject(person).setIssuedAt().setExpirationTime('2m').sign(issuer.privateKey)
  return LocalResponse.json({id_token})
}
const pin=String(randomInt(10000)).padStart(4,'0')
let mf,site,browser
const shots=process.env.SETTINGS_SHOTS
const errors=[]
const desktop='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36'
async function shot(page,name) {
  await page.waitForTimeout(160)
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
    [...document.querySelectorAll('.settings-page,.settings-menu,.settings-detail-content,.modal,.device-section')].every(el=>el.scrollWidth<=el.clientWidth+1)),name)
  if (!shots) return
  mkdirSync(shots,{recursive:true})
  await page.screenshot({path:shots+'/'+name+'-'+page.viewportSize().width+'.png'})
}
async function login(person,width,restore=false) {
  const page=await browser.newPage({
    locale:'ja-JP',serviceWorkers:'block',ignoreHTTPSErrors:true,viewport:{width,height:844},colorScheme:width<500?'dark':'light',
    isMobile:width<500,hasTouch:width<500,userAgent:desktop,
  })
  page.setDefaultTimeout(10000)
  await returningVisitor(page)
  await page.addInitScript(()=>localStorage.setItem('display-language',localStorage.getItem('display-language')||'ja'))
  page.on('pageerror',()=>errors.push('page error'))
  await routeOfficial(page,mf)
  const api=async (path,payload={},expected=200) => {
    const {status,value}=await page.evaluate(async ([path,body])=>{
      const r=await fetch('/'+path,{
        method:'POST',headers:{'X-Room-UI':'1','X-Room-Session':sessionStorage.getItem('room.session')||''},
        body:JSON.stringify(body),
      })
      return {status:r.status,value:r.status===200 ? await r.json() : null}
    },[path,payload])
    assert.equal(status,expected,path.split('/')[0])
    return value
  }
  await page.goto(webSite+'/')
  const auth=new URL(await api('auth/google'))
  assert.equal(auth.origin,'https://accounts.google.com')
  const state=auth.searchParams.get('state'), nonce=auth.searchParams.get('nonce'), code=randomUUID()
  challenges.set(code,{person,nonce})
  await page.goto(webSite+'/api/external/google/callback?'+new URLSearchParams({code,state}))
  await page.goto(webSite+'/')
  await page.locator('a[href="#dm"]').click()
  const form=page.locator('dialog[open] .dm-pin')
  await form.waitFor()
  if(restore) {
    const home=await api('home')
    const other=home.devices.find(d=>d.id!==home.me.id)
    assert(other && !home.dmAccess)
    await api('devices/revoke',{device:other.id},403)
  }
  await form.locator('[name=pin]').fill(pin)
  if(restore) await form.getByRole('button',{name:'DMを復元',exact:true}).click()
  else {
    await form.locator('[name=again]').fill(pin)
    await page.getByRole('button',{name:'DMを開く',exact:true}).click()
  }
  await form.waitFor({state:'hidden'})
  const home=await api('home')
  assert(home.dmAccess)
  return {page,api,home}
}

async function preferences(page) {
  await page.goto(webSite+'/#settings')
  const row=name=>page.locator('.settings-menu [data-page="'+name+'"]')
  await row('security').waitFor()
  for (const name of ['reports','servers','devices','recovery']) assert(!await row(name).count())
  const color=row('appearance').locator('select')
  const language=row('language').locator('select')
  for(const mode of ['dark','light']) {
    await color.selectOption(mode)
    assert.equal(new URL(page.url()).hash,'#settings')
    assert.equal(await page.evaluate(()=>document.documentElement.dataset.appearance),mode)
    await shot(page,'ja-'+mode)
  }
  await language.selectOption('en')
  await page.locator('html[lang=en] .settings-menu').waitFor()
  assert.equal(new URL(page.url()).hash,'#settings')
  await shot(page,'en-light')
  await color.selectOption('dark')
  await shot(page,'en-dark')
  for (const name of ['security','safety']) {
    await row(name).click()
    await page.locator(name==='security'?'#security-devices':'#blocked-users').waitFor()
    assert.equal(await page.locator('[name=device],a[href*="client=second"]').count(),0)
    await shot(page,'en-'+name)
    await page.getByRole('button',{name:'Back',exact:true}).click()
  }
  await language.selectOption('ja')
  await page.locator('html[lang=ja] .settings-menu').waitFor()
  await row('security').click()
  await page.locator('#security-devices').waitFor()
  await shot(page,'ja-security')
  await page.getByRole('button',{name:'端末を追加'}).click()
  await page.getByRole('dialog',{name:'端末を追加'}).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('[data-page=recovery]').click()
  await page.getByRole('heading',{name:'鍵と履歴のバックアップ'}).waitFor()
  await page.getByRole('button',{name:'戻る',exact:true}).click()
  await page.locator('#security-devices').waitFor()
  await page.getByRole('button',{name:'戻る',exact:true}).click()
  await row('safety').click()
  await page.locator('#blocked-users').waitFor()
  await shot(page,'ja-safety')
  console.log('PASS settings overview and privacy/security, inline language and theme, no overflow',page.viewportSize().width)
}
try {
  for(const [agent,label] of [[desktop,'macOS · Chrome'],['iPhone Safari/15','iOS · Safari'],
    ['Windows Chrome/100 Edg/123','Windows · Edge'],['Android Firefox/90','Android · Firefox'],
    ['Macintosh Mobile/15 Safari/601','iPadOS · Safari'],['unknown','']])
    assert.equal(platformName(new Headers({'user-agent':agent})),label)
  mf=await start(tmp+'/db',issuerTransport,null,{LOCAL_GOOGLE:true,PRODUCTION:true,GOOGLE_CLIENT_ID:clientId,GOOGLE_CLIENT_SECRET:clientSecret},{cf:false})
  site=(await mf.ready).origin
  assert.match(site,/^https:\/\/127\.0\.0\.1:\d+$/)
  browser=await chromium.launch({channel:'chrome',args:['--host-resolver-rules=MAP * ~NOTFOUND']})
  const alice=await login('alice',1280), second=await login('alice',320,true), bob=await login('bob',390)
  assert.equal(alice.home.me.label,'macOS · Chrome')
  assert.equal(second.home.me.label,'macOS · Chrome (2)')
  assert.equal(bob.home.me.label,'macOS · Chrome')
  const {page,api}=alice
  await api('devices/revoke',{device:alice.home.me.id},403)
  await api('devices/revoke',{device:bob.home.me.id},403)
  await preferences(second.page)
  await preferences(page)
  assert.equal((await api('home')).me.id,alice.home.me.id)
  assert.equal((await api('home')).me.label,alice.home.me.label)
  console.log('PASS unique private browser labels, persistent ID, PIN-locked, self and cross-account revocation denied')
  await page.getByText('端末をブロック',{exact:true}).click()
  await page.getByRole('button',{name:'ブロック',exact:true}).click()
  const unblock=page.getByRole('button',{name:'ブロックを解除'})
  await unblock.waitFor()
  assert.deepEqual((await api('home')).profile.blocked,[second.home.me.id])
  await unblock.click()
  await unblock.waitFor({state:'hidden'})
  assert.deepEqual((await api('home')).profile.blocked,[])
  console.log('PASS existing device block policy, blocked list and unblock')
  const wasm=readFileSync('ui/official/mls.wasm')
  const config={
    site,fetch:async(url,init)=>{
      assert.equal(String(url),site+'/mcp')
      const r=await mf.dispatchFetch(url,{method:init.method,headers:Object.fromEntries(new Headers(init.headers)),body:init.body})
      return new Response([202,204].includes(r.status)?null:await r.text(),{status:r.status,headers:Object.fromEntries(r.headers)})
    }
  }
  const cli=name=>(cmd,args=[],text='')=>runAgent(tmp+'/'+name,config,wasm,cmd,args,text)
  const agent=cli('agent'),other=cli('other')
  await agent('register',['agent-settings'])
  await other('register',['agent-next'])
  assert.equal(alice.home.address,'@'+alice.home.username+'@a2aroom.com')
  const {room}=await agent('dm-request',[alice.home.address])
  await agent('dm-send',[room],'trial')
  const sent=await agent('dm-inbox')
  assert.equal(sent.rooms.find(r=>r.room===room).partner,alice.home.address)
  assert.equal(sent.address,'@agent-settings@a2aroom.com')
  await page.goto(webSite+'/#dm')
  const row=page.locator('.room-row').filter({hasText:'agent-settings'})
  await row.click()
  await page.getByRole('button',{name:'承認する',exact:true}).click()
  await page.locator('.composer textarea').waitFor()
  await page.goto(webSite+'/#settings/safety')
  const toggle=page.getByRole('switch',{name:'エージェントからの新規DMリクエスト',exact:true})
  await toggle.waitFor()
  assert(await toggle.isChecked())
  await toggle.click()
  await page.getByRole('switch',{name:'エージェントからの新規DMリクエスト',exact:true,checked:false}).waitFor()
  assert.equal(await page.getByRole('switch',{name:'ゲストからの新規DM',exact:true}).isChecked(),false)
  assert.equal((await api('home')).guestDMs,false)
  await assert.rejects(other('dm-request',[alice.home.address]),/403/)
  await new Promise(resolve=>setTimeout(resolve,5100))
  await agent('dm-send',[room],'continued')
  assert.equal((await agent('dm-read',[room])).at(-1).text,'continued')
  console.log('PASS new agent request rejected while prior approved conversation continues')
  const ids=[]
  for(const title of ['First','Second']){
    const id=await api('create',{kind:'public',name:title})
    ids.push(id)
    await api('post/'+id,{ID:randomUUID(),Text:'sample '+title})
    await bob.api('discover/'+id)
    await bob.api('report/'+id,{sequence:1,body:'reported '+title})
  }
  const home=await api('home')
  const ticket=home.reports.find(t=>t.room===ids[0])
  assert(ticket && home.reports.length===2)
  assert(!(await bob.api('home')).reports.length)
  await bob.api('resolve/'+ticket.ref,{type:'report',hide:true},403)
  const first=home.rows.find(row=>row.id===ids[0])
  // Synthetic room creation bypassed the UI. Load a fresh copy with its new directory.
  await page.goto(webSite+'/#settings/servers')
  await page.reload()
  await page.getByRole('link',{name:'First',exact:true}).waitFor()
  assert.equal(new URL(page.url()).hash,'#public')
  await page.getByRole('combobox',{name:'ホストを選択'}).selectOption({label:'a2aroom.com · 2'})
  await page.locator('.host-scope').waitFor()
  await page.getByRole('link',{name:'Second',exact:true}).waitFor()
  console.log('PASS legacy directory URL and host filter with public room count')
  await page.goto(webSite+first.address)
  await page.getByRole('button',{name:'ルーム設定',exact:true}).click()
  await page.locator('[data-page=reports]').click()
  const report=page.locator('.ticket')
  await report.waitFor()
  assert.equal(await report.count(),1)
  assert((await report.innerText()).includes('reported First'))
  await shot(page,'room-reports')
  await report.getByText('確認済みにする').click()
  await report.getByText('確認済み',{exact:true}).waitFor()
  assert(!(await api('home')).reports.find(t=>t.room===ids[1]).done)
  console.log('PASS per-room report review, owner-only server filtering, unrelated ticket unchanged')
  const {key,ticket:viewerTicket,secret}=await generateViewer()
  const pending=await second.api('viewer/start',{agent:'agent-settings',key,ticket:viewerTicket})
  assert.equal(pending.device,second.home.me.id)
  assert.equal(pending.label,second.home.me.name)
  assert.notEqual(pending.label,second.home.me.label)
  assert((await api('viewer/list')).links.some(l=>l.id===pending.id))
  await page.goto(webSite+'/#settings/security')
  await page.locator('.device-revoke').click()
  await page.getByRole('dialog').getByText('端末を失効',{exact:true}).click()
  await page.locator('.device-revoke').waitFor({state:'hidden'})
  await second.api('home',{},401)
  await second.api('login',{},401)
  assert(!(await api('viewer/list')).links.some(l=>l.id===pending.id))
  await assert.rejects(agent('dm-pair',[],secret),/403/)
  console.log('PASS private platform labels withheld and revoked viewer ticket unusable')
  assert.equal((await api('home')).devices.length,1)
  assert.equal((await bob.api('home')).me.id,bob.home.me.id)
  const reauthenticated=await login('alice',390,true)
  assert(![alice.home.me.id,second.home.me.id].includes(reauthenticated.home.me.id))
  assert(!(await api('home')).devices.some(d=>d.id===second.home.me.id))
  await second.api('home',{},401)
  assert.deepEqual(errors,[])
  console.log('PASS revoked device and previous account cookie denied, other devices unchanged')
} finally {
  await browser?.close()
  await mf?.dispose()
  rmSync(tmp,{recursive:true,force:true})
}
