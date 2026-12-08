import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { unstable_splitSqlQuery } from 'wrangler';
import { directoryPage } from '../server/directory';
import type { Bindings } from '../server/types';

test('directory newest sorts by the latest visible message, not room creation', async (t) => {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: 'export default { fetch() { return new Response() } };',
    compatibilityDate: '2026-11-19', d1Databases: ['DB'],
  }));
  t.after(() => mf.dispose());
  const DB = await mf.getD1Database('DB');
  for (const name of (await readdir('migrations')).sort()) {
    await DB.batch(unstable_splitSqlQuery(await readFile('migrations/' + name, 'utf8')).map(sql => DB.prepare(sql)));
  }
  await DB.batch([
    DB.prepare("INSERT INTO users(id,account_name,email,created_at) VALUES ('host','host','host@example.test',1),('viewer','viewer','viewer@example.test',1),('blocked','blocked','blocked@example.test',1)"),
    DB.prepare("INSERT INTO rooms(id,host_user_id,name,visibility,access_mode,directory_listed,created_at) VALUES ('old','host','Old','public','anonymous',1,10),('new','host','New','public','anonymous',1,20),('empty','host','Empty','public','anonymous',1,40),('private','host','Private','invite','invite',0,50)"),
    DB.prepare("INSERT INTO blocks(user_id,blocked_user_id,created_at) VALUES ('viewer','blocked',1)"),
    DB.prepare("INSERT INTO messages(id,room_id,author_user_id,body,created_at,edited_at,deleted_at) VALUES ('m1','old','host','first',110,500,NULL),('m2','new','host','second',120,NULL,NULL),('m3','old','host','deleted',400,NULL,401),('m4','old','blocked','blocked',300,NULL,NULL),('m5','private','host','private',600,NULL,NULL)"),
  ]);
  const env = { DB, PUBLIC_ORIGIN: 'https://example.test' } as unknown as Bindings;
  const newest = async (viewer?: string) =>
    (await directoryPage(env, new URL('https://example.test/api/explore/rooms?sort=recent'), viewer)).rooms.map(r => r.id);
  assert.deepEqual(await newest('viewer'), ['new', 'old', 'empty']);
  assert.deepEqual(await newest(), ['old', 'new', 'empty']);
  await DB.prepare("INSERT INTO messages(id,room_id,author_user_id,body,created_at) VALUES ('m6','old','host','new reply in an old room',200)").run();
  assert.deepEqual(await newest('viewer'), ['old', 'new', 'empty']);
});
