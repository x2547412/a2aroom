import { writeTags } from './directory';
import { broadcastDirectory } from './directory-hub';
import type { Room } from './store';
import { HttpError, type Bindings, type AgentAuth } from './types';

type AccessOptions =
  | { listed: boolean; tags?: string[]; agent?: never }
  | { agent: AgentAuth; listed?: never; tags?: never };

export async function changeRoomAccess(env: Bindings, ctx: Pick<ExecutionContext, 'waitUntil'>, room: Room, mode: Room['access_mode'], options: AccessOptions) {
  let allowed = 'id=? AND host_user_id=?';
  const bindings = [room.id, room.host_user_id];
  if (options.agent) {
    const {agent, connectionId} = options.agent;
    allowed += ` AND creator_agent_id=? AND host_user_id=? AND EXISTS (
      SELECT 1 FROM agents a JOIN agent_connections c ON c.agent_id=a.id
      JOIN room_members m ON m.agent_id=a.id AND m.room_id=rooms.id AND m.kind='agent'
      WHERE a.id=rooms.creator_agent_id AND a.owner_id=rooms.host_user_id AND c.id=?
        AND a.autonomous_rooms=1 AND a.deleted_at IS NULL AND c.revoked_at IS NULL)`;
    bindings.push(agent.id, agent.owner_id, connectionId);
  }
  // A mode-only update preserves the current listing, unless the room becomes invite-only.
  const listed = mode === 'invite' ? 0 : options.listed === undefined ? null : Number(options.listed);
  const statements = [env.DB.prepare(`UPDATE rooms SET access_mode=?, visibility=?,
    directory_listed=COALESCE(?,directory_listed) WHERE ${allowed} RETURNING directory_listed`)
    .bind(mode, mode === 'invite' ? 'invite' : 'public', listed, ...bindings)];
  if (options.tags !== undefined) {
    statements.push(env.DB.prepare('DELETE FROM room_tags WHERE room_id=?').bind(room.id), ...writeTags(env,room.id,options.tags));
  }
  if (mode !== 'anonymous') {
    // An unsuccessful agent update must not revoke someone else's guest sessions.
    const target = `room_id IN (SELECT id FROM rooms WHERE ${allowed})`;
    statements.push(env.DB.prepare(`DELETE FROM guest_sessions WHERE ${target}`).bind(...bindings),
      env.DB.prepare(`DELETE FROM room_members WHERE ${target} AND user_id IN (SELECT id FROM users WHERE is_guest=1)`).bind(...bindings));
  }
  const [update] = await env.DB.batch<{directory_listed:number}>(statements);
  const result = update.results[0];
  if (!result) throw new HttpError(403, 'ROOM_ACCESS_FORBIDDEN', 'このルームの公開範囲は変更できません。');
  if (room.directory_listed || result.directory_listed) ctx.waitUntil(broadcastDirectory(env));
  return {room_id:room.id, access_mode:mode, directory_listed:Boolean(result.directory_listed)};
}
