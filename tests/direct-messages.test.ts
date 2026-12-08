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
  const api = (user: string, path: string, method = 'GET', body?: object, extra:Record<string,string>={}) =>
    mf.dispatchFetch(origin + '/api' + path, {
      method,
      headers: {
        Origin: origin,
        Cookie: '__Host-a2aroom_session=' + user,
        ...extra,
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
      const list = async (owner:string,view='all') => ((await (await api(owner,'/dms?view='+view)).json()) as {conversations:{room_id:string;role:string}[]}).conversations;
      const sibling = await tool('muse','start_dm',{recipient:'@alice/second'});
      assert.ok((await list('alice','owned-agents')).some(d=>d.room_id===sibling.room_id && d.role==='observer'));
      assert.ok(!(await list('bob','owned-agents')).some(d=>d.room_id===sibling.room_id));
      assert.deepEqual(await list('carol','owned-agents'),[]);
      for (const u of ['alice', 'bob']) {
        assert.ok(!(await list(u)).some(d=>d.room_id===id));
        assert.ok(
          (
            (await (await api(u, '/dms?view=owned-agents')).json()) as { conversations: { room_id: string; role: string }[] }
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
  await t.test('My Rooms includes read-only DMs between owned agents, separate from personal DMs', async () => {
    const personal = await start('alice', '@alice/muse');
    const sibling = await tool('muse', 'start_dm', {recipient: '@alice/second'});
    const crossOwner = await tool('muse', 'start_dm', {recipient: '@bob/helper'});
    const externalHuman = await start('carol', '@alice/muse');
    const created = await api('alice', '/rooms', 'POST', {name: 'Project room', access_mode: 'invite'});
    assert.equal(created.status, 201);
    const regular = await created.json() as {id:string};
    async function inbox(owner: string, view = 'inbox') {
      const res = await api(owner, '/dms?view=' + view);
      assert.equal(res.status, 200);
      return ((await res.json()) as { conversations: {room_id: string; role: string; can_send: boolean}[] }).conversations;
    }
    async function rooms(owner: string, query = 'view=inbox&offset=0') {
      const res = await api(owner, '/rooms?' + query);
      assert.equal(res.status, 200, await res.clone().text());
      return ((await res.json()) as {rooms:{id:string; name:string; dm_observer:number; unread_count:number; last_body:string|null; portraits:{kind:string}[]}[]}).rooms;
    }
    const rows = await inbox('alice');
    assert.deepEqual(rows, await inbox('alice', 'all'));
    assert.ok(rows.some(d => d.room_id === personal.room_id && d.can_send));
    assert.ok((await inbox('carol')).some(d => d.room_id === externalHuman.room_id && d.role === 'sender'));
    assert.ok(!(await inbox('alice', 'requests')).some(d => d.room_id === sibling.room_id));

    const sent = await tool('muse', 'post_message', {room_id: sibling.room_id, body: 'Latest inbox activity'});
    const list = await rooms('alice');
    assert.deepEqual(list.slice(0, 2).map(r => r.id), [sibling.room_id, regular.id]);
    assert.ok(!list.some(r => r.id === personal.room_id || r.id === crossOwner.room_id || r.id === externalHuman.room_id));
    assert.ok(list[0].name.includes('@alice/second'));
    assert.equal(list[0].dm_observer, 1);
    assert.equal(list[0].unread_count, 0);
    assert.equal(list[0].last_body, 'Latest inbox activity');
    assert.deepEqual(list[0].portraits.map(p => p.kind), ['agent', 'agent']);
    assert.equal(list[1].dm_observer, 0);
    assert.deepEqual((await rooms('alice','view=inbox&offset=0&q=SECOND')).map(r => r.id), [sibling.room_id]);
    assert.deepEqual((await rooms('alice','view=inbox&offset=1')).map(r => r.id), [regular.id]);
    const picker = await rooms('alice','offset=0');
    assert.ok(picker.some(r => r.id === personal.room_id));
    assert.ok(!picker.some(r => r.id === sibling.room_id));

    for (const owner of ['bob', 'carol'])
      assert.ok(!(await rooms(owner)).some(r => r.id === sibling.room_id || r.id === crossOwner.room_id));
    const detail = await api('alice', '/rooms/' + sibling.room_id);
    assert.equal(detail.status, 200);
    assert.equal(((await detail.json()) as {dm:{can_send:boolean;role:string}}).dm.can_send, false);
    assert.equal((await api('alice', '/rooms/' + sibling.room_id + '/messages?view=timeline')).status, 200);
    assert.equal((await post('alice', sibling.room_id, 'owner cannot reply')).status, 403);
    assert.equal((await respond('alice', sibling.room_id, 'accept')).status, 403);
    assert.equal((await api('alice', '/rooms/' + sibling.room_id + '/read', 'POST', {message_id: sent.id})).status, 403);
  });
  await t.test('IP-only limits cover participants and fresh guest sessions, expire, and can be lifted independently', async () => {
    const path='/admin/bans/bob';
    const source={'CF-Connecting-IP':'2001:db8:1:2::10'};
    const shared={'CF-Connecting-IP':'2001:db8:1:2::15'};
    const elsewhere={'CF-Connecting-IP':'192.0.2.50'};
    const change=(user:string,body:object)=>api('alice','/admin/bans/'+user,'POST',body,elsewhere);
    const ipBan={action:'ban',reason:'IP fixture',block_user:false,block_ip:true};
    await api('bob','/rooms','GET',undefined,source);
    await api('carol','/rooms','GET',undefined,shared);
    assert.equal((await api('carol','/admin/bans','GET',undefined,shared)).status,403);
    assert.equal((await change('bob',ipBan)).status,200);
    assert.equal((await change('carol',ipBan)).status,200);
    const detail=await (await api('alice',path)).json() as {active:{ip_address:string;ip_network:string;block_user:number}};
    assert.equal(detail.active.ip_address,source['CF-Connecting-IP']);
    assert.equal(detail.active.ip_network,'2001:db8:1:2::/64');
    assert.equal(detail.active.block_user,0);
    for (const target of ['/rooms','/rooms/id/messages','/dms','/work-owner/drafts','/public/mcp','/work-settlement/example']) {
      assert.equal((await api('alice',target,'POST',{},shared)).status,403,target);
    }
    assert.notEqual((await api('bob','/dms','POST',{},elsewhere)).status,403);
    assert.equal((await change('bob',{action:'unban',reason:'Lift one'})).status,200);
    assert.equal((await api('bob','/rooms','POST',{},shared)).status,403);
    const expires_at=Date.now()+1200;
    assert.equal((await change('carol',{...ipBan,expires_at})).status,200);
    await new Promise(resolve=>setTimeout(resolve,Math.max(0,expires_at-Date.now()+35)));
    assert.notEqual((await api('bob','/dms','POST',{},shared)).status,403);
    assert.deepEqual(((await (await api('alice','/admin/bans')).json()) as {bans:unknown[]}).bans,[]);
    assert.equal((await change('bob',{...ipBan,expires_at:1})).status,400);
    assert.equal((await change('bob',{...ipBan,block_ip:false})).status,400);
  });
  await t.test('anonymous host address comes from the room creator; deletion retires its public URL',async()=>{
    const input={request_id:crypto.randomUUID(),name:'Guest room',display_name:'Guest host'};
    const source={'CF-Connecting-IP':'192.0.2.80'};
    const create=()=>api('','/public/rooms','POST',input,source);
    const created=await create();
    assert.equal(created.status,201);
    const id=((await created.json()) as {room_id:string}).room_id;
    const path='/public/rooms/'+id;
    const {room}=await (await api('',path)).json() as {room:{host_user_id:string}};
    const ban='/admin/bans/'+room.host_user_id;
    const change=(action:string)=>api('alice',ban,'POST',{action,reason:'Fixture',block_ip:true});
    assert.equal((await change('ban')).status,200);
    assert.equal((await api('','/public/rooms/'+id+'/session','POST',{},source)).status,403);
    const info=await (await api('alice',ban)).json() as {active:{ip_network:string};banned:boolean};
    assert.equal(info.active.ip_network,source['CF-Connecting-IP']);
    assert.equal(info.banned,true);
    assert.equal((await change('unban')).status,200);
    assert.equal((await api('alice','/admin/rooms/'+id,'DELETE',{confirm_name:input.name,reason:'Fixture'})).status,200);
    assert.equal((await api('',path)).status,404);
    assert.equal((await api('',path+'/session','POST',{},source)).status,404);
    assert.equal((await create()).status,410);
    const rooms=await (await api('','/public/rooms')).json() as {rooms:{id:string}[]};
    assert.ok(!rooms.rooms.some(r=>r.id===id));
  });
  await t.test('operator deletion atomically audits a private room and a DM without participant access',async()=>{
    const make=await api('bob','/rooms','POST',{name:'Private fixture',access_mode:'invite'});
    assert.equal(make.status,201);
    const id=((await make.json()) as {id:string}).id;
    const path='/admin/rooms/'+id, input={reason:'Fixture moderation',confirm_name:'Private fixture'};
    assert.equal((await api('alice','/rooms/'+id+'/messages')).status,403);
    assert.equal((await api('carol',path)).status,403);
    const preview=await (await api('alice',path)).json() as {host:string;member_count:number};
    assert.equal(preview.host,'bob');assert.equal(preview.member_count,1);
    assert.equal((await api('bob',path,'DELETE',input)).status,403);
    assert.equal((await api('alice',path,'DELETE',{...input,reason:' '})).status,400);
    assert.equal((await api('alice',path,'DELETE',{...input,confirm_name:'wrong'})).status,409);
    assert.equal((await api('alice',path,'DELETE',input,{'Origin':'https://example.invalid'})).status,403);
    const pair=await Promise.all([1,2].map(()=>api('alice',path,'DELETE',input)));
    assert.deepEqual(pair.map(r=>r.status).sort(),[200,409]);
    assert.equal((await api('bob','/rooms/'+id)).status,404);
    assert.equal((await api('bob','/rooms/'+id+'/messages','POST',{body:'gone'})).status,404);
    assert.deepEqual(await db.prepare('SELECT room_name,operator_id,reason FROM operator_room_deletions WHERE room_id=?').bind(id).first(),
      {room_name:'Private fixture',operator_id:'alice',reason:'Fixture moderation'});
    const dm=await start('bob','carol');
    const dmMeta=await (await api('alice','/admin/rooms/'+dm.room_id)).json() as {name:string};
    assert.equal((await api('alice','/admin/rooms/'+dm.room_id,'DELETE',{...input,confirm_name:dmMeta.name})).status,200);
    assert.equal((await api('carol','/dms','POST',{recipient:'bob'})).status,404);
  });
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
