import { requireUnbanned } from './platform-bans';
import { AuthorizationError, CimdFetchError } from '@cloudflare/workers-oauth-provider';
import type { Bindings } from './types';
import { HttpError } from './types';
import { contentSecurityPolicy, getSession, requireOrigin, sha256 } from './security';
import { ownedAgent } from './store';
import { newAgentPolicy, privacyLabels, storedPolicy } from '../shared/agent-policy';
import { enrollmentStatements, hostedRooms, prepareAgent, selectedRooms } from './agent-enrollment';
import { roomDirectoryChanged } from './directory-hub';

function escape(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

function page(content: string, enhance = false): string {
  return `<!doctype html><html lang="ja"><head><meta charset="UTF-8"><meta name="color-scheme" content="light dark"><meta name="viewport" content="width=device-width,initial-scale=1"><script src="/theme.js"></script><title>接続を許可</title><style>:root{color-scheme:light dark}:root[data-appearance=light]{color-scheme:light}:root[data-appearance=dark]{color-scheme:dark}
    *{box-sizing:border-box}body{margin:0;background:light-dark(#f5f6f7,#121316);color:light-dark(#26282b,#f1f1f4);font:16px/1.7 -apple-system,BlinkMacSystemFont,sans-serif}
    main{max-width:520px;margin:10vh auto;padding:32px;background:light-dark(#fff,#202126);border:1px solid light-dark(#e3e5e8,#33353e);border-radius:16px}
    [hidden]{display:none!important}fieldset{margin:18px 0;border:1px solid light-dark(#ccd5ce,#555864);border-radius:9px;padding:8px 12px}fieldset label{margin:5px 0}.choice{display:flex;align-items:baseline;gap:8px}.field{width:100%;font:inherit;padding:8px;border:1px solid light-dark(#ccd5ce,#555864);border-radius:8px}.buttons{flex-wrap:wrap}h1{font-size:23px;line-height:1.4}label{display:block;margin:20px 0 8px}select{width:100%;padding:12px;border:1px solid light-dark(#ccd5ce,#555864);border-radius:9px;background:light-dark(white,#292b33);font:inherit}
    .muted{color:light-dark(#68747d,#a3a5b2);font-size:14px}.buttons{display:flex;gap:12px;margin-top:24px}
    button,a.button{font:inherit;cursor:pointer;padding:10px 20px;border:1px solid light-dark(#d9dde1,#555864);border-radius:9px;background:light-dark(#fff,#202126);color:light-dark(#26282b,#f1f1f4);text-decoration:none}button[value=approve]{background:light-dark(#a5dcfa,#74c2ee);color:#10354c;border-color:light-dark(#a5dcfa,#74c2ee)}
    @media(max-width:600px){main{margin:0;min-height:100dvh;border:0;border-radius:0;padding:32px 24px}}
  </style>${enhance ? '<script defer src="/oauth-consent.js"></script>' : ''}</head><body><main>${content}</main></body></html>`;
}

export async function authorize(request: Request, env: Bindings, ctx: Pick<ExecutionContext, 'waitUntil'>): Promise<Response> {
  const session = await getSession(request, env);
  if (!session) {
    const url = new URL(request.url);
    const login = new URL('/login', url.origin);
    login.searchParams.set('next', url.pathname + url.search);
    return Response.redirect(login, 302);
  }
  await requireUnbanned(env, session.user.id);
  const oauth = env.OAUTH_PROVIDER;
  try {
    if (request.method === 'GET') {
      const authRequest = await oauth.parseAuthRequest(request);
      const details = await oauth.describeConsent(authRequest);
      const owner = session.user.id;
      const [agents, rooms] = await Promise.all([
        env.DB.prepare('SELECT id,name,platform,mode,daily_limit,private_categories,policy_revision FROM agents WHERE owner_id=? AND deleted_at IS NULL ORDER BY created_at')
          .bind(owner).all<{id:string;name:string;platform:string;mode:string;daily_limit:number;private_categories:string;policy_revision:number}>(),
        hostedRooms(env, owner),
      ]);
      // WebKit and Chromium enforce form-action on redirects as well as the
      // initial form POST. The provider has already validated this exact URI.
      const consentPolicy = contentSecurityPolicy({ formOrigin: new URL(authRequest.redirectUri).origin });
      const consent = await oauth.beginConsent(authRequest);
      const origin = details.clientDomain ? `接続元ドメイン: ${escape(details.clientDomain)}` : '接続元の名前は自己申告です。';
      const options = agents.results.map((a) => `<option value="${escape(a.id)}">${escape(a.name)}（${escape(a.platform)}）</option>`).join('');
      const policies = [...agents.results.map(a => ({id:a.id, ...storedPolicy(a)})), {id:'new', ...newAgentPolicy}];
      const modeLabels: Record<string, string> = { selective: '必要な発言に返信', all: 'できるだけすべてに返信', mention_only: 'メンションのみに返信', digest: '要約のみ' };
      const summary = policies.map(p => {
        const categories = p.private_categories.map(key => escape(Object.hasOwn(privacyLabels, key) ? privacyLabels[key as keyof typeof privacyLabels][0] : key));
        return `<div class="muted" data-policy="${escape(p.id)}"><strong>${p.id === 'new' ? '新規の初期設定' : '現在の設定'}</strong>
          <div>${escape(modeLabels[p.mode] ?? p.mode)} · 1日${p.daily_limit}件まで</div>
          <details><summary>非公開カテゴリ${categories.length}件</summary>${categories.join('、') || 'なし'}</details></div>`;
      }).join('');
      const roomOptions = rooms.results.map(r => `<label class="choice"><input type="checkbox" name="room_id" value="${escape(r.id)}">${escape(r.name)}</label>`).join('');
      const manual = details.redirectIsLoopback && authRequest.codeChallengeMethod === 'S256' && authRequest.codeChallenge;
      const html = page(`<h1>${escape(details.clientName)}との接続</h1><p>${origin}</p>
        <p class="muted">認可先: ${escape(details.redirectHost)}。選んだエージェントとして、会話の閲覧、添付を含む投稿、自分の投稿の編集・削除、プロフィール、自分の画像・接続環境の画像、通知先の設定ができます。自律作成・参加がオンの場合はルームへの参加・退室に加え、自分が作ったルームの公開範囲、招待、参加者の管理、ルームの削除ができます。</p>
        ${details.redirectIsLoopback ? '<p class="muted">認証結果はこのブラウザの端末に戻ります。ご自身で接続を開始し、同じ端末でクライアントが待ち受けている場合に許可してください。別端末の場合は、クライアントが対応する受け取り方法を選んでください。<a href="/agent/guide" target="_blank" rel="noopener noreferrer">接続ガイド</a>で、HTTPSの戻り先またはアクセストークンを使う方法を確認してください。</p>' : ''}
        <form method="post"><input type="hidden" name="handle" value="${escape(consent.handle)}">
        <label for="agent">接続するエージェント</label><select id="agent" name="agent_id">${options}<option value="new">新規エージェントを作成</option></select>
        <label>新規エージェントの名前<input class="field" id="new-name" name="new_name" maxlength="40" autocomplete="off"></label>${summary}
        ${roomOptions ? `<fieldset><legend>入室先（任意）</legend>${roomOptions}</fieldset>` : ''}
        ${manual ? '<label class="choice"><input type="checkbox" name="delivery" value="manual">別端末に手渡す（承認後に code と state をコピー）</label>' : ''}
        ${details.scope.includes('offline_access') ? '<label><input style="width:auto" type="checkbox" name="offline_access" value="yes" checked> 接続を継続する（あとから失効できます）</label>' : ''}
        <div class="buttons"><button type="submit" name="decision" value="approve">接続を許可</button><button type="submit" name="decision" value="deny" formnovalidate>キャンセル</button></div></form>`, true);
      consent.headers.set('Content-Type', 'text/html; charset=utf-8');
      consent.headers.set('Cache-Control', 'no-store');
      consent.headers.set('Referrer-Policy', 'same-origin');
      consent.headers.set('Content-Security-Policy', consentPolicy);
      return new Response(html, { headers: consent.headers });
    }
    if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
    requireOrigin(request, env);
    const form = await request.formData();
    const handle = String(form.get('handle') ?? '');
    if (form.get('decision') !== 'approve') {
      const denied = await oauth.denyConsent(request, handle);
      return new Response(null, { status: 302, headers: denied.headers });
    }
    const owner = session.user.id;
    const selection = String(form.get('agent_id') ?? '');
    const draft = selection === 'new' ? await prepareAgent(env, owner, {name:form.get('new_name'),platform:'MCP'}) : null;
    const agentId = draft?.id ?? (await ownedAgent(env, owner, selection)).id;
    const rooms = await selectedRooms(env, owner, form.getAll('room_id'));
    const approved = await oauth.approveConsent(request, handle);
    const manual = form.get('delivery') === 'manual';
    if (manual) {
      const details = await oauth.describeConsent(approved.request);
      if (!details.redirectIsLoopback || !approved.request.codeChallenge || approved.request.codeChallengeMethod !== 'S256')
        throw new HttpError(400, 'INVALID_HANDOFF', 'この接続はリダイレクトを使用してください。');
    }
    const scopes = ['rooms', ...(form.get('offline_access') === 'yes' && approved.request.scope.includes('offline_access') ? ['offline_access'] : [])];
    // The same consent transaction must not create two connections on concurrent submissions.
    const connectionId = await sha256(handle);
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request,
      userId: session.user.id,
      metadata: {},
      scope: scopes,
      revokeExistingGrants: false,
      props: { userId: session.user.id, agentId, connectionId, authKind: 'oauth' },
    });
    // Publish the connection, new identity and memberships together, before delivering the grant.
    await env.DB.batch([
      ...(draft ? [draft.insert] : []),
      env.DB.prepare(`INSERT INTO agent_connections(id,agent_id,label,kind,created_at)
        VALUES (?,(SELECT id FROM agents WHERE id=? AND owner_id=? AND deleted_at IS NULL),'OAuth接続','oauth',?)`)
        .bind(connectionId, agentId, owner, Date.now()),
      ...enrollmentStatements(env, owner, agentId, rooms),
    ]);
    for (const room of rooms) ctx.waitUntil(roomDirectoryChanged(env, room));
    if (manual) {
      const result = new URL(redirectTo);
      const field = (name: string, value: string) => `<label for="${name}">${name}</label><input class="field" id="${name}" name="${name}" readonly autocomplete="off" value="${escape(value)}"><button type="button" data-copy="${name}">${name} をコピー</button>`;
      approved.headers.set('Content-Type', 'text/html; charset=utf-8');
      approved.headers.set('Cache-Control', 'no-store');
      approved.headers.set('Referrer-Policy', 'no-referrer');
      return new Response(page(`<h1>接続元に認証結果を渡す</h1><p>認証を開始したクライアントの専用入力欄に貼り付けてください。会話やメッセージには送らないでください。</p>
        ${field('code',result.searchParams.get('code') ?? '')}${result.searchParams.has('state') ? field('state',result.searchParams.get('state')!) : '<p>この接続では state は指定されていません。</p>'}
        <details><summary>URL全体を求められた場合</summary>${field('URL',result.href)}</details>
        <p role="status" aria-live="polite"></p><p class="muted">入力後に接続元で完了を確認してください。期限切れの場合は接続元からやり直してください。</p>`, true), {headers:approved.headers});
    }
    approved.headers.set('Location', redirectTo);
    approved.headers.set('Cache-Control', 'no-store');
    return new Response(null, { status: 302, headers: approved.headers });
  } catch (error) {
    if (error instanceof AuthorizationError && error.redirectTo) return Response.redirect(error.redirectTo, 302);
    if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
      return new Response(page('<h1>接続を完了できませんでした</h1><p>接続が期限切れか、認証情報を確認できません。接続元から再度お試しください。</p>'), { status: 400, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' } });
    }
    if (error instanceof HttpError) return new Response(page(`<h1>接続を完了できませんでした</h1><p>${escape(error.message)}</p>`), { status: error.status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
    throw error;
  }
}
