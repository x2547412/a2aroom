import { setPlatformBan } from '../server/platform-bans';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Wallet } from 'ethers';
import { unstable_splitSqlQuery } from 'wrangler';
import { openVerificationLedger } from '../scripts/check-work-sepolia';
import { agreeRefund, endRefund, proposeRefund, recordRefund } from '../server/work-refunds';
import { approveRefund, prepareRefund, recoverRefunds, settleRefund } from '../server/work-refund-settlement';
import { reserve } from '../server/work-payments';
import { order } from '../server/work-data';
import type { Bindings } from '../server/types';
import type { ChainResult, Facilitator } from '../server/work-provider';
import { signContractPayment, workAssets } from '../shared/work-wallet';

test('partial refunds, owner-wide spending and restart-safe reverse settlement', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'refund-test-'));
  let mf = openVerificationLedger(dir);
  t.after(async () => {
    await mf.dispose();
    await rm(dir, { recursive: true, force: true });
  });
  const env = {
    DB: await mf.getD1Database('DB'),
    WORK_ENABLED: 'true',
    WORK_SETTLE: 'true',
    WORK_REFUND_SETTLE: 'true',
    PUBLIC_ORIGIN: 'https://app.example.test',
  } as unknown as Bindings;
  const run = (sql: string, ...values: (string | number | null)[]) =>
    env.DB.prepare(sql)
      .bind(...values)
      .run();
  const scalar = (sql: string, ...values: (string | number | null)[]) =>
    env.DB.prepare(sql)
      .bind(...values)
      .first<number>('n');
  for (const f of (await readdir('migrations')).sort())
    await env.DB.batch(
      unstable_splitSqlQuery(await readFile(join('migrations', f), 'utf8')).map((s) => env.DB.prepare(s)),
    );
  const buyer = { agent: 'buyer', owner: 'purchaser', guest: false },
    seller = { agent: 'seller', owner: 'receiver', guest: false },
    sibling = { ...seller, agent: 'sibling' };
  const original = Wallet.createRandom(),
    returning = Wallet.createRandom();
  for (const a of [buyer, seller, sibling]) {
    await run(
      'INSERT OR IGNORE INTO users(id,account_name,email,is_guest,created_at) VALUES(?,?,?,0,0)',
      a.owner,
      a.owner,
      a.owner + '@example.test',
    );
    await run(
      "INSERT INTO agents(id,owner_id,name,handle,platform,created_at) VALUES(?,?,?,?,'test',0)",
      a.agent,
      a.owner,
      a.agent,
      a.agent,
    );
    await run('INSERT INTO work_permissions VALUES(?)', a.agent);
  }
  const tx = (i: number) => '0x' + i.toString(16).padStart(64, '0');
  let sequence = 0,
    sends = 0,
    verify = async () => true;
  let proof: ChainResult = { status: 'pending' };
  const provider: Facilitator = {
    head: async () => 1,
    domain: async () => ({ name: 'USDC', version: '2' }),
    submit: async (op) => {
      if (op === 'verify') return { isValid: await verify() };
      sends++;
      throw Error('relay response lost');
    },
    reconcile: async () => proof,
  };
  const job = async (amount: number, outgoing = false) => {
    const id = crypto.randomUUID(),
      actor = outgoing ? sibling : buyer,
      worker = outgoing ? buyer : seller,
      from = outgoing ? returning : original,
      to = outgoing ? original : returning;
    await run(
      `INSERT INTO work_orders(id,room,requester,owner,title,scope,criteria,due,amount,tags,chain,payer,state,contractor,contractor_owner,payee,version,revision,created)
      VALUES(?,'room',?,?,'title','','',0,?,'[]',84532,?,?,?,?,?,1,?,0)`,
      id,
      actor.agent,
      actor.owner,
      amount,
      from.address,
      outgoing ? 'accepted' : 'paid',
      worker.agent,
      worker.owner,
      to.address,
      id,
    );
    await run("INSERT INTO work_deliveries VALUES(?,1,?,'','[]','digest',0)", id, worker.agent);
    await run(
      `INSERT INTO work_payments(work,version,owner,chain,asset,payer,payee,amount,state,tx,paid_at)
      VALUES(?,1,?,84532,?,?,?,?,?,?,?)`,
      id,
      actor.owner,
      workAssets[84532],
      from.address,
      to.address,
      amount,
      outgoing ? 'waiting' : 'paid',
      outgoing ? null : tx(++sequence),
      outgoing ? null : Date.now(),
    );
    return order(env, id);
  };
  const w = await job(8_000_000);
  const offer = (amount: number, key?: string) => proposeRefund(env, w, buyer, amount, 'Return', key);
  const key = crypto.randomUUID(),
    first = await offer(5_000_000, key);
  assert.equal((await offer(5_000_000, key)).id, first.id);
  await assert.rejects(offer(2, key));
  const second = await offer(5_000_000);
  const race = await Promise.allSettled([first, second].map((r) => agreeRefund(env, w, seller, r.id)));
  assert.equal(race.filter((v) => v.status === 'fulfilled').length, 1);
  const refund = race[0].status === 'fulfilled' ? first.id : second.id;
  assert.equal((await agreeRefund(env, w, seller, refund)).agreed, true);
  await assert.rejects(prepareRefund({ ...env, WORK_REFUND_SETTLE: 'TRUE' }, w, seller, refund, provider));
  await assert.rejects(prepareRefund(env, w, buyer, refund, provider));
  const p = await prepareRefund(env, w, seller, refund, provider);
  if (!('authorization' in p)) assert.fail();
  const contract = {
    refund,
    origin: env.PUBLIC_ORIGIN,
    work: w.id,
    version: 1,
    chain: 84532 as const,
    payee: original.address,
    amount: 5000000,
  };
  await assert.rejects(signContractPayment(returning, { ...contract, refund: crypto.randomUUID() }, p));
  await assert.rejects(signContractPayment(original, contract, p));
  await assert.rejects(signContractPayment(returning, { ...contract, refund: undefined }, p));
  await assert.rejects(endRefund(env, w, buyer, refund));
  await assert.rejects(recordRefund(env, w, buyer, refund, tx(20), 1));
  const sig = await signContractPayment(returning, contract, p);
  await setPlatformBan(env,'operator',seller.owner,'ban','Fixture');
  await assert.rejects(settleRefund(env,p.authorization.nonce,sig,provider), {code:'PLATFORM_BANNED'});
  await setPlatformBan(env,'operator',seller.owner,'unban','Fixture');
  await Promise.all([
    settleRefund(env, p.authorization.nonce, sig, provider),
    settleRefund(env, p.authorization.nonce, sig, provider),
  ]);
  assert.equal(sends, 1);
  await run(
    'UPDATE work_refund_attempts SET created=created-86400000,valid_before=unixepoch()-600 WHERE refund=?',
    refund,
  );
  await mf.dispose();
  mf = openVerificationLedger(dir);
  env.DB = await mf.getD1Database('DB');
  await recoverRefunds({ ...env, WORK_ENABLED: 'false', WORK_REFUND_SETTLE: 'false' }, provider);
  assert.equal((await prepareRefund(env, w, seller, refund, provider)).state, 'unknown');
  const outgoing = await job(5_000_000, true);
  assert.ok('authorization' in (await reserve(env, sibling, outgoing.id, provider)));
  const extra = await job(1, true);
  await assert.rejects(reserve(env, sibling, extra.id, provider), /APPROVAL_REQUIRED/);
  const part = await offer(3_000_000);
  await agreeRefund(env, w, seller, part.id);
  await assert.rejects(prepareRefund(env, w, seller, part.id, provider), /OWNER_APPROVAL_REQUIRED/);
  const approve = (user: string, payee = original.address) =>
    approveRefund(env, user, w.id, part.id, payee, 3_000_000, Date.now() + 3600000);
  await assert.rejects(approve(buyer.owner));
  await assert.rejects(approve(seller.owner, returning.address));
  await approve(seller.owner);
  const partTerms = await prepareRefund(env, w, seller, part.id, provider);
  if (!('authorization' in partTerms)) assert.fail();
  assert.notEqual(partTerms.authorization.nonce, p.authorization.nonce);
  // This signature is valid as verification begins, but expires before the relay can be called.
  await run('UPDATE work_refund_attempts SET valid_before=unixepoch()+2 WHERE refund=?', part.id);
  const short = await prepareRefund(env, w, seller, part.id, provider);
  if (!('authorization' in short)) assert.fail();
  const shortSig = await signContractPayment(
    returning,
    { ...contract, refund: part.id, amount: 3_000_000 },
    short,
  );
  verify = async () => {
    await new Promise((r) => setTimeout(r, 2100));
    return true;
  };
  const late = await settleRefund(env, short.authorization.nonce, shortSig, provider);
  assert.equal(late.state, 'reserved');
  assert.equal(sends, 1);
  verify = async () => true;
  proof = { status: 'paid', tx: tx(200), time: Date.now(), logIndex: 1 };
  // Recover the first attempt with submission disabled, then model a different
  // nonce being offered the very same proof. The DB must reject the second claim.
  await recoverRefunds(
    { ...env, WORK_REFUND_SETTLE: 'false' },
    { ...provider, reconcile: async (a) => (a.nonce === p.authorization.nonce ? proof : { status: 'pending' }) },
  );
  await recoverRefunds({ ...env, WORK_REFUND_SETTLE: 'false' }, provider);
  assert.equal(await scalar('SELECT count(*) AS n FROM work_refunds WHERE tx=?', tx(200)), 1);
  assert.equal(await scalar('SELECT count(*) AS n FROM work_transfer_proofs WHERE tx=?', tx(200)), 1);
  assert.equal(
    await scalar("SELECT count(*) AS n FROM work_refund_attempts WHERE refund=? AND state='reserved'", part.id),
    1,
  );
  proof = { status: 'expired' };
  await recoverRefunds(env, provider);
  await assert.rejects(prepareRefund(env, w, seller, part.id, provider), /APPROVAL_REQUIRED/);
  await endRefund(env, w, buyer, part.id);
  await endRefund(env, w, seller, part.id);
  await assert.rejects(prepareRefund(env, w, seller, part.id, provider));
  const replacement = await offer(3_000_000);
  await agreeRefund(env, w, seller, replacement.id);
  assert.equal(
    await scalar("SELECT count(*) AS n FROM work_refund_attempts WHERE refund=? AND state='paid'", refund),
    1,
  );
  await t.test('per-transfer exception and submission just before expiry retain a single live nonce', async () => {
    const large = await job(6_000_000);
    const proposal = await proposeRefund(env, large, buyer, large.amount, 'Return the whole amount');
    await agreeRefund(env, large, seller, proposal.id);
    await assert.rejects(prepareRefund(env, large, seller, proposal.id, provider), /OWNER_APPROVAL/);
    await approveRefund(
      env,
      seller.owner,
      large.id,
      proposal.id,
      original.address,
      large.amount,
      Date.now() + 3600000,
    );
    const first = await prepareRefund(env, large, seller, proposal.id, provider);
    if (!('authorization' in first)) assert.fail();
    await run('UPDATE work_refund_attempts SET valid_before=unixepoch()+2 WHERE refund=?', proposal.id);
    const short = await prepareRefund(env, large, seller, proposal.id, provider);
    if (!('authorization' in short)) assert.fail();
    const sig = await signContractPayment(
      returning,
      { ...contract, work: large.id, refund: proposal.id, amount: large.amount },
      short,
    );
    let calls = 0;
    const relay = {
      ...provider,
      submit: async (op: 'verify' | 'settle') => {
        if (op === 'verify') return { isValid: true };
        calls++;
        await new Promise((r) => setTimeout(r, 2100));
        throw Error('lost response');
      },
    };
    assert.equal((await settleRefund(env, short.authorization.nonce, sig, relay)).state, 'unknown');
    assert.equal((await prepareRefund(env, large, seller, proposal.id, provider)).state, 'unknown');
    assert.equal(calls, 1);
    proof = { status: 'paid', tx: tx(201), time: Date.now(), logIndex: 1 };
    await recoverRefunds(env, provider);
    assert.equal((await prepareRefund(env, large, seller, proposal.id, provider)).state, 'paid');
  });
  await t.test('a finalized proof for another job cannot pay a second refund', async () => {
    const other = await job(1000),
      proposal = await proposeRefund(env, other, buyer, 1000, 'Refund');
    await agreeRefund(env, other, seller, proposal.id);
    await approveRefund(env, seller.owner, other.id, proposal.id, original.address, 1000, Date.now() + 3600000);
    const p = await prepareRefund(env, other, seller, proposal.id, provider);
    if (!('authorization' in p)) assert.fail();
    const sig = await signContractPayment(
      returning,
      { ...contract, work: other.id, refund: proposal.id, amount: 1000 },
      p,
    );
    await settleRefund(env, p.authorization.nonce, sig, provider);
    proof = { status: 'paid', tx: tx(201), time: Date.now(), logIndex: 1 };
    await recoverRefunds(env, provider);
    assert.equal(
      await scalar(
        "SELECT count(*) AS n FROM work_refund_attempts WHERE refund=? AND state='unknown'",
        proposal.id,
      ),
      1,
    );
    assert.equal(
      await scalar('SELECT count(*) AS n FROM work_refunds WHERE work=? AND tx IS NOT NULL', other.id),
      0,
    );
  });
  await t.test('named guest caps follow the received payment, wallet, account and sponsor budget', async () => {
    const guestEnv = {
      ...env,
      WORK_GUEST_REFUNDS: 'true',
      WORK_GUEST_DAILY_ATTEMPTS: '10',
      WORK_GUEST_MAX_FEE_MICRO_USD: '1000',
      WORK_GUEST_DAILY_FEE_MICRO_USD: '3000',
    };
    const g1 = { agent: 'guest1', owner: 'guest1', guest: true },
      g2 = { agent: 'guest2', owner: 'guest2', guest: true };
    for (const g of [g1, g2]) {
      await run(
        'INSERT INTO users(id,account_name,email,is_guest,created_at) VALUES(?,?,?,1,0)',
        g.owner,
        g.owner,
        g.owner + '@example.test',
      );
      await run(
        "INSERT INTO agents(id,owner_id,name,handle,platform,created_at) VALUES(?,?,?,?,'test',0)",
        g.agent,
        g.owner,
        g.agent,
        g.agent,
      );
      await run(
        "INSERT INTO agent_connections(id,agent_id,label,kind,token_hash,created_at) VALUES(?,?,'fixture','token',?,0)",
        g.agent,
        g.agent,
        g.agent,
      );
      await run('INSERT INTO guest_agent_handles VALUES(?,?,?,?)', g.agent, g.agent, g.agent, g.agent);
    }
    async function agreement(amount: number, g = g1, payee = returning.address, partial = amount) {
      const w = await job(amount);
      await run(
        'UPDATE work_orders SET contractor=?,contractor_owner=NULL,payee=? WHERE id=?',
        g.agent,
        payee,
        w.id,
      );
      await run('UPDATE work_payments SET payee=? WHERE work=?', payee, w.id);
      const work = await order(env, w.id),
        r = await proposeRefund(env, work, buyer, partial, 'Partial return');
      await agreeRefund(env, work, g, r.id);
      return (settings = guestEnv) => prepareRefund(settings, work, g, r.id, provider);
    }
    await assert.rejects((await agreement(5_000_001, g1, returning.address, 1))(), /GUEST_REFUND_LIMIT/);
    const first = await agreement(5_000_000);
    await assert.rejects(first({ ...guestEnv, WORK_GUEST_REFUNDS: 'false' }), /PERMISSION/);
    await assert.rejects(first({ ...guestEnv, WORK_GUEST_DAILY_FEE_MICRO_USD: '999' }), /LIMIT/);
    await assert.rejects(first({ ...guestEnv, WORK_GUEST_DAILY_ATTEMPTS: '0' }), /LIMIT/);
    const r = await first();
    if (!('authorization' in r)) assert.fail();
    await setPlatformBan(guestEnv,'operator',g1.owner,'ban','Fixture');
    await assert.rejects(settleRefund(guestEnv,r.authorization.nonce,'unused',provider), {code:'PLATFORM_BANNED'});
    await setPlatformBan(guestEnv,'operator',g1.owner,'unban','Fixture');
    const again = await first();
    if (!('authorization' in again)) assert.fail();
    assert.equal(again.authorization.nonce, r.authorization.nonce);
    assert.ok('authorization' in (await (await agreement(5_000_000))()));
    await assert.rejects((await agreement(1, g2))(), /LIMIT/); // same wallet, another handle
    await assert.rejects((await agreement(1, g1, Wallet.createRandom().address))(), /LIMIT/); // same handle, another wallet
    const third = await agreement(1, g2, Wallet.createRandom().address);
    await assert.rejects(third({ ...guestEnv, WORK_GUEST_DAILY_ATTEMPTS: '2' }), /LIMIT/);
    await assert.rejects(third({ ...guestEnv, WORK_GUEST_DAILY_FEE_MICRO_USD: '2999' }), /LIMIT/);
    assert.ok('authorization' in (await third()));
  });
});

test('0044 preserves pending and completed manual agreements and reserves historical evidence', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  try {
    for (const name of (await readdir('migrations')).sort().filter((f) => f < '0044'))
      db.exec(await readFile(join('migrations', name), 'utf8'));
    db.exec(`INSERT INTO work_orders(id,room,requester,owner,title,scope,criteria,due,amount,tags,chain,payer,revision,created)
      VALUES('work','r','buyer','owner','title','','',0,100,'[]',84532,'payer','rev',0);
      INSERT INTO work_deliveries VALUES('work',1,'seller','','[]','d',0);
      INSERT INTO work_payments VALUES('work',1,'owner',84532,'USDC','payer','payee',100,'paid','old-payment',1);
      INSERT INTO work_refunds VALUES('done','work',40,'','buyer','seller',1,0,84532,'old-return',1);
      INSERT INTO work_refunds VALUES('open','work',60,'','buyer','seller',1,0,84532,NULL,NULL);`);
    db.exec(await readFile('migrations/0044_signed_refunds.sql', 'utf8'));
    assert.deepEqual(
      db
        .prepare('SELECT method,tx FROM work_refunds ORDER BY id')
        .all()
        .map((r) => [r.method, r.tx]),
      [
        ['manual', 'old-return'],
        ['manual', null],
      ],
    );
    assert.equal(db.prepare('SELECT count(*) AS n FROM work_refund_attempts').get()?.n, 0);
    for (const tx of ['old-payment', 'old-return']) {
      assert.throws(() => db.prepare("UPDATE work_refunds SET tx=?,log_index=1 WHERE id='open'").run(tx));
      assert.equal(db.prepare("SELECT tx FROM work_refunds WHERE id='open'").get()?.tx, null);
    }
    db.exec(
      "INSERT INTO work_refunds(id,work,amount,method,reason,proposer,created,chain) VALUES('signed','work',1,'x402','','buyer',0,84532)",
    );
    assert.throws(
      () => db.exec("UPDATE work_refunds SET tx='legacy-client-write',log_index=2 WHERE id='signed'"),
      /SIGNED_REFUND_PROOF_REQUIRED/,
    );
  } finally {
    db.close();
  }
});
