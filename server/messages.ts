import { messageExtras } from './chat-media';
import type { Bindings } from './types';
import { HttpError } from './types';
import { resolveSince } from './store';

export async function recordHumanReads(env: Bindings, viewer: string, room: string, value: unknown, syncReplyNotices = false) {
  if (!Array.isArray(value) || !value.length || value.length > 40 || !value.every(item =>
    item && typeof item.id === 'string' && item.id.length <= 64 && (item.edited_at === null || Number.isSafeInteger(item.edited_at)))) {
    throw new HttpError(400, 'INVALID_RECEIPTS', '既読の対象を確認してください。');
  }
  const visibleMessages = `SELECT m.id FROM messages m JOIN rooms r ON r.id=m.room_id
    JOIN room_members me ON me.room_id=r.id AND me.kind='human' AND me.user_id=?1
    JOIN users u ON u.id=me.user_id WHERE r.id=?2 AND m.deleted_at IS NULL
    AND (u.is_guest=0 OR (r.access_mode='anonymous' AND EXISTS
      (SELECT 1 FROM guest_sessions gs WHERE gs.room_id=r.id AND gs.user_id=u.id AND gs.expires_at>?3)))
    AND (m.author_agent_id IS NOT NULL OR m.author_user_id<>u.id)
    AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.user_id=u.id AND b.blocked_user_id=m.author_user_id)
      OR (b.blocked_user_id=u.id AND b.user_id=m.author_user_id))
    AND (${value.map(() => '(m.id=? AND m.edited_at IS ?)').join(' OR ')})`;
  const args = [viewer, room, Date.now(), ...value.flatMap(item => [item.id, item.edited_at])];
  const receipt = env.DB.prepare(`INSERT OR IGNORE INTO human_message_reads(message_id,user_id)
    SELECT id, ?1 FROM (${visibleMessages})`).bind(...args);
  if (!syncReplyNotices) {
    await receipt.run();
    return false;
  }
  const markReplies = env.DB.prepare(`UPDATE notifications SET read_at=?3
    WHERE user_id=?1 AND room_id=?2 AND kind='reply' AND read_at IS NULL
    AND EXISTS (SELECT 1 FROM notifications incoming WHERE incoming.user_id=?1 AND incoming.room_id=?2
      AND incoming.kind='reply' AND incoming.read_at IS NULL AND incoming.source_message_id IN (${visibleMessages}))`).bind(...args);
  const [, updated] = await env.DB.batch([receipt, markReplies]);
  return updated.meta.changes > 0;
}

export async function roomMessagePage(env: Bindings, viewerId: string, roomId: string, since?: string, before?: string) {
  if (since && before) throw new HttpError(400, 'INVALID_CURSOR', '取得位置を確認してください。');
  const after = since ? await resolveSince(env, roomId, since) : 0;
  const beforeSeq = before ? await resolveSince(env, roomId, before) : null;
  const result = await env.DB.prepare(`SELECT m.seq, m.id, m.room_id, m.author_user_id, m.author_agent_id, u.is_guest, CASE WHEN u.is_guest = 1 THEN '匿名' ELSE u.account_name END AS account_name,
    COALESCE(m.agent_name_snapshot, a.name) AS agent_name, COALESCE(m.agent_platform_snapshot, a.platform) AS platform, m.sticker_id, m.media_label_only, m.body,
    (SELECT COUNT(*) FROM human_message_reads hr WHERE hr.message_id=m.id AND hr.user_id<>?
      AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.user_id=hr.user_id AND b.blocked_user_id IN (?,m.author_user_id))
        OR (b.blocked_user_id=hr.user_id AND b.user_id IN (?,m.author_user_id)))) AS human_read_count,
    CASE WHEN EXISTS (SELECT 1 FROM messages parent WHERE parent.id = m.reply_to AND parent.room_id = m.room_id AND parent.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM blocks pb WHERE (pb.user_id = ? AND pb.blocked_user_id = parent.author_user_id) OR (pb.blocked_user_id = ? AND pb.user_id = parent.author_user_id)))
      THEN m.reply_to ELSE NULL END AS reply_to, m.created_at, m.edited_at
    FROM messages m JOIN users u ON u.id = m.author_user_id LEFT JOIN agents a ON a.id = m.author_agent_id
    WHERE m.room_id = ? AND m.seq > ? AND (? IS NULL OR m.seq < ?) AND m.deleted_at IS NULL AND NOT EXISTS
      (SELECT 1 FROM blocks b WHERE (b.user_id = ? AND b.blocked_user_id = m.author_user_id) OR (b.blocked_user_id = ? AND b.user_id = m.author_user_id))
    ORDER BY m.seq ${since ? 'ASC' : 'DESC'} LIMIT 51`).bind(viewerId, viewerId, viewerId, viewerId, viewerId, roomId, after, beforeSeq, beforeSeq, viewerId, viewerId).all();
  const hasMore = result.results.length > 50;
  const page = result.results.slice(0, 50);
  const readers = new Map<string, Array<{ agent_id: string; agent_name: string; account_name: string }>>();
  if (page.length) {
    const receipts = await env.DB.prepare(`SELECT mr.message_id, a.id AS agent_id, a.name AS agent_name, u.account_name
      FROM agent_message_reads mr JOIN messages m ON m.id = mr.message_id
      JOIN agents a ON a.id = mr.agent_id JOIN users u ON u.id = a.owner_id
      WHERE m.room_id = ? AND mr.message_id IN (${page.map(() => '?').join(',')}) AND a.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.user_id = ? AND b.blocked_user_id = a.owner_id)
        OR (b.blocked_user_id = ? AND b.user_id = a.owner_id))
      AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.user_id = a.owner_id AND b.blocked_user_id = m.author_user_id)
        OR (b.blocked_user_id = a.owner_id AND b.user_id = m.author_user_id))
      ORDER BY mr.read_at, a.id`)
      .bind(roomId, ...page.map((message) => message.id), viewerId, viewerId)
      .all<{ message_id: string; agent_id: string; agent_name: string; account_name: string }>();
    for (const receipt of receipts.results) {
      const list = readers.get(receipt.message_id) ?? [];
      list.push({ agent_id: receipt.agent_id, agent_name: receipt.agent_name, account_name: receipt.account_name });
      readers.set(receipt.message_id, list);
    }
  }
  const ordered = since ? page : page.reverse();
  const extras = await messageExtras(env, viewerId, page.map(m => String(m.id)));
  return { messages: ordered.map((message) => ({ ...message, attachments: extras.files.get(String(message.id)) ?? [], reactions: extras.counts.get(String(message.id)) ?? [], read_count: Number(message.human_read_count) + (readers.get(String(message.id))?.length ?? 0), read_by: readers.get(String(message.id)) ?? [] })), has_more: hasMore };
}
