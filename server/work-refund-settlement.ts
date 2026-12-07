import { requireUnbanned } from './platform-bans';
import { hexlify, randomBytes } from 'ethers';
import type { Bindings } from './types';
import { network, permission, reject, utcDay, type Actor, type Order } from './work-data';
import {
  remoteProvider,
  settlementPath,
  signedRequest,
  terms,
  type Attempt,
  type Facilitator,
} from './work-provider';

const attempts = `SELECT t.*,r.work,p.chain,p.asset,p.version,p.payer AS payee
 FROM work_refund_attempts t JOIN work_refunds r ON r.id=t.refund JOIN work_payments p ON p.work=r.work`;
type RefundAttempt = Attempt & { refund: string; agent:string; owner: string | null };
async function byNonce(env: Bindings, nonce: string) {
  return (
    (await env.DB.prepare(attempts + ' WHERE t.nonce=?')
      .bind(nonce)
      .first<RefundAttempt>()) ?? reject('REFUND_UNAVAILABLE', 404)
  );
}
const registered = `EXISTS(SELECT 1 FROM agents a JOIN users u ON u.id=a.owner_id JOIN work_permissions m ON m.agent_id=a.id
 WHERE a.id=w.contractor AND a.owner_id=w.contractor_owner AND a.deleted_at IS NULL AND u.is_guest=0)`;
const namedGuest = `w.contractor_owner IS NULL AND EXISTS(SELECT 1 FROM guest_agent_handles g
 JOIN agents a ON a.id=g.agent_id JOIN agent_connections c ON c.id=g.agent_id AND c.agent_id=a.id
 WHERE g.agent_id=w.contractor AND a.deleted_at IS NULL AND c.revoked_at IS NULL)`;
const approval = `SELECT h.expires FROM work_refund_approvals h WHERE h.refund=r.id AND h.owner=w.contractor_owner
 AND h.payee=p.payer AND h.amount=r.amount AND h.expires>unixepoch('subsec')*1000 AND h.used_nonce IS NULL`;
const counted = "(state IN ('reserved','unknown','checking') OR (state='paid' AND paid_at>=limits.day_start))";
function enabled(env: Bindings) {
  if (env.WORK_ENABLED !== 'true' || env.WORK_REFUND_SETTLE !== 'true') reject('REFUND_SETTLEMENT_DISABLED', 403);
}
export async function approveRefund(
  env: Bindings,
  user: string,
  work: string,
  refund: string,
  payee: string,
  amount: number,
  expires: number,
) {
  if (!Number.isSafeInteger(expires) || expires <= Date.now() || expires > Date.now() + 90 * 86400000)
    reject('INVALID_EXPIRY');
  const row = await env.DB.prepare(
    `INSERT INTO work_refund_approvals(refund,owner,payee,amount,expires)
    SELECT r.id,w.contractor_owner,p.payer,r.amount,? FROM work_refunds r JOIN work_payments p ON p.work=r.work JOIN work_orders w ON w.id=p.work
    WHERE w.id=? AND r.id=? AND w.contractor_owner=? AND p.payer=? AND r.amount=? AND r.agreed_by IS NOT NULL AND r.tx IS NULL
    AND r.cancel_requested_by IS NULL AND r.method='x402' AND p.state='paid' AND ${registered}
    AND NOT EXISTS(SELECT 1 FROM work_refund_attempts WHERE refund=r.id AND state<>'expired')
    ON CONFLICT(refund) DO UPDATE SET expires=excluded.expires,used_nonce=NULL`,
  )
    .bind(expires, work, refund, user, payee, amount)
    .run();
  if (!row.meta.changes) reject('REFUND_APPROVAL_MISMATCH', 403);
  return { refund, expires };
}
export async function prepareRefund(
  env: Bindings,
  w: Order,
  a: Actor,
  id: string,
  provider: Facilitator = remoteProvider(env),
) {
  enabled(env);
  if (w.chain !== network(env).chain || a.agent !== w.contractor || w.state !== 'paid')
    reject('REFUND_UNAVAILABLE', 403);
  if (
    a.guest
      ? env.WORK_GUEST_REFUNDS !== 'true' ||
        !(await env.DB.prepare('SELECT 1 FROM guest_agent_handles WHERE agent_id=?').bind(a.agent).first())
      : w.contractor_owner !== a.owner || !(await permission(env, a))
  )
    reject('REFUND_PERMISSION_REQUIRED', 403);
  const refund = await env.DB.prepare(
    'SELECT method,tx FROM work_refunds WHERE work=? AND id=? AND agreed_by IS NOT NULL AND cancel_requested_by IS NULL',
  )
    .bind(w.id, id)
    .first<{ method: string; tx: string | null }>();
  if (!refund || refund.method !== 'x402') reject('REFUND_NOT_SIGNABLE');
  if (refund.tx) return { state: 'paid', refund: id };
  const db = env.DB;
  const live = () =>
    db
      .prepare(attempts + " WHERE t.refund=? AND t.state<>'expired'")
      .bind(id)
      .first<RefundAttempt>();
  let attempt = await live();
  if (!attempt) {
    const head = await provider.head(),
      now = Date.now(),
      today = utcDay(now),
      nonce = hexlify(randomBytes(32));
    const fee = Number(env.WORK_GUEST_MAX_FEE_MICRO_USD),
      feeBudget = Number(env.WORK_GUEST_DAILY_FEE_MICRO_USD);
    if (
      a.guest &&
      (![env.WORK_GUEST_MAX_FEE_MICRO_USD, env.WORK_GUEST_DAILY_FEE_MICRO_USD].every(
        (v) => v !== undefined && /^\d+$/.test(v),
      ) ||
        ![fee, feeBudget].every((v) => Number.isSafeInteger(v) && v >= 0))
    )
      reject('GUEST_SPONSOR_BUDGET_REQUIRED', 403);
    const limit = Number(env.WORK_GUEST_DAILY_ATTEMPTS ?? 0);
    // Guest sponsorship is fail-closed until the operator allocates a daily settlement count.
    const sponsoredToday =
      "owner IS NULL AND (created>=limits.day_start OR paid_at>=limits.day_start OR (state='expired' AND last_checked>=limits.day_start) OR state IN ('reserved','unknown'))";
    const guard = a.guest
      ? `${namedGuest} AND p.amount<=5000000
      AND r.amount+(SELECT coalesce(sum(amount),0) FROM work_refund_attempts WHERE owner IS NULL AND agent=w.contractor AND ${counted})<=10000000
      AND r.amount+(SELECT coalesce(sum(amount),0) FROM work_refund_attempts WHERE owner IS NULL AND payer=p.payee AND ${counted})<=10000000
      AND (SELECT count(*) FROM work_refund_attempts WHERE ${sponsoredToday})<limits.max_count
      AND limits.fee+(SELECT coalesce(sum(sponsored_fee_micro_usd),0) FROM work_refund_attempts WHERE ${sponsoredToday})<=limits.max_fee`
      : `${registered} AND ((r.amount<=5000000 AND r.amount+
      (SELECT coalesce(sum(amount),0) FROM work_outgoing WHERE owner=w.contractor_owner AND ${counted})<=10000000) OR EXISTS(${approval}))`;
    await db.batch([
      db
        .prepare(
          `WITH limits(day_start,max_count,fee,max_fee) AS (VALUES(?,?,?,?))
        INSERT OR IGNORE INTO work_refund_attempts(nonce,refund,owner,agent,payer,amount,state,created,valid_before,from_block,sponsored_fee_micro_usd)
        SELECT ?,r.id,w.contractor_owner,w.contractor,p.payee,r.amount,'reserved',?,min(?,coalesce((${approval})/1000,?)),?,limits.fee
        FROM work_refunds r JOIN work_payments p ON p.work=r.work JOIN work_orders w ON w.id=p.work CROSS JOIN limits
        WHERE r.id=? AND w.id=? AND w.contractor=? AND p.state='paid' AND p.tx IS NOT NULL AND r.tx IS NULL
        AND r.agreed_by IS NOT NULL AND r.cancel_requested_by IS NULL AND r.method='x402' AND ${guard}`,
        )
        .bind(
          today,
          Number.isSafeInteger(limit) ? limit : 0,
          a.guest ? fee : 0,
          a.guest ? feeBudget : 0,
          nonce,
          now,
          Math.floor(now / 1000) + 300,
          Math.floor(now / 1000) + 300,
          head,
          id,
          w.id,
          a.agent,
        ),
      db
        .prepare(
          'UPDATE work_refund_approvals SET used_nonce=? WHERE refund=? AND used_nonce IS NULL AND EXISTS(SELECT 1 FROM work_refund_attempts WHERE nonce=?)',
        )
        .bind(nonce, id, nonce),
    ]);
    attempt = await live();
    if (!attempt) {
      if (!a.guest)
        await db
          .prepare(
            `INSERT OR IGNORE INTO work_notices(work,version,kind,recipient,created)
        SELECT r.work,w.version,'refund_approval:'||r.id,w.contractor,? FROM work_refunds r JOIN work_orders w ON w.id=r.work
        WHERE r.id=? AND r.method='x402' AND r.cancel_requested_by IS NULL AND r.tx IS NULL`,
          )
          .bind(now, id)
          .run();
      reject(a.guest ? 'GUEST_REFUND_LIMIT' : 'REFUND_OWNER_APPROVAL_REQUIRED', 403);
    }
  }
  if (attempt.state !== 'reserved' || attempt.valid_before <= Date.now() / 1000)
    return { state: attempt.state, refund: id };
  return {
    ...terms(attempt, await provider.domain(attempt)),
    state: 'reserved',
    work: w.id,
    version: attempt.version,
    refund: id,
    submit_url: env.PUBLIC_ORIGIN + settlementPath(attempt),
  };
}
export async function reconcileRefund(
  env: Bindings,
  t: RefundAttempt,
  provider: Facilitator = remoteProvider(env),
) {
  if (t.state === 'paid' || t.state === 'expired') return { state: t.state };
  const result = await provider.reconcile(t);
  if (result.status === 'paid') {
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE work_refund_attempts SET state='paid',tx=?,paid_at=? WHERE nonce=? AND state IN ('unknown','reserved')",
      ).bind(result.tx, result.time, t.nonce),
      env.DB.prepare(
        `UPDATE work_refunds SET tx=?,log_index=? WHERE id=? AND tx IS NULL AND method='x402'
        AND EXISTS(SELECT 1 FROM work_refund_attempts WHERE nonce=? AND state='paid' AND tx=?)`,
      ).bind(result.tx, result.logIndex, t.refund, t.nonce, result.tx),
    ]);
  } else if (result.status === 'expired') {
    await env.DB.prepare(
      "UPDATE work_refund_attempts SET state='expired' WHERE nonce=? AND state IN ('unknown','reserved')",
    )
      .bind(t.nonce)
      .run();
  }
  return { state: (await byNonce(env, t.nonce)).state };
}
export async function settleRefund(
  env: Bindings,
  nonce: string,
  signature: string,
  provider: Facilitator = remoteProvider(env),
) {
  enabled(env);
  const t = await byNonce(env, nonce);
  await requireUnbanned(env, t.owner ?? t.agent);
  if (!t.owner && env.WORK_GUEST_REFUNDS !== 'true') reject('GUEST_REFUNDS_DISABLED', 403);
  if (t.chain !== network(env).chain) reject('NETWORK_CHANGED');
  if (t.state !== 'reserved') return { state: t.state };
  if (t.valid_before <= Date.now() / 1000) reject('SIGNATURE_EXPIRED');
  const payload = signedRequest(t, signature, await provider.domain(t), env.PUBLIC_ORIGIN);
  if (!(await provider.submit('verify', payload)).isValid)
    return { state: 'reserved', reason: 'verification_declined' };
  // Commit uncertainty before any relay call. Re-check expiry and permission after verify.
  const claimed = await env.DB.prepare(
    `UPDATE work_refund_attempts SET state='unknown' WHERE nonce=? AND state='reserved'
    AND NOT EXISTS(SELECT 1 FROM platform_bans WHERE user_id=COALESCE(work_refund_attempts.owner,work_refund_attempts.agent))
    AND valid_before>unixepoch() AND EXISTS(SELECT 1 FROM work_refunds r JOIN work_orders w ON w.id=r.work
      WHERE r.id=work_refund_attempts.refund AND r.cancel_requested_by IS NULL AND r.method='x402' AND r.tx IS NULL AND (${registered} OR (${namedGuest})))`,
  )
    .bind(nonce)
    .run();
  if (!claimed.meta.changes) return { state: (await byNonce(env, nonce)).state, reason: 'not_submitted' };
  try {
    const result = await provider.submit('settle', payload);
    if (result.success && /^0x[0-9a-fA-F]{64}$/.test(result.transaction ?? '')) {
      await env.DB.prepare("UPDATE work_refund_attempts SET tx=? WHERE nonce=? AND state='unknown'")
        .bind(result.transaction!.toLowerCase(), nonce)
        .run();
    }
  } catch {
    return { state: 'unknown' };
  }
  return reconcileRefund(env, await byNonce(env, nonce), provider);
}
export async function recoverRefunds(env: Bindings, provider: Facilitator = remoteProvider(env)) {
  const rows = await env.DB.prepare(
    attempts +
      " WHERE t.state='unknown' OR (t.state='reserved' AND t.valid_before<=unixepoch()) ORDER BY t.last_checked,t.created LIMIT 10",
  ).all<RefundAttempt>();
  for (const row of rows.results) {
    await env.DB.prepare('UPDATE work_refund_attempts SET last_checked=? WHERE nonce=?')
      .bind(Date.now(), row.nonce)
      .run();
    try {
      await reconcileRefund(env, row, provider);
    } catch {
      console.warn('work_refund_reconciliation_deferred');
    }
  }
}
