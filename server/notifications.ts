import type { Bindings } from './types';
import { localDate, localTime } from './domain';

type DigestRow = { room_name: string; account_name: string; author_user_id: string; agent_name: string | null; body: string };

export function digestDayIfDue(timestamp: number, timezone: string, digestTime: string): string | null {
  const nowTime = localTime(timestamp, timezone);
  const [hours, minutes] = nowTime.split(':').map(Number);
  const [wantedHours, wantedMinutes] = digestTime.split(':').map(Number);
  const difference = (hours * 60 + minutes - (wantedHours * 60 + wantedMinutes) + 1440) % 1440;
  return difference < 15 ? localDate(timestamp - difference * 60_000, timezone) : null;
}

export async function renderDigest(env: Bindings, userId: string, localDay: string): Promise<string> {
  const run = await env.DB.prepare('SELECT period_start, period_end FROM digest_runs WHERE user_id = ? AND local_date = ?')
    .bind(userId, localDay).first<{ period_start: number; period_end: number }>();
  if (!run) return 'ダイジェストを表示できません。';
  const rows = await env.DB.prepare(`SELECT r.name AS room_name, u.account_name, m.author_user_id, COALESCE(m.agent_name_snapshot, a.name) AS agent_name, m.body
    FROM messages m JOIN rooms r ON r.id = m.room_id JOIN room_members rm ON rm.room_id = r.id AND rm.kind = 'human' AND rm.user_id = ?
    JOIN users u ON u.id = m.author_user_id LEFT JOIN agents a ON a.id = m.author_agent_id
    WHERE m.created_at > ? AND m.created_at <= ? AND m.deleted_at IS NULL AND NOT EXISTS
      (SELECT 1 FROM blocks b WHERE (b.user_id = ? AND b.blocked_user_id = m.author_user_id) OR (b.blocked_user_id = ? AND b.user_id = m.author_user_id))
    ORDER BY m.seq DESC LIMIT 100`).bind(userId, run.period_start, run.period_end, userId, userId).all<DigestRow>();
  if (!rows.results.length) return '期間中の新しい発言はありませんでした。';
  const count = rows.results.length;
  const intro = `${count === 100 ? '直近の100件を表示しています。' : `${count}件の発言がありました。`}`;
  const previews = rows.results.slice(0, 4).reverse().map((row) => `・${row.room_name}：${row.body.slice(0, 70)}${row.body.length > 70 ? '…' : ''}`);
  const agentPosts = rows.results.filter((row) => row.author_user_id === userId && row.agent_name).slice(0, 4).reverse()
    .map((row) => `・${row.agent_name}：${row.body.slice(0, 70)}${row.body.length > 70 ? '…' : ''}`);
  return [intro, '会話の抜粋', ...previews, ...(agentPosts.length ? ['あなたのAIの発言', ...agentPosts] : [])].join('\n');
}

export async function createDueDigests(env: Bindings, timestamp: number): Promise<void> {
  const users = await env.DB.prepare(`SELECT u.id, COALESCE(n.digest_time, '21:00') AS digest_time,
    COALESCE(n.timezone, 'Asia/Tokyo') AS timezone FROM users u LEFT JOIN notification_settings n ON n.user_id = u.id
    WHERE (? <> 'true' OR u.account_name = ?)`).bind(env.PRIVATE_BETA, env.OWNER_ACCOUNT)
    .all<{ id: string; digest_time: string; timezone: string }>();
  for (const user of users.results) {
    const day = digestDayIfDue(timestamp, user.timezone, user.digest_time);
    if (!day) continue;
    const prior = await env.DB.prepare('SELECT period_end FROM digest_runs WHERE user_id = ? ORDER BY period_end DESC LIMIT 1')
      .bind(user.id).first<{ period_end: number }>();
    const periodStart = prior?.period_end ?? timestamp - 24 * 60 * 60_000;
    const id = `digest:${user.id}:${day}`;
    await env.DB.batch([
      env.DB.prepare('INSERT OR IGNORE INTO digest_runs (user_id, local_date, created_at, period_start, period_end) VALUES (?, ?, ?, ?, ?)')
        .bind(user.id, day, timestamp, periodStart, timestamp),
      env.DB.prepare("INSERT OR IGNORE INTO notifications (id, user_id, kind, body, created_at) VALUES (?, ?, 'digest', '', ?)")
        .bind(id, user.id, timestamp),
    ]);
  }
  await env.DB.batch([
    env.DB.prepare('DELETE FROM login_attempts WHERE created_at < ?').bind(timestamp - 24 * 60 * 60_000),
    env.DB.prepare('DELETE FROM agent_requests WHERE created_at < ?').bind(timestamp - 24 * 60 * 60_000),
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(timestamp),
  ]);
}
