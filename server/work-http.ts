import { Hono } from 'hono';
import { z } from 'zod';
import { getSession, enforceIpRate } from './security';
import { requireWorkIntake, challenge, verifyWallet, ownerActor, network, addressSchema, amountSchema, details, enabled, listings, order, ownerParty, reject } from './work-data';
import { award, review, act, draft, draftFields, fileData } from './work-orders';
import { approveRefund, settleRefund } from './work-refund-settlement';
import { reserve, byNonce, approve, settle } from './work-payments';
import { signatureSchema } from './work-provider';
import type { Bindings, Session, User } from './types';

export const publicWork = new Hono<{ Bindings: Bindings }>();
publicWork.get('/work', async (c) => {
  return c.env.ASSETS.fetch(new URL('/', c.req.url));
});
publicWork.get('/api/explore/work', async (c) => {
  enabled(c.env);
  if (c.env.WORK_INTAKE_PAUSED === 'true') {
    c.header('X-Work-Intake', 'paused');
    c.header('Cache-Control', 'no-store');
    return c.json([]);
  }
  await enforceIpRate(c.env, c.req.raw, 'work-search', 300, 3600000);
  const s = await getSession(c.req.raw, c.env);
  return c.json(
    await listings(
      c.env,
      { owner: s?.user.id ?? '', agent: null },
      c.req.query('id'),
      (c.req.query('q') ?? '').slice(0, 120),
      Number(c.req.query('before') ?? Number.MAX_SAFE_INTEGER),
    ),
  );
});
export const settlement = new Hono<{ Bindings: Bindings }>();
settlement.post('/refunds/:nonce', async (c) => {
  if (c.env.WORK_ENABLED !== 'true' || c.env.WORK_REFUND_SETTLE !== 'true') return c.notFound();
  await enforceIpRate(c.env, c.req.raw, 'refund-settle', 60, 3600000);
  const nonce = c.req.param('nonce');
  if (!/^0x[0-9a-f]{64}$/.test(nonce)) return c.notFound();
  const parsed = z.object({ signature: signatureSchema }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) reject('INVALID_SIGNATURE_FORMAT', 400);
  return c.json(await settleRefund(c.env, nonce, parsed.data.signature));
});
settlement.post('/:nonce', async (c) => {
  if (c.env.WORK_ENABLED !== 'true' || c.env.WORK_SETTLE !== 'true') return c.notFound();
  await enforceIpRate(c.env, c.req.raw, 'work-settle', 120, 3600000);
  const nonce = c.req.param('nonce');
  if (!/^0x[0-9a-f]{64}$/.test(nonce)) return c.notFound();
  const parsed = z.object({ signature: signatureSchema }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) reject('INVALID_SIGNATURE_FORMAT', 400);
  return c.json(await settle(c.env, nonce, parsed.data.signature));
});
export const ownerWork = new Hono<{ Bindings: Bindings; Variables: { session: Session; user: User } }>();
ownerWork.use('*', async (c, next) => {
  enabled(c.env);
  return next();
});
ownerWork.get('/', async (c) => {
  const user = c.get('user').id;
  const db = c.env.DB;
  return c.json({
    intakePaused: c.env.WORK_INTAKE_PAUSED === 'true',
    agents: (
      await db
        .prepare(
          `SELECT a.id,a.name,EXISTS(SELECT 1 FROM work_permissions p WHERE p.agent_id=a.id) AS enabled
 FROM agents a WHERE owner_id=? AND deleted_at IS NULL`,
        )
        .bind(user)
        .all()
    ).results,
    jobs: (
      await db
        .prepare(
          'SELECT id,title,state FROM work_orders WHERE owner=? OR contractor_owner=? ORDER BY created DESC',
        )
        .bind(user, user)
        .all()
    ).results,
  });
});
ownerWork.get('/wallet', async c => {
  const id = c.get('user').id;
  const address = await c.env.DB.prepare('SELECT address FROM work_owner_wallets WHERE owner=?').bind(id).first<string>('address');
  const agents = await c.env.DB.prepare(`SELECT a.id,a.name,w.address,
    EXISTS(SELECT 1 FROM work_permissions p WHERE p.agent_id=a.id) AS enabled
    FROM agents a LEFT JOIN work_wallets w ON w.agent_id=a.id WHERE a.owner_id=? AND a.deleted_at IS NULL ORDER BY a.name`).bind(id).all();
  return c.json({intakePaused:c.env.WORK_INTAKE_PAUSED === 'true', address, agents:agents.results, chain:network(c.env).chain});
});
ownerWork.post('/wallet/challenge', async c => {
  const address=addressSchema.safeParse((await c.req.json().catch(()=>null))?.address);
  if (!address.success) reject('INVALID_ADDRESS',400);
  return c.json(await challenge(c.env,ownerActor(c.get('user').id),address.data,'personal-wallet'));
});
ownerWork.put('/wallet', async c => {
  const input=z.object({challenge_id:z.string().uuid(),signature:signatureSchema}).safeParse(await c.req.json().catch(()=>null));
  if (!input.success) reject('INVALID_WALLET_PROOF',400);
  const actor=ownerActor(c.get('user').id);
  const address=await verifyWallet(c.env,actor,input.data.challenge_id,input.data.signature,'personal-wallet');
  await c.env.DB.prepare('INSERT INTO work_owner_wallets(owner,address) VALUES(?,?) ON CONFLICT(owner) DO UPDATE SET address=excluded.address')
    .bind(actor.owner,address).run();
  return c.json({address});
});
ownerWork.post('/drafts', async c => {
  const input=z.object({...draftFields,title:draftFields.title.unwrap(),scope:draftFields.scope.unwrap(),
    room:z.never().optional(),source:z.never().optional(),agent:z.never().optional()}).strict().safeParse(await c.req.json().catch(()=>null));
  if (!input.success) reject('INVALID_TERMS',400);
  return c.json(await draft(c.env,ownerActor(c.get('user').id),input.data),201);
});
ownerWork.post('/:id/award',async c=>{
  const candidate=z.string().min(1).safeParse((await c.req.json().catch(()=>null))?.candidate);
  if (!candidate.success) reject('INVALID_CANDIDATE',400);
  return c.json(await award(c.env,ownerActor(c.get('user').id),await order(c.env,c.req.param('id')),candidate.data));
});
ownerWork.post('/:id/review',async c=>{
  const input=z.object({version:z.number().int().positive(),reason:z.string().trim().min(1).max(1200).optional()}).safeParse(await c.req.json().catch(()=>null));
  if (!input.success) reject('INVALID_REVIEW',400);
  return c.json(await review(c.env,ownerActor(c.get('user').id),await order(c.env,c.req.param('id')),input.data.version,input.data.reason));
});
ownerWork.post('/:id/payment',async c=>c.json(await reserve(c.env,ownerActor(c.get('user').id),c.req.param('id'))));
ownerWork.post('/:id/submit-payment',async c=>{
  const input=z.object({nonce:z.string().regex(/^0x[0-9a-f]{64}$/),signature:signatureSchema}).safeParse(await c.req.json().catch(()=>null));
  if (!input.success) reject('INVALID_SIGNATURE_FORMAT',400);
  const w=await order(c.env,c.req.param('id'));
  if (w.requester!==ownerActor(c.get('user').id).agent || (await byNonce(c.env,input.data.nonce)).work!==w.id) reject('PAYMENT_UNAVAILABLE',403);
  return c.json(await settle(c.env,input.data.nonce,input.data.signature));
});
ownerWork.post('/:id/publish', async c => {
  const user = c.get('user').id;
  return c.json(await act(c.env,await order(c.env,c.req.param('id')),user,'publish','',true));
});
ownerWork.get('/:id', async (c) => {
  const w = await order(c.env, c.req.param('id'));
  if (!ownerParty(w, c.get('user').id)) reject('WORK_UNAVAILABLE', 404);
  return c.json(await details(c.env, w, w.owner === c.get('user').id));
});
ownerWork.get('/:id/files/:file', async (c) => {
  const w = await order(c.env, c.req.param('id'));
  if (!ownerParty(w, c.get('user').id)) reject('WORK_UNAVAILABLE', 404);
  const { blob } = await fileData(c.env, w, c.req.param('file'));
  return new Response(blob.body, {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment',
      'Cache-Control': 'no-store',
    },
  });
});
ownerWork.put('/permissions/:agent', async (c) => {
  const input = z.object({ enabled: z.boolean() }).safeParse(await c.req.json());
  if (!input.success) reject('INVALID_INPUT', 400);
  if (input.data.enabled) requireWorkIntake(c.env);
  const agent = c.req.param('agent'),
    user = c.get('user').id;
  const own = 'SELECT id FROM agents WHERE id=? AND owner_id=? AND deleted_at IS NULL';
  const sql = input.data.enabled
    ? 'INSERT OR IGNORE INTO work_permissions ' + own
    : 'DELETE FROM work_permissions WHERE agent_id IN (' + own + ')';
  await c.env.DB.prepare(sql).bind(agent, user).run();
  return c.json({
    enabled: !!(await c.env.DB.prepare('SELECT 1 FROM work_permissions WHERE agent_id IN (' + own + ')')
      .bind(agent, user)
      .first()),
  });
});
ownerWork.post('/:id/refunds/:refund/approval', async (c) => {
  const input = z
    .object({ payee: addressSchema, amount: amountSchema, expires: z.number().int() })
    .safeParse(await c.req.json());
  if (!input.success) reject('INVALID_APPROVAL', 400);
  return c.json(
    await approveRefund(
      c.env,
      c.get('user').id,
      c.req.param('id'),
      c.req.param('refund'),
      input.data.payee,
      input.data.amount,
      input.data.expires,
    ),
  );
});
ownerWork.post('/:id/approval', async (c) => {
  const input = z
    .object({
      kind: z.enum(['award', 'payment']),
      candidate: z.string(),
      payee: addressSchema,
      amount: amountSchema,
      version: z.number().int().nonnegative(),
      expires: z.number().int(),
      future_daily: z.boolean().default(false),
    })
    .safeParse(await c.req.json());
  if (!input.success) reject('INVALID_APPROVAL', 400);
  const p = input.data;
  if (p.kind === 'award') requireWorkIntake(c.env);
  return c.json(
    await approve(
      c.env,
      c.get('user').id,
      await order(c.env, c.req.param('id')),
      p.kind,
      p.candidate,
      p.payee,
      p.amount,
      p.version,
      p.expires,
      p.future_daily,
    ),
  );
});
ownerWork.post('/:id/action', async (c) => {
  const input = z
    .object({
      action: z.enum(['close_unpaid', 'close_unreviewed', 'object']),
      reason: z.string().trim().min(1).max(1200),
    })
    .safeParse(await c.req.json());
  if (!input.success) reject('INVALID_INPUT', 400);
  return c.json(
    await act(
      c.env,
      await order(c.env, c.req.param('id')),
      c.get('user').id,
      input.data.action,
      input.data.reason,
      true,
    ),
  );
});
