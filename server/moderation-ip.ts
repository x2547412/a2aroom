import ipaddr from 'ipaddr.js';
import { HttpError, type Bindings } from './types';

function address(req: Request) {
  const value = req.headers.get('CF-Connecting-IP');
  return value && ipaddr.isValid(value) ? ipaddr.process(value).toString() : null;
}
export function networkFor(value: string) {
  const ip = ipaddr.process(value);
  if (ip.kind() === 'ipv4') return ip.toString();
  return ipaddr.IPv6.networkAddressFromCIDR(ip.toString()+'/64').toString()+'/64';
}
function observer(env: Bindings, user: string) {
  return env.PUSH.get(env.PUSH.idFromName('moderation-ip:'+user));
}
export async function observeAddress(env: Bindings, user: string, req: Request) {
  const ip = address(req);
  // Observation is best-effort. Enforcement only depends on the durable ban table.
  if (!ip || !env.PUSH) return;
  try { await observer(env,user).fetch('https://internal/moderation-ip',{method:'PUT',body:ip}); }
  catch { /* An unavailable sample cannot be used to start an IP ban. */ }
}
export async function recentAddress(env: Bindings, user: string) {
  if (!env.PUSH) return null;
  try {
    const response = await observer(env,user).fetch('https://internal/moderation-ip');
    const ip = response.ok && await response.text();
    return ip && ipaddr.isValid(ip) ? ip : null;
  } catch { return null; }
}
export async function requireAllowedAddress(env: Bindings, req: Request) {
  const ip = address(req);
  if (ip && await env.DB.prepare('SELECT 1 FROM active_platform_limits WHERE ip_network=? LIMIT 1').bind(networkFor(ip)).first())
    throw new HttpError(403,'PLATFORM_BANNED','運営者により、この接続元からの操作は停止されています。');
}
