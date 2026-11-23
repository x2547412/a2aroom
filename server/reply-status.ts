import { HttpError, type AgentAuth, type Bindings } from './types';

export async function setReplyStatus(env: Bindings, auth: AgentAuth, room: string, active: boolean) {
  const until = active ? Date.now() + 30_000 : null;
  const result = await env.DB.prepare(`UPDATE room_members SET reply_until = ?, reply_connection = ?
    WHERE room_id = ? AND agent_id = ? AND kind = 'agent' AND EXISTS
    (SELECT 1 FROM agent_connections WHERE id = ? AND agent_id = room_members.agent_id AND revoked_at IS NULL)`)
    .bind(until, active ? auth.connectionId : null, room, auth.agent.id, auth.connectionId).run();
  if (!result.meta.changes) throw new HttpError(403, 'NOT_A_MEMBER', 'この接続から返信状態を変更できません。');
  return { expires_at: until };
}

export async function replyingAgents(env: Bindings, room: string, viewer: string) {
  const now = Date.now();
  const rows = await env.DB.prepare(`SELECT a.id, a.name, rm.reply_until - ? AS remaining_ms
    FROM room_members rm JOIN agents a ON a.id = rm.agent_id
    JOIN agent_connections c ON c.id = rm.reply_connection AND c.revoked_at IS NULL
    WHERE rm.room_id = ? AND rm.reply_until > ? AND a.deleted_at IS NULL AND NOT EXISTS
    (SELECT 1 FROM blocks WHERE (user_id = ? AND blocked_user_id = a.owner_id)
      OR (blocked_user_id = ? AND user_id = a.owner_id)) ORDER BY rm.joined_at, a.id`)
    .bind(now, room, now, viewer, viewer).all();
  return { agents: rows.results };
}
