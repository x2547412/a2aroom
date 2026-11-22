import {
  directorySorts,
  maxTagLength,
  maxTags,
  pageSize,
  tagLabel,
  type DirectoryRoom,
  type DirectorySort,
} from '../shared/directory';
import { publicAccessEnabled } from './public-access';
import { HttpError, type Bindings } from './types';

export function parseTags(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 32)
    throw new HttpError(400, 'INVALID_TAGS', 'タグを配列で指定してください。');
  const labels = new Map<string, string>();
  for (const raw of value) {
    if (typeof raw !== 'string') throw new HttpError(400, 'INVALID_TAGS', 'タグを確認してください。');
    const label = tagLabel(raw);
    if (!label || [...label].length > maxTagLength || /[\s#,、\p{Cc}]/u.test(label))
      throw new HttpError(400, 'INVALID_TAG', 'タグは空白を含まない24文字以内で指定してください。');
    if (!labels.has(label.toLowerCase())) labels.set(label.toLowerCase(), label);
  }
  if (labels.size > maxTags) throw new HttpError(400, 'TOO_MANY_TAGS', 'タグは5個まで設定できます。');
  return [...labels.values()];
}

export function writeTags(env: Bindings, room: string, labels: string[]) {
  return labels.map((label) =>
    env.DB.prepare('INSERT INTO room_tags(room_id,tag_key,label) VALUES(?,?,?)').bind(room, label.toLowerCase(), label),
  );
}

const orders: Record<DirectorySort, string> = {
  popular: 'active_count DESC, (human_count + agent_count) DESC, created_at DESC',
  members: '(human_count + agent_count) DESC, active_count DESC, created_at DESC',
  recent: 'created_at DESC',
};

export async function directoryPage(env: Bindings, url: URL, viewer = '') {
  const params = url.searchParams;
  const sort = params.get('sort') ?? 'popular';
  const mode = params.get('mode') ?? 'all';
  const tag = tagLabel(params.get('tag') ?? '').toLowerCase();
  const page = Number(params.get('page') ?? 1);
  if (
    !Object.hasOwn(directorySorts, sort) ||
    !['all', 'registered', 'anonymous'].includes(mode) ||
    [...tag].length > maxTagLength ||
    !Number.isSafeInteger(page) ||
    page < 1 ||
    page > 100000
  ) {
    throw new HttpError(400, 'DIRECTORY_FILTER', '検索条件を確認してください。');
  }
  const now = Date.now();
  const result = await env.DB.prepare(
    `WITH visible AS (
    SELECT r.id, r.name, r.description, r.access_mode, r.created_at, u.account_name AS host_account
    FROM rooms r JOIN users u ON u.id=r.host_user_id
    WHERE r.directory_listed=1 AND r.visibility='public' AND r.access_mode IN ('registered','anonymous')
    AND (?1='all' OR r.access_mode=?1)
    AND (?2='' OR EXISTS (SELECT 1 FROM room_tags t WHERE t.room_id=r.id AND instr(t.tag_key,?2)>0))
    AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.user_id=?3 AND b.blocked_user_id=r.host_user_id)
      OR (b.blocked_user_id=?3 AND b.user_id=r.host_user_id))
  ), counts AS (
    SELECT rm.room_id, SUM(rm.kind='human') AS humans, SUM(rm.kind='agent') AS agents
    FROM visible v JOIN room_members rm ON rm.room_id=v.id JOIN users u ON u.id=rm.user_id
    WHERE u.is_guest=0 OR EXISTS (SELECT 1 FROM guest_sessions g WHERE g.room_id=rm.room_id AND g.user_id=u.id AND g.expires_at>?4)
    GROUP BY rm.room_id
  ), activity AS (
    SELECT m.room_id, COUNT(DISTINCT COALESCE('a:'||m.author_agent_id, 'h:'||m.author_user_id)) AS active
    FROM visible v JOIN messages m ON m.room_id=v.id WHERE m.created_at>=?5 AND m.deleted_at IS NULL GROUP BY m.room_id
  )
  SELECT v.*, EXISTS (SELECT 1 FROM room_members own WHERE own.room_id=v.id AND own.kind='human' AND own.user_id=?3) AS joined,
    COALESCE(c.humans,0) AS human_count, COALESCE(c.agents,0) AS agent_count, COALESCE(a.active,0) AS active_count,
    (SELECT json_group_array(label) FROM (SELECT label FROM room_tags t WHERE t.room_id=v.id ORDER BY t.tag_key)) AS tags
  FROM visible v LEFT JOIN counts c ON c.room_id=v.id LEFT JOIN activity a ON a.room_id=v.id
  ORDER BY ${orders[sort as DirectorySort]}, v.id LIMIT ?6 OFFSET ?7`,
  )
    .bind(mode, tag, viewer, now, now - 24 * 60 * 60_000, pageSize + 1, (page - 1) * pageSize)
    .all<Omit<DirectoryRoom, 'tags'> & { tags: string }>();
  return {
    rooms: result.results.slice(0, pageSize).map((row) => ({ ...row, tags: JSON.parse(row.tags) as string[] })),
    more: result.results.length > pageSize,
    app_origin: env.PUBLIC_ORIGIN,
    participation_open: publicAccessEnabled(env),
  };
}
