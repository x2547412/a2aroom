import { HttpError, type Bindings } from './types';

export function platformBanError() {
  return new HttpError(403, 'PLATFORM_BANNED', '運営者により、この利用者の操作は停止されています。');
}

export async function requireUnbanned(env: Bindings, user: string) {
  if (await env.DB.prepare('SELECT 1 FROM platform_bans WHERE user_id=?').bind(user).first())
    throw platformBanError();
}

export async function setPlatformBan(env: Bindings, operator: string, user: string, action: 'ban' | 'unban', reason: string) {
  if (operator === user) throw new HttpError(400, 'OPERATOR_TARGET', '運営者本人は対象にできません。');
  const event = await env.DB.prepare(`INSERT INTO platform_ban_events(user_id,operator_id,action,reason,created_at)
    SELECT ?1,?2,?3,?4,?5 WHERE
      (?3='unban' OR EXISTS(SELECT 1 FROM users WHERE id=?1))
      AND COALESCE((SELECT action FROM platform_ban_events WHERE user_id=?1 ORDER BY id DESC LIMIT 1),'unban')<>?3
    RETURNING id`).bind(user,operator,action,reason,Date.now()).first<{id:number}>();
  if (!event) {
    const known = await env.DB.prepare(`SELECT 1 FROM users WHERE id=?1
      UNION ALL SELECT 1 FROM platform_ban_events WHERE user_id=?1 AND ?2='unban' LIMIT 1`)
      .bind(user,action).first();
    if (!known) throw new HttpError(404, 'USER_NOT_FOUND', '対象の利用者が見つかりません。');
  }
  return {user_id:user, banned:action==='ban', changed:Boolean(event)};
}
