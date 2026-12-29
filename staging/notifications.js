import { buildPushHTTPRequest } from '@pushforge/builder'
import { base64url } from 'jose'
import { customOrigin } from './access.js'

const labels = {
  mention: 'メンションが届きました',
  dm: 'DMが届きました',
  invite: 'ルームに招待されました',
  payment_request: '送金の受け取り依頼が届きました',
  payment_complete: '送金が完了しました',
}
const channels = ['app', 'mail', 'push', 'hook']
function check(ok) {
  if (!ok) throw new Response(null, { status: 400 })
}
function settings(s) {
  const saved = s.get('notice-settings') || {}
  return Object.fromEntries(
    Object.keys(labels).map((k) => [
      k,
      {
        app: true,
        mail: false,
        push: false,
        hook: k === 'mention',
        ...saved[k],
      },
    ]),
  )
}
export function notifications(s, device) {
  return {
    items: (s.get('notice-items') || []).filter(x=>!x.target || x.target===device),
    settings: settings(s),
    mailReady: mailReady(s.env, s.get('notice-mail')),
    pushReady: !!s.get('notice-sub:' + device),
    results: s.get('notice-results') || [],
  }
}
export async function configure(s, device, b) {
  const { event, channel, enabled, subscription } = b
  if (b.action === 'read') {
    const items = s.get('notice-items') || []
    for (const x of items) if ((!x.target || x.target===device) && (x.id === b.id || b.id === 'all')) x.read = true
    s.put('notice-items', items)
  } else if (b.action === 'set') {
    check(Object.hasOwn(labels, event) && channels.includes(channel) && typeof enabled === 'boolean')
    const prefs = settings(s)
    prefs[event][channel] = enabled
    s.put('notice-settings', prefs)
  } else if (b.action === 'key') {
    // One VAPID identity per account, including concurrent first registrations.
    if (!s.get('notice-vapid')) {
      const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
        'sign',
        'verify',
      ])
      const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey)
      const raw = await crypto.subtle.exportKey('raw', pair.publicKey)
      if (!s.get('notice-vapid'))
        s.put('notice-vapid', { jwk, public: base64url.encode(new Uint8Array(raw)) })
    }
    return s.get('notice-vapid').public
  } else if (b.action === 'subscribe') {
    const key = 'notice-sub:' + device
    if (subscription === null) s.put(key, null)
    else {
      const { endpoint, keys } = subscription
      check(
        s.get('notice-vapid') &&
          typeof endpoint === 'string' &&
          endpoint.length < 2048 &&
          /^https:\/\/(fcm\.googleapis\.com|(?:[a-z0-9-]+\.)*push\.services\.mozilla\.com|(?:[a-z0-9-]+\.)*push\.apple\.com|(?:[a-z0-9-]+\.)*notify\.windows\.com)\//.test(
            endpoint,
          ) &&
          /^[\w-]{87}$/.test(keys?.p256dh) &&
          /^[\w-]{22}$/.test(keys?.auth),
      )
      s.put(key, { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } })
    }
  } else check(false)
  s.notify()
  return true
}

function mailReady(env, to) {
  return !!(env.EMAIL && env.NOTICE_FROM && to && to === env.OWNER)
}

export async function sendNoticeEmail(env, to, label) {
  check(mailReady(env, to))
  await env.EMAIL.send({
    from: env.NOTICE_FROM,
    to,
    subject: 'A2aroom · ' + label,
    text: label + '。\n' + customOrigin + '/?notifications=1',
  })
  return { status: 200 }
}

async function deliver(s, channel, event, send) {
  let status = 0
  try {
    const res = await send()
    status = res.status
    await res.body?.cancel()
  } catch {}
  s.put(
    'notice-results',
    [{ event, channel, status, time: Date.now() }, ...(s.get('notice-results') || [])].slice(0, 20),
  )
  s.notify()
  return status
}

// Only pass explicit metadata across account boundaries. Never spread an event or a payment.
export function receive(s, event, room, sequence, target, amounts) {
  check(Object.hasOwn(labels, event))
  if (event === 'mention' && s.get('profile')?.mentions === false) return
  const pref = settings(s)[event]
  const id = crypto.randomUUID()
  if (pref.app) {
    const item = { id, event, time: Date.now(), read: false }
    if (amounts?.rail === 'eth' && ['payment_request','payment_complete'].includes(event))
      item.eth = amounts.amount
    else if (event === 'payment_complete' && amounts)
      item.amounts = {units:amounts.units,fee:amounts.fee,net:amounts.net}
    if (target) item.target = target
    s.put('notice-items', [item, ...(s.get('notice-items') || [])].slice(0, 100))
  }
  s.notify()
  if (target) return // Local device mentions stay in the app.
  const hook = s.get('hook')
  if (pref.hook && hook && !hook.paused)
    s.ctx.waitUntil(s.sendHook({ ...hook, event, id: room, seq: sequence }))
  const options = { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10000) }
  const to = s.get('notice-mail')
  if (pref.mail && mailReady(s.env, to))
    s.ctx.waitUntil(deliver(s, 'mail', event, () => sendNoticeEmail(s.env, to, labels[event])))
  if (pref.push)
    for (const device of s.all('device:')) {
      const key = 'notice-sub:' + device.id
      const subscription = s.get(key)
      if (!device.verified || device.disabled || !subscription) continue
      s.ctx.waitUntil(
        deliver(s, 'push', event, async () => {
          const req = await buildPushHTTPRequest({
            privateJWK: s.get('notice-vapid').jwk,
            subscription,
            message: { payload: { title: 'A2aroom', body: labels[event] }, adminContact: customOrigin },
          })
          return fetch(req.endpoint, { ...options, headers: req.headers, body: req.body })
        }).then((status) => {
          if ([404, 410].includes(status) && s.get(key)?.endpoint === subscription.endpoint)
            s.put(key, null)
        }),
      )
    }
}

export function paymentNotice(store, p, state) {
  if (!['pending', 'completed'].includes(state)) return
  for (const handle of state === 'pending' ? [p.to] : [p.from, p.to]) {
    const principal = store.get('principal:' + handle)
    if (principal)
      store.ctx.waitUntil(
        Promise.resolve().then(() =>
          store.env.HOST.getByName(principal).receiveNotice(
            state === 'pending' ? 'payment_request' : 'payment_complete',
            undefined, undefined,
            p.rail==='eth' ? {rail:'eth',amount:p.amount} : state==='completed' && p.deductFee ? {units:p.units,fee:p.fee,net:p.net} : undefined,
          ),
        ),
      )
  }
}
