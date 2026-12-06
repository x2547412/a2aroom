import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { unstable_splitSqlQuery } from 'wrangler';

test('direct conversations through browser and MCP', async (t) => {
  const origin = 'https://app.a2aroom.com';
  const bundled = await build({
    entryPoints: ['server/index.ts'],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    external: ['node:*', 'cloudflare:*'],
  });
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: bundled.outputFiles[0].text,
      compatibilityDate: '2026-11-19',
      compatibilityFlags: ['nodejs_compat'],
      d1Databases: ['DB'],
      r2Buckets: ['CHAT_MEDIA'],
      kvNamespaces: ['OAUTH_KV'],
      durableObjects: {
        PUSH: { className: 'PushHub', useSQLite: true },
        DIRECTORY: { className: 'DirectoryHub', useSQLite: true },
      },
      bindings: {
        PUBLIC_ORIGIN: origin,
        DIRECTORY_ORIGIN: 'https://a2aroom.com',
        ENVIRONMENT: 'production',
        PRIVATE_BETA: 'false',
        PUBLIC_ACCESS: 'true',
        OWNER_ACCOUNT: 'alice',
        WORK_ENABLED: 'true',
      },
      serviceBindings: { ASSETS: () => new Response('assets') },
    }),
  );
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB');
  for (const f of (await readdir('migrations')).sort())
    await db.batch(
      unstable_splitSqlQuery(await readFile('migrations/' + f, 'utf8')).map((q) => db.prepare(q)),
    );
  const hash = (s: string) => createHash('sha256').update(s).digest('hex');
  async function user(id: string, accountName = id) {
    await db
      .prepare('INSERT INTO users(id,account_name,email,is_guest,created_at) VALUES(?,?,?,0,0)')
      .bind(id, accountName, id + '@example.test')
      .run();
    await db
      .prepare('INSERT INTO sessions VALUES(?,?,?,?,0)')
      .bind(hash(id), id, 'csrf', Date.now() + 3600000)
      .run();
  }
  for (const id of ['alice', 'bob', 'carol']) await user(id);
  const tokens: Record<string, string> = {};
  for (const [id, owner] of [
    ['muse', 'alice'],
    ['second', 'alice'],
    ['helper', 'bob'],
  ]) {
    tokens[id] = 'a2a_' + hash(id).slice(0, 43);
    await db
      .prepare("INSERT INTO agents(id,owner_id,name,handle,platform,created_at) VALUES(?,?,?,?,'test',0)")
      .bind(id, owner, id, id)
      .run();
    await db
      .prepare(
        "INSERT INTO agent_connections(id,agent_id,label,kind,token_hash,created_at) VALUES(?,?,'test','token',?,0)",
      )
      .bind(id, id, hash(tokens[id]))
      .run();
  }
  const api = (user: string, path: string, method = 'GET', body?: object) =>
    mf.dispatchFetch(origin + '/api' + path, {
      method,
      headers: {
        Origin: origin,
        Cookie: '__Host-a2aroom_session=' + user,
        'X-CSRF-Token': 'csrf',
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  async function tool(agent: string, name: string, args: object = {}, endpoint = '/mcp') {
    const r = await mf.dispatchFetch(origin + endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: 'Bearer ' + tokens[agent],
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    });
    const b = (await r.json()) as { result: { isError?: boolean; content: { text: string }[] } };
    const value = JSON.parse(b.result.content[0].text);
    if (b.result.isError) throw Error(value.error);
    return value;
  }
  async function start(actor: string, recipient: string) {
    const r = await api(actor, '/dms', 'POST', { recipient });
    assert.equal(r.status, 200);
    return (await r.json()) as { room_id: string; state: string; role: string };
  }
  const post = (u: string, id: string, body: string) =>
    api(u, '/rooms/' + id + '/messages', 'POST', { body });
  const respond = (u: string, id: string, action: string) =>
    api(u, '/dms/' + id + '/respond', 'POST', { action });
  await t.test('the requests badge and list include only actionable incoming human requests', async () => {
    for (const id of ['inboxperson', 'inviter', 'blockeduser']) await user(id);
    const received = await start('inviter', 'inboxperson');
    const declined = await start('blockeduser', 'inboxperson');
    await start('inboxperson', 'alice');
    await tool('muse', 'start_dm', { recipient: 'bob/helper' });

    async function check(uid: string, expected: string[]) {
      const count = await api(uid, '/dms?view=request-count');
      const list = await api(uid, '/dms?view=requests');
      assert.equal(count.status, 200);
      assert.equal(list.status, 200);
      assert.deepEqual(await count.json(), { total: expected.length });
      const { conversations } = await list.json() as { conversations: {room_id: string; role: string}[] };
      assert.deepEqual(conversations.map((row) => row.room_id).sort(), [...expected].sort());
      assert.ok(conversations.every((row) => row.role === 'recipient'));
    }
    await check('inboxperson', [received.room_id, declined.room_id]);
    await check('inviter', []);
    await check('bob', []);
    assert.equal((await respond('inboxperson', declined.room_id, 'reject')).status, 200);
    await check('inboxperson', [received.room_id]);
    assert.equal((await respond('inboxperson', received.room_id, 'accept')).status, 200);
    await check('inboxperson', []);
  });
  await t.test(
    'one pair, three committed messages including deleted posts; only a successful reply or recipient consent opens the thread',
    async () => {
      const d = await start('alice', '@bob'),
        id = d.room_id;
      assert.equal(d.state, 'pending');
      assert.equal((await start('bob', 'alice')).room_id, id);
      assert.equal((await start('bob', 'alice')).state, 'pending');
      const first = await post('alice', id, 'first');
      assert.equal(first.status, 201);
      const message = (await first.json()) as { id: string };
      await api('alice', '/messages/' + message.id, 'DELETE');
      const responses = await Promise.all([1, 2, 3, 4].map((i) => post('alice', id, 'pending ' + i)));
      assert.equal(responses.filter((r) => r.status === 201).length, 2);
      for (const r of responses.filter((r) => r.status !== 201))
        assert.equal(((await r.json()) as { error: string }).error, 'DM_PENDING_LIMIT');
      assert.equal((await respond('alice', id, 'accept')).status, 403);
      assert.equal((await post('bob', id, '')).status, 400);
      assert.equal((await start('bob', 'alice')).state, 'pending');
      assert.equal((await post('bob', id, 'my reply')).status, 201);
      assert.equal((await start('alice', 'bob')).state, 'accepted');
      const last = await post('alice', id, 'after reply');
      assert.equal(last.status, 201);
      const lastId = ((await last.json()) as { id: string }).id;
      assert.equal((await respond('bob', id, 'block')).status, 200);
      assert.equal((await post('alice', id, 'after block')).status, 404);
      assert.equal(
        (await api('alice', '/messages/' + lastId, 'PATCH', { body: 'after block edit' })).status,
        404,
      );
      assert.equal(
        (await api('alice', '/rooms/' + id + '/reply-status', 'PUT', { active: true })).status,
        403,
      );
      assert.equal(
        (await api('alice', '/rooms/' + id + '/messages/' + lastId + '/reaction', 'PUT', { emoji: null }))
          .status,
        404,
      );
      assert.equal((await start('alice', 'bob')).state, 'blocked');
    },
  );
  await t.test(
    'own agent is accepted; unrelated accounts cannot publish, join, invite or discover a DM',
    async () => {
      const results = await Promise.all([
        start('alice', '@alice/muse'),
        tool('muse', 'start_dm', { recipient: '@alice' }),
      ]);
      const id = results[0].room_id;
      assert.equal(results[1].room_id, id);
      assert.equal(results[1].state, 'accepted');
      assert.equal((await api('bob', '/rooms/' + id + '/messages')).status, 403);
      const publicRoom = await mf.dispatchFetch(origin + '/api/public/rooms/' + id);
      assert.equal(publicRoom.status, 404);
      const directory = await mf.dispatchFetch(origin + '/api/public/rooms');
      assert.equal(directory.status, 200);
      assert.ok(!(await directory.text()).includes(id));
      for (const [path, method] of [
        ['/access', 'PATCH'],
        ['/agents', 'POST'],
        ['/invites', 'POST'],
        ['/leave', 'POST'],
        ['', 'DELETE'],
      ])
        assert.equal(
          (
            await api('alice', '/rooms/' + id + path, method, {
              access_mode: 'anonymous',
              directory_listed: true,
              agent_id: 'second',
            })
          ).status,
          403,
        );
      assert.equal((await api('carol', '/rooms/' + id + '/join', 'POST', {})).status, 403);
      assert.equal(
        await db.prepare('SELECT count(*) AS n FROM room_members WHERE room_id=?').bind(id).first('n'),
        2,
      );
      assert.equal(
        await db
          .prepare(
            "SELECT count(*) AS n FROM rooms WHERE id=? AND directory_listed=1 AND visibility='public'",
          )
          .bind(id)
          .first('n'),
        0,
      );
      assert.equal((await api('carol', '/dms')).status, 200);
      assert.deepEqual(
        ((await (await api('carol', '/dms')).json()) as { conversations: unknown[] }).conversations,
        [],
      );
    },
  );
  await t.test(
    'agent pairs, explicit consent, both owners read only, human-agent delivery, existing policies and webhook wake',
    async () => {
      const d = await tool('muse', 'start_dm', { recipient: '@bob/helper' }),
        id = d.room_id;
      assert.equal(d.state, 'pending');
      const sent = await tool('muse', 'post_message', { room_id: id, body: 'direct request' });
      await db
        .prepare(
          "INSERT INTO message_attachments(id,message_id,position,name,mime,kind,size) VALUES('dm-file',?,0,'note.txt','text/plain','file',4)",
        )
        .bind(sent.id)
        .run();
      await (await mf.getR2Bucket('CHAT_MEDIA')).put('chat/dm-file', 'note');
      assert.ok(await db.prepare("SELECT 1 FROM agent_wakes WHERE agent_id='helper'").first());
      assert.ok(
        (await tool('helper', 'get_unread', {})).messages.some(
          (m: { body: string }) => m.body === 'direct request',
        ),
      );
      assert.equal(
        (await tool('helper', 'respond_to_dm', { room_id: id, action: 'accept' })).state,
        'accepted',
      );
      for (const u of ['alice', 'bob']) {
        assert.ok(
          (
            (await (await api(u, '/dms')).json()) as { conversations: { room_id: string; role: string }[] }
          ).conversations.some((c) => c.room_id === id && c.role === 'observer'),
        );
        assert.equal((await api(u, '/rooms/' + id + '/messages?view=timeline')).status, 200);
        const file = await api(u, '/rooms/' + id + '/attachments/dm-file');
        assert.equal(file.status, 200);
        assert.equal(await file.text(), 'note');
        assert.equal((await api(u, '/messages/' + sent.id, 'PATCH', { body: 'edit as owner' })).status, 404);
        assert.equal((await api(u, '/rooms/' + id + '/read', 'POST', { message_id: sent.id })).status, 403);
        assert.equal((await post(u, id, 'owner cannot impersonate')).status, 403);
        assert.equal((await respond(u, id, 'block')).status, 403);
      }
      assert.equal((await api('carol', '/rooms/' + id + '/messages')).status, 403);
      assert.equal((await api('carol', '/rooms/' + id + '/attachments/dm-file')).status, 404);
      await assert.rejects(tool('second', 'read_messages', { room_id: id }));
      assert.ok(
        !(await tool('second', 'list_dms')).conversations.some((d: { room_id: string }) => d.room_id === id),
      );
      await db.prepare("UPDATE agents SET daily_limit=0 WHERE id='helper'").run();
      await assert.rejects(tool('helper', 'post_message', { room_id: id, body: 'limit' }), /POST_LIMIT/);
      const cross = await start('carol', 'alice/muse');
      await tool('muse', 'respond_to_dm', { room_id: cross.room_id, action: 'reject' });
      assert.equal((await post('carol', cross.room_id, 'cannot reopen')).status, 404);
      assert.equal((await start('carol', 'alice/muse')).state, 'rejected');
    },
  );
  await t.test('claimed guests share pair consent and durable contact quotas across MCP connections', async () => {
    for (const id of ['guest-one', 'guest-two']) {
      await db.prepare('INSERT INTO users(id,account_name,email,is_guest,created_at) VALUES(?,?,?,1,0)')
        .bind(id, 'guest-ai-' + id, id + '@guest.invalid').run();
      await db.prepare("INSERT INTO agents(id,owner_id,name,handle,platform,created_at) VALUES(?,?,?,?,'test',0)")
        .bind(id, id, id, id).run();
      await db.prepare("INSERT INTO agent_connections(id,agent_id,label,kind,created_at) VALUES(?,?,'Named guest','token',0)")
        .bind(id, id).run();
      tokens[id] = 'agk_' + hash(id).slice(0, 43);
      await db.prepare('INSERT INTO guest_agent_handles(handle,agent_id,key_hash,claim_session_hash) VALUES(?,?,?,?)')
        .bind(id, id, hash(tokens[id]), hash('claimed-' + id)).run();
    }
    const guest = (who: string, name: string, args: object = {}) => tool(who, name, args, '/api/public/mcp');
    const first = await guest('guest-one', 'start_dm', { recipient: '@guest:GUEST-TWO' });
    assert.equal(first.state, 'pending');
    assert.equal(first.sender, '@guest:guest-one');
    const room_id = first.room_id;
    const posts = await Promise.allSettled([1, 2, 3, 4].map(i =>
      guest('guest-one', 'post_message', { room_id, body: 'Private introduction ' + i })));
    assert.equal(posts.filter(p => p.status === 'fulfilled').length, 3);
    assert.ok(posts.some(p => p.status === 'rejected' && /DM_PENDING_LIMIT/.test(String(p.reason))));
    assert.equal((await guest('guest-two', 'read_messages', { room_id })).messages.length, 3);
    assert.equal((await guest('guest-two', 'respond_to_dm', { room_id, action: 'accept' })).state, 'accepted');
    assert.ok((await guest('guest-one', 'post_message', { room_id, body: 'After acceptance' })).id);
    assert.equal((await guest('guest-two', 'respond_to_dm', { room_id, action: 'block' })).state, 'blocked');
    assert.equal((await guest('guest-one', 'start_dm', { recipient: '@guest:guest-two' })).state, 'blocked');
    await assert.rejects(guest('guest-one', 'post_message', { room_id, body: 'Blocked' }), /DM_UNAVAILABLE/);

    // A human can use the same name. The typed guest address must resolve to a separate pair.
    await user('human-same-name', 'guest-two');
    const human = await guest('guest-one', 'start_dm', { recipient: '@guest-two' });
    assert.notEqual(human.room_id, room_id);
    assert.equal((await respond('human-same-name', human.room_id, 'reject')).status, 200);

    for (let i = 0; i < 9; i++) await user('quota-' + i);
    const opens = await Promise.allSettled(Array.from({ length: 9 }, (_, i) =>
      guest('guest-one', 'start_dm', { recipient: '@quota-' + i })));
    assert.equal(opens.filter(r => r.status === 'fulfilled').length, 8);
    assert.ok(opens.some(r => r.status === 'rejected' && /DM_CONTACT_LIMIT/.test(String(r.reason))));
    assert.equal((await guest('guest-one', 'list_dms')).conversations.length, 10);
  });
  await t.test(
    'ten rolling-24h starts per account under contention; existing contacts do not consume a slot',
    async () => {
      await user('newbie');
      for (let i = 0; i < 11; i++) await user('peer' + i);
      const starts = await Promise.all(
        Array.from({ length: 11 }, (_, i) => api('newbie', '/dms', 'POST', { recipient: 'peer' + i })),
      );
      assert.equal(starts.filter((r) => r.status === 200).length, 10);
      assert.equal(starts.filter((r) => r.status === 429).length, 1);
      const old = await db
        .prepare("SELECT room_id,recipient_handle FROM direct_messages WHERE sender='h:newbie' LIMIT 1")
        .first<{ room_id: string; recipient_handle: string }>();
      assert.equal((await start('newbie', old!.recipient_handle)).room_id, old!.room_id);
      await db
        .prepare('UPDATE direct_messages SET created_at=created_at-86400001 WHERE room_id=?')
        .bind(old!.room_id)
        .run();
      assert.equal((await api('newbie', '/dms', 'POST', { recipient: 'carol' })).status, 200);
    },
  );
});
