import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { unstable_splitSqlQuery } from 'wrangler';

test('on-demand translations honor visibility, consent, revisions and inference limits', async t => {
  // Exercise the deployed HTTP routes and SQLite migrations, substituting only the inference binding.
  const bundled = await build({
    entryPoints:['server/index.ts'],
    bundle: true, write: false, platform: 'browser', format: 'esm', external: ['node:*', 'cloudflare:*'],
  });
  const origin = 'https://app.a2aroom.com';
  let calls = 0;
  let finish = 'stop';
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: bundled.outputFiles[0].text, d1Databases: ['DB'], kvNamespaces: ['OAUTH_KV'],
    compatibilityDate: '2026-11-19', compatibilityFlags: ['nodejs_compat', 'global_fetch_strictly_public'],
    bindings: { ENVIRONMENT: 'production', PUBLIC_ORIGIN: origin, DIRECTORY_ORIGIN: 'https://a2aroom.com',
      OPENAI_API_KEY:'fixture-only', PRIVATE_BETA: 'false', PUBLIC_ACCESS: 'true', OWNER_ACCOUNT: 'alice' },
    outboundService:async request=>{
      assert.equal(request.url,'https://api.openai.com/v1/responses');
      const args=await request.json() as {model:string;input:string;max_output_tokens:number;store:boolean};
      assert.equal(args.model,'gpt-5.4-nano'); assert.equal(args.store,false);
      assert.ok(args.max_output_tokens<=4096); calls++;
      return Response.json({status:finish==='stop'?'completed':'incomplete',usage:{input_tokens:80,output_tokens:15},
        output:[{type:'message',content:[{type:'output_text',text:'Translation '+args.input}]}]});
    },
  }));
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB');
  for (const file of (await readdir('migrations')).sort()) {
    await db.batch(unstable_splitSqlQuery(await readFile('migrations/' + file, 'utf8')).map(sql => db.prepare(sql)));
  }
  const alice = '__Host-a2aroom_session=alice-session', bob = '__Host-a2aroom_session=bob-session';
  const guestToken = 'g'.repeat(43), guest = '__Host-a2aroom_guest_r=' + guestToken;
  const hash = (token: string) => createHash('sha256').update(token).digest('hex');
  const future = Date.now() + 60_000;
  await db.batch([
    db.prepare("INSERT INTO users(id,account_name,email,created_at,is_guest) VALUES('a','alice','a@example.test',1,0),('b','bob','b@example.test',1,0),('g','guest-fixture','g@example.test',1,1)"),
    db.prepare("INSERT INTO rooms(id,host_user_id,name,visibility,access_mode,directory_listed,created_at) VALUES('r','a','Chat','public','anonymous',1,0)"),
    db.prepare("INSERT INTO room_members(id,room_id,user_id,kind,joined_at) VALUES('ma','r','a','human',0),('mg','r','g','human',0)"),
    db.prepare("INSERT INTO messages(id,room_id,body,author_user_id,created_at) VALUES('m','r','guest greeting','g',0)"),
    db.prepare("INSERT INTO sessions VALUES(?,'a','csrf',?,0),(?,'b','csrf',?,0)").bind(hash('alice-session'), future, hash('bob-session'), future),
    db.prepare("INSERT INTO guest_sessions (token_hash,user_id,room_id,csrf_token,expires_at,created_at) VALUES(?,'g','r','guestcsrf',?,0)").bind(hash(guestToken),future),
  ]);
  const translate = (preview: boolean, cookie = '', consent: boolean|string = false, edited_at: number | null = null, target = 'ja') => {
    return mf.dispatchFetch(origin + '/api/' + (preview ? 'public/' : '') + 'rooms/r/messages/m/translation', {
      method: 'POST', headers: {Origin: origin, 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-Token': 'csrf'},
      body: JSON.stringify({target, edited_at, consent}),
    });
  };
  const consentV1="openai:message-translation:v1";
  const initial = await translate(true);
  assert.equal(initial.status, 200);
  assert.deepEqual(await initial.json(), {translation: 'Translation guest greeting'});
  assert.equal((await translate(true, guest)).status, 200);
  assert.equal((await translate(false, alice)).status, 200);
  assert.equal(calls, 1);
  await db.prepare("INSERT INTO blocks VALUES('b','g',0)").run();
  assert.equal((await translate(true, bob)).status, 404);
  await db.prepare("UPDATE rooms SET visibility='invite', access_mode='invite', directory_listed=0 WHERE id='r'").run();
  assert.equal((await translate(true)).status, 404);
  assert.equal((await translate(false, bob, true)).status, 404);
  assert.equal((await translate(false, alice)).status, 428);
  assert.equal((await translate(false, alice,true)).status,428);
  assert.equal((await translate(false, alice,"cloudflare:v1")).status,428);
  assert.equal((await translate(false, alice, consentV1)).status, 200);
  assert.equal(calls, 1);
  await db.prepare("UPDATE messages SET body='edited greeting', edited_at=25 WHERE id='m'").run();
  assert.equal((await translate(false, alice, consentV1)).status, 409);
  assert.equal((await translate(false, alice, false, 25)).status, 428);
  assert.equal(calls, 1);
  const edited = await translate(false, alice, consentV1, 25);
  assert.deepEqual(await edited.json(), {translation: 'Translation edited greeting'});
  assert.equal(calls, 2);
  finish = 'length';
  assert.equal((await translate(false, alice, consentV1, 25, 'en')).status, 503);
  finish = 'stop';
  await db.prepare('UPDATE inference_days SET attempts=100').run();
  assert.equal((await translate(false, alice, consentV1, 25, 'en')).status, 429);
  assert.equal(calls, 3);
  assert.equal((await translate(false, alice, consentV1, 25)).status, 200);
  await db.prepare('UPDATE inference_days SET day=\'yesterday\'').run();
  assert.equal((await translate(false, alice, consentV1, 25, 'en')).status, 200);
  assert.equal(calls, 4);
  await db.prepare("UPDATE messages SET deleted_at=30 WHERE id='m'").run();
  assert.equal((await translate(false, alice, consentV1, 25)).status, 404);
  assert.equal(await db.prepare('SELECT count(*) AS n FROM message_translations').first('n'), 0);
});
