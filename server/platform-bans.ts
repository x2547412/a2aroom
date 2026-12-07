import { networkFor, recentAddress } from './moderation-ip';
import { HttpError, type Bindings } from './types';

export function platformBanError() {
  return new HttpError(403, 'PLATFORM_BANNED', '運営者により、この利用者の操作は停止されています。');
}

export async function requireUnbanned(env: Bindings, user: string) {
  if (await env.DB.prepare('SELECT 1 FROM platform_bans WHERE user_id=?').bind(user).first())
    throw platformBanError();
}

type BanScopes = {block_user?:boolean;block_ip?:boolean;expires_at?:number|null};
export async function setPlatformBan(env: Bindings, operator: string, user: string, action:'ban'|'unban', reason:string, input: BanScopes={}) {
  if (operator === user) throw new HttpError(400,'OPERATOR_TARGET','運営者本人は対象にできません。');
  const banning = action==='ban';
  const blockUser = banning && (input.block_user ?? true);
  const expires = banning ? input.expires_at ?? null : null;
  if (banning && ((!blockUser && !input.block_ip) || (expires !== null && expires <= Date.now())))
    throw new HttpError(400,'INVALID_BAN','停止対象と有効期限を確認してください。');
  if (banning && !await env.DB.prepare('SELECT 1 FROM users WHERE id=?').bind(user).first())
    throw new HttpError(404,'USER_NOT_FOUND','対象の利用者が見つかりません。');
  let ip: string|null = null;
  if (banning && input.block_ip) {
    ip = await env.DB.prepare('SELECT ip_address FROM active_platform_limits WHERE user_id=?').bind(user).first<string>('ip_address')
      ?? await recentAddress(env,user);
    if (!ip) throw new HttpError(409,'NO_RECENT_IP','直近の接続元を確認できません。');
  }
  const event = await env.DB.prepare(`INSERT INTO platform_ban_events(user_id,operator_id,action,reason,created_at,block_user,ip_address,ip_network,expires_at)
    SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9 WHERE
    CASE WHEN ?3='unban' THEN EXISTS(SELECT 1 FROM active_platform_limits WHERE user_id=?1)
    ELSE NOT EXISTS(SELECT 1 FROM active_platform_limits WHERE user_id=?1 AND block_user=?6 AND ip_address IS ?7 AND expires_at IS ?9) END
    RETURNING id`).bind(user,operator,action,reason,Date.now(),Number(blockUser),ip,ip && networkFor(ip),expires).first();
  if (!event && !banning && !await env.DB.prepare('SELECT 1 FROM users WHERE id=?1 UNION ALL SELECT 1 FROM platform_ban_events WHERE user_id=?1 LIMIT 1').bind(user).first())
    throw new HttpError(404,'USER_NOT_FOUND','対象の利用者が見つかりません。');
  return {user_id:user, banned:blockUser, changed:Boolean(event)};
}
