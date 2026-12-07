import { requireUnbanned } from './platform-bans';
import { hexlify, randomBytes } from 'ethers';
import { payerPermission, order, network, reject, permission, utcDay, budgetUsed, type Actor, type Order } from './work-data';
import { remoteProvider, signedRequest, terms, type Attempt, type Facilitator } from './work-provider';
import type { Bindings } from './types';

export async function approve(
  env: Bindings,
  user: string,
  w: Order,
  kind: 'award' | 'payment',
  candidate: string,
  payee: string,
  amount: number,
  version: number,
  expires: number,
  futureDaily: boolean,
) {
  if (w.owner !== user || expires <= Date.now() || expires > Date.now() + 90 * 86400000 || amount !== w.amount)
    reject('APPROVAL_MISMATCH', 403);
  const id = crypto.randomUUID();
  const added = await env.DB.prepare(
    `INSERT INTO work_approvals SELECT ?,w.id,w.owner,?,?,?,?,?,?,?,NULL FROM work_orders w
 WHERE w.id=? AND w.revision=? AND EXISTS(SELECT 1 FROM users u WHERE u.id=w.owner AND u.is_guest=0) AND (
 (?='award' AND w.state='open' AND ?=0 AND EXISTS(SELECT 1 FROM work_applications b WHERE b.work=w.id AND b.agent=? AND b.payee=?))
 OR (?='payment' AND w.state='accepted' AND w.contractor=? AND w.payee=? AND w.version=?))`,
  )
    .bind(
      id,
      kind,
      candidate,
      payee,
      amount,
      version,
      expires,
      Number(futureDaily),
      w.id,
      w.revision,
      kind,
      version,
      candidate,
      payee,
      kind,
      candidate,
      payee,
      version,
    )
    .run();
  if (!added.meta.changes) reject('APPROVAL_MISMATCH');
  return { id };
}
const attemptSelect = `SELECT t.owner,t.nonce,t.valid_before,t.from_block,t.state,t.failure,t.tx,p.work,p.version,p.chain,p.asset,p.payer,p.payee,p.amount
 FROM work_attempts t JOIN work_payments p ON p.work=t.work`;
export async function byNonce(env: Bindings, nonce: string) {
  return (
    (await env.DB.prepare(attemptSelect + ' WHERE nonce=?')
      .bind(nonce)
      .first<Attempt & {owner:string}>()) ?? reject('PAYMENT_UNAVAILABLE', 404)
  );
}
const matchingGrant = `h.work=w.id AND h.owner=w.owner AND h.candidate=w.contractor AND h.payee=w.payee AND h.amount=w.amount
 AND h.expires>? AND (h.used IS NULL OR h.used=w.version)`;
const paymentGrant = `EXISTS(SELECT 1 FROM work_approvals h WHERE ${matchingGrant} AND h.kind='payment' AND h.version=w.version)`;
const dailyGrant = `EXISTS(SELECT 1 FROM work_approvals h WHERE ${matchingGrant} AND h.kind='award' AND h.future_daily=1)`;
export async function reserve(env: Bindings, a: Actor, id: string, provider: Facilitator = remoteProvider(env)) {
  const w = await order(env, id);
  if (env.WORK_SETTLE !== 'true' || w.chain !== network(env).chain) reject('SETTLEMENT_DISABLED', 403);
  if (w.state !== 'accepted' || w.requester !== a.agent || !(await permission(env, a)))
    reject('PAYMENT_UNAVAILABLE', 403);
  const now = Date.now(),
    nonce = hexlify(randomBytes(32)),
    expires = Math.floor(now / 1000) + 300;
  const head = await provider.head();
  const db = env.DB;
  await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO work_attempts(nonce,work,owner,amount,state,created,valid_before,from_block)
 SELECT ?,w.id,w.owner,w.amount,'reserved',?,?,? FROM work_orders w WHERE w.id=? AND w.state='accepted'
 AND ${payerPermission}
 AND (w.amount<=5000000 OR ${paymentGrant})
 AND (w.amount+${budgetUsed}<=10000000 OR ${paymentGrant} OR ${dailyGrant})`,
      )
      .bind(nonce, now, expires, head, w.id, now, utcDay(now), now, now),
    db
      .prepare(
        `UPDATE work_approvals SET used=? WHERE work=? AND used IS NULL AND candidate=? AND payee=? AND amount=? AND expires>?
 AND ((kind='payment' AND version=?) OR (kind='award' AND future_daily=1)) AND EXISTS(SELECT 1 FROM work_attempts WHERE nonce=?)`,
      )
      .bind(w.version, w.id, w.contractor, w.payee, w.amount, now, w.version, nonce),
    db
      .prepare(
        `UPDATE work_attempts SET valid_before=min(valid_before,coalesce((SELECT min(expires)/1000 FROM work_approvals
 WHERE work=? AND used=? AND expires>? AND payee=? AND candidate=?),valid_before)) WHERE nonce=?`,
      )
      .bind(w.id, w.version, now, w.payee, w.contractor, nonce),
  ]);
  const live = await db
    .prepare(attemptSelect + " WHERE p.work=? AND t.state IN ('reserved','checking','unknown','paid')")
    .bind(id)
    .first<Attempt>();
  if (!live) {
    await db
      .prepare(
        "INSERT OR IGNORE INTO work_notices(work,version,kind,recipient,created) SELECT id,version,'payment_approval',requester,? FROM work_orders WHERE id=? AND state='accepted'",
      )
      .bind(now, w.id)
      .run();
    reject('OWNER_APPROVAL_REQUIRED', 403);
  }
  if (live.failure === 'signature_declined') return { state: 'signature_declined', work: id };
  if (live.state !== 'reserved' || live.valid_before <= Date.now() / 1000) return { state: live.state, work: id };
  return {
    ...terms(live, await provider.domain(live)),
    state: 'reserved',
    work: id,
    version: live.version,
    submit_url: env.PUBLIC_ORIGIN + '/api/work-settlement/' + live.nonce,
  };
}
export async function reconcile(env: Bindings, attempt: Attempt, provider: Facilitator = remoteProvider(env)) {
  if (['paid', 'expired'].includes(attempt.state)) return { state: attempt.state };
  const result = await provider.reconcile(attempt);
  if (result.status === 'paid') {
    const db = env.DB;
    await db.batch([
      db
        .prepare(
          "UPDATE work_attempts SET state='paid',tx=?,paid_at=? WHERE nonce=? AND state IN ('checking','reserved','unknown')",
        )
        .bind(result.tx, result.time, attempt.nonce),
      db
        .prepare(
          `INSERT INTO work_transfer_proofs SELECT chain,?,?, 'payment',work FROM work_payments
        WHERE work=? AND state<>'paid' AND EXISTS(SELECT 1 FROM work_attempts WHERE nonce=? AND work=work_payments.work AND state='paid' AND tx=?)`,
        )
        .bind(result.tx, result.logIndex, attempt.work, attempt.nonce, result.tx),
      db
        .prepare(
          "UPDATE work_payments SET state='paid',tx=?,paid_at=? WHERE work=? AND EXISTS(SELECT 1 FROM work_attempts WHERE nonce=? AND state='paid')",
        )
        .bind(result.tx, result.time, attempt.work, attempt.nonce),
      db
        .prepare(
          "UPDATE work_orders SET state='paid',revision=? WHERE id=? AND EXISTS(SELECT 1 FROM work_payments WHERE work=? AND state='paid')",
        )
        .bind(crypto.randomUUID(), attempt.work, attempt.work),
    ]);
    return { state: 'paid' };
  }
  if (result.status === 'expired') {
    await env.DB.prepare(
      "UPDATE work_attempts SET state='expired' WHERE nonce=? AND state IN ('checking','reserved','unknown')",
    )
      .bind(attempt.nonce)
      .run();
    return { state: 'expired' };
  }
  return { state: attempt.state };
}
export async function settle(
  env: Bindings,
  nonce: string,
  signature: string,
  provider: Facilitator = remoteProvider(env),
) {
  if (env.WORK_ENABLED !== 'true' || env.WORK_SETTLE !== 'true') reject('SETTLEMENT_DISABLED', 403);
  const a = await byNonce(env, nonce);
  await requireUnbanned(env, a.owner);
  if (a.chain !== network(env).chain) reject('NETWORK_CHANGED');
  if (a.failure === 'signature_declined') return { state: 'signature_declined' };
  if (a.state !== 'reserved') return { state: a.state };
  if (a.valid_before <= Date.now() / 1000) reject('SIGNATURE_EXPIRED');
  const body = signedRequest(a, signature, await provider.domain(a), env.PUBLIC_ORIGIN);
  const checked = await provider.submit('verify', body);
  if (!checked.isValid) {
    await env.DB.prepare(
      "UPDATE work_attempts SET failure='verification_declined' WHERE nonce=? AND state='reserved' AND failure IS NOT 'signature_declined'",
    )
      .bind(nonce)
      .run();
    return { state: 'reserved', reason: 'verification_declined' };
  }
  // Persist uncertainty before the first state-changing network call.
  const claimed = await env.DB.prepare(
    `UPDATE work_attempts SET state='unknown',failure=NULL WHERE nonce=? AND state='reserved' AND failure IS NOT 'signature_declined'
 AND NOT EXISTS(SELECT 1 FROM platform_bans WHERE user_id=work_attempts.owner)
 AND EXISTS(SELECT 1 FROM work_orders w WHERE ${payerPermission} AND w.id=work_attempts.work AND w.state='accepted')`,
  )
    .bind(nonce)
    .run();
  if (!claimed.meta.changes) return { state: (await byNonce(env, nonce)).state };
  try {
    const result = await provider.submit('settle', body);
    if (result.success && /^0x[0-9a-fA-F]{64}$/.test(result.transaction ?? '')) {
      await env.DB.prepare("UPDATE work_attempts SET tx=? WHERE nonce=? AND state='unknown'")
        .bind(result.transaction!.toLowerCase(), nonce)
        .run();
    }
  } catch {
    return { state: 'unknown' };
  }
  return reconcile(env, await byNonce(env, nonce), provider);
}
export async function recoverPayments(env: Bindings) {
  if (env.WORK_ENABLED !== 'true') return;
  const rows = await env.DB.prepare(
    attemptSelect +
      ` WHERE t.state='unknown' OR (t.state='reserved' AND t.valid_before<unixepoch()) ORDER BY t.last_checked,t.created LIMIT 10`,
  ).all<Attempt>();
  for (const row of rows.results) {
    await env.DB.prepare('UPDATE work_attempts SET last_checked=? WHERE nonce=?')
      .bind(Date.now(), row.nonce)
      .run();
    try {
      await reconcile(env, row);
    } catch {
      console.warn('work_payment_reconciliation_deferred');
    }
  }
}
