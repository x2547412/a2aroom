import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { unstable_splitSqlQuery } from 'wrangler';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

test('linked Google and ChatGPT identities establish owner sessions through one-use browser-bound code flows', async t => {
  const origin = 'https://takatoshi.a2aroom.com';
  const bundle = await build({entryPoints:['server/index.ts'],bundle:true,write:false,platform:'browser',format:'esm',external:['cloudflare:*','node:*']});
  const pair = await generateKeyPair('RS256');
  const key = {...await exportJWK(pair.publicKey),kid:'fixture',alg:'RS256'};
  let auth: URL;
  let subject = 'owner-subject';
  let badNonce = false;
  const mf = new Miniflare(convertV4MiniflareOptions({ modules:true,script:bundle.outputFiles[0].text,compatibilityDate:'2026-11-19',
    compatibilityFlags:['nodejs_compat','global_fetch_strictly_public'],d1Databases:['DB'],kvNamespaces:['OAUTH_KV'],
    bindings:{PUBLIC_ORIGIN:origin,ENVIRONMENT:'production',OWNER_ACCOUNT:'takatoshi',PRIVATE_BETA:'true',BOOTSTRAP_CODE:'fixture-bootstrap',
      GOOGLE_CLIENT_ID:'google-fixture',GOOGLE_CLIENT_SECRET:'fixture',CHATGPT_CLIENT_ID:'chatgpt-fixture',CHATGPT_PUBLIC_CLIENT:'true'},
    outboundService:async req => {
      if (req.method === 'GET') return Response.json({keys:[key]});
      const body = new URLSearchParams(await req.text());
      assert.equal(createHash('sha256').update(body.get('code_verifier')!).digest('base64url'),auth.searchParams.get('code_challenge'));
      const issuer = auth.origin;
      const jwt = await new SignJWT({ nonce:badNonce?'wrong':auth.searchParams.get('nonce') }).setProtectedHeader({alg:'RS256',kid:'fixture'})
        .setSubject(subject).setIssuer(issuer).setAudience(body.get('client_id')!).setIssuedAt().setExpirationTime('5m').sign(pair.privateKey);
      return Response.json({id_token:jwt});
    },
  }));
  t.after(()=>mf.dispose());
  const db = await mf.getD1Database('DB');
  for (const file of (await readdir('migrations')).sort()) await db.batch(unstable_splitSqlQuery(await readFile('migrations/'+file,'utf8')).map(q=>db.prepare(q)));
  const post=(path:string,body:unknown,cookie='',csrf='')=>mf.dispatchFetch(origin+'/api/'+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',Cookie:cookie,'X-CSRF-Token':csrf},body:JSON.stringify(body)});
  const password='private-fixture-password';
  const setup=await post('setup',{account:'takatoshi',email:'test@example.test',password,bootstrapCode:'fixture-bootstrap'});
  assert.equal(setup.status,201);
  const session=setup.headers.get('set-cookie')!.split(';')[0];
  const {csrf}=await setup.json() as {csrf:string};
  for (const p of ['google','chatgpt']) {
    const base='external/'+p;
    async function start(link=false,next='/') {
      const r=await post(base+'/start',{mode:link?'link':'login',password:link?password:undefined,next},link?session:'',link?csrf:'');
      assert.equal(r.status,200);
      auth=new URL((await r.json() as {url:string}).url);
      const cookie=r.headers.get('set-cookie')!.split(';')[0]+(link?'; '+session:'');
      const url=auth.searchParams.get('redirect_uri')+'?code=example&state='+auth.searchParams.get('state');
      return (browser=cookie)=>mf.dispatchFetch(url,{headers:{Cookie:browser},redirect:'manual'});
    }
    assert.equal((await post(base+'/start',{mode:'link',password},session)).status,403);
    const link=await start(true);
    assert.match((await link('')).headers.get('location')!,/failed/);
    assert.match((await link()).headers.get('location')!,/external=linked/);
    const login=await start();
    const success=await login();
    const issued=success.headers.getSetCookie().find(s=>s.startsWith('__Host-a2aroom_session='))!;
    assert.ok(issued);
    const state=await mf.dispatchFetch(origin+'/api/session',{headers:{Cookie:issued.split(';')[0]}});
    assert.equal((await state.json() as {authenticated:boolean}).authenticated,true);
    assert.match((await login()).headers.get('location')!,/failed/);
    badNonce=true; assert.match((await (await start())()).headers.get('location')!,/failed/);badNonce=false;
    const confirmation = async (next='/') => {
      const response = await (await start(false,next))();
      const id = new URL(response.headers.get('location')!,origin).searchParams.get('google_link');
      assert.ok(id);
      assert.ok(!response.headers.getSetCookie().some(s=>s.startsWith('__Host-a2aroom_session=')));
      return {path:base+'/confirmation/'+id,cookie:response.headers.get('set-cookie')!.split(';')[0]};
    };
    subject='another-user';
    if (p === 'google') {
      const other = await confirmation();
      assert.equal((await post(other.path,{password},other.cookie)).status,409);
    } else assert.match((await (await start())()).headers.get('location')!,/failed/);
    subject='owner-subject';
    assert.equal((await post(base+'/unlink',{password},session,csrf)).status,200);
    if (p === 'google') {
      const canceled = await confirmation();
      assert.equal((await post(canceled.path+'/cancel',{},canceled.cookie)).status,200);
      assert.equal((await post(canceled.path,{password},canceled.cookie)).status,410);
      const expired = await confirmation();
      await db.prepare('UPDATE google_login_confirmations SET expires_at=0 WHERE id=?').bind(expired.path.split('/').at(-1)!).run();
      assert.equal((await post(expired.path,{password},expired.cookie)).status,410);
      const pending = await confirmation('/rooms/return-here');
      assert.equal((await post(pending.path,{password})).status,410);
      const preview = await mf.dispatchFetch(origin+'/api/'+pending.path,{headers:{Cookie:pending.cookie}});
      assert.deepEqual(await preview.json(),{account:'takatoshi'});
      assert.equal((await post(pending.path,{password:'wrong'},pending.cookie)).status,401);
      assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM login_identities WHERE provider='google'").first('n'),0);
      const confirmed=await post(pending.path,{password},pending.cookie);
      assert.equal(confirmed.status,200);
      assert.deepEqual(await confirmed.json(),{next:'/rooms/return-here'});
      assert.ok(confirmed.headers.getSetCookie().some(s=>s.startsWith('__Host-a2aroom_session=')));
      assert.equal((await post(pending.path,{password},pending.cookie)).status,410);
      assert.equal((await (await start())()).headers.get('location'),'/');
    } else assert.match((await (await start())()).headers.get('location')!,/failed/);
  }
});
