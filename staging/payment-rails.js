// Only test providers. Neither endpoint nor contract can be supplied by a client.
import { keccak256, stringToHex } from 'viem'
export const token = '0x036cbd53842c5426634e7929541ec2318f3dcf7e'
const digest = (text) => keccak256(stringToHex(text))
const transfer = digest('Transfer(address,address,uint256)')
const used = digest('AuthorizationUsed(address,bytes32)')
const selector = digest(
  'transferWithAuthorization(address,address,uint256,uint256,uint256,bytes32,uint8,bytes32,bytes32)',
).slice(0, 10)
export function ensure(ok, status = 400) {
  if (!ok) throw new Response(null, { status })
}
async function request(url, options) {
  const res = await fetch(url, { ...options, redirect: 'manual', signal: AbortSignal.timeout(12000) })
  ensure(res.ok, 502)
  return res.json()
}
async function rpc(method, params = []) {
  const data = await request('https://sepolia.base.org', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  ensure(!data.error && 'result' in data, 502)
  return data.result
}
const word = (value) => value.slice(2).padStart(64, '0')
export async function confirmations(p, hash) {
  ensure(/^0x[a-f0-9]{64}$/.test(hash))
  ensure((await rpc('eth_chainId')) === '0x14a34', 502)
  const tx = await rpc('eth_getTransactionByHash', [hash])
  if (p.rail === 'eth') {
    ensure(
      tx &&
        tx.hash === hash &&
        tx.chainId === '0x14a34' &&
        tx.from?.toLowerCase() === p.fromWallet &&
        tx.to?.toLowerCase() === p.toWallet &&
        tx.input === p.nonce &&
        tx.value === '0x' + BigInt(p.units).toString(16),
      409,
    )
    const receipt = await rpc('eth_getTransactionReceipt', [hash])
    if (!receipt) return 0
    ensure(
      receipt.status === '0x1' &&
        receipt.transactionHash === hash &&
        receipt.from?.toLowerCase() === p.fromWallet &&
        receipt.to?.toLowerCase() === p.toWallet &&
        receipt.blockHash === tx.blockHash &&
        receipt.blockNumber === tx.blockNumber,
      409,
    )
    const block = await rpc('eth_getBlockByNumber', [receipt.blockNumber, false])
    ensure(
      block?.hash === receipt.blockHash &&
        block.transactions.includes(hash) &&
        BigInt(block.timestamp) < BigInt(p.validBefore),
      409,
    )
    return Number(BigInt(await rpc('eth_blockNumber')) - BigInt(receipt.blockNumber) + 1n)
  }
  // Verify the top-level call as well as both events from the pinned contract.
  const prefix =
    selector +
    word(p.fromWallet) +
    word(p.toWallet) +
    word('0x' + p.units.toString(16)) +
    word('0x0') +
    word('0x' + p.validBefore.toString(16)) +
    p.nonce.slice(2)
  ensure(tx && tx.to?.toLowerCase() === token && tx.hash === hash && tx.input.startsWith(prefix), 409)
  const receipt = await rpc('eth_getTransactionReceipt', [hash])
  if (!receipt) return 0
  ensure(receipt.transactionHash === hash && receipt.status === '0x1', 409)
  const logs = receipt.logs.filter((l) => !l.removed && l.address.toLowerCase() === token)
  const from = '0x' + word(p.fromWallet)
  ensure(
    logs.some((l) => l.topics[0] === used && l.topics[1] === from && l.topics[2] === p.nonce) &&
      logs.some(
        (l) =>
          l.topics[0] === transfer &&
          l.topics[1] === from &&
          l.topics[2] === '0x' + word(p.toWallet) &&
          BigInt(l.data) === BigInt(p.units),
      ),
    409,
  )
  const head = BigInt(await rpc('eth_blockNumber'))
  const block = await rpc('eth_getBlockByNumber', [receipt.blockNumber, false])
  ensure(block?.hash === receipt.blockHash, 409)
  return Number(head - BigInt(receipt.blockNumber) + 1n)
}

export async function stripe(env, path, fields, key) {
  ensure(/^sk_test_[a-zA-Z0-9]+$/.test(env.STRIPE_TEST_KEY), 503)
  const headers = { Authorization: 'Bearer ' + env.STRIPE_TEST_KEY }
  if (fields) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded'
    headers['Idempotency-Key'] = key
  }
  const data = await request('https://api.stripe.com/v1/' + path, {
    method: fields ? 'POST' : 'GET',
    headers,
    body: fields ? new URLSearchParams(fields).toString() : undefined,
  })
  // Account retrieval on v1 omits livemode. The key above must be test-only.
  if (
    data.livemode === undefined &&
    data.object === 'account' &&
    /^(account|accounts\/acct_[A-Za-z0-9]+)$/.test(path)
  )
    return data
  if (
    data.livemode === undefined &&
    data.object === 'transfer_reversal' &&
    /^transfers\/tr_\w+\/reversals$/.test(path)
  )
    return data
  // Refund objects do not carry livemode. They must still come from the
  // test-key request and are matched to the original PaymentIntent below.
  ensure(
    data.livemode === false ||
      (data.livemode === undefined && data.object === 'refund' && path.startsWith('refunds')),
    502,
  )
  return data
}
export async function checkout(env, p) {
  if (p.chat) ensure(/^\/n\/n_[\w-]{43}\/h\/h_[\w-]{43}\/r\/r_[\w-]{43}$/.test(p.chat.address) &&
    p.chat.address.endsWith('/r/'+p.chat.room))
  const back = p.origin + (p.chat ? p.chat.address : '/?payments=1')
  const session = await stripe(
    env,
    'checkout/sessions',
    {
      mode: 'payment',
      'allowed_payment_method_types[0]': 'card',
      'line_items[0][price_data][currency]': 'jpy',
      'line_items[0][price_data][unit_amount]': p.units,
      'line_items[0][price_data][product_data][name]': 'A2aroom test · @' + p.to,
      'line_items[0][quantity]': 1,
      ...(p.deductFee
        ? { 'payment_intent_data[metadata][recipient]': p.destination }
        : { 'payment_intent_data[transfer_data][destination]': p.destination }),
      'metadata[payment]': p.id,
      'payment_intent_data[metadata][payment]': p.id,
      success_url: back,
      cancel_url: back,
    },
    'checkout-' + p.id,
  )
  ensure(
    /^cs_test_\w+$/.test(session.id) && new URL(session.url).origin === 'https://checkout.stripe.com',
    502,
  )
  return { session: session.id, url: session.url }
}
export async function stripeStatus(env, p) {
  const session = await stripe(
    env,
    'checkout/sessions/' +
      p.session +
      (p.deductFee
        ? '?expand[]=payment_intent.latest_charge.balance_transaction'
        : '?expand[]=payment_intent'),
  )
  const pi = session.payment_intent
  ensure(
    session.id === p.session &&
      session.metadata.payment === p.id &&
      session.amount_total === p.units &&
      session.currency === 'jpy',
    409,
  )
  if (session.status === 'expired') return { state: 'expired' }
  if (session.payment_status !== 'paid') return null
  ensure(
    pi?.livemode === false &&
      pi.status === 'succeeded' &&
      pi.amount_received === p.units &&
      pi.currency === 'jpy' &&
      (p.deductFee
        ? !pi.transfer_data && pi.metadata?.payment === p.id && pi.metadata.recipient === p.destination
        : pi.transfer_data?.destination === p.destination) &&
      /^pi_\w+$/.test(pi.id),
    409,
  )
  if (!p.deductFee) return { state: 'completed', intent: pi.id }
  const ch = pi.latest_charge
  ensure(
    ch?.livemode === false &&
      /^ch_\w+$/.test(ch.id) &&
      ch.payment_intent === pi.id &&
      ch.paid &&
      ch.captured &&
      !ch.transfer &&
      !ch.amount_refunded &&
      ch.amount === p.units &&
      ch.currency === 'jpy',
    409,
  )
  const bt = ch.balance_transaction
  // Stripe can publish the fee after Checkout finishes. Never estimate it.
  if (!bt) return { state: 'settling', intent: pi.id }
  ensure(
    /^txn_\w+$/.test(bt.id) &&
      bt.source === ch.id &&
      bt.currency === 'jpy' &&
      bt.amount === p.units &&
      Number.isSafeInteger(bt.fee) &&
      bt.fee >= 0 &&
      bt.net === p.units - bt.fee &&
      bt.net > 0,
    409,
  )
  return {
    state: 'settling',
    intent: pi.id,
    charge: ch.id,
    balanceTx: bt.id,
    fee: bt.fee,
    net: bt.net,
    transferStarted: Date.now(),
  }
}
export async function transferNet(env, p) {
  ensure(p.net > 0 && p.net + p.fee === p.units && Date.now() - p.transferStarted < 23 * 3600000, 409)
  const tr = await stripe(
    env,
    'transfers',
    {
      amount: p.net,
      currency: 'jpy',
      destination: p.destination,
      source_transaction: p.charge,
      'metadata[payment]': p.id,
    },
    'transfer-' + p.id,
  )
  ensure(
    /^tr_\w+$/.test(tr.id) &&
      tr.amount === p.net &&
      tr.currency === 'jpy' &&
      tr.destination === p.destination &&
      tr.source_transaction === p.charge &&
      !tr.reversed,
    409,
  )
  return { state: 'completed', transferId: tr.id }
}
export async function reverseNet(env, p) {
  ensure(p.refundId && /^tr_\w+$/.test(p.transferId) && Date.now() - p.reversalStarted < 23 * 3600000, 409)
  const rev = await stripe(
    env,
    'transfers/' + p.transferId + '/reversals',
    {
      amount: p.net,
      'metadata[refund]': p.refundId,
    },
    'reversal-' + p.id,
  )
  ensure(
    /^trr_\w+$/.test(rev.id) &&
      rev.transfer === p.transferId &&
      rev.currency === 'jpy' &&
      rev.amount === p.net,
    409,
  )
  return { state: 'refunded', reversalId: rev.id, reversed: rev.amount }
}
export async function refund(env, p) {
  const r = p.refundId
    ? await stripe(env, 'refunds/' + p.refundId)
    : await stripe(
        env,
        'refunds',
        { payment_intent: p.intent, amount: p.units, ...(p.deductFee ? {} : { reverse_transfer: 'true' }) },
        'refund-' + p.id,
      )
  ensure(
    /^re_\w+$/.test(r.id) && r.amount === p.units && r.currency === 'jpy' && r.payment_intent === p.intent,
    409,
  )
  if (p.deductFee && r.status === 'succeeded') {
    ensure(r.charge === p.charge, 409)
    return { state: 'reversing', refundId: r.id, reversalStarted: Date.now() }
  }
  return {
    refundId: r.id,
    state:
      r.status === 'succeeded'
        ? 'refunded'
        : ['failed', 'canceled'].includes(r.status)
          ? 'refund_failed'
          : 'refunding',
  }
}
export async function signedEvent(req, secret) {
  ensure(secret?.startsWith('whsec_'), 503)
  const headers = (req.headers.get('Stripe-Signature') || '').split(',')
  const time = headers.find((v) => v.startsWith('t='))?.slice(2)
  ensure(/^\d+$/.test(time) && Math.abs(Date.now() / 1000 - Number(time)) <= 300)
  const body = await req.text()
  ensure(body.length < 200000, 413)
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  )
  for (const v of headers) {
    if (!/^v1=[a-f0-9]{64}$/.test(v)) continue
    const bytes = Uint8Array.from(v.slice(3).match(/../g), (s) => parseInt(s, 16))
    if (await crypto.subtle.verify('HMAC', key, bytes, enc.encode(time + '.' + body))) {
      const event = JSON.parse(body)
      ensure(event.livemode === false && /^evt_\w+$/.test(event.id))
      return event
    }
  }
  ensure(false)
}

// Only platform snapshot events. Refund snapshots can omit livemode.
export function validSnapshot(event) {
  const o = event.data?.object
  if (event.account || event.livemode !== false || !o || typeof o.id !== 'string') return false
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.expired':
      return o.object === 'checkout.session' && o.livemode === false && /^cs_test_\w+$/.test(o.id)
    case 'transfer.created':
    case 'transfer.reversed':
      return o.object === 'transfer' && o.livemode === false && /^tr_\w+$/.test(o.id)
    case 'refund.created':
    case 'refund.updated':
      return (
        o.object === 'refund' && (o.livemode === false || o.livemode === undefined) && /^re_\w+$/.test(o.id)
      )
    default:
      return false
  }
}
