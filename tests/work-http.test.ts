import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { build } from 'esbuild';
import { Wallet, Interface, verifyTypedData } from 'ethers';
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { unstable_splitSqlQuery } from 'wrangler';
import { transferTypes } from '../server/work-provider';

for (const knownHash of [true, false]) {
  test(`Worker recovers a finalized exact-USDC payment with ${knownHash ? 'a stored tx' : 'a lost settlement response'}`,
    (t) => checkSettlement(t, knownHash));
}

async function checkSettlement(t: TestContext, knownHash: boolean) {
  const fromBlock = 66706364, transferBlock = 66706615;
  let finalized = transferBlock - 1;
  const rpcCalls: string[] = [];
  const hex = (n: number) => '0x' + n.toString(16);
  const origin = 'https://app.a2aroom.com',
    wallet = Wallet.createRandom(),
    seller = Wallet.createRandom(),
    asset = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
  const iface = new Interface([
    'function name() view returns(string)',
    'function version() view returns(string)',
    'function authorizationState(address,bytes32) view returns(bool)',
    'event AuthorizationUsed(address indexed authorizer,bytes32 indexed nonce)',
    'event Transfer(address indexed from,address indexed to,uint256 value)',
  ]);
  let spent = false,
    sends = 0,
    nonce = '',
    refundNonce = '',
    reverse = false,
    fault = '',
    amount = 1200000;
  const tx = '0x' + 'bc'.repeat(32),
    signedRefundTx = '0x' + 'ce'.repeat(32),
    block = '0x' + 'af'.repeat(32),
    returnTx = '0x' + 'de'.repeat(32);
  const worker = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `import app from './server/index';export {DirectoryHub,PushHub} from './server/index';
 import {recoverPayments} from './server/work-payments'; import {recoverRefunds} from './server/work-refund-settlement';
 export default {async fetch(req,env,ctx){if(new URL(req.url).pathname==='/fixture/recover'){await recoverPayments(env);await recoverRefunds({...env,WORK_REFUND_SETTLE:'false',WORK_GUEST_REFUNDS:'false'});return new Response('ok');}return app.fetch(req,env,ctx);}}`,
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    external: ['cloudflare:*', 'node:*'],
  });
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: worker.outputFiles[0].text,
      compatibilityDate: '2026-11-19',
      compatibilityFlags: ['nodejs_compat'],
      d1Databases: ['DB'],
      kvNamespaces: ['OAUTH_KV'],
      r2Buckets: ['CHAT_MEDIA'],
      durableObjects: {
        PUSH: { className: 'PushHub', useSQLite: true },
        DIRECTORY: { className: 'DirectoryHub', useSQLite: true },
      },
      bindings: {
        ENVIRONMENT: 'production',
        PUBLIC_ORIGIN: origin,
        DIRECTORY_ORIGIN: 'https://a2aroom.com',
        OWNER_ACCOUNT: 'owner',
        PUBLIC_ACCESS: 'true',
        PRIVATE_BETA: 'false',
        WORK_ENABLED: 'true',
        WORK_SETTLE: 'true', WORK_REFUND_SETTLE:'true', WORK_GUEST_REFUNDS:'true', WORK_GUEST_MAX_FEE_MICRO_USD:'0', WORK_GUEST_DAILY_FEE_MICRO_USD:'0', WORK_GUEST_DAILY_ATTEMPTS:'5',
        WORK_RPC_URL: 'https://rpc.test',
        WORK_FACILITATOR_URL: 'https://facilitator.test',
      },
      serviceBindings: { ASSETS: () => new Response('<html></html>') },
      outboundService: async (req) => {
        if (req.url.startsWith('https://facilitator.test')) {
          const b = (await req.json()) as {
            paymentPayload: { payload: { authorization: Record<string, string>; signature: string } };
            paymentRequirements: { amount: string; asset: string; payTo: string; network: string };
          };
          const pp = b.paymentPayload.payload,
            pr = b.paymentRequirements;
          assert.equal(
            verifyTypedData(
              { name: 'USDC', version: '2', chainId: 84532, verifyingContract: asset },
              transferTypes,
              pp.authorization,
              pp.signature,
            ),
            reverse ? seller.address : wallet.address,
          );
          assert.equal(pr.amount, String(reverse ? 50 : amount));
          assert.equal(pr.payTo, reverse ? wallet.address : seller.address);
          assert.equal(pr.asset, asset);
          assert.equal(pr.network, 'eip155:84532');
          if (req.url.endsWith('/verify')) return Response.json({ isValid: true });
          sends++;
          spent = true;
          return knownHash ? Response.json({ success: true, transaction: reverse ? signedRefundTx : tx }) : new Response(null, { status: 504 });
        }
        const { method, params } = (await req.json()) as { method: string; params: any[] };
        rpcCalls.push(method);
        let result: unknown;
        switch (method) {
          case 'eth_chainId':
            result = fault === 'chain' ? '0x2105' : '0x14a34';
            break;
          case 'eth_blockNumber':
            result = hex(fromBlock);
            break;
          case 'eth_getBlockByNumber':
            result = {
              hash: block,
              number: params[0] === 'finalized' ? hex(finalized) : params[0],
              timestamp: fault === 'old_refund' ? '0x1' : '0x' + Math.floor(Date.now() / 1000).toString(16),
            };
            break;
          case 'eth_call': {
            const name = iface.parseTransaction({ data: params[0].data })!.name;
            result = iface.encodeFunctionResult(name, [
              name === 'name' ? 'USDC' : name === 'version' ? '2' : spent && Number(params[1]) >= transferBlock,
            ]);
            break;
          }
          case 'eth_getLogs':
            assert.ok(Number(params[0].toBlock) - Number(params[0].fromBlock) < 200);
            result = spent && Number(params[0].fromBlock) <= transferBlock && Number(params[0].toBlock) >= transferBlock
              ? [{ transactionHash: reverse ? signedRefundTx : tx }] : [];
            break;
          case 'eth_getTransactionByHash':
            result = {hash:params[0],from:params[0]===signedRefundTx?wallet.address:seller.address,to:asset,input:new Interface(['function transfer(address,uint256)']).encodeFunctionData('transfer',[wallet.address,50])};
            break;
          case 'eth_getTransactionReceipt':
            if (params[0] === returnTx) {
              const transfer = iface.encodeEventLog(iface.getEvent('Transfer')!, [seller.address, wallet.address, 50]);
              result = { status: '0x1', blockNumber: hex(transferBlock + 1), blockHash: block, transactionHash: returnTx,
                logs: [{ ...transfer, address: asset, logIndex: '0x2' }] };
              break;
            }
            result = {
              status: fault === 'status' ? '0x0' : '0x1',
              blockNumber: hex(fault === 'prior_block' ? fromBlock - 1 : transferBlock),
              blockHash: fault === 'fork' ? tx : block,
              transactionHash: reverse ? signedRefundTx : tx,
              logs: [
                iface.encodeEventLog(iface.getEvent('AuthorizationUsed')!, [
                  reverse ? seller.address : wallet.address,
                  fault === 'nonce' ? '0x' + 'af'.repeat(32) : reverse ? refundNonce : nonce,
                ]),
                iface.encodeEventLog(iface.getEvent('Transfer')!, [
                  reverse || fault === 'payer' ? seller.address : wallet.address,
                  reverse || fault === 'payee' ? wallet.address : seller.address,
                  fault === 'amount' ? 1 : reverse ? 50 : amount,
                ]),
              ].map((l, i) => ({ ...l, logIndex: hex(i), address: fault === 'asset' ? seller.address : asset })),
            };
            break;
          default:
            throw Error('Unexpected RPC method');
        }
        return Response.json({ jsonrpc: '2.0', id: 1, result });
      },
    }),
  );
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB'),
    run = (s: string, ...args: (string | number | null)[]) =>
      db
        .prepare(s)
        .bind(...args)
        .run();
  for (const f of (await readdir('migrations')).sort())
    await db.batch(unstable_splitSqlQuery(await readFile('migrations/' + f, 'utf8')).map((s) => db.prepare(s)));
  const hash = (s: string) => createHash('sha256').update(s).digest('hex'),
    bearer = 'a2a_' + 'a'.repeat(43),
    guestKey = 'agk_' + 'g'.repeat(43);
  for (const id of ['owner', 'guest', 'stranger'])
    await run(
      'INSERT INTO users(id,account_name,email,is_guest,created_at) VALUES(?,?,?,?,0)',
      id,
      id,
      id + '@example.test',
      Number(id === 'guest'),
    );
  for (const [id, user] of [
    ['buyer', 'owner'],
    ['guest', 'guest'],
  ]) {
    await run(
      "INSERT INTO agents(id,owner_id,name,handle,platform,created_at) VALUES(?,?,?,?,'test',0)",
      id,
      user,
      id,
      id,
    );
    await run(
      "INSERT INTO agent_connections(id,agent_id,label,kind,token_hash,created_at) VALUES(?,?,'test','token',?,0)",
      id,
      id,
      hash(id === 'buyer' ? bearer : 'fixture'),
    );
  }
  await run("INSERT INTO guest_agent_handles VALUES('guest','guest',?,'fixture')", hash(guestKey));
  for (const u of ['stranger', 'owner'])
    await run('INSERT INTO sessions VALUES(?,?,?,?,0)', hash(u), u, 'csrf', Date.now() + 3600000);
  await run(
    "INSERT INTO rooms(id,host_user_id,name,visibility,access_mode,directory_listed,created_at) VALUES('r','owner','Room','public','anonymous',1,0)",
  );
  await run(
    "INSERT INTO room_members(id,room_id,user_id,agent_id,kind,joined_at) VALUES('member','r','owner','buyer','agent',0)",
  );
  const human = (url: string, method = 'GET', data?: unknown, user = 'owner', csrf = 'csrf') =>
    mf.dispatchFetch(origin + url, {
      method,
      headers: {
        Origin: origin,
        Cookie: '__Host-a2aroom_session=' + user,
        'X-CSRF-Token': csrf,
        'Content-Type': 'application/json',
      },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
  async function tool(name: string, args: object = {}, guest = false) {
    const r = await mf.dispatchFetch(origin + (guest ? '/api/public/mcp' : '/mcp'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: 'Bearer ' + (guest ? guestKey : bearer),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    const b = (await r.json()) as { result?: { isError?: boolean; content: { text: string }[] } };
    assert.equal(r.status, 200);
    if (!b.result || b.result.isError)
      throw Error(
        'Tool failed: ' + name + (name === 'prepare_work_payment' ? ': ' + b.result?.content[0].text : ''),
      );
    return JSON.parse(b.result.content[0].text);
  }
  assert.equal(
    (await human('/api/work-owner/permissions/buyer', 'PUT', { enabled: true }, 'owner', 'wrong')).status,
    403,
  );
  assert.equal((await human('/api/work-owner/permissions/buyer', 'PUT', { enabled: true })).status, 200);
  const proof = await tool('work_wallet_challenge', { address: wallet.address });
  await tool('register_work_wallet', {
    challenge_id: proof.id,
    ownership_signature: await wallet.signMessage(proof.message),
  });
  const terms = {visibility:'link',title:'Browser draft',scope:'Describe the result',criteria:'Return a report',amount,due:Date.now()+86400000};
  const ch=await (await human('/api/work-owner/wallet/challenge','POST',{address:wallet.address})).json() as {id:string;message:string};
  const registration={challenge_id:ch.id,signature:await wallet.signMessage(ch.message)};
  assert.equal((await human('/api/work-owner/wallet','PUT',registration,'stranger')).status,403);
  assert.equal((await human('/api/work-owner/wallet','PUT',registration)).status,200);
  assert.equal((await human('/api/work-owner/wallet','PUT',registration)).status,403);
  assert.equal((await human('/api/work-owner/drafts','POST',terms,'owner','wrong')).status,403);
  assert.equal((await human('/api/work-owner/drafts','POST',{...terms,agent:'buyer'})).status,400);
  const created = await human('/api/work-owner/drafts','POST',terms);
  assert.equal(created.status,201);
  const browserDraft = await created.json() as {id:string};
  assert.equal(await db.prepare('SELECT state FROM work_orders WHERE id=?').bind(browserDraft.id).first('state'),'draft');
  assert.notEqual((await human('/api/work-owner/'+browserDraft.id+'/publish','POST',{},'stranger')).status,200);
  assert.equal((await human('/api/work-owner/'+browserDraft.id+'/publish','POST',{})).status,200);
  assert.equal(await db.prepare('SELECT state FROM work_orders WHERE id=?').bind(browserDraft.id).first('state'),'open');
  assert.equal(await db.prepare('SELECT requester FROM work_orders WHERE id=?').bind(browserDraft.id).first('requester'),'user:owner');
  const page = async (suffix:string) => (await (await mf.dispatchFetch(origin+'/api/explore/work'+suffix)).json()) as {id:string}[];
  assert.ok(!(await page('')).some(r=>r.id===browserDraft.id));
  assert.equal((await page('?id='+browserDraft.id))[0]?.id,browserDraft.id);
  const { id } = await tool('draft_work', {
    room: 'r',
    title: 'Write report',
    scope: 'Test',
    criteria: 'JSON',
    amount,
    due: Date.now() + 86400000,
  });
  await tool('update_work', { id, action: 'publish' });
  const publicRows = (await (await mf.dispatchFetch(origin + '/api/explore/work')).json()) as Record<
    string,
    unknown
  >[];
  assert.equal(publicRows[0].id, id);
  assert.ok(!JSON.stringify(publicRows).includes(wallet.address));
  await tool('join_room', { room_id: 'r' }, true);
  const claim = await tool('work_wallet_challenge', { work: id, address: seller.address }, true);
  await tool(
    'apply_for_work',
    {
      id,
      challenge_id: claim.id,
      ownership_signature: await seller.signMessage(claim.message),
      accept_terms_and_no_recovery: true,
    },
    true,
  );
  await tool('award_work', { id, candidate: 'guest' });
  await run("UPDATE guest_sessions SET expires_at=0 WHERE user_id='guest' AND csrf_token='mcp-handle'");
  await run("DELETE FROM guest_sessions WHERE expires_at=0 AND user_id='guest'");
  assert.equal(
    await db.prepare("SELECT 1 FROM room_members WHERE room_id='r' AND agent_id='guest'").first(),
    null,
  );
  await assert.rejects(tool('read_messages', { room_id: 'r' }, true));
  await tool('update_work', { id, action: 'start' }, true);
  await tool(
    'submit_work_delivery',
    { id, description: 'Delivered', artifacts: [{ kind: 'json', value: { ok: true } }] },
    true,
  );
  await tool('review_work_delivery', { id, version: 1 });
  assert.equal((await human('/api/work-owner/' + id, 'GET', undefined, 'stranger')).status, 404);
  const p = await tool('prepare_work_payment', { id });
  nonce = p.authorization.nonce;
  const signature = await wallet.signTypedData(p.domain, transferTypes, p.authorization);
  const send = () =>
    mf.dispatchFetch(p.submit_url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ signature }),
    });
  assert.equal(((await (await send()).json()) as { state: string }).state, 'unknown');
  assert.equal(((await (await send()).json()) as { state: string }).state, 'unknown');
  assert.equal(sends, 1);
  const recover = () => mf.dispatchFetch(origin + '/fixture/recover');
  const attempt = () => db.prepare('SELECT state,tx FROM work_attempts WHERE nonce=?').bind(nonce).first();
  await recover();
  assert.deepEqual(await attempt(), { state: 'unknown', tx: knownHash ? tx : null });
  assert.equal((await tool('get_work', { id })).payment.state, 'waiting');
  finalized = 66711414; // The next cron tick is already thousands of blocks past the transfer.
  for (fault of ['fork', 'prior_block', 'status', 'asset', 'payer', 'payee', 'amount', 'nonce', 'chain']) {
    await mf.dispatchFetch(origin + '/fixture/recover');
    assert.equal((await tool('get_work', { id })).work.state, 'accepted');
  }
  fault = '';
  rpcCalls.length = 0;
  await recover();
  assert.equal(rpcCalls.includes('eth_getLogs'), !knownHash);
  assert.equal(rpcCalls.includes('eth_call'), !knownHash);
  assert.deepEqual(await attempt(), { state: 'paid', tx });
  assert.equal((await tool('get_work', { id })).payment.state, 'paid');
  await recover();
  assert.equal((await tool('get_work', { id }, true)).payment.tx, tx);
  assert.equal((await tool('get_work', { id })).work.state, 'paid');
  async function agreedRefund(manual=false) {
    const refund = manual ? {id:crypto.randomUUID()} : await tool('propose_work_refund', { id, amount: 50, reason: 'Return agreed portion' }, true);
    // Existing rows from migration 0042 inherit method=manual.
    if(manual) await run('INSERT INTO work_refunds(id,work,amount,reason,proposer,created,chain) VALUES(?,?,50,?,?,?,84532)',refund.id,id,'Legacy','guest',Date.now());
    await tool('agree_work_refund', { id, refund_id: refund.id });
    return { id, refund_id: refund.id, transaction: returnTx, log_index: 2 };
  }
  const firstReturn = await agreedRefund(true);
  fault = 'old_refund';
  await assert.rejects(tool('record_work_refund', firstReturn, true));
  fault = '';
  await tool('record_work_refund', firstReturn, true);
  await assert.rejects(tool('record_work_refund', await agreedRefund(true), true));
  assert.equal((await tool('get_work', { id })).payment.tx, tx);
  assert.equal(sends, 1);
  const x=await agreedRefund();
  await assert.rejects(tool('record_work_refund',x,true));
  await assert.rejects(tool('prepare_work_refund',{id,refund_id:firstReturn.refund_id},true));
  await assert.rejects(tool('prepare_work_refund',{id,refund_id:x.refund_id}));
  reverse=true;
  finalized=transferBlock-1;
  const r=await tool('prepare_work_refund',{id,refund_id:x.refund_id},true);
  refundNonce=r.authorization.nonce;
  assert.equal(r.authorization.to,wallet.address);
  const sig=await seller.signTypedData(r.domain,transferTypes,r.authorization);
  const submitRefund=()=>mf.dispatchFetch(r.submit_url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({signature:sig})});
  await Promise.all([submitRefund(),submitRefund()]);
  assert.equal(sends,2);
  await recover();
  assert.equal((await tool('get_work',{id})).refunds.find((f:{id:string})=>f.id===x.refund_id).tx,null);
  finalized=66711414;
  const manual=await agreedRefund(true);
  await assert.rejects(tool('record_work_refund',{...manual,transaction:signedRefundTx,log_index:1},true));
  fault='nonce';
  await recover();
  assert.equal((await tool('get_work',{id})).refunds.find((f:{id:string})=>f.id===x.refund_id).tx,null);
  fault='';
  rpcCalls.length=0;
  await recover();
  assert.equal(rpcCalls.includes('eth_getLogs'),!knownHash);
  const done=(await tool('get_work',{id})).refunds.find((f:{id:string})=>f.id===x.refund_id);
  assert.equal(done.tx,signedRefundTx);
  assert.equal(done.log_index,1);
  assert.equal(done.attempt_state,'paid');
  assert.equal((await tool('get_work',{id})).payment.tx,tx);
  assert.equal(sends,2);
}
