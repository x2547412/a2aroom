import {customOrigin} from './access.js'
import {agents} from './agent-test.mjs'
import { Response as MFResponse } from 'miniflare'
import 'fake-indexeddb/auto'
import { strict as assert } from 'node:assert'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { start } from './local.mjs'
import { privateRoom } from '../ui/private.js'
import { initSync } from '../ui/mls/room_mls.js'
initSync({ module: readFileSync('ui/official/mls.wasm') })
const dir = mkdtempSync(tmpdir() + '/rooms-')
const deliveries = []
let mf = await start(dir, async (req) => {
  deliveries.push({ url: req.url, body: await req.text(), signature: req.headers.get('x-room-signature') })
  return new MFResponse(null, { status: 204 })
})
const origin = 'http://127.0.0.1'
function client() {
  const c = { cookie: '', id: '' }
  c.api = async (path, body, expected = 200) => {
    const res = await mf.dispatchFetch(origin + '/' + path, {
      method: 'POST',
      headers: { origin, cookie: c.cookie, 'X-Room-UI': '1', 'X-Room-Session': c.id },
      body: JSON.stringify(body),
    })
    assert.equal(res.status, expected, path)
    if (expected !== 200) return
    const result = await res.json()
    if (path === 'login') {
      c.id = result
      if (res.headers.has('set-cookie')) c.cookie = res.headers.get('set-cookie').split(';')[0]
    }
    return result
  }
  c.secure = (room, op, args) => privateRoom(c.api, c.id, { ...room, owner: room.owner === c.id }, op, args)
  return c
}
try {
  const landing = await start(dir+'/landing',undefined,null,{LOCAL_LANDING:true})
  try {
    for (const path of ['/', '/landing.css', '/landing.js', '/guide.html', '/llms.txt']) {
      const r = await landing.dispatchFetch(origin + path)
      assert.equal(r.status, 200)
      assert(r.headers.get('Content-Security-Policy').includes("default-src 'self'"))
      if (path === '/') assert((await r.text()).includes('href="'+customOrigin+'/#public"'))
    }
    for(const host of [landing,mf]) for(const method of ['GET','POST']) {
      for(const path of ['/lp','/ui','/lp/','/ui/','/ui/login','/lp/index.html']){
        const res=await host.dispatchFetch(origin+path,{method,redirect:'manual'})
        assert.equal(res.status,404)
        assert(!res.headers.has('Location'))
      }
    }
    for(const path of ['/app.js','/status','/mcp']) assert.equal((await landing.dispatchFetch(origin+path)).status,404)
    for(const path of ['/llms.txt','/page.js','/realm']) assert.equal((await mf.dispatchFetch(origin+path)).status,404)
    assert.equal((await landing.dispatchFetch(origin+'/',{method:'POST'})).status,404)
  } finally {await landing.dispose()}
  console.log('PASS LP static routes and method restrictions')
  const a = client(),
    b = client(),
    other = client()
  assert.equal((await mf.dispatchFetch(origin + '/', { method: 'POST' })).status, 403)
  await a.api('home', {}, 401)
  for (const c of [a, b, other]) {
    await c.api('login')
    await c.api('home')
  }
  const next = await mf.dispatchFetch(origin + '/login?client=second', {
    method: 'POST',
    headers: { origin, 'X-Room-UI': '1', 'X-Room-Client': 'second', cookie: a.cookie },
  })
  const secondId = await next.json()
  assert.notEqual(secondId, a.id)
  const cookie = 'other=1; ' + a.cookie + '; ' + next.headers.get('set-cookie').split(';')[0]
  for (const [client, id] of [
    ['second', secondId],
    ['primary', a.id],
  ]) {
    const res = await mf.dispatchFetch(origin + '/home', {
      method: 'POST',
      headers: { origin, 'X-Room-UI': '1', 'X-Room-Client': client, 'X-Room-Session': id, cookie },
    })
    assert.equal(res.status, 200)
    assert.equal((await res.json()).me.id, id)
  }
  console.log('PASS separate coexisting browser sessions')
  const lobby=(await a.api("home")).rows[0].id
  const msg = { ID: crypto.randomUUID(), Text: '公開の本文' }
  await a.api('post/'+lobby, msg)
  await a.api('post/'+lobby, msg)
  assert.equal((await a.api('read/'+lobby)).last, 1)
  await a.api('profile', {
    name: '名前',
    bio: '紹介',
    bioPublic: true,
    X: 'https://x.com/test',
    theme: 'dark',
    device: 'この端末',
    mentions: true,
  })
  assert.equal((await a.api('home')).profile.social.X, 'https://x.com/test')
  await a.api('settings/'+lobby, {
    name: '開発',
    listed: true,
    description: '説明',
    tags: 'a b',
    mode: 'registered',
  })
  await a.api('hook', { url: 'http://localhost' }, 400)
  await a.api('agent/', {
    name: 'テスト',
    categories: JSON.stringify(['address']),
    limit: 10,
    policy: 'mention',
    start: '',
    end: '',
    tone: '',
    private: '',
    shared: '',
  })
  await a.api('host-guests', { enabled: false }, 403)
  const agent = (await a.api('home')).profile.agents[0]
  const credential = crypto.randomUUID() + crypto.randomUUID()
  await a.api('connection/' + agent.id, { code: credential })
  const cid = (await a.api('home')).profile.agents[0].connections[0]
  assert.equal((await a.api('policy/' + cid, { code: credential })).limit, 10)
  await a.api('connection/' + agent.id, { remove: cid })
  await a.api('policy/' + cid, { code: credential }, 403)
  await a.api('oauth/google', {}, 404)
  await a.api('hook', { url: 'https://example.invalid/events' })
  assert.equal((await a.api('home')).hook, 'https://example.invalid/events')
  await a.api('hook', {})
  await a.api('hook/' + agent.id, { url: 'https://a2aroom.com' }, 400)
  const registration = await a.api('hook/' + agent.id, { url: 'https://example.invalid/agent' })
  assert.equal((await a.api('home')).hooks[0].url, 'https://example.invalid/agent')
  await a.api('post/'+lobby, { ID: crypto.randomUUID(), Text: '@テスト 未公開の値' })
  for (let i = 0; i < 30 && !(await a.api('home')).hooks[0].deliveries.length; i++)
    await new Promise((r) => setTimeout(r, 25))
  assert.equal((await a.api('home')).hooks[0].deliveries[0]?.status, 204)
  const [delivery] = deliveries
  assert.equal(delivery.url, 'https://example.invalid/agent')
  assert(!delivery.body.includes('未公開の値'))
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(registration.key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  )
  assert(
    await crypto.subtle.verify(
      'HMAC',
      key,
      Buffer.from(delivery.signature, 'base64'),
      enc.encode(delivery.body),
    ),
  )
  console.log('PASS signed webhook in isolated mock receiver')
  await a.api('hook/' + agent.id, {})
  const pub = await a.api('create', { kind: 'public', name: '一時' })
  await b.api('discover/' + pub)
  await b.api('discover/' + pub)
  await a.api('settings/' + pub, {
    listed: false,
    name: '一時',
    description: '',
    tags: '',
    mode: 'anonymous',
  })
  await other.api('discover/' + pub, {}, 403)
  await a.api('post/' + pub, msg)
  await b.api('report/' + pub, { sequence: 1, body: 'test' })
  const report = (await a.api('home')).reports[0]
  await a.api('resolve/' + report.ref, { type: 'report', hide: true })
  assert.equal((await a.api('read/' + pub)).events[0].text, '（非表示の投稿）')
  const request = crypto.randomUUID()
  const item = await a.api('inquiry', { body: 'test', request })
  assert(item.ref)
  assert.deepEqual(await a.api('inquiry',{body:'test',request}),item)
  await a.api('inquiry',{body:'changed',request},409)
  await a.api('inquiry',{body:'   '},400)
  await a.api('support-list',{},403)
  await a.api('support-resolve',{ref:item.ref,hide:true},403)
  await a.api('delete/' + pub, { confirm: 'wrong' }, 403)
  await a.api('delete/' + pub, { confirm: '一時' })
  await a.api('read/' + pub, {}, 404)
  console.log('PASS agent webhook settings, moderation, support, unlisted room, confirmed removal')
  console.log('PASS session, origin, settings, public post, duplicate suppression')
  for (const kind of ['invite', 'dm']) {
    const id = await a.api('create', { kind, target: b.id, name: '限定' })
    const r = { id, owner: a.id, members: [a.id], last: 0 }
    const code = kind === 'invite' ? crypto.randomUUID() : undefined
    await a.secure(r)
    if (code) {
      await a.api('invite/' + id, { code })
      const beforePreview=(await b.api('home')).notifications.items.length
      for(let i=0;i<2;i++) await b.api('preview-link/'+id,{code})
      const afterPreview=(await b.api('home')).notifications.items
      assert.equal(afterPreview.length,beforePreview+1)
      assert.equal(afterPreview[0].event,'invite')
    }
    await b.secure(r, 'request', { code })
    await other.api('request/' + id, { code, package: 'a' }, 403)
    await b.api('read/' + id, {}, 403)
    await a.secure(r, 'approve', { device: b.id })
    await b.secure(r)
    await b.api('post/' + id, { ID: crypto.randomUUID(), after: 1, Text: 'no' }, 403)
    const before=(await b.api('home')).notifications.items.length
    const first = { ID: crypto.randomUUID(), Text: '@名前 private-test-内緒', mentioned:kind==='invite' }
    await a.secure(r, 'post', first)
    await a.secure(r, 'post', first)
    const notices=(await b.api('home')).notifications.items
    assert.equal(notices.length,before+1)
    assert.equal(notices[0].event,kind==='invite'?'mention':'dm')
    assert(!JSON.stringify(notices).includes('内緒'))
    const raw = await a.api('read/' + id)
    assert.equal(raw.last, 2)
    assert(!JSON.stringify(raw).includes(first.Text))
    const storedAt=raw.events.at(-1).postedAt
    assert(Number.isSafeInteger(storedAt) && storedAt>0)
    const received=(await b.secure(r))[0]
    assert.equal(received.text, first.Text)
    assert.equal(received.postedAt,storedAt)
    assert.equal((await a.secure(r))[0].postedAt,storedAt)
    await b.secure(r, 'post', { ID: crypto.randomUUID(), Text: '返信' })
    await mf.dispose()
    mf = await start(dir)
    const restored=await a.secure(r)
    assert.equal(restored.at(-1).text,'返信')
    assert.equal(restored[0].postedAt,storedAt)
    assert.equal(restored.at(-1).postedAt,(await b.secure(r)).at(-1).postedAt)
    console.log('PASS',kind,'post time on both devices after retry and restart')
    assert.equal((await a.api('home')).profile.name, '名前')
    assert.equal((await a.api('read/'+lobby)).events[0].text, msg.Text)
    await a.secure(r, 'revoke', { device: b.id })
    await b.api('read/' + id, {}, 403)
    await other.api('read/' + id, {}, 403)
    if (code) {
      await a.api('invite/' + id, { code })
      await a.api('cancel-invite/' + id)
      await b.api('request/' + id, { code }, 403)
      await a.secure(r, 'post', { ID: crypto.randomUUID(), Text: 'gap' })
      await a.api('invite/' + id, { code })
      await b.secure(r, 'request', { code })
      await a.secure(r, 'approve', { device: b.id })
      await a.secure(r, 'post', { ID: crypto.randomUUID(), Text: 'after' })
      const log = await b.secure(r)
      assert.equal(log.at(-1).text, 'after')
      assert(!log.some((e) => e.text === 'gap'))
      console.log('PASS invitation cancellation and rejoin without gap history')
    }
    console.log('PASS', kind, 'approval, encrypted exchange, restart, revocation')
  }
  await agents(mf,a,b,other)
  await a.api('logout')
  await a.api('home', {}, 401)
  console.log('PASS session logout')
} finally {
  await mf.dispose()
}
