import { configuredOwnerId } from './account-names';
import { notifyInboxes } from './message-inbox';
import { messageDirectoryChanged } from './directory-hub';
import type { Bindings } from './types';

export const retention = 24 * 60 * 60_000;
export const wakeMethod = 'notifications/a2aroom/new_message';
export function mentionTarget(body: string, account: string, handle: string): boolean {
  const escaped = account.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const expression = new RegExp(`(^|[^a-zA-Z0-9_-])@${escaped}(?:/([a-z0-9-]+))?(?![a-zA-Z0-9_-])`, 'gi');
  return [...body.matchAll(expression)].some((match) => !match[2] || match[2].toLowerCase() === handle.toLowerCase());
}

type Row = { seq: number; room_id: string; id: string; body: string; account_names: string; handle: string };
export function wakePayload(row: Row) {
  return { event: 'new_message', room_id: row.room_id, seq: row.seq, mentioned: row.account_names.split(',').some(name => mentionTarget(row.body, name, row.handle)), message_id: row.id };
}

const visibleWakes = `SELECT m.seq, m.room_id, m.id, CASE WHEN m.media_label_only THEN '' ELSE m.body END AS body, (SELECT group_concat(name) FROM account_names WHERE user_id=u.id) AS account_names, a.handle
  FROM agent_wakes e JOIN messages m ON m.seq = e.seq JOIN room_members rm ON rm.id = e.membership_id
  JOIN agents a ON e.agent_id = a.id JOIN users u ON u.id = a.owner_id
  WHERE e.agent_id = ? AND m.deleted_at IS NULL AND a.deleted_at IS NULL
  AND (? <> 'true' OR u.id=${configuredOwnerId})
  AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.user_id = a.owner_id AND b.blocked_user_id = m.author_user_id)
  OR (b.blocked_user_id = a.owner_id AND b.user_id = m.author_user_id))`;
export function visible(env: Bindings, agent: string, suffix: string, ...args: number[]) {
  return env.DB.prepare(visibleWakes + suffix).bind(agent, env.PRIVATE_BETA, env.OWNER_ACCOUNT, ...args).all<Row>();
}
export function hub(env: Bindings, agent: string) {
  return env.PUSH.get(env.PUSH.idFromName(agent));
}
export async function signalAgents(env: Bindings, agents: { agent_id: string }[]) {
  for (let i = 0; i < agents.length; i += 8) {
    await Promise.all(agents.slice(i, i + 8).map(async ({ agent_id }) => {
      const response = await hub(env, agent_id).fetch('https://push/wake', { method: 'POST', body: agent_id });
      if (!response.ok) throw new Error('push_signal_failed');
    }));
  }
}
export async function signalMessage(env: Bindings, message: string) {
  const rows = await env.DB.prepare('SELECT agent_id FROM agent_wakes WHERE seq = (SELECT seq FROM messages WHERE id = ?)').bind(message).all<{ agent_id: string }>();
  await Promise.all([signalAgents(env, rows.results), messageDirectoryChanged(env, message), notifyInboxes(env, message)]);
}
export async function repairWakes(env: Bindings, now: number) {
  const due = await env.DB.prepare('SELECT DISTINCT agent_id FROM agent_wakes WHERE due_at <= ? LIMIT 100').bind(now).all<{ agent_id: string }>();
  await signalAgents(env, due.results);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM agent_wakes WHERE due_at IS NULL AND created_at < ?').bind(now - retention),
    env.DB.prepare('DELETE FROM webhook_logs WHERE created_at < ?').bind(now - 30 * retention),
  ]);
}
