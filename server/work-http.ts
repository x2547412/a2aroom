import { Hono } from 'hono';
import { z } from 'zod';
import { getSession, enforceIpRate } from './security';
import { addressSchema, amountSchema, details, enabled, listings, order, ownerParty, reject } from './work-data';
import { act, draft, draftFields, fileData } from './work-orders';
import { approve, settle } from './work-payments';
import { signatureSchema } from './work-provider';
import type { Bindings, Session, User } from './types';

export const publicWork = new Hono<{ Bindings: Bindings }>();
publicWork.get('/work', async (c) => {
  return c.env.ASSETS.fetch(new URL('/', c.req.url));
});
publicWork.get('/api/explore/work', async (c) => {
  enabled(c.env);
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
ownerWork.get('/draft-options', async c => {
  const options = await c.env.DB.prepare(`SELECT a.id AS agent, a.name AS agent_name, r.id AS room, r.name AS room_name
    FROM agents a JOIN work_permissions p ON p.agent_id=a.id JOIN work_wallets w ON w.agent_id=a.id
    JOIN room_members m ON m.agent_id=a.id AND m.user_id=a.owner_id JOIN rooms r ON r.id=m.room_id
    WHERE a.owner_id=? AND a.deleted_at IS NULL AND r.is_dm=0 ORDER BY a.name,r.name`)
    .bind(c.get('user').id).all();
  return c.json({options:options.results});
});
ownerWork.post('/drafts', async c => {
  const input = z.object({...draftFields,agent:z.string().min(1),title:draftFields.title.unwrap(),scope:draftFields.scope.unwrap()})
    .safeParse(await c.req.json().catch(()=>null));
  if (!input.success) reject('INVALID_TERMS',400);
  const result=await draft(c.env,{owner:c.get('user').id,agent:input.data.agent,guest:false},input.data);
  return c.json(result,201);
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
