// Run after npm run build:host-web. All assets and responses are supplied
// locally. No host keys, live profiles, external DNS or user messages.
import assert from 'node:assert/strict'
import { chromium, webkit } from 'playwright'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brandPage, loadBrand } from './web-brand.mjs'

const base = 'https://independent.example.test'
const shots = process.env.WEB_DOMAIN_SHOTS
const files = new Map([
  ['/web.js', 'cli/dist/web.js'], ['/web.css', 'cli/dist/web.css'],
  ['/room-title.woff2', 'staging/fonts/room-title.woff2'],
  ['/default-avatar.webp','ui/official/default-avatar.webp'],
])
function service(brandName) {
  const root = mkdtempSync(join(tmpdir(),'room-logo-'))
  try {
    const cfg = {origin:base, brandName}
    if (brandName) {
      cfg.brandLogo = 'quartz.png'
      // Test-only blue diamond, 48px RGB.
      writeFileSync(join(root,cfg.brandLogo),'iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAIAAADYYG7QAAAAsUlEQVR4nO3XSwrAMAgE0J6ld+vZeky7aqEQqjPmY0VxPTxCiGbbjzNUb8sFBSpQgQq0WjAEJCKBQHJXCJC8azFIWrUM1NT4TSToQ+M0MSBV4zHBIKOGNmEgSMOZABChIUxWEK1BTSaQUwOZdFAXjd2kgDpqjKa/nVDEO8SZjLE8aMIbDYMg0yTQ6Mk6cNpPBYXbh1QTnZlrp26anGkZ/2WPqUtO3r99gQoUqAtUoHSgC0jcF8bAUL9cAAAAAElFTkSuQmCC',{encoding:'base64',mode:0o600})
    }
    loadBrand(cfg,join(root,'web.json'))
    return brandPage(readFileSync('cli/web.html','utf8'),cfg)
  } finally { rmSync(root,{recursive:true,force:true}) }
}
const room = (char, source, domain, domainUntil) => {
  const host = char.repeat(32)
  return {id:'fed-cli-' + host + '-demo', name:'Room ' + char, guests:true, host, source, domain, domainUntil}
}
async function check(browser, name, width, locale, colorScheme) {
  const mobile = width < 800
  const page = await browser.newPage({viewport:{width,height:mobile ? 740 : 850},locale,colorScheme,
    isMobile:mobile,hasTouch:mobile,reducedMotion:'reduce',serviceWorkers:'block'})
  const failures = []
  page.setDefaultTimeout(6000)
  page.on('pageerror', e => failures.push(e.message))
  const now = Date.now()
  const expiry = now + 60000
  await page.clock.install({time:now})
  const local = room('a','local','chat.example.net',expiry)
  Object.assign(local,{human_count:3,agent_count:1,message_count:12,tags:['Quartz'],description:'New observatory',lastPostAt:now-1000})
  const relay = room('b','relay','remote.example.net',expiry)
  const peer = room('c','mesh','d'.repeat(62) + '.example.net',expiry)
  const sibling = {...peer,id:peer.id+'-second', name:'Sibling '.repeat(10)}
  const official = {id:'stage-r_'+'a'.repeat(43), host:'app.a2aroom.com', source:'official', name:'Central Park', guests:true}
  const rooms = [local,relay,official,peer,sibling,room('d','relay','expired.example.net',now-1),
    room('e','mesh','hidden.local',expiry),room('f','relay','app.a2aroom.com',expiry),
    room('0','relay','long.example.net',now+500000)]
  const view = {rooms,host:local.host}
  const brandName = width === 320 ? 'Quartz & Harbor Community Observatory' : width === 430 ? undefined : 'Quartz & Co'
  const {html,logo} = service(brandName)
  let holdDirectory = false
  await page.route('**/*', route => {
    const {origin,pathname} = new URL(route.request().url())
    if (origin === base) {
      if (pathname === '/') return route.fulfill({body:html,contentType:'text/html; charset=utf-8'})
      if (pathname === '/brand.png' && logo) return route.fulfill({body:logo,contentType:'image/png'})
      if (files.has(pathname)) return route.fulfill({path:files.get(pathname)})
      if (pathname === '/api/list') {
        if (holdDirectory) return // Keep the refresh pending while the proof expires.
        return route.fulfill({json:view})
      }
      if (pathname === '/api/dm' && view.session && route.request().method()==='POST') {
        const {session,body}=JSON.parse(route.request().postDataJSON().content)
        if (session===view.session && body.path==='group/list' && JSON.stringify(body.body)==='{}')
          return route.fulfill({json:[]})
      }
      if (pathname === '/api/read') return route.fulfill({json:{last:1,events:[{sequence:1,text:'Hello'}]}})
    }
    failures.push(pathname)
    return route.abort()
  })
  await page.routeWebSocket('**/*', ws => { failures.push('socket'); return ws.close() })
  const layout = async screen => {
    const errors = await page.evaluate(() => {
      const errors = []
      if (document.documentElement.scrollWidth > innerWidth + 1) errors.push('viewport')
      for (const el of document.querySelectorAll('main, .independent-brand, .host-filter select, .host-scope, .discover-room-link, .system-picker, .system-picker select, .room-row, .host-path, .host-crumb, .modal, .place-body dd')) {
        const {x,right,width} = el.getBoundingClientRect()
        if (width && (x < -1 || right > innerWidth + 1)) errors.push(el.className || el.localName)
      }
      return errors
    })
    assert.deepEqual(errors, [], screen)
    if (shots) {
      mkdirSync(shots, {recursive:true})
      await page.screenshot({path:shots+'/'+name+'-'+width+'-'+screen+'.png',animations:'disabled'})
    }
  }
  await page.goto(base+'/#public')
  const labels = page.locator('.listed-host')
  await labels.nth(8).waitFor({state:'attached'})
  const brand = page.locator('.independent-brand')
  const serviceName = brandName || new URL(base).hostname
  assert.equal(await brand.textContent(),serviceName)
  assert.equal(await page.title(),brandName ? serviceName + ' · ' + new URL(base).host : serviceName)
  if (brandName) {
    const img = brand.locator('img')
    assert.equal(await img.getAttribute('src'),'/brand.png')
    await img.evaluate(img => img.decode())
  } else assert.equal(await brand.locator('svg').count(),1)
  assert.deepEqual(await labels.allTextContents(),['a2aroom.com',local.domain,relay.domain,peer.domain,peer.domain,
    'CLI · dddddddd','CLI · eeeeeeee','CLI · ffffffff','CLI · 00000000'])
  assert.equal(await page.locator('a[href^="http"]').count(),0)
  await layout('list')
  assert.deepEqual(await brand.evaluate(el=>{
    const cs=getComputedStyle(el.querySelector('bdi'))
    const logo=el.querySelector('img,svg').getBoundingClientRect()
    return [cs.fontSize,cs.fontWeight,logo.width,logo.height]
  }),['19px','700',36,36])
  Object.assign(view,{browserGuests:{create:true,join:true,post:true},placement:'h_'+'s'.repeat(43),joined:[]})
  await page.clock.fastForward(6100)
  const pencil=page.locator('.directory-actions a.toolbar-button')
  await pencil.waitFor()
  await layout('guest-enabled')
  await pencil.focus()
  await page.keyboard.press('Enter')
  await page.locator('dialog[open] input[name=title]').waitFor()
  assert.equal(await page.locator('.room-destination bdi').textContent(),new URL(base).host)
  assert.equal(await page.locator('dialog .guest-invite').count(),1)
  assert.equal(await page.locator('dialog .link-button').count(),2)
  await layout('guest-create')
  await page.keyboard.press('Escape')
  await page.locator('dialog').waitFor({state:'hidden'})
  await page.locator('.discover-room-link[href="#'+local.id+'"]').click()
  await page.locator('#action .guest-join-actions button').waitFor()
  assert.equal(await page.locator('#action .guest-join-actions button').count(),1)
  await layout('guest-actions')
  await page.locator('.back-to-rooms').click()
  delete view.browserGuests
  delete view.placement
  delete view.joined
  await page.clock.fastForward(6100)
  await pencil.waitFor({state:'detached'})
  const search = page.locator('.discover-search input')
  const filter = page.locator('.host-filter select')
  const sort = page.locator('.discover-sort select')
  const clear = page.locator('.clear-host')
  const count = page.locator('.stage-sort [aria-live]')
  const option = host => filter.locator('option[value="'+host+'"]').textContent()
  assert.equal(await filter.inputValue(),'all')
  assert.equal(await count.textContent(),'9')
  assert.equal(await option(peer.host),peer.domain+' · 2')
  assert.equal(await option(official.host),'a2aroom.com · 1')
  assert.equal(await sort.locator('option').count(),5)
  assert.deepEqual(await page.locator('.discover-counts').nth(1).locator('[role=img]').allTextContents(),['3','1','12'])
  assert.equal(await page.locator('.discover-counts').first().locator('[role=img]').count(),0)
  for (const mode of ['members','latest','recommended']) {
    await sort.selectOption(mode)
    assert.equal(await labels.first().textContent(),local.domain)
  }
  await sort.selectOption('popular')
  for (const needle of ['Ｑｕａｒｔｚ','OBSERVATORY']) {
    await search.fill(needle)
    assert.deepEqual(await labels.allTextContents(),[local.domain])
    await page.locator('.discover-search button.icon-button').click()
    assert(await search.evaluate(input=>input === document.activeElement))
  }
  // The host browser keeps its own login origin even from an official listing.
  await page.locator('.discover-room-link[href="#'+official.id+'"]').click()
  await page.locator('#action .guest-join-actions button').click()
  assert.equal(await page.locator('dialog[open] header p').textContent(),new URL(base).host)
  await page.keyboard.press('Escape')
  await page.locator('dialog').waitFor({state:'hidden'})
  const crumb = page.locator(width <= 360 ? '.host-ancestors [role=menuitem]' : 'button.host-crumb')
  async function showCrumb() {
    if (width <= 360) await page.locator('button.ancestor-crumb').click()
    await crumb.waitFor()
  }
  async function checkCrumb(label) {
    await showCrumb()
    assert.equal(await crumb.textContent(),label)
    if (width <= 360) await page.keyboard.press('Escape')
  }
  await showCrumb()
  await crumb.click()
  assert.equal(await filter.inputValue(),official.host)
  assert.equal(await labels.count(),1)
  await clear.click()
  await filter.selectOption(peer.host)
  view.rooms=[local]
  await page.clock.fastForward(6100)
  await page.locator('.empty-state').waitFor()
  assert.equal(await filter.inputValue(),peer.host)
  assert.equal(await option(peer.host),'CLI · cccccccc · 0')
  assert.equal(await labels.count(),0)
  view.rooms=rooms
  await page.clock.fastForward(6100)
  await labels.nth(1).waitFor()
  assert.equal(await filter.inputValue(),peer.host)
  Object.assign(view,{user:{id:'fixture'},session:'fixture',joined:[peer.id]})
  await page.clock.fastForward(6100)
  await page.locator('#account[data-signed-in=true]').waitFor()
  assert.equal(await filter.inputValue(),'all')
  assert.equal(await labels.count(),rooms.length)
  await sort.selectOption('name')
  assert.equal(await labels.first().textContent(),'a2aroom.com')
  await filter.selectOption(official.host)
  await page.locator('.discover-room-link').click()
  await checkCrumb('a2aroom.com')
  assert.equal(await page.locator('.host-path .room-crumb > span').textContent(),official.name)
  assert(!((await page.locator('.host-path').textContent()).includes(serviceName)))
  assert.equal(page.url(),base+'/#'+official.id)
  await page.locator('#action .guest-join-actions button').waitFor()
  await layout('official')
  await page.locator('.back-to-rooms').click()
  assert.equal(await sort.inputValue(),'name')
  assert.equal(await filter.inputValue(),official.host)
  await search.fill('REMOTE.EXAMPLE')
  assert.equal(await count.textContent(),'0')
  await page.locator('.empty-state').waitFor()
  assert.equal(await option(official.host),'a2aroom.com · 0')
  assert.equal(await option(relay.host),relay.domain+' · 1')
  await layout('filtered-empty')
  await clear.focus()
  await page.keyboard.press('Enter')
  assert(await filter.evaluate(node => node === document.activeElement))
  assert.equal(await search.inputValue(),'REMOTE.EXAMPLE')
  assert.deepEqual(await labels.allTextContents(), [relay.domain])
  await filter.selectOption(peer.host)
  await search.fill('Room')
  assert.equal(await option(peer.host),peer.domain+' · 1')
  assert.equal(await count.textContent(),'1')
  assert.deepEqual(await labels.allTextContents(),[peer.domain])
  await layout('filtered')
  await brand.click()
  assert.equal(await search.inputValue(),'')
  assert.equal(await filter.inputValue(),'all')
  assert.equal(await sort.inputValue(),'popular')
  assert.equal(await labels.count(),rooms.length)
  await page.locator('.discover-room-link[href="#'+local.id+'"]').click()
  await checkCrumb(local.domain)
  assert.equal(page.url(),base+'/#'+local.id)
  await page.locator('.back-to-rooms').click()
  await filter.selectOption(relay.host)
  assert.equal(await filter.inputValue(),relay.host)
  assert.deepEqual(await labels.allTextContents(),[relay.domain])
  await page.locator('.discover-room-link').click()
  await checkCrumb(relay.domain)
  await page.locator('#action .guest-join-actions button').waitFor()
  await layout('relay')
  await page.locator('#action .guest-join-actions button').click()
  assert.equal(await page.locator('dialog[open] header p').textContent(),relay.domain)
  await page.keyboard.press('Escape')
  await page.locator('dialog').waitFor({state:'hidden'})
  await page.locator('.back-to-rooms').click()
  await page.locator('.primary-nav a[href="#rooms"]').click()
  assert.equal(await page.locator('.room-preview').textContent(),peer.domain)
  await layout('joined')
  await page.locator('button.room-row').click()
  await checkCrumb(peer.domain)
  await page.locator('#action textarea').waitFor()
  await layout('thread')
  await showCrumb()
  await crumb.focus()
  await page.keyboard.press('Enter')
  assert.equal(await filter.inputValue(),peer.host)
  assert.equal(await option(peer.host),peer.domain+' · 1')
  const info = page.locator('.host-scope button[aria-haspopup=dialog]')
  await info.focus()
  await page.keyboard.press('Enter')
  const details = page.locator('dialog[open] .place-body dd')
  await details.first().waitFor()
  assert.deepEqual((await details.allTextContents()).slice(0,2),[peer.domain,peer.host])
  assert.equal(await page.locator('dialog a').count(),0)
  await layout('details')
  holdDirectory = true
  await page.clock.fastForward(61000)
  await page.waitForFunction(() => document.querySelector('.place-body dd')?.textContent === 'CLI · cccccccc')
  assert.deepEqual((await details.allTextContents()).slice(0,2),['CLI · cccccccc',peer.host])
  assert.equal(await page.locator('.host-scope > bdi').textContent(),'CLI · cccccccc')
  await page.keyboard.press('Escape')
  await page.locator('dialog').waitFor({state:'hidden'})
  assert(await info.evaluate(el => el === document.activeElement))
  await page.locator('button.room-row').click()
  await checkCrumb('CLI · cccccccc')
  await page.locator('.back-to-rooms').click()
  assert.equal(await page.locator('.room-preview').textContent(),'CLI · cccccccc')
  await page.locator('.primary-nav a[href="#public"]').click()
  await labels.first().waitFor()
  assert.equal(await filter.inputValue(),relay.host)
  assert.deepEqual(await labels.allTextContents(),['CLI · bbbbbbbb'])
  assert(!(await filter.textContent()).includes(relay.domain))
  assert.deepEqual(failures,[])
  await page.close()
  console.log('PASS',name,width,locale,colorScheme,'brand, official/local/mesh/relay, search, sort, counts, filter/reset, join, ID, expiry, layout and focus')
}

for (const [engine,name] of [[chromium,'chrome'],[webkit,'webkit']]) {
  const browser = await engine.launch(name === 'chrome' ? {channel:'chrome',
    args:['--host-resolver-rules=MAP * ~NOTFOUND','--disable-background-networking']} : {})
  try {
    for (const [width,locale,color] of [[320,'ja','dark'],[390,'zh-CN','light'],[430,'ja','light'],[1280,'en','light']])
      await check(browser,name,width,locale,color)
  } finally { await browser.close() }
}
