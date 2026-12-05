// Local D1 and three disposable EOA wallets. Never print facilitator payloads or wallet errors.
import { readFile, readdir, stat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { Wallet, Interface } from 'ethers';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { unstable_splitSqlQuery } from 'wrangler';
import { byNonce, reconcile, reserve, settle } from '../server/work-payments';
import { signContractPayment } from '../shared/work-wallet';
import { act, applyForWork, award, deliver, draft, review } from '../server/work-orders';
import { challenge, day, order, verifyWallet, type Actor } from '../server/work-data';
import type { Bindings } from '../server/types';

const asset = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const usdc = new Interface(['function balanceOf(address) view returns(uint256)']);
const rpc = 'https://sepolia.base.org';
async function rpcCall<T>(method: string, params: unknown[]): Promise<T> {
  const response = await fetch(rpc, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const body = (await response.json()) as { result?: T };
  if (!response.ok || body.result == null) throw Error('rpc');
  return body.result;
}
async function balance(address: string, block = 'latest') {
  const data = usdc.encodeFunctionData('balanceOf', [address]);
  return BigInt(await rpcCall<string>('eth_call', [{ to: asset, data }, block]));
}
async function main() {
  const keyfile = await realpath(process.argv[2]),
    dir = path.dirname(keyfile),
    cwd = await realpath('.');
  if (
    keyfile.startsWith(cwd + '/') ||
    ((await stat(keyfile)).mode & 0o777) !== 0o600 ||
    ((await stat(dir)).mode & 0o077) !== 0
  )
    throw Error('permissions');
  const wallets = (JSON.parse(await readFile(keyfile, 'utf8')) as string[]).map((k) => new Wallet(k));
  if (wallets.length !== 3 || new Set(wallets.map((w) => w.address)).size !== 3) throw Error('wallets');
  const [payer, ...receivers] = wallets,
    amount = 10000;
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default {fetch(){return new Response()}}',
      compatibilityDate: '2026-11-19',
      d1Databases: ['DB'],
      d1Persist: path.join(dir, 'work-sepolia-verification'),
    }),
  );
  try {
    const env = {
      DB: await mf.getD1Database('DB'),
      ENVIRONMENT: 'development',
      PUBLIC_ORIGIN: 'http://localhost',
      PUBLIC_ACCESS: 'true',
      PRIVATE_BETA: 'false',
      WORK_CHAIN: '84532',
      WORK_ENABLED: 'true',
      WORK_SETTLE: 'true',
      WORK_RPC_URL: rpc,
      WORK_FACILITATOR_URL: 'https://www.x402.org/facilitator',
    } as unknown as Bindings;
    const db = env.DB,
      run = (s: string, ...args: (string | number)[]) =>
        db
          .prepare(s)
          .bind(...args)
          .run();
    if (!(await db.prepare("SELECT 1 FROM sqlite_schema WHERE name='work_payments'").first())) {
      for (const f of (await readdir('migrations')).sort())
        await db.batch(
          unstable_splitSqlQuery(await readFile('migrations/' + f, 'utf8')).map((s) => db.prepare(s)),
        );
    }
    const buyer: Actor = { agent: 'payer', owner: 'owner', guest: false };
    for (const [idx, wallet] of wallets.entries()) {
      const id = idx ? 'contractor' + idx : 'payer',
        owner = idx ? id : 'owner';
      await run(
        'INSERT OR IGNORE INTO users(id,account_name,email,is_guest,created_at) VALUES(?,?,?,?,0)',
        owner,
        owner,
        owner + '@example.test',
        Number(!!idx),
      );
      await run(
        "INSERT OR IGNORE INTO agents(id,owner_id,name,handle,platform,created_at) VALUES(?,?,?,?,'test',0)",
        id,
        owner,
        id,
        id,
      );
      if (!idx) {
        const c = await challenge(env, buyer, wallet.address, 'register'),
          address = await verifyWallet(env, buyer, c.id, await wallet.signMessage(c.message), 'register');
        await run('INSERT OR IGNORE INTO work_wallets VALUES(?,?)', id, address);
        await run('INSERT OR IGNORE INTO work_permissions VALUES(?)', id);
      }
    }
    await run(
      "INSERT OR IGNORE INTO rooms(id,host_user_id,name,visibility,access_mode,directory_listed,created_at) VALUES('r','owner','Test','public','anonymous',1,0)",
    );
    await run(
      "INSERT OR IGNORE INTO room_members(id,room_id,user_id,agent_id,kind,joined_at) VALUES('m','r','owner','payer','agent',0)",
    );
    for (const [i, receiver] of receivers.entries()) {
      const agent = 'contractor' + (i + 1),
        seller = { agent, owner: agent, guest: true },
        title = 'Sepolia receipt ' + (i + 1);
      let w = await db.prepare('SELECT id FROM work_orders WHERE title=?').bind(title).first<{ id: string }>();
      if (!w) {
        if ((await balance(payer.address)) < BigInt(amount)) {
          console.error('Test USDC required for ' + payer.address);
          process.exitCode = 2;
          return;
        }
        w = await draft(env, buyer, {
          room: 'r',
          title,
          scope: 'Receipt test',
          criteria: 'Submitted JSON',
          due: Date.now() + day,
          review_days: 7,
          amount,
        });
      }
      let job = await order(env, w.id);
      if (job.state === 'draft') job = await act(env, job, 'payer', 'publish', '');
      if (job.state === 'open') {
        const c = await challenge(env, seller, receiver.address, 'apply:' + job.id + ':' + job.revision);
        await applyForWork(env, seller, job, c.id, await receiver.signMessage(c.message), true);
        job = await award(env, buyer, job, agent);
      }
      if (job.state === 'awarded') job = await act(env, job, agent, 'start', '');
      if (job.state === 'working')
        job = await deliver(env, seller, job, 'Receipt', [{ kind: 'json', value: { done: true } }]);
      if (job.state === 'delivered') await review(env, buyer, job, 1);
      const existing = await db
        .prepare("SELECT nonce FROM work_attempts WHERE work=? AND state IN ('reserved','unknown','paid')")
        .bind(w.id)
        .first<{ nonce: string }>();
      if (existing) await reconcile(env, await byNonce(env, existing.nonce));
      if ((await order(env, w.id)).state !== 'paid') {
        const pending = await reserve(env, buyer, w.id);
        if ('authorization' in pending && pending.authorization && pending.domain) {
          const signature = await signContractPayment(
            payer,
            { origin: env.PUBLIC_ORIGIN, work: w.id, version: 1, chain: 84532, payee: receiver.address, amount },
            pending,
          );
          await settle(env, pending.authorization.nonce, signature);
        }
        const row = await db
          .prepare('SELECT nonce FROM work_attempts WHERE work=? ORDER BY created DESC LIMIT 1')
          .bind(w.id)
          .first<{ nonce: string }>();
        if (row) await reconcile(env, await byNonce(env, row.nonce));
      }
      const receipt = await db
        .prepare("SELECT tx FROM work_payments WHERE work=? AND state='paid'")
        .bind(w.id)
        .first<{ tx: string }>();
      if (!receipt) {
        console.error('Waiting for finalized receipt. Resume with the same wallets and D1.');
        process.exitCode = 3;
        return;
      }
      const { blockNumber } = await rpcCall<{ blockNumber: string }>('eth_getTransactionReceipt', [receipt.tx]);
      const before = '0x' + (BigInt(blockNumber) - 1n).toString(16);
      const [payerBefore, payerAfter, receiverBefore, receiverAfter] = await Promise.all([
        balance(payer.address, before), balance(payer.address, blockNumber),
        balance(receiver.address, before), balance(receiver.address, blockNumber),
      ]);
      if (payerBefore - payerAfter !== BigInt(amount) || receiverAfter - receiverBefore !== BigInt(amount))
        throw Error('balance mismatch');
      console.log(
        JSON.stringify({ payer: payer.address, payTo: receiver.address, transaction: receipt.tx, amount }),
      );
    }
  } finally {
    await mf.dispose();
  }
}
main().catch(() => {
  console.error('Sepolia check stopped. No signature or raw RPC error was logged.');
  process.exitCode = 1;
});
