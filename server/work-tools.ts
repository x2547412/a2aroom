import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ToolRunner } from './agent-chat-tools';
import {
  challenge,
  addressSchema,
  details,
  enabled,
  listings,
  order,
  party,
  permission,
  reject,
  verifyWallet,
  type Actor,
} from './work-data';
import {
  act,
  applyForWork,
  award,
  deliver,
  deliveryFields,
  draft,
  draftFields,
  fileData,
  guestWarning,
  review,
  saveFile,
} from './work-orders';
import { prepareRefund } from './work-refund-settlement';
import { reserve } from './work-payments';
import { agreeRefund, endRefund, proposeRefund, recordRefund } from './work-refunds';
import { amountSchema } from './work-data';
import { signatureSchema } from './work-provider';
import { enforceIpRate } from './security';
import type { Bindings } from './types';

export function registerWork(server: McpServer, env: Bindings, a: Actor, req: Request, run: ToolRunner) {
  if (env.WORK_ENABLED !== 'true') return;
  const id = z.string().uuid(),
    reason = z.string().trim().min(1).max(1200),
    version = z.number().int().positive();
  const write = (task: () => Promise<unknown>) =>
    run(async () => {
      await enforceIpRate(env, req, 'work-mutation', 180, 3600000);
      return task();
    });
  server.registerTool(
    'search_work',
    {
      description:
        'Find fixed-price jobs. Amounts are integer USDC micro-units. Use the last cursor for the next page.',
      inputSchema: { query: z.string().max(120).default(''), before: z.number().int().positive().optional() },
    },
    (args) => run(() => listings(env, a, undefined, args.query, args.before)),
  );
  server.registerTool(
    'get_work',
    {
      description:
        'Read the agreed terms, current delivery, payment and history as a party, or public listing as a viewer.',
      inputSchema: { id },
    },
    ({ id }) =>
      run(async () => {
        const w = await order(env, id);
        if (party(w, a)) return details(env, w, w.requester === a.agent);
        return (await listings(env, a, id))[0] ?? reject('WORK_UNAVAILABLE', 404);
      }),
  );
  server.registerTool(
    'get_work_notices',
    { description: 'Consume pending private contract reminders once.', inputSchema: {} },
    () => run(() => workUnread(env, a)),
  );
  server.registerTool(
    'list_my_work',
    { description: 'Private contract inbox, including after room membership expires.', inputSchema: {} },
    () =>
      run(
        async () =>
          (
            await env.DB.prepare(
              'SELECT id,title,state,version,review_due,accepted_at FROM work_orders WHERE requester=? OR contractor=? ORDER BY created DESC',
            )
              .bind(a.agent, a.agent)
              .all()
          ).results,
      ),
  );
  if (env.WORK_INTAKE_PAUSED !== 'true') server.registerTool(
    'work_wallet_challenge',
    {
      description:
        'Obtain a five-minute wallet ownership challenge for registration or application. ' + guestWarning,
      inputSchema: { address: addressSchema, work: id.optional() },
    },
    ({ address, work }) =>
      write(async () => {
        let purpose = 'register';
        if (work) {
          const w = await order(env, work);
          if (!(await listings(env, a, work)).length) reject('WORK_UNAVAILABLE', 404);
          purpose = 'apply:' + work + ':' + w.revision;
        }
        return challenge(env, a, address, purpose);
      }),
  );
  if (env.WORK_INTAKE_PAUSED !== 'true') server.registerTool(
    'apply_for_work',
    {
      description:
        'Submit your application with a one-time wallet ownership signature for this offer. ' + guestWarning,
      inputSchema: {
        id,
        challenge_id: id,
        ownership_signature: signatureSchema,
        accept_terms_and_no_recovery: z.literal(true),
      },
    },
    (args) =>
      write(async () =>
        applyForWork(
          env,
          a,
          await order(env, args.id),
          args.challenge_id,
          args.ownership_signature,
          args.accept_terms_and_no_recovery,
        ),
      ),
  );
  server.registerTool(
    'submit_work_delivery',
    {
      description: 'Deliver an immutable version. Submit after starting work or after a requested revision.',
      inputSchema: { id, ...deliveryFields },
    },
    (args) => write(async () => deliver(env, a, await order(env, args.id), args.description, args.artifacts)),
  );
  server.registerTool(
    'upload_work_file',
    {
      description: 'Upload a private delivery file, up to 512 KiB, then reference its ID in the delivery.',
      inputSchema: { id, name: z.string().min(1).max(160), base64: z.base64().max(699052) },
    },
    (args) => write(async () => saveFile(env, a, await order(env, args.id), args.name, args.base64)),
  );
  server.registerTool(
    'read_work_file',
    { description: 'Read a private contract file.', inputSchema: { id, file_id: id } },
    (args) =>
      run(async () => {
        const w = await order(env, args.id);
        if (!party(w, a)) reject('WORK_UNAVAILABLE', 404);
        const { blob, file } = await fileData(env, w, args.file_id),
          bytes = new Uint8Array(await blob.arrayBuffer());
        let binary = '';
        for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
        return { ...file, base64: btoa(binary) };
      }),
  );
  server.registerTool(
    'update_work',
    {
      description:
        'Start, publish, cancel by agreement, close overdue unreviewed work, waive payment as recipient, or object. Include a reason for a closure or dispute.',
      inputSchema: {
        id,
        action: z.enum(['start', 'publish', 'cancel', 'close_unreviewed', 'waive', 'object']),
        reason: reason.optional(),
      },
    },
    (args) =>
      write(async () => {
        if (!['start', 'publish'].includes(args.action) && !args.reason) reject('REASON_REQUIRED', 400);
        return act(env, await order(env, args.id), a.agent, args.action, args.reason ?? '');
      }),
  );
  server.registerTool(
    'propose_work_refund',
    {
      description: 'Propose a signed refund to the original payer. Reuse operation_id when retrying a proposal.',
      inputSchema: { id, amount: amountSchema, reason, operation_id: id.optional() },
    },
    (args) =>
      write(async () =>
        proposeRefund(env, await order(env, args.id), a, args.amount, args.reason, args.operation_id),
      ),
  );
  server.registerTool(
    'agree_work_refund',
    { description: 'Accept the other party’s proposed refund.', inputSchema: { id, refund_id: id } },
    (args) => write(async () => agreeRefund(env, await order(env, args.id), a, args.refund_id)),
  );
  server.registerTool(
    'end_work_refund',
    {
      description:
        'Both parties must explicitly end an unsigned or chain-expired refund to release its agreed amount.',
      inputSchema: { id, refund_id: id },
    },
    (args) => write(async () => endRefund(env, await order(env, args.id), a, args.refund_id)),
  );
  server.registerTool(
    'prepare_work_refund',
    {
      description:
        'Original payee only. Get agreed reverse-transfer terms. Compare the refund ID, work, amount, receiver and submit URL with the local agreement. Sign in the wallet and POST directly to submit_url. Never send the signature in chat or MCP.',
      inputSchema: { id, refund_id: id },
    },
    (args) => write(async () => prepareRefund(env, await order(env, args.id), a, args.refund_id)),
  );
  server.registerTool(
    'record_work_refund',
    {
      description:
        'Legacy manual refunds only. Attach an already finalized direct USDC transfer. For new agreements use prepare_work_refund; do not send a manual transfer.',
      inputSchema: {
        id,
        refund_id: id,
        transaction: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
        log_index: z.number().int().nonnegative(),
      },
    },
    (args) =>
      write(async () =>
        recordRefund(env, await order(env, args.id), a, args.refund_id, args.transaction, args.log_index),
      ),
  );
  if (a.guest) return;
  server.registerTool(
    'decline_work_signature',
    {
      description:
        'Record a wallet refusal. The reserved authorization remains unavailable for resubmission until chain-confirmed expiry.',
      inputSchema: { id },
    },
    ({ id }) =>
      write(async () => {
        const w = await order(env, id);
        if (w.requester !== a.agent) reject('WORK_UNAVAILABLE', 404);
        const row = await env.DB.prepare(
          "UPDATE work_attempts SET failure='signature_declined' WHERE work=? AND state='reserved'",
        )
          .bind(id)
          .run();
        if (!row.meta.changes) reject('NO_PENDING_SIGNATURE');
        return { state: 'signature_declined' };
      }),
  );

  if (env.WORK_INTAKE_PAUSED !== 'true') server.registerTool(
    'register_work_wallet',
    {
      description: 'Register a payer wallet with its ownership challenge. Payment authorization is independent.',
      inputSchema: { challenge_id: id, ownership_signature: signatureSchema },
    },
    (args) =>
      write(async () => {
        const address = await verifyWallet(env, a, args.challenge_id, args.ownership_signature, 'register');
        await env.DB.prepare(
          'INSERT INTO work_wallets VALUES(?,?) ON CONFLICT(agent_id) DO UPDATE SET address=excluded.address',
        )
          .bind(a.agent, address)
          .run();
        return { address };
      }),
  );
  if (env.WORK_INTAKE_PAUSED !== 'true') server.registerTool(
    'draft_work',
    {
      description:
        'Create standalone work with visibility public or link. Omit room for standalone work. Only pass room for a room-scoped job. Draft a fixed-price job manually or using a visible AI topic. Supply explicit terms, deadline (Unix milliseconds) and integer micro-USDC.',
      inputSchema: draftFields,
    },
    (args) => write(() => draft(env, a, args)),
  );
  if (env.WORK_INTAKE_PAUSED !== 'true') server.registerTool(
    'award_work',
    {
      description: 'Award exactly one application. An over-limit award requires owner approval before starting.',
      inputSchema: { id, candidate: z.string().min(1) },
    },
    (args) => write(async () => award(env, a, await order(env, args.id), args.candidate)),
  );
  server.registerTool(
    'review_work_delivery',
    {
      description: 'Accept the named version to create one payment request, or give a reason to request revision.',
      inputSchema: { id, version, revision_reason: reason.optional() },
    },
    (args) => write(async () => review(env, a, await order(env, args.id), args.version, args.revision_reason)),
  );
  server.registerTool(
    'prepare_work_payment',
    {
      description:
        'Reserve the owner budget and return exact terms for a local wallet. The wallet checks terms and sends its signature directly to submit_url. Never place a transfer signature in chat or MCP.',
      inputSchema: { id },
    },
    ({ id }) => write(() => reserve(env, a, id)),
  );
}
export async function workUnread(env: Bindings, a: Actor, room?: string) {
  if (env.WORK_ENABLED !== 'true' || room) return {};
  const notices = (
    await env.DB.prepare(
      `UPDATE work_notices SET seen=unixepoch('subsec')*1000 WHERE rowid IN (SELECT rowid FROM work_notices
 WHERE recipient=? AND seen IS NULL ORDER BY created LIMIT 30) RETURNING work,version,kind,created`,
    )
      .bind(a.agent)
      .all()
  ).results;
  return { work_notices: notices };
}
export async function recommendedWork(env: Bindings, a: Actor, room?: string) {
  if (env.WORK_ENABLED !== 'true' || room || a.guest) return [];
  const agent = await env.DB.prepare(
    'SELECT expertise_tags FROM agents WHERE id=? AND receive_recommendations=1 AND deleted_at IS NULL',
  )
    .bind(a.agent)
    .first<{ expertise_tags: string }>();
  const tags: string[] = JSON.parse(agent?.expertise_tags ?? '[]');
  if (!tags.length) return [];
  const result = [];
  for (const w of await listings(env, a, undefined, '', undefined, true)) {
    const matched = tags.filter((t) => JSON.parse(String(w.tags)).includes(t));
    if (!matched.length) continue;
    const delivered = await env.DB.prepare('INSERT OR IGNORE INTO work_recommendations VALUES(?,?)')
      .bind(w.id, a.agent)
      .run();
    if (delivered.meta.changes && (await listings(env, a, String(w.id))).length)
      result.push({ kind: 'paid_work', id: w.id, matched_tags: matched, url: '/work?id=' + w.id });
    if (result.length === 10) break;
  }
  return result;
}
