import { configuredOwnerId } from './account-names';
import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { authenticatePassword, createSession, enforceIpRate, getSession, parseCookies, randomToken, requireCsrf, requireOrigin, sha256, verifyPassword } from './security';
import { HttpError, type Bindings } from './types';

const providers = {
  google: {
    issuer: 'https://accounts.google.com', authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token', keys: createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs')),
  },
  chatgpt: {
    issuer: 'https://auth.openai.com', authorize: 'https://auth.openai.com/api/accounts/authorize',
    token: 'https://auth.openai.com/api/accounts/oauth/token', keys: createRemoteJWKSet(new URL('https://auth.openai.com/.well-known/jwks.json')),
  },
};
type Provider = keyof typeof providers;
function provider(value: string): Provider {
  if (value === 'google' || value === 'chatgpt') return value;
  throw new HttpError(404, 'NO_PROVIDER', 'この認証方法は利用できません。');
}
function credentials(env: Bindings, p: Provider) {
  if (p === 'google' && env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET)
    return { id: env.GOOGLE_CLIENT_ID, secret: env.GOOGLE_CLIENT_SECRET, basic: false };
  if (p === 'chatgpt' && env.CHATGPT_CLIENT_ID && (env.CHATGPT_CLIENT_SECRET || env.CHATGPT_PUBLIC_CLIENT === 'true'))
    return { id: env.CHATGPT_CLIENT_ID, secret: env.CHATGPT_CLIENT_SECRET, basic: true };
}
const cookieName = '__Host-a2aroom_oidc';
const flowCookie = (value: string, age: number) => `${cookieName}=${value}; Path=/; Max-Age=${age}; Secure; HttpOnly; SameSite=Lax`;
export const externalLogin = new Hono<{ Bindings: Bindings }>();

externalLogin.get('/providers', async c => {
  const session = await getSession(c.req.raw, c.env);
  const linked = session ? (await c.env.DB.prepare('SELECT provider FROM login_identities WHERE user_id=?').bind(session.user.id).all<{provider:string}>()).results : [];
  return c.json({ providers: (['google','chatgpt'] as const).filter(p => credentials(c.env,p) || linked.some(row => row.provider === p))
    .map(id => ({ id, enabled: Boolean(credentials(c.env,id)), linked: linked.some(row => row.provider === id) })) });
});

async function passwordCheck(request: Request, env: Bindings, password: unknown) {
  const session = await getSession(request,env);
  if (!session) throw new HttpError(401,'LOGIN_REQUIRED','ログインしてください。');
  requireCsrf(request,session);
  await enforceIpRate(env, request, 'identity-password', 8, 900_000);
  const user = await env.DB.prepare('SELECT password_salt,password_hash FROM users WHERE id=?').bind(session.user.id).first<{password_salt:string;password_hash:string}>();
  if (!user || typeof password !== 'string' || password.length > 256 || !(await verifyPassword(password,user.password_salt,user.password_hash)).valid)
    throw new HttpError(403,'PASSWORD_REQUIRED','現在のパスワードを確認してください。');
  return session;
}

externalLogin.post('/:provider/unlink', async c => {
  requireOrigin(c.req.raw,c.env);
  const p = provider(c.req.param('provider'));
  const session = await passwordCheck(c.req.raw,c.env,(await c.req.json()).password);
  await c.env.DB.prepare('DELETE FROM login_identities WHERE provider=? AND user_id=?').bind(p,session.user.id).run();
  return c.json({ok:true});
});

externalLogin.post('/:provider/start', async c => {
  requireOrigin(c.req.raw,c.env);
  const p = provider(c.req.param('provider')), config = credentials(c.env,p);
  if (!config) throw new HttpError(404,'NO_PROVIDER','この認証方法は現在利用できません。');
  await enforceIpRate(c.env,c.req.raw,'identity-start',30,600_000);
  const body = await c.req.json<{mode:string;password?:string;next?:string}>();
  if (body.mode !== 'link' && body.mode !== 'login') throw new HttpError(400,'INVALID_MODE','認証方法を確認してください。');
  const session = body.mode === 'link' ? await passwordCheck(c.req.raw,c.env,body.password) : null;
  const state = randomToken(), browser = randomToken(), verifier = randomToken(48), nonce = randomToken();
  const next = typeof body.next === 'string' && body.next.length <= 8192 && /^(?:\/authorize\?|\/(?:rooms|invite)\/[\w-]+(?:\?|$))/.test(body.next) ? body.next : '/';
  await c.env.DB.prepare('INSERT INTO login_transactions VALUES(?,?,?,?,?,?,?,?,?)')
    .bind(await sha256(state),await sha256(browser),p,verifier,nonce,session?.user.id ?? null,session ? await sha256(session.csrf) : null,next,Date.now()+600_000).run();
  const url = new URL(providers[p].authorize);
  url.search = new URLSearchParams({client_id:config.id,response_type:'code',scope:'openid',redirect_uri:c.env.PUBLIC_ORIGIN+'/api/external/'+p+'/callback',
    state,nonce,code_challenge_method:'S256',code_challenge:createHash('sha256').update(verifier).digest('base64url')}).toString();
  if (p === 'google') url.searchParams.set('prompt','select_account');
  c.header('Set-Cookie',flowCookie(browser,600));
  return c.json({url:url.href});
});

type GoogleConfirmation = { subject: string; next_path: string };

async function confirmationKey(request: Request, id: string) {
  const cookie = parseCookies(request.headers.get('Cookie'))[cookieName];
  if (cookie?.length !== 43 || id.length !== 43) throw expiredConfirmation();
  return [id, await sha256(cookie), Date.now()] as const;
}

const liveConfirmation = 'id=? AND browser_hash=? AND expires_at>?';
function expiredConfirmation() {
  return new HttpError(410, 'CONFIRMATION_EXPIRED', '確認の有効期限が切れました。Googleで続けるをもう一度選んでください。');
}

externalLogin.get('/google/confirmation/:id', async c => {
  const key = await confirmationKey(c.req.raw, c.req.param('id'));
  if (!await c.env.DB.prepare(`SELECT 1 FROM google_login_confirmations WHERE ${liveConfirmation}`).bind(...key).first()) throw expiredConfirmation();
  c.header('Cache-Control','no-store');
  const account = c.env.PRIVATE_BETA === 'true' ? await c.env.DB.prepare(`SELECT account_name FROM users WHERE id=${configuredOwnerId}`).bind(c.env.OWNER_ACCOUNT).first<string>('account_name') : null;
  return c.json({ account });
});

externalLogin.post('/google/confirmation/:id/cancel', async c => {
  requireOrigin(c.req.raw,c.env);
  const key = await confirmationKey(c.req.raw, c.req.param('id'));
  const result = await c.env.DB.prepare(`DELETE FROM google_login_confirmations WHERE ${liveConfirmation}`).bind(...key).run();
  if (result.meta.changes) c.header('Set-Cookie',flowCookie('',0));
  return c.json({ok:true});
});

externalLogin.post('/google/confirmation/:id', async c => {
  requireOrigin(c.req.raw,c.env);
  const key = await confirmationKey(c.req.raw, c.req.param('id'));
  if (!credentials(c.env,'google')) throw expiredConfirmation();
  const pending = await c.env.DB.prepare(`SELECT subject,next_path FROM google_login_confirmations WHERE ${liveConfirmation}`)
    .bind(...key).first<GoogleConfirmation>();
  if (!pending) throw expiredConfirmation();
  const body = await c.req.json<{identity?:string;password?:string}>();
  const identity = c.env.PRIVATE_BETA === 'true' ? await c.env.DB.prepare(`SELECT account_name FROM users WHERE id=${configuredOwnerId}`).bind(c.env.OWNER_ACCOUNT).first<string>('account_name') : body.identity;
  const user = await authenticatePassword(c.env, c.req.raw, { ...body, identity });
  const now = Date.now();
  const [insert, consumed, match] = await c.env.DB.batch([
    c.env.DB.prepare(`INSERT INTO login_identities(provider,subject,user_id)
      SELECT 'google',subject,? FROM google_login_confirmations WHERE ${liveConfirmation} ON CONFLICT DO NOTHING`)
      .bind(user.id, key[0], key[1], now),
    c.env.DB.prepare(`DELETE FROM google_login_confirmations WHERE ${liveConfirmation}`).bind(key[0], key[1], now),
    c.env.DB.prepare("SELECT 1 FROM login_identities WHERE provider='google' AND subject=? AND user_id=?").bind(pending.subject,user.id),
  ]);
  if (!consumed.meta.changes) throw expiredConfirmation();
  c.header('Set-Cookie',flowCookie('',0));
  if (!insert.meta.changes && !match.results.length) throw new HttpError(409,'IDENTITY_CONFLICT','別の連携が設定されています。連携済みの方法でログインしてください。');
  const login = await createSession(c.env,user.id);
  c.header('Set-Cookie',login.cookie,{append:true});
  return c.json({next:pending.next_path});
});

type Transaction = {verifier:string;nonce:string;link_user:string|null;session_hash:string|null;next_path:string};
externalLogin.get('/:provider/callback', async c => {
  const p = provider(c.req.param('provider')), config = credentials(c.env,p);
  const browser = parseCookies(c.req.header('Cookie') ?? null)[cookieName], state = c.req.query('state');
  const failure = (link = false) => c.redirect(link ? '/account/profile?external=failed' : '/?login=1&external=failed',303);
  if (!config || !state || state.length !== 43 || !browser) return failure();
  const tx = await c.env.DB.prepare('DELETE FROM login_transactions WHERE state_hash=? AND browser_hash=? AND provider=? AND expires_at>? RETURNING *')
    .bind(await sha256(state),await sha256(browser),p,Date.now()).first<Transaction>();
  if (!tx) return failure();
  c.header('Set-Cookie',flowCookie('',0));
  const code = c.req.query('code');
  if (!code || c.req.query('error')) return failure(Boolean(tx.link_user));
  if (tx.link_user) {
    const active = await getSession(c.req.raw,c.env);
    if (active?.user.id !== tx.link_user || await sha256(active.csrf) !== tx.session_hash) return failure(true);
  }
  const idp = providers[p];
  const form = new URLSearchParams({client_id:config.id,code,grant_type:'authorization_code',code_verifier:tx.verifier,redirect_uri:c.env.PUBLIC_ORIGIN+'/api/external/'+p+'/callback'});
  const headers = new Headers();
  if (config.secret && config.basic) headers.set('Authorization','Basic '+btoa(encodeURIComponent(config.id)+':'+encodeURIComponent(config.secret)));
  else if (config.secret) form.set('client_secret',config.secret);
  let subject: string;
  try {
    const response = await fetch(idp.token,{method:'POST',body:form,headers,redirect:'manual',signal:AbortSignal.timeout(10000)});
    if (!response.ok) return failure(Boolean(tx.link_user));
    const token = (await response.json() as {id_token?:string}).id_token;
    if (!token) return failure(Boolean(tx.link_user));
    const {payload} = await jwtVerify(token,idp.keys,{issuer:idp.issuer,audience:config.id,algorithms:['RS256'],requiredClaims:['sub','iat','exp','nonce'],maxTokenAge:'10m',clockTolerance:5});
    if (payload.nonce !== tx.nonce || !payload.sub || payload.sub.length > 255 ||
      ((payload.azp !== undefined || (Array.isArray(payload.aud) && payload.aud.length > 1)) && payload.azp !== config.id)) return failure(Boolean(tx.link_user));
    subject = payload.sub;
  } catch (error) { console.warn('external_identity_verification_failed',p,error instanceof Error ? error.name : 'unknown'); return failure(Boolean(tx.link_user)); }
  if (tx.link_user) {
    await c.env.DB.prepare('INSERT INTO login_identities(provider,subject,user_id) VALUES(?,?,?) ON CONFLICT DO NOTHING').bind(p,subject,tx.link_user).run();
    const linked = await c.env.DB.prepare('SELECT 1 FROM login_identities WHERE provider=? AND subject=? AND user_id=?').bind(p,subject,tx.link_user).first();
    return linked ? c.redirect('/account/profile?external=linked',303) : failure(true);
  }
  const user = await c.env.DB.prepare(`SELECT u.id FROM users u JOIN login_identities i ON u.id=i.user_id WHERE i.provider=? AND i.subject=? AND u.is_guest=0 AND (? <> 'true' OR u.id=${configuredOwnerId})`)
    .bind(p,subject,c.env.PRIVATE_BETA,c.env.OWNER_ACCOUNT).first<{id:string}>();
  if (!user && p === 'google') {
    const id = randomToken(), cookie = randomToken();
    await c.env.DB.prepare('INSERT INTO google_login_confirmations(id,browser_hash,subject,next_path,expires_at) VALUES(?,?,?,?,?)')
      .bind(id,await sha256(cookie),subject,tx.next_path,Date.now()+600_000).run();
    c.header('Set-Cookie',flowCookie(cookie,600));
    return c.redirect('/?login=1&google_link='+id,303);
  }
  if (!user) return failure();
  const login = await createSession(c.env,user.id);
  c.header('Set-Cookie',login.cookie,{append:true});
  return c.redirect(tx.next_path,303);
});
