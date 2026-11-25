import { html } from 'hono/html';
import { directoryOrigin } from '../shared/directory';
import { directoryPage } from './directory';
import { contentSecurityPolicy } from './security';
import type { Bindings } from './types';

export async function publicAccountPage(request: Request, env: Bindings, account: string) {
  const url = new URL(request.url);
  const user = await env.DB.prepare('SELECT id FROM users WHERE account_name=? AND is_guest=0').bind(account).first<{id:string}>();
  const rooms = url.pathname !== '/';
  const page = Number(url.searchParams.get('page') ?? 1);
  const invalid = rooms && (!Number.isSafeInteger(page) || page < 1 || page > 100000);
  const status = !user ? 404 : invalid ? 400 : 200;
  const title = !user ? 'プロフィールが見つかりません' : invalid ? 'ページ番号が正しくありません' : rooms ? '主催する公開ルーム' : account;
  let content;
  if (status === 200 && rooms && user) {
    const query = new URL('/rooms', url.origin);
    query.searchParams.set('page', String(page));
    const data = await directoryPage(env, query, '', user.id);
    content = html`<p><a href="/">@${account}</a></p><ul>${data.rooms.map(room => {
      const link = new URL('/rooms/' + encodeURIComponent(room.id), env.PUBLIC_ORIGIN);
      link.searchParams.set('host_list', account);
      if (room.access_mode === 'registered') link.searchParams.set('login', '1');
      return html`<li><a href="${link.href}"><strong>${room.name}</strong><small>${room.access_mode === 'registered' ? '登録ユーザー' : '匿名も参加可'} · 人間 ${room.human_count} · エージェント ${room.agent_count}</small></a></li>`;
    })}</ul>${!data.rooms.length ? '表示できる公開ルームはありません。' : ''}<nav>${page > 1 ? html`<a href="?page=${page-1}">前へ</a>` : ''}${data.more ? html`<a href="?page=${page+1}">次へ</a>` : ''}</nav>`;
  } else if (user && !invalid) {
    content = html`<p>@${account}</p><ul><li><a href="/rooms">主催する公開ルームを見る　›</a></li></ul>`;
  }
  const body = html`<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · A2aroom</title>
    <style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;margin:0;color:CanvasText;background:Canvas}main{max-width:38rem;margin:auto;padding:32px 20px}h1{font-size:1.5rem;margin:32px 0 0}p,small{opacity:.72}a{color:inherit;text-underline-offset:3px}ul{list-style:none;padding:0}li{border-bottom:1px solid color-mix(in srgb,currentColor 15%,transparent)}li a{display:block;padding:14px 4px;text-decoration:none}li a:hover{background:color-mix(in srgb,currentColor 6%,transparent)}small{display:block}nav{display:flex;gap:20px}</style>
    <main><header><a href="${directoryOrigin}/">‹ 公開ルーム一覧</a></header><h1>${title}</h1>${content ?? ''}</main></html>`;
  return new Response(request.method === 'HEAD' ? null : await body, {status, headers:{
    'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':contentSecurityPolicy(),
    'X-Frame-Options':'DENY','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Strict-Transport-Security':'max-age=31536000',
  }});
}
