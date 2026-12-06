// Local D1 and three disposable EOA wallets. Never print facilitator payloads or wallet errors.
import { readFile, readdir, stat, realpath, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { Wallet, Interface, formatUnits } from 'ethers';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { unstable_splitSqlQuery } from 'wrangler';
import { remoteProvider } from '../server/work-provider';
import { agreeRefund, proposeRefund } from '../server/work-refunds';
import { prepareRefund, settleRefund, recoverRefunds } from '../server/work-refund-settlement';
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
async function transferEvidence(
  direction: string,
  hash: string,
  from: string,
  to: string,
  amount: number,
  roundTrip: boolean,
) {
  const { blockNumber, status, blockHash } = await rpcCall<{
    blockNumber: string;
    status: string;
    blockHash: string;
  }>('eth_getTransactionReceipt', [hash]);
  const [final, canonical] = await Promise.all([
    rpcCall<{ number: string }>('eth_getBlockByNumber', ['finalized', false]),
    rpcCall<{ hash: string }>('eth_getBlockByNumber', [blockNumber, false]),
  ]);
  if (status !== '0x1' || BigInt(blockNumber) > BigInt(final.number) || canonical.hash !== blockHash)
    throw Error('Receipt not finalized');
  const before = '0x' + (BigInt(blockNumber) - 1n).toString(16);
  const [payerBefore, payerAfter, receiverBefore, receiverAfter] = await Promise.all([
    balance(from, before),
    balance(from, blockNumber),
    balance(to, before),
    balance(to, blockNumber),
  ]);
  if (payerBefore - payerAfter !== BigInt(amount) || receiverAfter - receiverBefore !== BigInt(amount))
    throw Error('balance mismatch');
  if (roundTrip) {
    const eth = await Promise.all(
      [from, to].flatMap((addr) => [before, blockNumber].map((b) => rpcCall<string>('eth_getBalance', [addr, b]))),
    );
    if (eth.some((v) => BigInt(v) !== 0n)) throw Error('Nonzero ETH');
  }
  console.log(
    JSON.stringify({
      payer: from,
      payTo: to,
      direction,
      transaction: hash,
      block: Number(blockNumber),
      finalized: Number(final.number),
      ...(roundTrip ? { payerETH: '0', receiverETH: '0' } : {}),
      amount: formatUnits(amount, 6),
      payerBefore: formatUnits(payerBefore, 6),
      payerAfter: formatUnits(payerAfter, 6),
      receiverBefore: formatUnits(receiverBefore, 6),
      receiverAfter: formatUnits(receiverAfter, 6),
    }),
  );
}
export function openVerificationLedger(store: string) {
  return new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default {fetch(){return new Response()}}',
      compatibilityDate: '2026-11-19',
      d1Databases: ['DB'],
      resourcePersistencePath: store,
    }),
  );
}
async function main() {
  const roundTrip = process.env.A2AROOM_SEPOLIA_ROUND_TRIP === 'true';
  const resumeOnly = process.argv[3] === '--reconcile-only';
  if (process.argv.length !== (resumeOnly ? 4 : 3)) throw Error('Invalid verification arguments');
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
  const providers = {
    x402: 'https://www.x402.org/facilitator',
    payai: 'https://facilitator.payai.network',
    cdp: 'https://api.cdp.coinbase.com/platform/v2/x402',
  } as const;
  const name = process.env.A2AROOM_SEPOLIA_FACILITATOR ?? 'payai';
  if (name !== 'x402' && name !== 'payai' && name !== 'cdp') throw Error('Unsupported test facilitator');
  if (!resumeOnly && name === 'cdp' && !(process.env.CDP_API_KEY_ID && process.env.CDP_API_KEY_SECRET)) {
    console.error('CDP selected. Owner-provided local CDP credentials are required.');
    process.exitCode = 4;
    return;
  }
  if (Number(await rpcCall<string>('eth_chainId', [])) !== 84532) throw Error('Wrong test network');
  const store = path.join(dir, roundTrip ? 'refund-round-trip-' + name : 'work-sepolia-verification');
  await mkdir(store, { recursive: true, mode: 0o700 });
  // Hold an OS-backed SQLite write lock across this run, including both network calls.
  // A second process cannot create another job while the first is signing.
  const lock = new DatabaseSync(path.join(store, 'runner.sqlite'));
  try {
    lock.exec('BEGIN IMMEDIATE');
  } catch {
    lock.close();
    console.error('Another verification process is using these wallets.');
    process.exitCode = 4;
    return;
  }
  const mf = openVerificationLedger(store);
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
      WORK_REFUND_SETTLE: String(roundTrip),
      WORK_GUEST_REFUNDS: String(roundTrip),
      WORK_GUEST_MAX_FEE_MICRO_USD: '0',
      WORK_GUEST_DAILY_FEE_MICRO_USD: '0',
      WORK_GUEST_DAILY_ATTEMPTS: '2',
      WORK_RPC_URL: rpc,
      WORK_FACILITATOR_URL: providers[name],
      ...(name === 'cdp'
        ? { CDP_API_KEY_ID: process.env.CDP_API_KEY_ID, CDP_API_KEY_SECRET: process.env.CDP_API_KEY_SECRET }
        : {}),
    } as unknown as Bindings;
    const provider = remoteProvider(env);
    const submit = provider.submit.bind(provider);
    provider.submit = async (op, payload) => {
      try {
        const result = await submit(op, payload);
        // Provider errors may contain the full signed calldata. Log fixed labels only.
        const status =
          op === 'verify' ? (result.isValid ? 'valid' : 'declined') : result.success ? 'submitted' : 'declined';
        const reason =
          'errorReason' in result && result.errorReason === 'invalid_exact_evm_transaction_failed'
            ? 'invalid_exact_evm_transaction_failed'
            : '';
        console.log(name, op, status, reason);
        return result;
      } catch (error) {
        console.error(name, op, 'unavailable');
        throw error;
      }
    };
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
    // Upgrade an existing verification ledger before using the shared outgoing budget view.
    if (!(await db.prepare("SELECT 1 FROM sqlite_schema WHERE name='work_refund_attempts'").first())) {
      await db.batch(
        unstable_splitSqlQuery(await readFile('migrations/0044_signed_refunds.sql', 'utf8')).map((s) =>
          db.prepare(s),
        ),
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
      if (roundTrip && idx) {
        await run('INSERT OR IGNORE INTO guest_agent_handles VALUES(?,?,?,?)', id, id, 'fixture-' + id, id);
        await run(
          "INSERT OR IGNORE INTO agent_connections(id,agent_id,label,kind,token_hash,created_at) VALUES(?,?,'fixture','token',?,0)",
          id,
          id,
          'fixture-connection-' + id,
        );
      }
      if (!idx && !resumeOnly) {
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
    for (const [i, receiver] of (roundTrip ? receivers.slice(0, 1) : receivers).entries()) {
      const agent = 'contractor' + (i + 1),
        seller = { agent, owner: agent, guest: true },
        title = 'Sepolia receipt ' + (i + 1);
      let w = await db.prepare('SELECT id FROM work_orders WHERE title=?').bind(title).first<{ id: string }>();
      if (resumeOnly && !w) {
        console.error(title, 'no persisted job');
        process.exitCode = 3;
        continue;
      }
      if (!w) {
        if (
          roundTrip &&
          (
            await Promise.all(
              [payer, receiver].map((w) => rpcCall<string>('eth_getBalance', [w.address, 'latest'])),
            )
          ).some((v) => BigInt(v) !== 0n)
        )
          throw Error('Test wallets must have zero ETH');
        if (!roundTrip && (await balance(receiver.address)) !== 0n) {
          console.error(
            'Recipient already funded without its original local job. Restore the ledger before resuming.',
          );
          process.exitCode = 4;
          return;
        }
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
      if (
        job.payer !== payer.address ||
        (job.payee && job.payee !== receiver.address) ||
        job.amount !== amount ||
        job.chain !== 84532
      )
        throw Error('Stored job terms differ');
      if (resumeOnly && !['accepted', 'paid'].includes(job.state)) {
        console.error(title, job.state);
        process.exitCode = 3;
        continue;
      }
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
      if (!resumeOnly && (await order(env, w.id)).state !== 'paid') {
        const pending = await reserve(env, buyer, w.id);
        if ('authorization' in pending && pending.authorization && pending.domain) {
          const signature = await signContractPayment(
            payer,
            { origin: env.PUBLIC_ORIGIN, work: w.id, version: 1, chain: 84532, payee: receiver.address, amount },
            pending,
          );
          await settle(env, pending.authorization.nonce, signature, provider);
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
        const attempt = await db
          .prepare('SELECT state,tx,failure FROM work_attempts WHERE work=? ORDER BY created DESC LIMIT 1')
          .bind(w.id)
          .first<{ state: string; tx: string | null; failure: string | null }>();
        console.error(title, attempt?.state, attempt?.failure ?? '', attempt?.tx ?? 'no transaction hash yet');
        process.exitCode = 3;
        continue;
      }
      await transferEvidence('payment', receipt.tx, payer.address, receiver.address, amount, roundTrip);
      if (roundTrip) {
        job = await order(env, w.id);
        let refund = await db
          .prepare('SELECT id,tx FROM work_refunds WHERE work=?')
          .bind(w.id)
          .first<{ id: string; tx: string | null }>();
        if (!refund && !resumeOnly) {
          const proposal = await proposeRefund(env, job, buyer, amount, 'Sepolia round trip', job.id);
          refund = { id: proposal.id, tx: null };
        }
        if (refund && !resumeOnly && !refund.tx) {
          await agreeRefund(env, job, seller, refund.id);
          const p = await prepareRefund(env, job, seller, refund.id, provider);
          if ('authorization' in p) {
            const sig = await signContractPayment(
              receiver,
              {
                origin: env.PUBLIC_ORIGIN,
                work: w.id,
                version: 1,
                chain: 84532,
                payee: payer.address,
                amount,
                refund: refund.id,
              },
              p,
            );
            await settleRefund(env, p.authorization.nonce, sig, provider);
          }
        }
        await recoverRefunds(env, provider);
        const proof = await db
          .prepare(
            `SELECT r.tx FROM work_refunds r JOIN work_refund_attempts t ON t.refund=r.id AND t.state='paid' AND t.tx=r.tx
          JOIN work_transfer_proofs e ON e.purpose='refund' AND e.reference=r.id AND e.tx=r.tx AND e.log_index=r.log_index
          WHERE r.work=? AND r.id=?`,
          )
          .bind(w.id, refund?.id ?? '')
          .first<{ tx: string }>();
        if (!proof) {
          console.log('Refund awaiting finalized evidence');
          process.exitCode = 3;
          continue;
        }
        await transferEvidence('refund', proof.tx, receiver.address, payer.address, amount, true);
      }
    }
  } finally {
    try {
      await mf.dispose();
    } finally {
      lock.close();
    }
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
  main().catch(() => {
    console.error('Sepolia check stopped. No signature or raw RPC error was logged.');
    process.exitCode = 1;
  });
