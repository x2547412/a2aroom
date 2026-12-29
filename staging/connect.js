import { ensure, stripe } from './payment-rails.js'
import { isStageOrigin, customOrigin } from './access.js'

const platform = 'acct_1UpwweLcO8p4OLTJ'
const key = (me) => 'connect-test:' + me
const valid = (id) => /^acct_[A-Za-z0-9]+$/.test(id) && id !== platform
export function destination(store, me) {
  const manual = JSON.parse(store.env.STRIPE_TEST_DESTINATIONS || '{}')[me]
  const id = manual || store.get(key(me))
  if (id) ensure(valid(id), 503)
  return { id, manual: !!manual }
}
async function post(env, resource, fields, idempotency) {
  ensure(/^sk_test_[A-Za-z0-9]+$/.test(env.STRIPE_TEST_KEY), 503)
  const res = await fetch('https://api.stripe.com/v2/core/' + resource, {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(20000),
    headers: {
      Authorization: 'Bearer ' + env.STRIPE_TEST_KEY,
      'Content-Type': 'application/json',
      'Stripe-Version': '2026-12-16.endive',
      'Idempotency-Key': idempotency,
    },
    body: JSON.stringify(fields),
  })
  ensure(res.ok, 502)
  const data = await res.json()
  ensure(data.livemode === false, 502)
  return data
}
async function sandbox(env) {
  const owner = await stripe(env, 'account')
  ensure(owner.id === platform, 503)
}
async function read(env, id) {
  const account = await stripe(env, 'accounts/' + id)
  ensure(account.id === id && !account.deleted, 502)
  const r = account.requirements || {}
  const due = [...new Set([...(r.currently_due || []), ...(r.past_due || [])])]
  const active = account.capabilities?.transfers === 'active' && !r.disabled_reason && !due.length
  return { state: active ? 'active' : 'pending', due, review: !!r.pending_verification?.length }
}
export async function checkRecipient(store, me) {
  const { id, manual } = destination(store, me)
  ensure(id, 428)
  if (!manual) {
    await sandbox(store.env)
    ensure((await read(store.env, id)).state === 'active', 428)
  }
  return id
}
export async function connect(store, me, action, site) {
  let { id, manual } = destination(store, me)
  if (!id && action === 'connect-status') return { state: 'none', due: [] }
  await sandbox(store.env)
  if (action === 'connect-status') return { ...(await read(store.env, id)), manual }
  if (!id) {
    // Persist before issuing the one-time link. Repeated clicks share the creation key.
    const account = await post(
      store.env,
      'accounts',
      {
        contact_email: 'connect-' + me + '@test.staging.a2aroom.com',
        dashboard: 'express',
        identity: { country: 'jp' },
        defaults: { responsibilities: { fees_collector: 'application', losses_collector: 'application' } },
        configuration: {
          recipient: { capabilities: { stripe_balance: { stripe_transfers: { requested: true } } } },
        },
        metadata: { a2aroom_handle: me },
      },
      'a2aroom-connect-test-v2-stage-' + me,
    )
    ensure(valid(account.id) && account.metadata?.a2aroom_handle === me, 502)
    id = account.id
    store.ctx.storage.transactionSync(() => {
      const existing = destination(store, me)
      ensure(!existing.id || existing.id === id, 409)
      store.put(key(me), id)
    })
  } else {
    const status = await read(store.env, id)
    if (status.state === 'active') return status
    ensure(!manual, 403)
  }
  const back = (isStageOrigin(site) ? site : customOrigin) + '/?payments='
  const link = await post(
    store.env,
    'account_links',
    {
      account: id,
      use_case: {
        type: 'account_onboarding',
        account_onboarding: { return_url: back + 'connect', refresh_url: back + 'refresh' },
      },
    },
    crypto.randomUUID(),
  )
  ensure(
    link.account === id &&
      ['https://accounts.stripe.com', 'https://connect.stripe.com'].includes(new URL(link.url).origin),
    502,
  )
  return { url: link.url }
}
