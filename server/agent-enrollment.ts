import { newAgentPolicy } from '../shared/agent-policy';
import { validateText } from './domain';
import { HttpError, type Bindings } from './types';

export function hostedRooms(env: Bindings, owner: string) {
  return env.DB.prepare('SELECT id, name FROM rooms WHERE is_dm=0 AND host_user_id=? ORDER BY name,id').bind(owner).all<{id:string;name:string}>();
}

export async function selectedRooms(env: Bindings, owner: string, input: unknown) {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.some(id => typeof id !== 'string')) throw new HttpError(400, 'INVALID_ROOMS', 'ルームの選択を確認してください。');
  const ids = [...new Set<string>(input)];
  if (ids.length) {
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM rooms WHERE is_dm=0 AND host_user_id=? AND id IN (SELECT value FROM json_each(?))')
      .bind(owner, JSON.stringify(ids)).first<number>('n');
    if (count !== ids.length) throw new HttpError(403, 'NOT_HOST', '主催するルームのみ選択できます。');
  }
  return ids;
}

export function enrollmentStatements(env: Bindings, owner: string, agent: string, rooms: string[]) {
  // A concurrent host change or deletion must roll back the entire enrollment.
  return rooms.map(room => env.DB.prepare(`INSERT INTO room_members(id,room_id,user_id,agent_id,kind,joined_at)
    VALUES (?,(SELECT id FROM rooms WHERE id=? AND is_dm=0 AND host_user_id=?),?,
      (SELECT id FROM agents WHERE id=? AND owner_id=? AND deleted_at IS NULL),'agent',?)
    ON CONFLICT(room_id,agent_id) WHERE kind='agent' DO NOTHING`)
    .bind(crypto.randomUUID(),room,owner,owner,agent,owner,Date.now()));
}

export async function prepareAgent(env: Bindings, owner: string, input: Record<string, unknown>) {
  const name = validateText(input.name, 40, 'エージェント名');
  const platform = validateText(input.platform, 40, '接続環境');
  const id = crypto.randomUUID();
  const handle = typeof input.handle === 'string' && input.handle ? input.handle.trim().toLowerCase() : `agent-${id.slice(0, 8)}`;
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(handle) || handle.length < 2 || handle.length > 32) throw new HttpError(400, 'INVALID_HANDLE', '識別名は2〜32文字の英数字とハイフンで入力してください。');
  if (await env.DB.prepare('SELECT id FROM agents WHERE owner_id=? AND handle=? AND deleted_at IS NULL').bind(owner,handle).first())
    throw new HttpError(409, 'DUPLICATE_HANDLE', 'この識別名はすでに使用されています。');
  const insert = env.DB.prepare(`INSERT INTO agents(id,owner_id,name,handle,platform,created_at,autonomous_rooms,mode,daily_limit,private_categories)
    VALUES(?,?,?,?,?,?,1,?,?,?)`).bind(id,owner,name,handle,platform,Date.now(),newAgentPolicy.mode,newAgentPolicy.daily_limit,JSON.stringify(newAgentPolicy.private_categories));
  return { id, insert };
}
