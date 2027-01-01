// Run after npm run build:ui. Every HTTP request and WebSocket is intercepted.
// A shell disagreement must make no API, storage or authentication attempt.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {chromium, webkit} from 'playwright'

const asset = ext => {
  const data = readFileSync('staging/ui-dist/app.' + ext)
  assert(data.equals(readFileSync('cli/dist/web.' + ext)), 'delivery paths differ for ' + ext)
  return data
}
const script = asset('js')
const css = asset('css')
const local = readFileSync('cli/web.html','utf8')
const official = readFileSync('ui/official/index.html','utf8')
  .replace('<div id="root"></div>','<div id="root"><main class="boot"></main></div>')
  .replace('src="/app.js"', 'src="/app.js?v=' + 'a'.repeat(64) + '"')
const origin = 'https://shell.example.test'
const cases = [
  [local,'independent'],
  [official,'official'],
  [official,'visitor'],
  [official,'visitor','legacy'],
  [local.replace('data-app="independent"', ''), 'reject'],
  [local.replace('/web.js','/app.js'), 'reject'],
  [official.replace('/app.js','/web.js'), 'reject'],
  [official.replace('class="boot"', ''), 'reject'],
  [official.replace('<body>', '<body data-app="independent">'), 'reject'],
  [local.replace('/web.js','https://other.example.test/web.js'), 'reject'],
]

async function check(browser, html, expected, provider) {
  const page = await browser.newPage({serviceWorkers:'block', reducedMotion:'reduce'})
  const entries = [], failures = []
  page.setDefaultTimeout(7000)
  page.on('pageerror', error => failures.push(error.name))
  await page.routeWebSocket('**/*', ws => { failures.push('socket'); return ws.close() })
  await page.addInitScript(() => {
    // Exercise conflicting launch hints on the same origin.
    localStorage.setItem('data-app','official')
    sessionStorage.setItem('room.session','synthetic-session')
    window.databasesOpened = []
    const open = indexedDB.open.bind(indexedDB)
    indexedDB.open = (name, ...args) => {
      window.databasesOpened.push(name)
      return open(name, ...args)
    }
  })
  if (expected === 'visitor') await page.addInitScript(() => {
    sessionStorage.removeItem('room.session')
    sessionStorage.setItem('a2aroom.intro.dismissed','1')
  })
  await page.route('**/*', route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    if (path === '/app.js' || path === '/web.js') return route.fulfill({body:script,
      contentType:'text/javascript',headers:{'access-control-allow-origin':origin}})
    if (url.origin !== origin) {
      failures.push('unexpected origin')
      return route.abort()
    }
    if (path === '/') return route.fulfill({body:html,contentType:'text/html'})
    if (path === '/app.css' || path === '/web.css') return route.fulfill({body:css,contentType:'text/css'})
    if (request.method() === 'GET' && path.startsWith('/icons/')) return route.fulfill({status:204})
    if (expected === 'visitor') {
      if (request.method() === 'GET') return route.fulfill({status:204})
      if (path === '/status') return route.fulfill({json:{staging:true,google:true}})
      if (path === '/identity') return route.fulfill({status:401})
      if (path === '/browse' || path === '/federation/list') return route.fulfill({json:[]})
      if (path === '/guest-rooms') return route.fulfill({json:{enabled:false}})
      if (path === '/auth/access' && request.postData() === '{"action":"methods"}')
        return route.fulfill(provider === 'legacy' ? {status:404} : {json:{google:true,passkey:true,email:false}})
    }
    entries.push(path)
    if (path === '/api/list') {
      if ('x-room-session' in request.headers()) failures.push('wrong session')
      return route.fulfill({json:{rooms:[],host:'a'.repeat(32)}})
    }
    if (path === '/status') return route.fulfill({status:503})
    failures.push('unexpected request')
    return route.abort()
  })
  await page.goto(origin+'/?app=independent&mode=official#public')
  if (expected === 'visitor') {
    // Public visitors use settings without an independent account adapter.
    await page.locator('.directory-login').click()
    const dialog = page.locator('dialog[open]')
    await dialog.locator('.google-login').waitFor()
    const supported = provider !== 'legacy' && await page.evaluate(() =>
      !!(window.isSecureContext && window.PublicKeyCredential?.prototype.toJSON))
    assert.equal(await dialog.locator('[data-passkey=login]').count(), +supported)
    assert.equal(await dialog.locator('[data-passkey=signup], [data-access=email], input').count(),0)
    await dialog.locator('.link-button[aria-label]').click()
    for (const field of ['appearance','language']) await page.locator('[data-page='+field+'] select').waitFor()
    assert.deepEqual(entries,[])
  } else if (expected === 'reject') {
    await page.locator('html.boot-error, #root > button').first().waitFor({state:'attached'})
    assert.deepEqual(entries,[])
    assert.deepEqual(await page.evaluate(() => window.databasesOpened),[])
  } else if (expected === 'independent') {
    await page.locator('.radix-themes .independent-brand').waitFor()
    assert.deepEqual(entries,['/api/list'])
  } else {
    await page.locator('.radix-themes .boot.failed').waitFor()
    assert.deepEqual(entries,['/status'])
    assert.deepEqual(await page.evaluate(() => window.databasesOpened),[])
  }
  assert.deepEqual(failures,[])
  await page.close()
}

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch(engine === chromium ?
    {channel:'chrome',args:['--host-resolver-rules=MAP * ~NOTFOUND','--disable-background-networking']} : {})
  try {
    for (const example of cases) await check(browser,...example)
    console.log('PASS', engine.name(), 'identical assets, isolated adapters, conflicting hints, mismatched and foreign modules')
  } finally { await browser.close() }
}
