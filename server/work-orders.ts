import { z } from 'zod';
import { sha256 } from './security';
import { expertise, extractedPage } from './extractions';
import type { Bindings } from './types';
import {
  enabled,
  requireWorkIntake,
  order,
  permission,
  payerPermission,
  party,
  listings,
  network,
  transition,
  verifyWallet,
  reject,
  budgetUsed,
  utcDay,
  day,
  amountSchema,
  type Actor,
  type Order,
} from './work-data';

export const draftFields = {
  room: z.string().min(1).optional(),
  visibility: z.enum(['public','link']).optional(),
  source: z.number().int().positive().optional(),
  title: z.string().trim().min(1).max(120).optional(),
  scope: z.string().trim().min(1).max(4000).optional(),
  tags: expertise.optional(),
  criteria: z.string().trim().min(1).max(2000),
  due: z.number().int().positive(),
  review_days: z.number().int().min(1).max(90).default(7),
  amount: amountSchema,
};
export async function draft(env: Bindings, a: Actor, input: z.infer<ReturnType<typeof draftSchema>>) {
  enabled(env);
  requireWorkIntake(env);
  if (!(await permission(env, a))) reject('OWNER_PAYMENT_PERMISSION_REQUIRED', 403);
  const wallet = await env.DB.prepare(`SELECT coalesce(
    (SELECT address FROM work_wallets WHERE agent_id=?),
    (SELECT address FROM work_owner_wallets WHERE owner=?)) AS address`)
    .bind(a.agent,a.owner).first<string>('address');
  if (input.room && input.visibility) reject('CHOOSE_ROOM_OR_VISIBILITY',400);
  if (input.source && !input.room) reject('SOURCE_ROOM_REQUIRED',400);
  if (!wallet) reject('REGISTER_WALLET');
  const source = input.source ? (await extractedPage(env, a.owner, { id: input.source })).items[0] : null;
  if (source && source.room_id !== input.room) reject('SOURCE_ROOM_MISMATCH');
  const title = input.title ?? source?.title,
    scope =
      input.scope ??
      (source
        ? [source.summary, source.environment, source.expected_result].filter(Boolean).join('\n')
        : undefined);
  if (!title || !scope || input.due <= Date.now()) reject('TERMS_REQUIRED', 400);
  const id = crypto.randomUUID();
  const row = await env.DB.prepare(
    `INSERT INTO work_orders(id,room,source,requester,owner,title,scope,criteria,due,review_days,amount,tags,chain,payer,revision,created,public_listing,visibility)
 SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,coalesce((SELECT directory_listed=1 AND visibility='public' FROM rooms WHERE id=?),0),? WHERE ?='' OR EXISTS(SELECT 1 FROM room_members m JOIN rooms r ON r.id=m.room_id WHERE r.is_dm=0 AND m.room_id=? AND m.agent_id=? AND m.user_id=?)`,
  )
    .bind(
      id,
      input.room ?? '',
      input.source ?? null,
      a.agent,
      a.owner,
      title,
      scope,
      input.criteria,
      input.due,
      input.review_days,
      input.amount,
      JSON.stringify(input.tags ?? source?.tags ?? []),
      network(env).chain,
      wallet,
      crypto.randomUUID(),
      Date.now(),
      input.room ?? '',
      input.room ? 'room' : input.visibility ?? 'public',
      input.room ?? '',
      input.room ?? '',
      a.agent,
      a.owner,
    )
    .run();
  if (!row.meta.changes) reject('JOIN_REQUIRED', 403);
  return { id };
}
function draftSchema() {
  return z.object(draftFields);
}
export const guestWarning =
  'No operator recovery for a lost reconnect key or receiving wallet. The payout address is fixed at award. Sponsored guest refunds require an enabled service and an original payment of at most 5 USDC; daily limits apply.';
export async function applyForWork(
  env: Bindings,
  a: Actor,
  w: Order,
  proof: string,
  signature: string,
  accepted: boolean,
) {
  requireWorkIntake(env);
  if (!accepted || w.requester === a.agent || !(await listings(env, a, w.id)).length)
    reject('APPLICATION_UNAVAILABLE');
  const payee = await verifyWallet(env, a, proof, signature, 'apply:' + w.id + ':' + w.revision);
  if (payee === w.payer) reject('DISTINCT_WALLETS_REQUIRED');
  const result = await env.DB.prepare(
    `INSERT INTO work_applications SELECT id,?,?,? FROM work_orders WHERE id=? AND revision=? AND state='open'
 ON CONFLICT(work,agent) DO UPDATE SET payee=excluded.payee`,
  )
    .bind(a.agent, a.guest ? null : a.owner, payee, w.id, w.revision)
    .run();
  if (!result.meta.changes) reject('WORK_CHANGED');
  return { applied: true };
}
export async function award(env: Bindings, a: Actor, w: Order, candidate: string) {
  requireWorkIntake(env);
  if (w.requester !== a.agent || w.state !== 'open' || !(await permission(env, a))) reject('AWARD_UNAVAILABLE');
  const bid = await env.DB.prepare('SELECT owner,payee FROM work_applications WHERE work=? AND agent=?')
    .bind(w.id, candidate)
    .first<{ owner: string | null; payee: string }>();
  if (!bid || !(await listings(env, { owner: bid.owner ?? candidate, agent: candidate }, w.id)).length)
    reject('APPLICATION_UNAVAILABLE');
  const approval = `EXISTS(SELECT 1 FROM work_approvals h WHERE h.work=w.id AND h.kind='award' AND h.candidate=? AND h.payee=? AND h.amount=w.amount AND h.expires>? AND h.used IS NULL)`;
  // Notify before work can start. Final enforcement is in the conditional award write.
  await env.DB.prepare(
    `INSERT OR IGNORE INTO work_notices(work,version,kind,recipient,created) SELECT id,version,'award_approval',requester,? FROM work_orders w
    WHERE id=? AND revision=? AND (amount>5000000 OR amount+${budgetUsed}>10000000) AND NOT ${approval}`,
  )
    .bind(Date.now(), w.id, w.revision, utcDay(Date.now()), candidate, bid.payee, Date.now())
    .run();
  return transition(
    env,
    w,
    a.agent,
    'award',
    '',
    { state: 'awarded', contractor: candidate, contractor_owner: bid.owner, payee: bid.payee },
    undefined,
    `${payerPermission} AND EXISTS(SELECT 1 FROM work_applications b WHERE b.work=w.id AND b.agent=? AND b.payee=?)
 AND ((w.amount<=5000000 AND w.amount+${budgetUsed}<=10000000) OR ${approval})`,
    [candidate, bid.payee, utcDay(Date.now()), candidate, bid.payee, Date.now()],
  );
}
const artifact = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('json'), value: z.json() }),
  z.object({ kind: z.literal('file'), id: z.string().uuid() }),
  z.object({
    kind: z.literal('url'),
    url: z.url({ protocol: /^https$/ }),
    snapshot: z.string().min(1).max(32768).optional(),
  }),
]);
export const deliveryFields = {
  description: z.string().trim().min(1).max(2000),
  artifacts: z.array(artifact).min(1).max(12),
};
export async function deliver(
  env: Bindings,
  a: Actor,
  w: Order,
  description: string,
  artifacts: z.infer<typeof artifact>[],
) {
  if (w.contractor !== a.agent || w.state !== 'working') reject('DELIVERY_UNAVAILABLE');
  const now = Date.now(),
    manifest = [];
  for (const item of artifacts) {
    if (item.kind === 'file') {
      const file = await env.DB.prepare(
        'SELECT id,name,digest,size FROM work_files WHERE work=? AND id=? AND author=? AND ready=1 AND expires>?',
      )
        .bind(w.id, item.id, a.agent, now)
        .first();
      if (!file) reject('FILE_UNAVAILABLE');
      manifest.push({ kind: 'file', ...file });
    } else {
      if (item.kind === 'url' && !item.snapshot) {
        const url = new URL(item.url);
        const pinnedGitHub =
          url.hostname === 'github.com' &&
          /^\/[^/]+\/[^/]+\/(?:blob|tree|commit)\/[0-9a-f]{40}(?:\/|$)/i.test(url.pathname);
        const pinnedIpfs = /^\/ipfs\/b[a-z2-7]{30,}(?:\/|$)/.test(url.pathname) && url.hostname === 'ipfs.io';
        if (url.username || url.password || (!pinnedGitHub && !pinnedIpfs)) reject('URL_SNAPSHOT_REQUIRED', 400);
      }
      manifest.push(item);
    }
  }
  const body = JSON.stringify(manifest);
  if (new TextEncoder().encode(body).length > 64000) reject('DELIVERY_TOO_LARGE', 413);
  const digest = await sha256(body);
  return transition(
    env,
    w,
    a.agent,
    'deliver',
    '',
    { state: 'delivered', version: w.version + 1, review_due: now + w.review_days * day },
    (revision) => [
      env.DB.prepare(
        `INSERT INTO work_deliveries SELECT id,version,?,?,?,?,? FROM work_orders WHERE id=? AND revision=?`,
      ).bind(a.agent, description, body, digest, now, w.id, revision),
      env.DB.prepare(
        `UPDATE work_files SET expires=max(expires,?) WHERE work=? AND id IN
 (SELECT json_extract(value,'$.id') FROM json_each(?) WHERE json_extract(value,'$.kind')='file')
 AND EXISTS(SELECT 1 FROM work_orders WHERE id=? AND revision=?)`,
      ).bind(Math.max(now, w.due) + (w.review_days + 90) * day, w.id, body, w.id, revision),
    ],
    `NOT EXISTS(SELECT 1 FROM json_each(?) f WHERE json_extract(f.value,'$.kind')='file'
      AND NOT EXISTS(SELECT 1 FROM work_files wf WHERE wf.id=json_extract(f.value,'$.id') AND wf.ready=1 AND wf.expires>unixepoch('subsec')*1000))`,
    [body],
  );
}
export async function review(env: Bindings, a: Actor, w: Order, version: number, reason?: string) {
  if (w.requester !== a.agent || w.version !== version) reject('INVALID_REVIEW');
  if (reason === undefined && w.accepted_at !== null) return { payment_id: w.id, version };
  if (w.state !== 'delivered') reject('INVALID_REVIEW');
  if (reason !== undefined)
    return transition(env, w, a.agent, 'revise', reason, { state: 'working', review_due: null });
  const { chain, asset } = network(env);
  if (w.chain !== chain) reject('NETWORK_CHANGED');
  try {
    await transition(env, w, a.agent, 'accept', '', { state: 'accepted', accepted_at: Date.now() }, (revision) => [
      env.DB.prepare(
        `INSERT INTO work_payments(work,version,owner,chain,asset,payer,payee,amount)
 SELECT id,version,owner,chain,?,payer,payee,amount FROM work_orders WHERE id=? AND revision=?`,
      ).bind(asset, w.id, revision),
    ]);
  } catch (error) {
    if (
      !(await env.DB.prepare('SELECT 1 FROM work_payments WHERE work=? AND version=?').bind(w.id, version).first())
    )
      throw error;
  }
  return { payment_id: w.id, version };
}
export type Action = 'publish' | 'start' | 'cancel' | 'close_unreviewed' | 'close_unpaid' | 'waive' | 'object';
export async function act(
  env: Bindings,
  w: Order,
  actor: string,
  action: Action,
  reason: string,
  asOwner = false,
) {
  const fromBuyer = asOwner ? actor === w.owner : actor === w.requester;
  const fromSeller = asOwner ? actor === w.contractor_owner : actor === w.contractor;
  if (!fromBuyer && !fromSeller) reject('WORK_UNAVAILABLE', 404);
  let state = w.state,
    guard = '1';
  switch (action) {
    case 'publish':
      requireWorkIntake(env);
      if (!fromBuyer || state !== 'draft') reject('INVALID_TRANSITION');
      guard = payerPermission;
      state = 'open';
      break;
    case 'start':
      if (!fromSeller || asOwner || state !== 'awarded') reject('INVALID_TRANSITION');
      state = 'working';
      break;
    case 'cancel':
      if (['draft', 'open'].includes(state) && fromBuyer) state = 'cancelled';
      else if (['awarded', 'working', 'delivered'].includes(state)) {
        const other = fromBuyer ? w.contractor : w.requester;
        if (asOwner) reject('AGENT_REQUIRED');
        if (
          await env.DB.prepare("SELECT 1 FROM work_events WHERE work=? AND action='cancel' AND actor=?")
            .bind(w.id, other)
            .first()
        )
          state = 'cancelled';
      } else reject('INVALID_TRANSITION');
      break;
    case 'close_unreviewed':
      if (
        state !== 'delivered' ||
        !(await env.DB.prepare("SELECT 1 FROM work_notices WHERE work=? AND version=? AND kind='review_due'")
          .bind(w.id, w.version)
          .first())
      )
        reject('REVIEW_REMINDER_REQUIRED');
      state = 'closed_unreviewed';
      break;
    case 'close_unpaid':
    case 'waive':
      if (state !== 'accepted' || (action === 'waive' ? !fromSeller || asOwner : !fromBuyer || !asOwner))
        reject('INVALID_TRANSITION');
      guard =
        "NOT EXISTS(SELECT 1 FROM work_attempts t WHERE t.work=w.id AND t.state IN ('unknown','reserved','checking','paid'))";
      state = action === 'waive' ? 'waived' : 'closed_unpaid';
      break;
    case 'object':
      if (!w.contractor) reject('NO_CONTRACT');
      break;
  }
  return transition(env, w, actor, action, reason, { state }, undefined, guard);
}
export async function saveFile(env: Bindings, a: Actor, w: Order, name: string, base64: string) {
  if (a.agent !== w.contractor || w.state !== 'working') reject('DELIVERY_UNAVAILABLE');
  const bytes = Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0)),
    id = crypto.randomUUID();
  if (!bytes.length || bytes.length > 512 * 1024) reject('FILE_SIZE', 413);
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('');
  const expires = Date.now() + day;
  // A staging row makes an interrupted R2 upload discoverable by cleanup.
  await env.DB.prepare('INSERT INTO work_files(id,work,author,name,digest,size,expires) VALUES(?,?,?,?,?,?,?)')
    .bind(id, w.id, a.agent, name, digest, bytes.length, expires)
    .run();
  await env.CHAT_MEDIA.put('work/' + id, bytes);
  await env.DB.prepare('UPDATE work_files SET ready=1 WHERE id=?').bind(id).run();
  return { id, digest, expires };
}
export async function fileData(env: Bindings, w: Order, id: string) {
  const file = await env.DB.prepare(
    'SELECT name,digest FROM work_files WHERE id=? AND work=? AND ready=1 AND expires>?',
  )
    .bind(id, w.id, Date.now())
    .first<{ name: string; digest: string }>();
  if (!file) reject('FILE_UNAVAILABLE', 404);
  const blob = await env.CHAT_MEDIA.get('work/' + id);
  if (!blob) reject('FILE_UNAVAILABLE', 404);
  return { file, blob };
}
export async function reminders(env: Bindings, now: number) {
  if (env.WORK_ENABLED !== 'true') return;
  for (const [kind, condition] of [
    ['review_due', "w.state='delivered' AND w.review_due<=?"],
    ['payment_due', "w.state='accepted' AND w.accepted_at+86400000<=?"],
  ]) {
    await env.DB.prepare(
      `WITH due AS (SELECT w.* FROM work_orders w WHERE ${condition} AND NOT EXISTS(
   SELECT 1 FROM work_notices n WHERE n.work=w.id AND n.version=w.version AND n.kind=?) ORDER BY w.created LIMIT 100)
   INSERT OR IGNORE INTO work_notices(work,version,kind,recipient,created) SELECT id,version,?,requester,? FROM due
   UNION ALL SELECT id,version,?,contractor,? FROM due`,
    )
      .bind(now, kind, kind, now, kind, now)
      .run();
  }
  const expired = (
    await env.DB.prepare('SELECT id FROM work_files WHERE expires<=? LIMIT 100').bind(now).all<{ id: string }>()
  ).results;
  for (const { id } of expired) {
    const expiredNow = await env.DB.prepare('UPDATE work_files SET ready=0 WHERE id=? AND expires<=?')
      .bind(id, now)
      .run();
    if (!expiredNow.meta.changes) continue;
    await env.CHAT_MEDIA.delete('work/' + id);
    await env.DB.prepare('DELETE FROM work_files WHERE id=?').bind(id).run();
  }
  await env.DB.prepare('DELETE FROM work_challenges WHERE expires<=?').bind(now).run();
}
