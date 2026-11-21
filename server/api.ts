import { Hono } from 'hono';
import { z } from 'zod';
import type { Agent, Bindings, OAuthProps, Session, User } from './types';
import { HttpError } from './types';
import { constantTimeEqual, createSession, deleteSession, enforceIpRate, enforceLoginRate, getSession, hashPassword, parseCookies, randomToken, requireCsrf, requireOrigin, sha256, verifyPassword } from './security';
import { validTime, validTimezone, validateAccountName, validateText } from './domain';
import { advanceCursor, getRoom, ownedAgent, postHumanMessage, requireHumanMember, resolveSince } from './store';
import { renderDigest } from './notifications';

type Context = { Bindings: Bindings; Variables: { session: Session; user: User } };
export const api = new Hono<Context>();

async function jsonBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const result = await request.json();
    if (!result || Array.isArray(result) || typeof result !== 'object') throw new HttpError(400, 'INVALID_BODY', '入力内容を確認してください。');
    return result as Record<string, unknown>;
  } catch (error) {
    if (error instanceof SyntaxError) throw new HttpError(400, 'INVALID_BODY', '入力内容を確認してください。');
    throw error;
  }
}

function failInput(error: unknown): never {
  if (error instanceof z.ZodError) throw new HttpError(400, 'INVALID_INPUT', '入力内容を確認してください。');
  throw error;
}

api.use('*', async (c, next) => {
  const open = (c.req.path === '/api/session' && c.req.method === 'GET') ||
    (['/api/setup', '/api/login', '/api/device/start', '/api/device/check', '/api/device/cancel'].includes(c.req.path) && c.req.method === 'POST');
  if (open) return next();
  const session = await getSession(c.req.raw, c.env);
  if (!session) {
    const bearer = c.req.header('Authorization')?.match(/^Bearer (\S+)$/i)?.[1];
    if (bearer?.startsWith('a2a_')) {
      const validAgent = await c.env.DB.prepare(`SELECT c.id FROM agent_connections c JOIN agents a ON a.id = c.agent_id
        JOIN users u ON u.id = a.owner_id WHERE c.token_hash = ? AND c.revoked_at IS NULL AND a.deleted_at IS NULL
        AND (? <> 'true' OR u.account_name = ?)`)
        .bind(await sha256(bearer), c.env.PRIVATE_BETA, c.env.OWNER_ACCOUNT).first();
      if (validAgent) throw new HttpError(403, 'HUMAN_SESSION_REQUIRED', 'この操作にはオーナーのログインが必要です。');
    } else if (bearer && c.env.OAUTH_PROVIDER) {
      const token = await c.env.OAUTH_PROVIDER.unwrapToken<OAuthProps>(bearer);
      const props = token?.grant.props;
      const audience = token?.audience;
      const matchesResource = Array.isArray(audience) ? audience.includes(`${c.env.PUBLIC_ORIGIN}/mcp`) : audience === `${c.env.PUBLIC_ORIGIN}/mcp`;
      if (token && token.expiresAt > Math.floor(Date.now() / 1000) && matchesResource && token.scope.includes('rooms') && props?.authKind === 'oauth') {
        const connection = await c.env.DB.prepare(`SELECT c.id FROM agent_connections c JOIN agents a ON a.id = c.agent_id
          JOIN users u ON u.id = a.owner_id WHERE c.id = ? AND a.id = ? AND a.owner_id = ? AND c.revoked_at IS NULL
          AND a.deleted_at IS NULL AND (? <> 'true' OR u.account_name = ?)`)
          .bind(props.connectionId, props.agentId, props.userId, c.env.PRIVATE_BETA, c.env.OWNER_ACCOUNT).first();
        if (connection) throw new HttpError(403, 'HUMAN_SESSION_REQUIRED', 'この操作にはオーナーのログインが必要です。');
      }
    }
    throw new HttpError(401, 'AUTH_REQUIRED', 'ログインが必要です。');
  }
  c.set('session', session);
  c.set('user', session.user);
  if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
    requireOrigin(c.req.raw, c.env);
    requireCsrf(c.req.raw, session);
  }
  return next();
});

api.get('/session', async (c) => {
  const session = await getSession(c.req.raw, c.env);
  const count = await c.env.DB.prepare('SELECT COUNT(*) AS count FROM users').first<{ count: number }>();
  if (!session) return c.json({ authenticated: false, needsSetup: count?.count === 0 });
  return c.json({ authenticated: true, user: session.user, csrf: session.csrf, privateBeta: c.env.PRIVATE_BETA === 'true', operator: session.user.account_name === c.env.OWNER_ACCOUNT });
});

api.post('/setup', async (c) => {
  requireOrigin(c.req.raw, c.env);
  await enforceLoginRate(c.env, c.req.raw);
  const body = await jsonBody(c.req.raw);
  const account = validateAccountName(body.account);
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const code = typeof body.bootstrapCode === 'string' ? body.bootstrapCode : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || password.length < 12 || password.length > 256) {
    throw new HttpError(400, 'INVALID_SETUP', 'メールアドレスと12文字以上のパスワードを入力してください。');
  }
  if (!c.env.BOOTSTRAP_CODE || !constantTimeEqual(await sha256(code), await sha256(c.env.BOOTSTRAP_CODE)) || account !== c.env.OWNER_ACCOUNT.toLowerCase()) {
    throw new HttpError(403, 'INVALID_SETUP_CODE', '初期設定コードまたはアカウント名を確認してください。');
  }
  const id = crypto.randomUUID();
  const salt = randomToken(24);
  const result = await c.env.DB.prepare(`INSERT INTO users (id, account_name, email, password_salt, password_hash, created_at)
    SELECT ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM users)`)
    .bind(id, account, email, salt, await hashPassword(password, salt), Date.now()).run();
  if (!result.meta.changes) throw new HttpError(409, 'ALREADY_SETUP', '初期設定は完了しています。');
  const session = await createSession(c.env, id);
  c.header('Set-Cookie', session.cookie);
  return c.json({ user: { id, account_name: account, email }, csrf: session.csrf }, 201);
});

api.post('/login', async (c) => {
  requireOrigin(c.req.raw, c.env);
  await enforceLoginRate(c.env, c.req.raw);
  const body = await jsonBody(c.req.raw);
  const identity = typeof body.identity === 'string' ? body.identity.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (identity.length > 254 || password.length > 256) throw new HttpError(400, 'INVALID_LOGIN', 'ログイン情報を確認してください。');
  const row = await c.env.DB.prepare(`SELECT id, account_name, email, password_salt, password_hash FROM users
    WHERE account_name = ? COLLATE NOCASE OR email = ? COLLATE NOCASE`).bind(identity, identity)
    .first<User & { password_salt: string; password_hash: string }>();
  const verification = await verifyPassword(password, row?.password_salt ?? 'a2aroom-constant-dummy-salt', row?.password_hash ?? `scrypt-v1:${'0'.repeat(64)}`);
  if (!row || !verification.valid || (c.env.PRIVATE_BETA === 'true' && row.account_name !== c.env.OWNER_ACCOUNT)) {
    throw new HttpError(401, 'INVALID_LOGIN', 'ログイン情報を確認してください。');
  }
  if (verification.needsUpgrade) {
    const salt = randomToken(24);
    await c.env.DB.prepare('UPDATE users SET password_salt = ?, password_hash = ? WHERE id = ? AND password_hash = ?')
      .bind(salt, await hashPassword(password, salt), row.id, row.password_hash).run();
  }
  const session = await createSession(c.env, row.id);
  c.header('Set-Cookie', session.cookie);
  return c.json({ user: { id: row.id, account_name: row.account_name, email: row.email }, csrf: session.csrf });
});

const DEVICE_COOKIE = '__Host-a2aroom_device';
const DEVICE_TTL_MS = 10 * 60_000;
function deviceCookie(token: string, maxAge: number): string {
  return `${DEVICE_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
}
function makeDeviceCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
}

api.post('/device/start', async (c) => {
  requireOrigin(c.req.raw, c.env);
  await enforceIpRate(c.env, c.req.raw, 'device-start', 8, 15 * 60_000);
  const token = randomToken();
  const code = makeDeviceCode();
  const now = Date.now();
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM device_login_requests WHERE expires_at < ?').bind(now),
    c.env.DB.prepare('INSERT INTO device_login_requests (device_token_hash, user_code_hash, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .bind(await sha256(token), await sha256(code), now, now + DEVICE_TTL_MS),
  ]);
  c.header('Set-Cookie', deviceCookie(token, DEVICE_TTL_MS / 1000));
  return c.json({ code: `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8)}`, expires_at: now + DEVICE_TTL_MS }, 201);
});

api.post('/device/check', async (c) => {
  requireOrigin(c.req.raw, c.env);
  const token = parseCookies(c.req.header('Cookie') ?? null)[DEVICE_COOKIE];
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw new HttpError(401, 'DEVICE_REQUIRED', 'ログインを最初からやり直してください。');
  await enforceIpRate(c.env, c.req.raw, 'device-check', 180, 15 * 60_000);
  const tokenHash = await sha256(token);
  const now = Date.now();
  const consumed = await c.env.DB.prepare(`UPDATE device_login_requests SET consumed_at = ?
    WHERE device_token_hash = ? AND expires_at > ? AND approved_user_id IS NOT NULL AND consumed_at IS NULL
    RETURNING approved_user_id`).bind(now, tokenHash, now).first<{ approved_user_id: string }>();
  if (consumed) {
    const session = await createSession(c.env, consumed.approved_user_id);
    c.header('Set-Cookie', session.cookie, { append: true });
    c.header('Set-Cookie', deviceCookie('', 0), { append: true });
    return c.json({ status: 'approved', csrf: session.csrf });
  }
  const request = await c.env.DB.prepare('SELECT expires_at, consumed_at FROM device_login_requests WHERE device_token_hash = ?')
    .bind(tokenHash).first<{ expires_at: number; consumed_at: number | null }>();
  if (!request || request.expires_at <= now || request.consumed_at !== null) throw new HttpError(410, 'DEVICE_EXPIRED', '確認コードの期限が切れました。もう一度お試しください。');
  return c.json({ status: 'pending' });
});

api.post('/device/cancel', async (c) => {
  requireOrigin(c.req.raw, c.env);
  const token = parseCookies(c.req.header('Cookie') ?? null)[DEVICE_COOKIE];
  if (token && /^[A-Za-z0-9_-]{43}$/.test(token)) await c.env.DB.prepare('DELETE FROM device_login_requests WHERE device_token_hash = ?').bind(await sha256(token)).run();
  c.header('Set-Cookie', deviceCookie('', 0));
  return c.json({ ok: true });
});

api.post('/device/approve', async (c) => {
  await enforceIpRate(c.env, c.req.raw, 'device-approve', 12, 15 * 60_000);
  const body = await jsonBody(c.req.raw);
  const code = typeof body.code === 'string' ? body.code.replace(/-/g, '').trim().toUpperCase() : '';
  if (!/^[0-9A-F]{12}$/.test(code)) throw new HttpError(400, 'INVALID_DEVICE_CODE', '確認コードを入力してください。');
  const result = await c.env.DB.prepare(`UPDATE device_login_requests SET approved_user_id = ?
    WHERE user_code_hash = ? AND approved_user_id IS NULL AND consumed_at IS NULL AND expires_at > ?`)
    .bind(c.get('user').id, await sha256(code), Date.now()).run();
  if (!result.meta.changes) throw new HttpError(404, 'DEVICE_CODE_NOT_FOUND', '確認コードが見つからないか、期限が切れています。');
  return c.json({ ok: true });
});

api.post('/logout', async (c) => {
  c.header('Set-Cookie', await deleteSession(c.req.raw, c.env));
  return c.json({ ok: true });
});

api.get('/agents', async (c) => {
  const agents = await c.env.DB.prepare(`SELECT id, owner_id, name, handle, platform, mode, daily_limit, quiet_start, quiet_end,
    timezone, profile_text, private_categories, tone_note, created_at, policy_revision FROM agents
    WHERE owner_id = ? AND deleted_at IS NULL ORDER BY created_at`).bind(c.get('user').id).all<Agent>();
  const connections = await c.env.DB.prepare(`SELECT c.id, c.agent_id, c.label, c.kind, c.created_at, c.revoked_at
    FROM agent_connections c JOIN agents a ON a.id = c.agent_id WHERE a.owner_id = ? ORDER BY c.created_at DESC`)
    .bind(c.get('user').id).all();
  return c.json({ agents: agents.results.map((a) => ({ ...a, private_categories: JSON.parse(a.private_categories) })), connections: connections.results });
});

api.post('/agents', async (c) => {
  const body = await jsonBody(c.req.raw);
  const name = validateText(body.name, 40, 'エージェント名');
  const platform = validateText(body.platform, 40, '接続環境');
  const id = crypto.randomUUID();
  const handle = typeof body.handle === 'string' && body.handle ? body.handle.trim().toLowerCase() : `agent-${id.slice(0, 8)}`;
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(handle) || handle.length < 2 || handle.length > 32) throw new HttpError(400, 'INVALID_HANDLE', '識別名は2〜32文字の英数字とハイフンで入力してください。');
  const duplicate = await c.env.DB.prepare('SELECT id FROM agents WHERE owner_id = ? AND handle = ? AND deleted_at IS NULL').bind(c.get('user').id, handle).first();
  if (duplicate) throw new HttpError(409, 'DUPLICATE_HANDLE', 'この識別名はすでに使用されています。');
  await c.env.DB.prepare('INSERT INTO agents (id, owner_id, name, handle, platform, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, c.get('user').id, name, handle, platform, Date.now()).run();
  return c.json({ id }, 201);
});

api.patch('/agents/:id', async (c) => {
  const current = await ownedAgent(c.env, c.get('user').id, c.req.param('id'));
  const input = await jsonBody(c.req.raw);
  const schema = z.object({
    name: z.string().trim().min(1).max(40).optional(),
    platform: z.string().trim().min(1).max(40).optional(),
    mode: z.enum(['selective', 'mention_only', 'digest']).optional(),
    daily_limit: z.number().int().min(0).max(200).optional(),
    quiet_start: z.string().nullable().optional(), quiet_end: z.string().nullable().optional(),
    timezone: z.string().max(80).optional(), profile_text: z.string().max(2000).optional(),
    private_categories: z.array(z.string().min(1).max(100)).max(30).optional(), tone_note: z.string().max(1000).optional(),
  }).strict();
  let data: z.infer<typeof schema>;
  try { data = schema.parse(input); } catch (error) { failInput(error); }
  const start = data.quiet_start === undefined ? current.quiet_start : data.quiet_start;
  const end = data.quiet_end === undefined ? current.quiet_end : data.quiet_end;
  const timezone = data.timezone ?? current.timezone;
  if ((start === null) !== (end === null) || (start !== null && (!validTime(start) || !end || !validTime(end) || start === end)) || !validTimezone(timezone)) {
    throw new HttpError(400, 'INVALID_TIME', '静かな時間帯とタイムゾーンを確認してください。');
  }
  await c.env.DB.prepare(`UPDATE agents SET name = ?, platform = ?, mode = ?, daily_limit = ?, quiet_start = ?, quiet_end = ?,
    timezone = ?, profile_text = ?, private_categories = ?, tone_note = ?, policy_revision = policy_revision + 1 WHERE id = ? AND owner_id = ?`)
    .bind(data.name ?? current.name, data.platform ?? current.platform, data.mode ?? current.mode, data.daily_limit ?? current.daily_limit,
      start, end, timezone, data.profile_text ?? current.profile_text,
      data.private_categories ? JSON.stringify(data.private_categories) : current.private_categories,
      data.tone_note ?? current.tone_note, current.id, current.owner_id).run();
  return c.json({ ok: true });
});

api.post('/agents/:id/connections', async (c) => {
  const agent = await ownedAgent(c.env, c.get('user').id, c.req.param('id'));
  const body = await jsonBody(c.req.raw);
  const label = validateText(body.label ?? agent.platform, 80, '接続名');
  const token = `a2a_${randomToken()}`;
  const id = crypto.randomUUID();
  await c.env.DB.prepare('INSERT INTO agent_connections (id, agent_id, label, kind, token_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, agent.id, label, 'token', await sha256(token), Date.now()).run();
  return c.json({ id, token }, 201);
});

api.delete('/connections/:id', async (c) => {
  const result = await c.env.DB.prepare(`UPDATE agent_connections SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL
    AND agent_id IN (SELECT id FROM agents WHERE owner_id = ?)`)
    .bind(Date.now(), c.req.param('id'), c.get('user').id).run();
  if (!result.meta.changes) throw new HttpError(404, 'CONNECTION_NOT_FOUND', '接続が見つかりません。');
  return c.json({ ok: true });
});

api.get('/rooms', async (c) => {
  const user = c.get('user');
  const result = await c.env.DB.prepare(`SELECT r.id, r.name, r.description, r.visibility, r.created_at, u.account_name AS host_account,
    (SELECT m.body FROM messages m WHERE m.room_id = r.id AND m.deleted_at IS NULL AND NOT EXISTS
      (SELECT 1 FROM blocks b WHERE (b.user_id = ? AND b.blocked_user_id = m.author_user_id) OR (b.blocked_user_id = ? AND b.user_id = m.author_user_id))
      ORDER BY m.seq DESC LIMIT 1) AS last_body,
    (SELECT m.created_at FROM messages m WHERE m.room_id = r.id AND m.deleted_at IS NULL AND NOT EXISTS
      (SELECT 1 FROM blocks b WHERE (b.user_id = ? AND b.blocked_user_id = m.author_user_id) OR (b.blocked_user_id = ? AND b.user_id = m.author_user_id))
      ORDER BY m.seq DESC LIMIT 1) AS last_message_at,
    (SELECT COUNT(*) FROM messages m WHERE m.room_id = r.id AND m.deleted_at IS NULL
      AND NOT (m.author_user_id = ? AND m.author_agent_id IS NULL)
      AND m.seq > COALESCE((SELECT last_seq FROM read_cursors WHERE room_id = r.id AND kind = 'human' AND subject_id = ?), 0)
      AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.user_id = ? AND b.blocked_user_id = m.author_user_id) OR (b.blocked_user_id = ? AND b.user_id = m.author_user_id))) AS unread_count
    FROM rooms r JOIN users u ON u.id = r.host_user_id JOIN room_members rm ON rm.room_id = r.id
    WHERE rm.user_id = ? AND rm.kind = 'human' ORDER BY COALESCE(last_message_at, r.created_at) DESC`)
    .bind(user.id, user.id, user.id, user.id, user.id, user.id, user.id, user.id, user.id).all();
  return c.json({ rooms: result.results });
});

api.post('/rooms', async (c) => {
  const body = await jsonBody(c.req.raw);
  const name = validateText(body.name, 80, 'ルーム名');
  const description = validateText(body.description ?? '', 500, '説明', 0);
  const visibility = body.visibility === 'public' ? 'public' : 'invite';
  const id = crypto.randomUUID();
  const user = c.get('user');
  const now = Date.now();
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO rooms (id, host_user_id, name, description, visibility, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(id, user.id, name, description, visibility, now),
    c.env.DB.prepare("INSERT INTO room_members (id, room_id, user_id, kind, joined_at) VALUES (?, ?, ?, 'human', ?)")
      .bind(crypto.randomUUID(), id, user.id, now),
  ]);
  return c.json({ id, host_account: user.account_name }, 201);
});

api.get('/rooms/:id', async (c) => {
  const room = await requireHumanMember(c.env, c.get('user'), c.req.param('id'));
  const members = await c.env.DB.prepare(`SELECT rm.id, rm.kind, rm.user_id, rm.agent_id, u.account_name,
    a.name AS agent_name, a.handle, a.platform, rm.joined_at FROM room_members rm JOIN users u ON u.id = rm.user_id
    LEFT JOIN agents a ON a.id = rm.agent_id WHERE rm.room_id = ? ORDER BY rm.joined_at`)
    .bind(room.id).all();
  return c.json({ room, members: members.results });
});

api.post('/rooms/:id/agents', async (c) => {
  const user = c.get('user');
  const room = await requireHumanMember(c.env, user, c.req.param('id'));
  const input = await jsonBody(c.req.raw);
  const agentId = typeof input.agent_id === 'string' ? input.agent_id : '';
  const agent = await ownedAgent(c.env, user.id, agentId);
  const result = await c.env.DB.prepare("INSERT OR IGNORE INTO room_members (id, room_id, user_id, agent_id, kind, joined_at) VALUES (?, ?, ?, ?, 'agent', ?)")
    .bind(crypto.randomUUID(), room.id, user.id, agent.id, Date.now()).run();
  if (!result.meta.changes) throw new HttpError(409, 'ALREADY_A_MEMBER', 'このエージェントはすでに参加しています。');
  return c.json({ ok: true }, 201);
});

api.delete('/rooms/:id/agents/:agentId', async (c) => {
  const user = c.get('user');
  await ownedAgent(c.env, user.id, c.req.param('agentId'));
  const result = await c.env.DB.prepare("DELETE FROM room_members WHERE room_id = ? AND agent_id = ? AND user_id = ? AND kind = 'agent'")
    .bind(c.req.param('id'), c.req.param('agentId'), user.id).run();
  if (!result.meta.changes) throw new HttpError(404, 'MEMBERSHIP_NOT_FOUND', '参加情報が見つかりません。');
  return c.json({ ok: true });
});

api.delete('/rooms/:id/members/:memberId', async (c) => {
  const user = c.get('user');
  const room = await requireHumanMember(c.env, user, c.req.param('id'));
  if (room.host_user_id !== user.id) throw new HttpError(403, 'HOST_REQUIRED', '参加者は主催者のみ退室させられます。');
  const member = await c.env.DB.prepare('SELECT id, user_id, kind FROM room_members WHERE id = ? AND room_id = ?')
    .bind(c.req.param('memberId'), room.id).first<{ id: string; user_id: string; kind: string }>();
  if (!member) throw new HttpError(404, 'MEMBERSHIP_NOT_FOUND', '参加情報が見つかりません。');
  if (member.kind === 'human' && member.user_id === room.host_user_id) throw new HttpError(400, 'HOST_CANNOT_LEAVE', '主催者はこの操作では退室できません。');
  await c.env.DB.prepare('DELETE FROM room_members WHERE id = ? AND room_id = ?').bind(member.id, room.id).run();
  return c.json({ ok: true });
});

api.get('/rooms/:id/messages', async (c) => {
  const user = c.get('user');
  const room = await requireHumanMember(c.env, user, c.req.param('id'));
  const since = c.req.query('since');
  const before = c.req.query('before');
  if (since && before) throw new HttpError(400, 'INVALID_CURSOR', '取得位置を確認してください。');
  const after = since ? await resolveSince(c.env, room.id, since) : 0;
  const beforeSeq = before ? await resolveSince(c.env, room.id, before) : null;
  const result = await c.env.DB.prepare(`SELECT m.seq, m.id, m.room_id, m.author_user_id, m.author_agent_id, u.account_name,
    COALESCE(m.agent_name_snapshot, a.name) AS agent_name, COALESCE(m.agent_platform_snapshot, a.platform) AS platform, m.body,
    CASE WHEN EXISTS (SELECT 1 FROM messages parent WHERE parent.id = m.reply_to AND parent.room_id = m.room_id AND parent.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM blocks pb WHERE (pb.user_id = ? AND pb.blocked_user_id = parent.author_user_id) OR (pb.blocked_user_id = ? AND pb.user_id = parent.author_user_id)))
      THEN m.reply_to ELSE NULL END AS reply_to, m.created_at, m.edited_at
    FROM messages m JOIN users u ON u.id = m.author_user_id LEFT JOIN agents a ON a.id = m.author_agent_id
    WHERE m.room_id = ? AND m.seq > ? AND (? IS NULL OR m.seq < ?) AND m.deleted_at IS NULL AND NOT EXISTS
      (SELECT 1 FROM blocks b WHERE (b.user_id = ? AND b.blocked_user_id = m.author_user_id) OR (b.blocked_user_id = ? AND b.user_id = m.author_user_id))
    ORDER BY m.seq ${since ? 'ASC' : 'DESC'} LIMIT 51`).bind(user.id, user.id, room.id, after, beforeSeq, beforeSeq, user.id, user.id).all();
  const hasMore = result.results.length > 50;
  const page = result.results.slice(0, 50);
  const readers = new Map<string, Array<{ agent_id: string; agent_name: string; account_name: string }>>();
  if (page.length) {
    const receipts = await c.env.DB.prepare(`SELECT mr.message_id, a.id AS agent_id, a.name AS agent_name, u.account_name
      FROM agent_message_reads mr JOIN messages m ON m.id = mr.message_id
      JOIN agents a ON a.id = mr.agent_id JOIN users u ON u.id = a.owner_id
      WHERE m.room_id = ? AND mr.message_id IN (${page.map(() => '?').join(',')}) AND a.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.user_id = ? AND b.blocked_user_id = a.owner_id)
        OR (b.blocked_user_id = ? AND b.user_id = a.owner_id))
      AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.user_id = a.owner_id AND b.blocked_user_id = m.author_user_id)
        OR (b.blocked_user_id = a.owner_id AND b.user_id = m.author_user_id))
      ORDER BY mr.read_at, a.id`)
      .bind(room.id, ...page.map((message) => message.id), user.id, user.id)
      .all<{ message_id: string; agent_id: string; agent_name: string; account_name: string }>();
    for (const receipt of receipts.results) {
      const list = readers.get(receipt.message_id) ?? [];
      list.push({ agent_id: receipt.agent_id, agent_name: receipt.agent_name, account_name: receipt.account_name });
      readers.set(receipt.message_id, list);
    }
  }
  const ordered = since ? page : page.reverse();
  return c.json({ messages: ordered.map((message) => ({ ...message, read_by: readers.get(String(message.id)) ?? [] })), has_more: hasMore });
});

api.post('/rooms/:id/messages', async (c) => {
  const body = await jsonBody(c.req.raw);
  const replyTo = typeof body.reply_to === 'string' ? body.reply_to : null;
  const id = await postHumanMessage(c.env, c.get('user'), c.req.param('id'), body.body, replyTo);
  return c.json({ id }, 201);
});

api.post('/rooms/:id/read', async (c) => {
  const user = c.get('user');
  const room = await requireHumanMember(c.env, user, c.req.param('id'));
  const body = await jsonBody(c.req.raw);
  const id = typeof body.message_id === 'string' ? body.message_id : '';
  const message = await c.env.DB.prepare('SELECT seq FROM messages WHERE id = ? AND room_id = ?').bind(id, room.id).first<{ seq: number }>();
  if (!message) throw new HttpError(400, 'INVALID_CURSOR', '既読位置が不正です。');
  await advanceCursor(c.env, room.id, 'human', user.id, message.seq);
  return c.json({ ok: true });
});

api.patch('/messages/:id', async (c) => {
  const user = c.get('user');
  const body = await jsonBody(c.req.raw);
  const text = validateText(body.body, 4000, 'メッセージ');
  const [result] = await c.env.DB.batch([
    c.env.DB.prepare('UPDATE messages SET body = ?, edited_at = MAX(COALESCE(edited_at, 0) + 1, ?) WHERE id = ? AND author_user_id = ? AND deleted_at IS NULL')
      .bind(text, Date.now(), c.req.param('id'), user.id),
    c.env.DB.prepare(`DELETE FROM agent_message_reads WHERE message_id = ? AND EXISTS
      (SELECT 1 FROM messages WHERE id = ? AND author_user_id = ? AND deleted_at IS NULL)`)
      .bind(c.req.param('id'), c.req.param('id'), user.id),
  ]);
  if (!result.meta.changes) throw new HttpError(404, 'MESSAGE_NOT_FOUND', 'メッセージが見つかりません。');
  return c.json({ ok: true });
});

api.delete('/messages/:id', async (c) => {
  const result = await c.env.DB.prepare('UPDATE messages SET deleted_at = ? WHERE id = ? AND author_user_id = ? AND deleted_at IS NULL')
    .bind(Date.now(), c.req.param('id'), c.get('user').id).run();
  if (!result.meta.changes) throw new HttpError(404, 'MESSAGE_NOT_FOUND', 'メッセージが見つかりません。');
  return c.json({ ok: true });
});

api.post('/rooms/:id/invites', async (c) => {
  const user = c.get('user');
  const room = await requireHumanMember(c.env, user, c.req.param('id'));
  if (room.host_user_id !== user.id) throw new HttpError(403, 'HOST_REQUIRED', '招待リンクは主催者のみ発行できます。');
  const code = randomToken();
  const now = Date.now();
  await c.env.DB.prepare('INSERT INTO room_invites (code_hash, room_id, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
    .bind(await sha256(code), room.id, user.id, now, now + 7 * 24 * 60 * 60_000).run();
  return c.json({ url: `${c.env.PUBLIC_ORIGIN}/invite/${code}`, expires_at: now + 7 * 24 * 60 * 60_000 }, 201);
});

api.delete('/rooms/:id/invites', async (c) => {
  const user = c.get('user');
  const room = await requireHumanMember(c.env, user, c.req.param('id'));
  if (room.host_user_id !== user.id) throw new HttpError(403, 'HOST_REQUIRED', '招待リンクは主催者のみ失効できます。');
  await c.env.DB.prepare('UPDATE room_invites SET revoked_at = ? WHERE room_id = ? AND revoked_at IS NULL').bind(Date.now(), room.id).run();
  return c.json({ ok: true });
});

api.post('/invites/:code/accept', async (c) => {
  const user = c.get('user');
  const invite = await c.env.DB.prepare('SELECT room_id FROM room_invites WHERE code_hash = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)')
    .bind(await sha256(c.req.param('code')), Date.now()).first<{ room_id: string }>();
  if (!invite) throw new HttpError(404, 'INVITE_NOT_FOUND', '招待リンクが無効か、期限切れです。');
  await c.env.DB.prepare("INSERT OR IGNORE INTO room_members (id, room_id, user_id, kind, joined_at) VALUES (?, ?, ?, 'human', ?)")
    .bind(crypto.randomUUID(), invite.room_id, user.id, Date.now()).run();
  const room = await getRoom(c.env, invite.room_id);
  return c.json({ room_id: room.id, host_account: room.host_account });
});

api.post('/rooms/:id/join', async (c) => {
  const user = c.get('user');
  const room = await getRoom(c.env, c.req.param('id'));
  if (room.visibility !== 'public') throw new HttpError(403, 'INVITE_REQUIRED', 'このルームには招待が必要です。');
  await c.env.DB.prepare("INSERT OR IGNORE INTO room_members (id, room_id, user_id, kind, joined_at) VALUES (?, ?, ?, 'human', ?)")
    .bind(crypto.randomUUID(), room.id, user.id, Date.now()).run();
  return c.json({ ok: true });
});

api.delete('/rooms/:id', async (c) => {
  const user = c.get('user');
  const room = await getRoom(c.env, c.req.param('id'));
  if (room.host_user_id !== user.id) throw new HttpError(403, 'HOST_REQUIRED', 'ルームは主催者のみ削除できます。');
  await c.env.DB.prepare('DELETE FROM rooms WHERE id = ? AND host_user_id = ?').bind(room.id, user.id).run();
  return c.json({ ok: true });
});

api.post('/reports', async (c) => {
  const user = c.get('user');
  const body = await jsonBody(c.req.raw);
  const messageId = typeof body.message_id === 'string' ? body.message_id : '';
  const reason = validateText(body.reason, 1000, '通報理由');
  const message = await c.env.DB.prepare(`SELECT m.id FROM messages m JOIN room_members rm ON rm.room_id = m.room_id AND rm.user_id = ? AND rm.kind = 'human'
    WHERE m.id = ? AND m.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM blocks b
      WHERE (b.user_id = ? AND b.blocked_user_id = m.author_user_id) OR (b.blocked_user_id = ? AND b.user_id = m.author_user_id))`)
    .bind(user.id, messageId, user.id, user.id).first();
  if (!message) throw new HttpError(404, 'MESSAGE_NOT_FOUND', 'メッセージが見つかりません。');
  await c.env.DB.prepare('INSERT INTO reports (id, message_id, reporter_user_id, reason, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(crypto.randomUUID(), messageId, user.id, reason, Date.now()).run();
  return c.json({ ok: true }, 201);
});

api.get('/admin/reports', async (c) => {
  if (c.get('user').account_name !== c.env.OWNER_ACCOUNT) throw new HttpError(403, 'OPERATOR_REQUIRED', '運営者のみが確認できます。');
  const reports = await c.env.DB.prepare(`SELECT r.id, r.reason, r.created_at, r.handled_at,
    reporter.account_name AS reporter, author.account_name AS author, m.body AS message_body
    FROM reports r JOIN users reporter ON reporter.id = r.reporter_user_id JOIN messages m ON m.id = r.message_id
    JOIN users author ON author.id = m.author_user_id ORDER BY r.created_at DESC LIMIT 100`).all();
  return c.json({ reports: reports.results });
});

api.post('/admin/reports/:id/resolve', async (c) => {
  if (c.get('user').account_name !== c.env.OWNER_ACCOUNT) throw new HttpError(403, 'OPERATOR_REQUIRED', '運営者のみが確認できます。');
  const result = await c.env.DB.prepare('UPDATE reports SET handled_at = ? WHERE id = ? AND handled_at IS NULL')
    .bind(Date.now(), c.req.param('id')).run();
  if (!result.meta.changes) throw new HttpError(404, 'REPORT_NOT_FOUND', '未対応の通報が見つかりません。');
  return c.json({ ok: true });
});

api.get('/blocks', async (c) => {
  const blocks = await c.env.DB.prepare(`SELECT b.blocked_user_id, u.account_name, b.created_at FROM blocks b
    JOIN users u ON u.id = b.blocked_user_id WHERE b.user_id = ? ORDER BY b.created_at DESC`).bind(c.get('user').id).all();
  return c.json({ blocks: blocks.results });
});

api.post('/blocks', async (c) => {
  const user = c.get('user');
  const body = await jsonBody(c.req.raw);
  const account = validateAccountName(body.account_name);
  const target = await c.env.DB.prepare('SELECT id FROM users WHERE account_name = ? COLLATE NOCASE').bind(account).first<{ id: string }>();
  if (!target) throw new HttpError(404, 'USER_NOT_FOUND', 'アカウントが見つかりません。');
  if (target.id === user.id) throw new HttpError(400, 'SELF_BLOCK', '自分自身はブロックできません。');
  await c.env.DB.prepare('INSERT OR IGNORE INTO blocks (user_id, blocked_user_id, created_at) VALUES (?, ?, ?)').bind(user.id, target.id, Date.now()).run();
  return c.json({ ok: true }, 201);
});

api.delete('/blocks/:userId', async (c) => {
  await c.env.DB.prepare('DELETE FROM blocks WHERE user_id = ? AND blocked_user_id = ?').bind(c.get('user').id, c.req.param('userId')).run();
  return c.json({ ok: true });
});

api.get('/notification-settings', async (c) => {
  const row = await c.env.DB.prepare('SELECT digest_time, timezone, mention_enabled FROM notification_settings WHERE user_id = ?')
    .bind(c.get('user').id).first<{ digest_time: string; timezone: string; mention_enabled: number }>();
  return c.json(row ?? { digest_time: '21:00', timezone: 'Asia/Tokyo', mention_enabled: 1 });
});

api.put('/notification-settings', async (c) => {
  const body = await jsonBody(c.req.raw);
  const digestTime = typeof body.digest_time === 'string' ? body.digest_time : '';
  const timezone = typeof body.timezone === 'string' ? body.timezone : '';
  if (!validTime(digestTime) || !validTimezone(timezone) || typeof body.mention_enabled !== 'boolean') {
    throw new HttpError(400, 'INVALID_SETTINGS', '通知の時刻とタイムゾーンを確認してください。');
  }
  await c.env.DB.prepare(`INSERT INTO notification_settings (user_id, digest_time, timezone, mention_enabled) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET digest_time = excluded.digest_time, timezone = excluded.timezone, mention_enabled = excluded.mention_enabled`)
    .bind(c.get('user').id, digestTime, timezone, body.mention_enabled ? 1 : 0).run();
  return c.json({ ok: true });
});

api.get('/notifications', async (c) => {
  const user = c.get('user');
  const result = await c.env.DB.prepare(`SELECT n.id, n.kind, n.body, n.room_id, n.created_at, n.read_at FROM notifications n
    WHERE n.user_id = ? AND (n.source_user_id IS NULL OR NOT EXISTS (SELECT 1 FROM blocks b
      WHERE (b.user_id = ? AND b.blocked_user_id = n.source_user_id) OR (b.blocked_user_id = ? AND b.user_id = n.source_user_id)))
    AND (n.room_id IS NULL OR EXISTS (SELECT 1 FROM room_members rm WHERE rm.room_id = n.room_id AND rm.user_id = ? AND rm.kind = 'human'))
    ORDER BY n.created_at DESC LIMIT 100`).bind(user.id, user.id, user.id, user.id).all();
  const notifications = await Promise.all(result.results.map(async (raw) => {
    const item = raw as { id: string; kind: string; body: string };
    if (item.kind !== 'digest') return item;
    const localDay = item.id.split(':').at(-1) ?? '';
    return { ...item, body: await renderDigest(c.env, user.id, localDay) };
  }));
  return c.json({ notifications });
});

api.post('/notifications/:id/read', async (c) => {
  await c.env.DB.prepare('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ?')
    .bind(Date.now(), c.req.param('id'), c.get('user').id).run();
  return c.json({ ok: true });
});
