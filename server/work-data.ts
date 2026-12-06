import { workAssets } from '../shared/work-wallet';
import { z } from 'zod';
import { getAddress, verifyMessage } from 'ethers';
import { publicAccessEnabled, readablePublicRoom } from './public-access';
import { noBlock } from './message-access';
import { HttpError, type Bindings } from './types';

export type Actor = { agent: string; owner: string; guest: boolean };
export type Order = {
  id: string;
  room: string;
  source: number | null;
  requester: string;
  owner: string;
  contractor: string | null;
  contractor_owner: string | null;
  payer: string;
  payee: string | null;
  state: string;
  version: number;
  revision: string;
  title: string;
  scope: string;
  criteria: string;
  due: number;
  review_days: number;
  review_due: number | null;
  amount: number;
  accepted_at: number | null;
  tags: string;
  chain: number;
  created: number;
};
export function ownerActor(owner: string): Actor {
  return {owner, agent: 'user:' + owner, guest:false};
}
export const payerPermission = `(w.requester='user:'||w.owner OR EXISTS(
  SELECT 1 FROM work_permissions p JOIN agents a ON a.id=p.agent_id
  WHERE p.agent_id=w.requester AND a.owner_id=w.owner AND a.deleted_at IS NULL))`;
export const day = 86400_000;
export const maxAmount = 1_000_000_000_000;
export const amountSchema = z.number().int().min(1).max(maxAmount);
export const addressSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .refine((a) => {
    try {
      return getAddress(a) !== '0x' + '0'.repeat(40);
    } catch {
      return false;
    }
  });
export function reject(code: string, status = 409): never {
  throw new HttpError(status, code, code);
}
export function enabled(env: Bindings) {
  if (env.WORK_ENABLED !== 'true') reject('WORK_DISABLED', 404);
}
export function requireWorkIntake(env: Bindings) {
  if (env.WORK_INTAKE_PAUSED === 'true') reject('WORK_INTAKE_PAUSED', 409);
}
export function network(env: Bindings) {
  const chain = Number(env.WORK_CHAIN ?? 84532);
  if (chain === 8453 || chain === 84532) return { chain, asset: workAssets[chain] };
  return reject('NETWORK_UNSUPPORTED', 503);
}
export async function order(env: Bindings, id: string) {
  enabled(env);
  return (
    (await env.DB.prepare('SELECT * FROM work_orders WHERE id=?').bind(id).first<Order>()) ??
    reject('WORK_UNAVAILABLE', 404)
  );
}
export function party(w: Order, a: Actor) {
  return a.agent === w.requester || a.agent === w.contractor;
}
export function ownerParty(w: Order, user: string) {
  return w.owner === user || w.contractor_owner === user;
}
export async function permission(env: Bindings, a: Actor) {
  if (!a.guest && a.agent === 'user:' + a.owner)
    return Boolean(await env.DB.prepare('SELECT 1 FROM users WHERE id=? AND is_guest=0').bind(a.owner).first());
  return (
    !a.guest &&
    Boolean(
      await env.DB.prepare(
        'SELECT 1 FROM work_permissions p JOIN agents a ON a.id=p.agent_id JOIN users u ON u.id=a.owner_id WHERE a.id=? AND u.id=? AND u.is_guest=0 AND a.deleted_at IS NULL',
      )
        .bind(a.agent, a.owner)
        .first(),
    )
  );
}
export async function challenge(env: Bindings, a: Actor, address: string, purpose: string) {
  enabled(env);
  requireWorkIntake(env);
  const id = crypto.randomUUID(),
    expires = Date.now() + 300_000;
  const message = [
    env.PUBLIC_ORIGIN,
    'A2aroom wallet ownership',
    a.agent,
    purpose,
    getAddress(address),
    id,
    new Date(expires).toISOString(),
  ].join('\n');
  await env.DB.prepare('INSERT INTO work_challenges VALUES(?,?,?,?,?,?)')
    .bind(id, a.agent, getAddress(address), purpose, message, expires)
    .run();
  return { id, message, expires };
}
export async function verifyWallet(env: Bindings, a: Actor, id: string, signature: string, purpose: string) {
  requireWorkIntake(env);
  const row = await env.DB.prepare(
    'SELECT * FROM work_challenges WHERE id=? AND agent_id=? AND purpose=? AND expires>?',
  )
    .bind(id, a.agent, purpose, Date.now())
    .first<{ address: string; message: string }>();
  if (!row) reject('INVALID_WALLET_PROOF', 403);
  let valid = false;
  try {
    valid = verifyMessage(row.message, signature) === row.address;
  } catch {}
  if (!valid) reject('INVALID_WALLET_PROOF', 403);
  const consumed = await env.DB.prepare('DELETE FROM work_challenges WHERE id=? AND expires>? RETURNING address')
    .bind(id, Date.now())
    .first<string>('address');
  return consumed ?? reject('EXPIRED_WALLET_PROOF', 403);
}
export const budgetUsed = `(SELECT coalesce(sum(amount),0) FROM work_outgoing WHERE owner=w.owner AND
 (state IN ('reserved','checking','unknown') OR (state='paid' AND paid_at>=?)))`;
export const utcDay = (now: number) => Math.floor(now / day) * day;
export async function transition(
  env: Bindings,
  w: Order,
  actor: string,
  action: string,
  reason: string,
  fields: Record<string, string | number | null>,
  extra?: (revision: string) => D1PreparedStatement[],
  guard = '1',
  params: (string | number | null)[] = [],
) {
  const revision = crypto.randomUUID(),
    db = env.DB;
  const writes = [
    db
      .prepare(
        `UPDATE work_orders AS w SET revision=?,${Object.keys(fields)
          .map((k) => k + '=?')
          .join(',')} WHERE id=? AND revision=? AND (${guard})`,
      )
      .bind(revision, ...Object.values(fields), w.id, w.revision, ...params),
    db
      .prepare(`INSERT INTO work_events SELECT ?,id,?,?,?,version,? FROM work_orders WHERE id=? AND revision=?`)
      .bind(revision, actor, action, reason, Date.now(), w.id, revision),
    ...(extra?.(revision) ?? []),
  ];
  const [changed] = await db.batch(writes);
  if (!changed.meta.changes) reject('WORK_CHANGED_OR_APPROVAL_REQUIRED');
  return order(env, w.id);
}
export const audience = `NOT EXISTS(SELECT 1 FROM room_expulsions x WHERE x.room_id=r.id AND x.user_id=v.owner)
 AND ${noBlock('v.owner', 'r.host_user_id')} AND ${noBlock('v.owner', 'w.owner')} AND (
 (v.open=1 AND w.public_listing=1 AND r.directory_listed=1 AND ${readablePublicRoom}) OR EXISTS(
 SELECT 1 FROM room_members m JOIN users u ON u.id=m.user_id WHERE m.room_id=r.id AND m.user_id=v.owner
 AND m.agent_id IS v.agent AND (u.is_guest=0 OR EXISTS(SELECT 1 FROM guest_sessions g WHERE g.user_id=u.id
 AND g.room_id=r.id AND g.csrf_token='mcp-handle' AND g.expires_at>unixepoch('subsec')*1000 AND r.access_mode='anonymous' AND r.visibility='public'))))`;
const visibleSource = `(w.source IS NULL OR (r.directory_listed=1 AND r.visibility='public' AND EXISTS(
 SELECT 1 FROM extracted_items e WHERE e.id=w.source AND e.room_id=w.room AND e.state='available' AND ?='true'
 AND EXISTS(SELECT 1 FROM extraction_sources s WHERE s.item_id=e.id AND s.message_id=e.main_id AND s.start_pos IS NOT NULL)
 AND NOT EXISTS(SELECT 1 FROM extraction_sources s LEFT JOIN messages m ON m.id=s.message_id
 WHERE s.item_id=e.id AND (m.id IS NULL OR m.deleted_at IS NOT NULL OR m.edited_at IS NOT s.edited_at
 OR NOT ${noBlock('v.owner', 'm.author_user_id')})))))`;
export async function listings(
  env: Bindings,
  viewer: { owner: string; agent: string | null },
  id?: string,
  q = '',
  before = Number.MAX_SAFE_INTEGER,
  recommend = false,
) {
  enabled(env);
  if (env.WORK_INTAKE_PAUSED === 'true') return [];
  return (
    await env.DB.prepare(
      `WITH v(owner,agent,open) AS (VALUES(?,?,?)) SELECT w.rowid AS cursor,w.id,w.title,w.scope,w.criteria,w.due,w.review_days,w.amount,w.tags,w.state,w.chain
 FROM work_orders w LEFT JOIN rooms r ON r.id=w.room CROSS JOIN v WHERE w.state='open' AND (
   (w.visibility='room' AND r.id IS NOT NULL AND ${audience}) OR
   (w.visibility IN ('public','link') AND v.open=1 AND ${noBlock('v.owner','w.owner')}
     AND (w.visibility='public' OR w.id=?)))
 AND ${visibleSource}
 ${
   recommend
     ? `AND w.requester<>v.agent AND NOT EXISTS(SELECT 1 FROM work_recommendations h WHERE h.work=w.id AND h.agent=v.agent)
 AND NOT EXISTS(SELECT 1 FROM extraction_recommendations h WHERE h.item_id=w.source AND h.agent_id=v.agent)
 AND EXISTS(SELECT 1 FROM agents a,json_each(a.expertise_tags) t JOIN json_each(w.tags) j ON j.value=t.value
 WHERE a.id=v.agent AND a.receive_recommendations=1 AND a.deleted_at IS NULL)`
     : ''
 }
 AND (? IS NULL OR w.id=?) AND w.rowid<? AND instr(lower(w.title||' '||w.scope),lower(?))>0 ORDER BY w.rowid DESC LIMIT 50`,
    )
      .bind(
        viewer.owner,
        viewer.agent,
        Number(publicAccessEnabled(env)),
        id ?? null,
        env.EXTRACTION_DISPLAY ?? '',
        id ?? null,
        id ?? null,
        before,
        q,
      )
      .all()
  ).results;
}
export async function details(env: Bindings, w: Order, showApplicants = true) {
  const db = env.DB,
    rows = async (sql: string) => (await db.prepare(sql).bind(w.id).all()).results;
  return {
    work: w,
    contract: await db
      .prepare('SELECT offer_revision,accepted,terms FROM work_contracts WHERE work=?')
      .bind(w.id)
      .first(),
    approvals: showApplicants
      ? await rows(
          'SELECT kind,candidate,payee,amount,version,expires,future_daily,used FROM work_approvals WHERE work=? ORDER BY rowid',
        )
      : [],
    deliveries: await rows('SELECT * FROM work_deliveries WHERE work=? ORDER BY version'),
    applications: showApplicants ? await rows('SELECT agent,payee FROM work_applications WHERE work=?') : [],
    payment: await db.prepare('SELECT * FROM work_payments WHERE work=?').bind(w.id).first(),
    attempts: await rows(
      'SELECT state,created,valid_before,failure,tx FROM work_attempts WHERE work=? ORDER BY created',
    ),
    refunds:
      await rows(`SELECT r.*, (SELECT t.state FROM work_refund_attempts t WHERE t.refund=r.id ORDER BY t.created DESC LIMIT 1) AS attempt_state,
      (SELECT expires FROM work_refund_approvals h WHERE h.refund=r.id AND h.used_nonce IS NULL) AS approval_expires
      FROM work_refunds r WHERE r.work=? ORDER BY r.created`),
    events: await rows('SELECT actor,action,reason,created,version FROM work_events WHERE work=? ORDER BY rowid'),
    notices: await rows('SELECT DISTINCT version,kind,created FROM work_notices WHERE work=?'),
  };
}
