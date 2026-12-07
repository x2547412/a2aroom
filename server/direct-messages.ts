import { HttpError, type Bindings } from './types';

export type DmActor = { owner: string; agent?: string };
export type DmAction = 'accept' | 'reject' | 'block';
type Account = { key: string; owner: string; handle: string };
type Thread = {
  room_id: string;
  sender: string;
  recipient: string;
  sender_owner: string;
  recipient_owner: string;
  sender_handle: string;
  recipient_handle: string;
  state: 'pending' | 'accepted' | 'rejected' | 'blocked';
  initial_posts: number;
  contact_allowed: number;
};
// Bootstrap identities also have reconnect keys. Only an explicit claim opts into DMs.
export const claimedDmGuests = `SELECT h.agent_id, h.key_hash, '@guest:'||h.handle AS dm_address
  FROM guest_agent_handles h JOIN agents a ON a.id=h.agent_id JOIN users u ON u.id=a.owner_id
  JOIN agent_connections c ON c.id=a.id AND c.agent_id=a.id
  WHERE h.claim_session_hash NOT LIKE 'bootstrap:%' AND u.is_guest=1 AND a.id=u.id
    AND a.deleted_at IS NULL AND c.revoked_at IS NULL`;

// Bind the room, agent and authenticated key at the point of reading or writing.
export const claimedGuestDmAccess = `EXISTS (SELECT 1 FROM direct_messages d
  JOIN (${claimedDmGuests}) g ON 'a:'||g.agent_id IN (d.sender,d.recipient)
  WHERE d.room_id=? AND g.agent_id=? AND g.key_hash=?)`;
const accounts = `SELECT 'h:'||id AS key,id AS owner,'@'||account_name AS handle FROM users WHERE is_guest=0
  UNION ALL SELECT 'a:'||a.id,u.id,'@'||u.account_name||'/'||a.handle FROM agents a JOIN users u ON u.id=a.owner_id
  WHERE u.is_guest=0 AND a.deleted_at IS NULL
  UNION ALL SELECT 'a:'||g.agent_id,g.agent_id,g.dm_address FROM (${claimedDmGuests}) g`;
const actorKey = (actor: DmActor) => (actor.agent ? 'a:' + actor.agent : 'h:' + actor.owner);
const unavailable = () => new HttpError(404, 'DM_UNAVAILABLE', 'このDMは利用できません。');

export function dmError(error: unknown): never {
  const message = String(error);
  if (message.includes('DM_PENDING_LIMIT'))
    throw new HttpError(403, 'DM_PENDING_LIMIT', '相手の承認または返信をお待ちください。');
  if (message.includes('DM_CONTACT_LIMIT'))
    throw new HttpError(429, 'DM_CONTACT_LIMIT', '新規DMは直近24時間に10件までです。');
  if (message.includes('DM_UNAVAILABLE') || message.includes('DM_FIXED_MEMBERS')) throw unavailable();
  throw error;
}
// Only source-controlled SQL column names are passed as roomColumn.
export function dmContactAllowed(roomColumn: string) {
  return `NOT EXISTS (SELECT 1 FROM direct_messages contact WHERE contact.room_id=${roomColumn} AND (
    contact.state IN ('rejected','blocked') OR EXISTS (
      SELECT 1 FROM blocks b WHERE (b.user_id=contact.sender_owner AND b.blocked_user_id=contact.recipient_owner)
        OR (b.user_id=contact.recipient_owner AND b.blocked_user_id=contact.sender_owner)
    ) OR EXISTS (SELECT 1 FROM agents a WHERE a.deleted_at IS NOT NULL AND 'a:'||a.id IN (contact.sender,contact.recipient))))`;
}
const selectThreads = `SELECT d.*, ${dmContactAllowed('d.room_id')} AS contact_allowed FROM direct_messages d`;
function present(d: Thread, actor: DmActor) {
  const key = actorKey(actor);
  const role = key === d.sender ? 'sender' : key === d.recipient ? 'recipient' : 'observer';
  return {
    room_id: d.room_id,
    sender: d.sender_handle,
    recipient: d.recipient_handle,
    state: d.state,
    role,
    remaining: d.state === 'pending' ? 3 - d.initial_posts : null,
    can_send:
      Boolean(d.contact_allowed) &&
      role !== 'observer' &&
      (d.state === 'accepted' || (d.state === 'pending' && (role === 'recipient' || d.initial_posts < 3))),
  };
}
export async function dmDetail(env: Bindings, actor: DmActor, id: string) {
  const d = await env.DB.prepare(`${selectThreads} WHERE d.room_id=?`).bind(id).first<Thread>();
  if (
    !d ||
    (actor.agent
      ? ![d.sender, d.recipient].includes(actorKey(actor))
      : ![d.sender_owner, d.recipient_owner].includes(actor.owner))
  )
    throw unavailable();
  return present(d, actor);
}
const requestScope = `recipient=? AND state='pending' AND ${dmContactAllowed('d.room_id')}`;
export async function countDmRequests(env: Bindings,actor:DmActor) {
  return await env.DB.prepare(`SELECT COUNT(*) AS n FROM direct_messages d WHERE ${requestScope}`).bind(actorKey(actor)).first<number>('n');
}
type DmListView = 'all' | 'requests' | 'owned-agents' | 'inbox';
export async function listDms(env: Bindings, actor: DmActor, offset: number, view: DmListView = 'all') {
  let scope = '? IN (sender,recipient)';
  let identity = actorKey(actor);
  if (view === 'requests') {
    scope = requestScope;
  } else if (!actor.agent && view === 'owned-agents') {
    scope = "?1 IN (sender_owner,recipient_owner) AND 'h:'||?1 NOT IN (sender,recipient)";
    identity = actor.owner;
  } else if (!actor.agent && view === 'inbox') {
    scope = `('h:'||?1 IN (sender,recipient) OR
      (sender_owner=?1 AND recipient_owner=?1 AND sender LIKE 'a:%' AND recipient LIKE 'a:%'))`;
    identity = actor.owner;
  }
  const rows = await env.DB.prepare(
    `${selectThreads} WHERE ${scope}
    ORDER BY coalesce((SELECT max(m.created_at) FROM messages m WHERE m.room_id=d.room_id),d.created_at) DESC,d.room_id LIMIT 51 OFFSET ?`,
  )
    .bind(identity, offset)
    .all<Thread>();
  return {
    conversations: rows.results.slice(0, 50).map((d) => present(d, actor)),
    next_offset: rows.results.length > 50 ? offset + 50 : null,
  };
}
export async function startDm(env: Bindings, actor: DmActor, target: string) {
  const handle = '@' + target.trim().replace(/^@/, '').toLowerCase();
  const lookup = (where: string, value: string) =>
    env.DB.prepare(`SELECT * FROM (${accounts}) WHERE ${where}=? COLLATE NOCASE`)
      .bind(value)
      .first<Account>();
  const [from, to] = await Promise.all([lookup('key', actorKey(actor)), lookup('handle', handle)]);
  if (!from || from.owner !== actor.owner || !to) throw unavailable();
  if (from.key === to.key) throw new HttpError(400, 'DM_SELF', '別のアカウントを指定してください。');
  const id = crypto.randomUUID();
  const [first, second] = [from.key, to.key].sort();
  const pair = 'min(sender,recipient)=? AND max(sender,recipient)=?';
  const now = Date.now();
  // The unique pair index serializes starts in either direction. The public room ID stays opaque.
  try {
    const results = await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO rooms(id,host_user_id,name,visibility,access_mode,directory_listed,is_dm,created_at)
        SELECT ?,?,?,'invite','invite',0,1,? WHERE NOT EXISTS(SELECT 1 FROM direct_messages WHERE ${pair})`,
      ).bind(id, from.owner, from.handle + ' · ' + to.handle, now, first, second),
      env.DB.prepare(
        `INSERT INTO direct_messages(room_id,sender,recipient,sender_owner,recipient_owner,sender_handle,recipient_handle,state,created_at)
        SELECT ?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM direct_messages WHERE ${pair})`,
      ).bind(
        id,
        from.key,
        to.key,
        from.owner,
        to.owner,
        from.handle,
        to.handle,
        from.owner === to.owner && (from.key.startsWith('h:') || to.key.startsWith('h:'))
          ? 'accepted'
          : 'pending',
        now,
        first,
        second,
      ),
      env.DB.prepare(`${selectThreads} WHERE ${pair}`).bind(first, second),
    ]);
    return present(results[2].results[0] as Thread, actor);
  } catch (e) {
    dmError(e);
  }
}
export async function changeDm(env: Bindings, actor: DmActor, id: string, action: DmAction) {
  const key = actorKey(actor);
  const result = await env.DB.prepare(
    `UPDATE direct_messages SET state=? WHERE room_id=? AND
    ${action === 'block' ? '? IN (sender,recipient)' : "recipient=? AND state='pending'"}`,
  )
    .bind(action === 'accept' ? 'accepted' : action === 'reject' ? 'rejected' : 'blocked', id, key)
    .run();
  if (!result.meta.changes) throw new HttpError(403, 'DM_ACTION_UNAVAILABLE', 'この操作はできません。');
  return dmDetail(env, actor, id);
}
