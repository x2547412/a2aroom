import { connect, checkRecipient, destination } from './connect.js'
import { paymentNotice } from './notifications.js'
import { side } from './device-link.js'
import {
  stripe,
  validSnapshot,
  checkout,
  stripeStatus,
  transferNet,
  reverseNet,
  refund,
  confirmations,
  ensure,
} from './payment-rails.js'
import { isStageOrigin, origin } from './access.js'
import { isAccountPayee, isAgentPayee } from '../ui/payment-recipients.js'

// One private payment message per sender/requestId, indexed in both DM inboxes.
// Only the authenticated account object can provide a principal or agent ID.
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
function mention(value, allowAgent = false) {
  ensure(isAccountPayee(value) || (allowAgent && isAgentPayee(value)))
  return value.slice(1)
}
const walletRail = (rail) => rail === 'usdc' || rail === 'eth'
function amount(rail, value) {
  if (rail === 'eth') {
    ensure(typeof value === 'string' && /^(0|[1-9]\d{0,5})(\.\d{1,18})?$/.test(value))
    const [whole, part = ''] = value.split('.')
    const wei = BigInt(whole + part.padEnd(18, '0'))
    ensure(wei > 0n)
    return wei.toString()
  }
  ensure(typeof value === 'string' && /^(0|[1-9]\d{0,5})(\.\d{1,6})?$/.test(value))
  if (rail === 'stripe') {
    ensure(!value.includes('.') && +value >= 50 && +value <= 100000)
    return +value
  }
  const [whole, part = ''] = value.split('.')
  const n = Number(whole + part.padEnd(6, '0'))
  ensure(rail === 'usdc' && n > 0 && n <= 100000000)
  return n
}
function update(store, p, state, actor, fields = {}) {
  if (p.state !== state) paymentNotice(store, p, state)
  if (p.state !== state) p.history.push({ state, at: Date.now(), actor })
  Object.assign(p, fields, { state })
  store.put('payment:' + p.id, p)
  return p
}
function current(store, id) {
  const p = store.get('payment:' + id)
  ensure(p, 404)
  if (p.state === 'pending' && Date.now() >= p.expires) update(store, p, 'expired', 'clock')
  return p
}
function view(p, me, agent) {
  const { id, from, to, rail, amount, units, message, state, expires, history, hash, count } = p
  const data = { id, from, to, rail, amount, units, message, state, expires, history, hash, count }
  if (p.chat) data.chat = p.chat
  if (p.deductFee) Object.assign(data, { deductFee: true, fee: p.fee, net: p.net, reversed: p.reversed })
  if (walletRail(rail))
    Object.assign(data, {
      fromWallet: p.fromWallet,
      toWallet: p.toWallet,
      nonce: p.nonce,
      validBefore: p.validBefore,
    })
  if (me === from && state === 'checkout' && (!agent || p.history[0].actor === agent)) data.url = p.url
  return data
}
const policyKey = (me, id) => 'pay-rule:' + me + ':' + id
function visible(p, me, rule) {
  if (me !== p.to && me !== p.from) return false
  return (
    !rule ||
    (rule.peer === (me === p.to ? p.from : p.to) &&
      rule.rail === p.rail &&
      BigInt(p.units) <= BigInt(rule.limit))
  )
}
function reserve(store, p, me, agent, rule) {
  if (!agent) return
  const key = 'pay-budget:' + me + ':' + agent + ':' + p.rail + ':' + Math.floor(Date.now() / 86400000)
  const total = BigInt(store.get(key) || 0) + BigInt(p.units)
  ensure(total <= BigInt(rule.limit), 403)
  store.put(key, p.rail === 'eth' ? total.toString() : Number(total))
}
// Aliases cannot collide with u_ accounts or g_ browser guests. The signed
// DM binding is immutable. Do not create a fake Google principal for notices.
function boundAgent(store, alias) {
  if (!isAgentPayee('@' + alias)) return false
  const handle = store.get('agent-dm:' + alias)
  return !!handle && store.get('dm-agent:' + handle) === alias
}
function prepare(store, principal, agent, action, b, site, verified, chat) {
  const self = principal.startsWith('self-agent:')
  const me = self ? principal.slice('self-agent:'.length) : store.get('handle:' + principal)
  if (self) {
    ensure(!agent && boundAgent(store, me), 403)
    ensure(['wallet','list','create','accept','decline','authorize','confirm','sync'].includes(action), 403)
  } else ensure(me && store.get('principal:' + me) === principal, 403)
  const actor = agent || me
  const rule = agent && store.get(policyKey(me, agent))
  ensure(!agent || rule, 403)
  const wallet = store.get('pay-wallet:' + me)
  if (action === 'wallet') {
    ensure(
      !agent &&
        typeof b.address === 'string' &&
        /^0x[0-9a-fA-F]{40}$/.test(b.address) &&
        !/^0x0+$/.test(b.address),
    )
    store.put('pay-wallet:' + me, b.address.toLowerCase())
    return true
  }
  if (action === 'policy') {
    ensure(!agent && uuid.test(b.agent))
    const value =
      b.enabled === true
        ? {
            agent: b.agent,
            peer: mention(b.peer),
            rail: b.rail,
            amount: b.amount,
            limit: amount(b.rail, b.amount),
          }
        : null
    store.put(policyKey(me, b.agent), value)
    return true
  }
  if (action === 'list') {
    const rows = store
      .all('pay-index:' + me + ':')
      .map((id) => current(store, id))
      .filter((p) => visible(p, me, rule))
    return {
      me,
      wallet,
      rules: agent ? [] : store.all('pay-rule:' + me + ':').filter(Boolean),
      rows: rows.sort((a, b) => b.expires - a.expires).map((p) => view(p, me, agent)),
    }
  }
  if (action === 'create') {
    const to = mention(b.to, !agent),
      units = amount(b.rail, b.amount)
    const toAgent = isAgentPayee(b.to)
    if (self || toAgent) ensure(walletRail(b.rail), 403)
    ensure(to !== me && (toAgent ? boundAgent(store, to) : store.get('principal:' + to)), 404)
    ensure(
      typeof b.requestId === 'string' &&
        uuid.test(b.requestId) &&
        typeof b.message === 'string' &&
        b.message.trim() &&
        b.message.length <= 240,
    )
    // A linked browser signs as its own leaf, while both DM histories
    // attribute the message to the original participant's device.
    if (chat?.ref) {
      const room = store.get('mesh-room:' + chat.ref.room)
      if (room?.kind === 'dm')
        chat = { ...chat, ref: { ...chat.ref, author: side(room, chat.ref.author) } }
    }
    const request = 'pay-message:' + me + ':' + b.requestId
    const existing = store.get(request)
    if (existing) {
      const p = current(store, existing)
      ensure(
        JSON.stringify(p.chat) === JSON.stringify(chat?.ref) &&
          p.to === to &&
          p.rail === b.rail &&
          p.units === units &&
          p.message === b.message &&
          visible(p, me, rule),
        409,
      )
      return view(p, me, agent)
    }
    ensure(!walletRail(b.rail) || wallet, 422)
    if (chat?.checkOnly) return { from: me }
    if (self) {
      const key = 'agent-payment-rate:' + me
      const now = Date.now()
      const recent = (store.get(key) || []).filter(t => now - t < 60000)
      ensure(recent.length < 20, 429)
      store.put(key,[...recent,now])
    }
    const p = {
      chat: chat?.ref,
      id: crypto.randomUUID(),
      from: me,
      to,
      units,
      amount: b.amount,
      rail: b.rail,
      message: b.message,
      origin: isStageOrigin(site) ? site : origin,
      expires: Date.now() + 86400000,
      history: [],
    }
    if (p.rail === 'stripe') p.deductFee = true
    if (walletRail(p.rail)) p.fromWallet = wallet
    ensure(visible(p, me, rule), 403)
    reserve(store, p, me, agent, rule)
    store.put(request, p.id)
    for (const handle of [me, to]) store.put('pay-index:' + handle + ':' + p.id, p.id)
    return view(update(store, p, 'pending', actor), me)
  }
  ensure(uuid.test(b.id))
  const p = current(store, b.id)
  ensure(visible(p, me, rule), 403)
  if (action === 'accept' || action === 'decline') {
    ensure(me === p.to, 403)
    ensure(p.state === 'pending', 409)
    if (action === 'decline') return view(update(store, p, 'declined', actor), me)
    if (walletRail(p.rail)) {
      ensure(wallet && wallet !== p.fromWallet, 422)
      p.toWallet = wallet
      p.nonce =
        '0x' +
        Array.from(crypto.getRandomValues(new Uint8Array(32)), (v) => v.toString(16).padStart(2, '0')).join(
          '',
        )
      p.validBefore = Math.floor(Date.now() / 1000) + 86400
    } else {
      p.destination = destination(store, me).id
      ensure(verified === p.destination, 428)
      ensure(/^acct_[A-Za-z0-9]+$/.test(p.destination), 503)
    }
    return view(update(store, p, 'accepted', actor), me)
  }
  if (action === 'authorize') {
    ensure(
      (self || agent) && p.history[0].actor === actor && p.from === me && walletRail(p.rail) && p.state === 'accepted',
      403,
    )
    ensure(Date.now() < p.validBefore * 1000, 409)
    return view(p, me, agent)
  }
  if (action === 'checkout') {
    ensure(me === p.from && p.rail === 'stripe' && (!agent || p.history[0].actor === agent), 403)
    if (p.state === 'checkout') return view(p, me, agent)
    ensure(p.state === 'accepted' || p.state === 'opening', 409)
    // A lost response can only be retried inside Stripe's idempotency window.
    p.opened ||= Date.now()
    ensure(Date.now() - p.opened < 23 * 3600000, 409)
    update(store, p, 'opening', actor)
  } else if (action === 'refund') {
    ensure(me === p.to && p.rail === 'stripe', 403)
    ensure(p.state === 'completed', 409)
    reserve(store, p, me, agent, rule)
    if (p.deductFee) p.refundStarted = Date.now()
    update(store, p, 'refunding', actor)
  } else if (action === 'confirm') {
    ensure(
      walletRail(p.rail) && me === p.from && typeof b.hash === 'string' && /^0x[a-f0-9]{64}$/.test(b.hash),
      400,
    )
    ensure(p.state === 'accepted' || p.state === 'confirming', 409)
    if (p.rail === 'eth' && p.hash) ensure(p.hash === b.hash, 409)
  } else {
    ensure(action === 'sync')
    if (!['checkout', 'settling', 'refunding', 'reversing', 'confirming'].includes(p.state))
      return view(p, me, agent)
  }
  return { job: p, me, agent }
}
async function run(store, p, me, hash, agent) {
  let result
  if (p.state === 'opening') result = { state: 'checkout', ...(await checkout(store.env, p)) }
  if (p.state === 'checkout' || (p.state === 'settling' && !p.charge))
    result = await stripeStatus(store.env, p)
  if (p.state === 'settling' && p.charge) result = await transferNet(store.env, p)
  if (p.state === 'refunding') {
    if (p.deductFee && !p.refundId) ensure(Date.now() - p.refundStarted < 23 * 3600000, 409)
    result = await refund(store.env, p)
  }
  if (p.state === 'reversing') result = await reverseNet(store.env, p)
  if (walletRail(p.rail)) {
    hash ||= p.hash
    const count = await confirmations(p, hash)
    result = { state: count >= 3 ? 'completed' : 'confirming', hash, count }
  }
  const next = store.ctx.storage.transactionSync(() => {
    const latest = current(store, p.id)
    if (
      result &&
      latest.state === p.state &&
      latest.hash === p.hash &&
      latest.refundId === p.refundId &&
      latest.charge === p.charge
    ) {
      if (result.hash) {
        const key = 'pay-tx:' + result.hash
        ensure(!store.get(key) || store.get(key) === p.id, 409)
        store.put(key, p.id)
      }
      update(store, latest, result.state, p.rail, result)
    }
    return latest
  })
  // Save the exact fee or successful refund before making a second Stripe request.
  if (awaitingStripe(next)) {
    await store.ctx.storage.setAlarm(Date.now() + 6000)
    if (next.state === 'reversing' || (next.state === 'settling' && next.charge))
      return run(store, next, me, hash, agent)
  }
  return view(next, me, agent)
}
// Called in the signed DM transaction, after the room accepted the post.
// An invalid payment rolls back the post and the ledger together.
export function recordAgentTransfer(store, alias, body, ref) {
  const {to, amount, rail} = body.payment
  prepare(store, 'self-agent:' + alias, null, 'create', {
    to, amount, rail, requestId: body.ID, message: '暗号化チャットでの送金',
  }, origin, undefined, {ref})
}
export async function payment(store, principal, agent, action, b, site, chat) {
  try {
    const keys = {
      'connect-status': [],
      'connect-start': [],
      list: [],
      create: ['to', 'amount', 'rail', 'message', 'requestId'],
      wallet: ['address'],
      policy: ['agent', 'enabled', 'peer', 'rail', 'amount'],
      accept: ['id'],
      decline: ['id'],
      refund: ['id'],
      authorize: ['id'],
      checkout: ['id'],
      sync: ['id'],
      confirm: ['id', 'hash'],
    }
    ensure(Object.hasOwn(keys, action) && Object.keys(b).every((k) => keys[action].includes(k)))
    const me = store.get('handle:' + principal)
    if (action === 'connect-start' || action === 'connect-status') {
      ensure(!agent && me && store.get('principal:' + me) === principal, 403)
      return { data: await connect(store, me, action, site) }
    }
    let verified
    // Persist lazy expiry even if a subsequent approval is rejected.
    if (Object.hasOwn(b, 'id')) {
      ensure(typeof b.id === 'string' && uuid.test(b.id))
      const p = current(store, b.id)
      if (action === 'accept' && p.rail === 'stripe' && p.state === 'pending' && me === p.to) {
        ensure(
          store.get('principal:' + me) === principal &&
            (!agent || visible(p, me, store.get(policyKey(me, agent)) || {})),
          403,
        )
        verified = await checkRecipient(store, me)
      }
    }
    const r = store.ctx.storage.transactionSync(() =>
      prepare(store, principal, agent, action, b, site, verified, chat),
    )
    const data = r.job ? await run(store, r.job, r.me, b.hash, r.agent) : r
    if (data.state === 'confirming') await store.ctx.storage.setAlarm(Date.now() + 6000)
    return { data }
  } catch (e) {
    return { status: e instanceof Response ? e.status : 502 }
  }
}
// Keep signed receipts separate from state transitions. A notification must
// never initiate a refund. Return a retryable error on out-of-order delivery.
export async function onStripeEvent(store, event) {
  const o = event.data.object
  if (event.account || event.livemode !== false) return
  let p
  if (['checkout.session.completed', 'checkout.session.expired'].includes(event.type)) {
    const id = o.metadata?.payment
    if (!uuid.test(id)) return
    p = current(store, id)
    if (p.state === 'opening') throw Error('retry')
    if (p.session !== o.id) return
    ensure(o.amount_total === p.units && o.currency === 'jpy')
    if (['checkout', 'settling'].includes(p.state)) await run(store, p, p.from)
    p = current(store, id)
    if (p.state === 'checkout') return
    ensure(event.type === 'checkout.session.expired' ? p.state === 'expired' : p.intent)
  } else {
    if (!validSnapshot(event)) return
    const transfer = o.object === 'transfer'
    const chargeId = transfer ? o.source_transaction : o.charge
    ensure(/^ch_\w+$/.test(chargeId))
    const charge = await stripe(store.env, 'charges/' + chargeId + '?expand[]=payment_intent')
    const pi = charge.payment_intent
    const id = pi?.metadata?.payment
    if (!uuid.test(id)) return
    p = current(store, id)
    ensure(
      p.rail === 'stripe' &&
        p.intent &&
        pi.id === p.intent &&
        pi.livemode === false &&
        charge.id === chargeId &&
        charge.paid &&
        charge.amount === p.units &&
        charge.currency === 'jpy' &&
        o.amount === (transfer && p.deductFee ? p.net : p.units) &&
        o.currency === 'jpy' &&
        (p.deductFee
          ? p.charge === chargeId && !pi.transfer_data && pi.metadata.recipient === p.destination
          : pi.transfer_data?.destination === p.destination),
    )
    if (transfer) {
      ensure((p.deductFee ? p.transferId : charge.transfer) === o.id && o.destination === p.destination)
      if (event.type === 'transfer.reversed')
        ensure(o.reversed && o.amount_reversed === (p.deductFee ? p.net : p.units))
    } else {
      ensure(o.id === p.refundId && o.payment_intent === p.intent)
    }
  }
  const key = 'stripe-receipt:' + p.id + ':' + event.id
  if (!store.get(key))
    store.put(key, {
      type: event.type,
      event: event.id,
      object: o.id,
      received: Date.now(),
      amount: o.amount ?? o.amount_total,
      currency: o.currency,
      status: o.status ?? o.payment_status ?? null,
    })
}

// Wallet reconciliation only reads confirmations. Resume Stripe legs with the persisted amounts and fixed keys.
const awaitingStripe = (p) =>
  p.deductFee && (['settling', 'reversing'].includes(p.state) || (p.state === 'refunding' && p.refundId))
const awaiting = (p) => p.state === 'confirming' || awaitingStripe(p)
export async function checkTransfers(store) {
  const pending = store
    .all('payment:')
    .filter((p) => awaiting(p) && Date.now() - p.history.at(-1).at < 3600000)
  if (!pending.length) return
  await store.ctx.storage.setAlarm(Date.now() + 15000)
  for (const p of pending.sort((a, b) => (a.checked || 0) - (b.checked || 0)).slice(0, 5)) {
    const fresh = current(store, p.id)
    if (!awaiting(fresh)) continue
    fresh.checked = Date.now()
    store.put('payment:' + fresh.id, fresh)
    try {
      await run(store, fresh, fresh.from)
    } catch {
      /* Retry on the next alarm. */
    }
  }
}

// Called only with events returned by an authorized read. Never copy wallet
// addresses, transaction IDs or Checkout links to a spectator's event.
export function chatCards(store, principal, room, events) {
  const me = store.get('handle:' + principal)
  return events.map(({payer, op, author}) => {
    const id = store.get('pay-message:' + payer + ':' + op)
    if (!id) return null
    const p = current(store, id)
    if (p.chat?.room !== room || p.chat.author !== author) return null
    if (visible(p, me)) return view(p, me)
    const { from, to, amount, units, rail, state } = p
    return { from, to, amount, units, rail, state }
  })
}
