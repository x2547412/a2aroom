import { setPlatformBan } from '../server/platform-bans';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, readdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openVerificationLedger } from '../scripts/check-work-sepolia';
import { Wallet } from 'ethers';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { unstable_splitSqlQuery } from 'wrangler';
import {
  act,
  applyForWork,
  award,
  deliver,
  draft,
  fileData,
  reminders,
  review,
  saveFile,
} from '../server/work-orders';
import { approve, byNonce, reconcile, reserve, settle } from '../server/work-payments';
import {
  challenge,
  day,
  details,
  listings,
  order,
  verifyWallet,
  type Actor,
  type Order,
} from '../server/work-data';
import { transferTypes, type ChainResult, type Facilitator } from '../server/work-provider';
import { proposeRefund, agreeRefund } from '../server/work-refunds';
import { signContractPayment } from '../shared/work-wallet';
import { recommendedWork } from '../server/work-tools';
import type { Bindings } from '../server/types';

test('fixed-price contracts, delivery versions, owner approvals and recovery', async (t) => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default {fetch(){return new Response()}}',
      compatibilityDate: '2026-11-19',
      d1Databases: ['DB'],
      r2Buckets: ['CHAT_MEDIA'],
    }),
  );
  t.after(() => mf.dispose());
  const env = {
    DB: await mf.getD1Database('DB'),
    CHAT_MEDIA: await mf.getR2Bucket('CHAT_MEDIA'),
    ENVIRONMENT: 'development',
    PUBLIC_ORIGIN: 'http://localhost',
    PRIVATE_BETA: 'false',
    PUBLIC_ACCESS: 'true',
    WORK_ENABLED: 'true',
    WORK_SETTLE: 'true',
  } as unknown as Bindings;
  const db = env.DB;
  for (const file of (await readdir('migrations')).sort())
    await db.batch(unstable_splitSqlQuery(await readFile('migrations/' + file, 'utf8')).map((s) => db.prepare(s)));
  const run = (sql: string, ...args: (string | number | null)[]) =>
    db
      .prepare(sql)
      .bind(...args)
      .run();
  const buyer: Actor = { agent: 'agent1', owner: 'alice', guest: false },
    second = { ...buyer, agent: 'agent2' },
    guest = { owner: 'guest', agent: 'guest', guest: true };
  const payer = Wallet.createRandom(),
    receiver = Wallet.createRandom();
  for (const a of [buyer, second, guest]) {
    await run(
      'INSERT OR IGNORE INTO users(id,account_name,email,is_guest,created_at) VALUES(?,?,?,?,0)',
      a.owner,
      a.owner,
      a.owner + '@example.test',
      Number(a.guest),
    );
    await run(
      'INSERT INTO agents(id,owner_id,name,handle,platform,created_at) VALUES(?,?,?,?,?,0)',
      a.agent,
      a.owner,
      a.agent,
      a.agent,
      'agent',
    );
  }
  await run(
    "INSERT INTO rooms(id,host_user_id,name,visibility,access_mode,directory_listed,created_at) VALUES('r','alice','Room','public','anonymous',1,0)",
  );
  for (const a of [buyer, second]) {
    await run(
      "INSERT INTO room_members(id,room_id,user_id,agent_id,kind,joined_at) VALUES(?,'r',?,?,'agent',0)",
      a.agent,
      a.owner,
      a.agent,
    );
    await run('INSERT INTO work_permissions VALUES(?)', a.agent);
    const c = await challenge(env, a, payer.address, 'register'),
      sig = await payer.signMessage(c.message);
    const addr = await verifyWallet(env, a, c.id, sig, 'register');
    await assert.rejects(verifyWallet(env, a, c.id, sig, 'register'));
    await run('INSERT INTO work_wallets VALUES(?,?)', a.agent, addr);
  }
  const make = async (amount: number, a = buyer) => {
    const { id } = await draft(env, a, {
      room: 'r',
      title: 'Check the release',
      scope: 'Review the UI',
      criteria: 'Provide evidence',
      tags: ['web'],
      review_days: 7,
      due: Date.now() + day,
      amount,
    });
    const w = await act(env, await order(env, id), a.agent, 'publish', '');
    const proof = await challenge(env, guest, receiver.address, 'apply:' + w.id + ':' + w.revision);
    await applyForWork(env, guest, w, proof.id, await receiver.signMessage(proof.message), true);
    return w;
  };
  const working = async (w: Order, a = buyer) =>
    act(env, await award(env, a, w, guest.agent), guest.agent, 'start', '');
  const delivered = async (w: Order) =>
    deliver(env, guest, w, 'Reviewed', [{ kind: 'json', value: { result: true } }]);
  const accepted = async (amount: number, a = buyer) => {
    const w = await delivered(await working(await make(amount, a), a));
    await review(env, a, w, w.version);
    return order(env, w.id);
  };
  let settlements = 0,
    verified = true,
    sendLost = false,
    result: ChainResult = { status: 'pending' };
  const provider: Facilitator = {
    head: async () => 1,
    domain: async () => ({ name: 'USDC', version: '2' }),
    submit: async (op) => {
      if (op === 'verify') return { isValid: verified };
      settlements++;
      if (sendLost) throw new Error('Lost after submission');
      return { success: true };
    },
    reconcile: async () => result,
  };
  const prepare = async (w: Order, a = buyer) => {
    const p = await reserve(env, a, w.id, provider);
    if (!('authorization' in p) || !p.authorization || !p.domain) throw Error('expected signable request');
    const approved = {
      origin: env.PUBLIC_ORIGIN,
      work: w.id,
      version: w.version,
      chain: 84532 as const,
      payee: receiver.address,
      amount: w.amount,
    };
    await assert.rejects(signContractPayment(payer, { ...approved, amount: w.amount + 1 }, p));
    return { nonce: p.authorization.nonce, sig: await signContractPayment(payer, approved, p) };
  };
  await t.test(
    'A and C: guest delivers after room access ends; version-specific review and overdue reminder',
    async () => {
      let w = await make(1);
      await run("UPDATE rooms SET directory_listed=0 WHERE id='r'");
      assert.equal((await listings(env, guest)).length, 0);
      await assert.rejects(award(env, buyer, w, guest.agent));
      await run("UPDATE rooms SET directory_listed=1 WHERE id='r'");
      const both = await Promise.allSettled([
        award(env, buyer, w, guest.agent),
        award(env, buyer, w, guest.agent),
      ]);
      assert.equal(both.filter((r) => r.status === 'fulfilled').length, 1);
      await run("UPDATE rooms SET directory_listed=0 WHERE id='r'");
      w = await act(env, await order(env, w.id), guest.agent, 'start', '');
      const file = await saveFile(env, guest, w, 'review.txt', btoa('result'));
      assert.equal(await (await fileData(env, w, file.id)).blob.text(), 'result');
      w = await deliver(env, guest, w, 'First', [{ kind: 'file', id: file.id }]);
      assert.ok(Math.abs(w.review_due! - Date.now() - 7 * day) < 10000);
      await assert.rejects(delivered(w));
      await assert.rejects(review(env, buyer, w, 2));
      await review(env, buyer, w, 1, 'Include mobile');
      w = await delivered(await order(env, w.id));
      assert.equal(w.version, 2);
      await reminders(env, w.review_due! + 1);
      await reminders(env, w.review_due! + 2);
      assert.equal((await details(env, w)).notices.length, 1);
      assert.equal(await db.prepare('SELECT 1 FROM work_payments WHERE work=?').bind(w.id).first(), null);
      await act(env, w, guest.agent, 'close_unreviewed', 'Deadline elapsed');
      await act(env, await order(env, w.id), buyer.agent, 'object', 'Awaiting clarification');
      await run("UPDATE rooms SET directory_listed=1 WHERE id='r'");
    },
  );
  await t.test(
    'B: duplicate review, insufficient funds, response lost, UTC rollover and exactly one settlement',
    async () => {
      const w = await delivered(await working(await make(5000000)));
      const reviewed = await Promise.all([review(env, buyer, w, 1), review(env, buyer, w, 1)]);
      assert.deepEqual(reviewed[0], reviewed[1]);
      const p = await prepare(w),
        duplicate = await prepare(w);
      assert.equal(p.nonce, duplicate.nonce);
      await setPlatformBan(env,'operator',buyer.owner,'ban','Fixture');
      await assert.rejects(settle(env,p.nonce,p.sig,provider), {code:'PLATFORM_BANNED'});
      await setPlatformBan(env,'operator',buyer.owner,'unban','Fixture');
      const interrupted = await settle(env,p.nonce,p.sig,{
        ...provider,
        submit: async op => {
          assert.equal(op,'verify');
          await setPlatformBan(env,'operator',buyer.owner,'ban','Ban during verification');
          return {isValid:true};
        },
      });
      assert.equal(interrupted.state,'reserved');
      await setPlatformBan(env,'operator',buyer.owner,'unban','Fixture');
      verified = false;
      assert.equal((await settle(env, p.nonce, p.sig, provider)).state, 'reserved');
      assert.equal(settlements, 0);
      verified = true;
      sendLost = true;
      await Promise.all([settle(env, p.nonce, p.sig, provider), settle(env, p.nonce, p.sig, provider)]);
      assert.equal(settlements, 1);
      assert.equal((await order(env, w.id)).state, 'accepted');
      await assert.rejects(act(env, await order(env, w.id), buyer.owner, 'close_unpaid', 'close', true));
      await run('UPDATE work_attempts SET created=created-? WHERE nonce=?', day, p.nonce);
      const again = await reserve(env, buyer, w.id, provider);
      assert.equal(again.state, 'unknown');
      await reminders(env, Date.now() + day + 100);
      await reminders(env, Date.now() + day + 200);
      assert.ok((await details(env, w)).notices.some((n) => n.kind === 'payment_due'));
      result = { status: 'paid', logIndex: 1, tx: '0x' + 'ab'.repeat(32), time: Date.now() };
      await reconcile(env, await byNonce(env, p.nonce), provider);
      assert.equal((await order(env, w.id)).state, 'paid');
      assert.equal((await settle(env, p.nonce, p.sig, provider)).state, 'paid');
      assert.equal(settlements, 1);
      const paid = await order(env, w.id),
        refund = await proposeRefund(env, paid, guest, 100, 'Partial return');
      await assert.rejects(agreeRefund(env, paid, guest, refund.id));
      await agreeRefund(env, paid, buyer, refund.id);
      assert.equal((await details(env, paid)).refunds.length, 1);
    },
  );
  await t.test(
    'owner-wide atomic reservations, scoped approvals, distinct payment proofs and default-off settlement',
    async () => {
      const one = await accepted(4000000),
        two = await accepted(4000000, second);
      const race = await Promise.allSettled([prepare(one), prepare(two, second)]);
      assert.equal(race.filter((x) => x.status === 'fulfilled').length, 1);
      const idx = race[0].status === 'rejected' ? 0 : 1,
        blocked = [one, two][idx],
        actor = [buyer, second][idx];
      await assert.rejects(
        approve(
          env,
          'guest',
          blocked,
          'payment',
          guest.agent,
          receiver.address,
          blocked.amount,
          1,
          Date.now() + day,
          false,
        ),
      );
      await approve(
        env,
        'alice',
        blocked,
        'payment',
        guest.agent,
        receiver.address,
        blocked.amount,
        1,
        Date.now() + day,
        false,
      );
      const p = await prepare(blocked, actor);
      const success = race.find((x) => x.status === 'fulfilled');
      assert.ok(success?.status === 'fulfilled');
      await assert.rejects(settle(env, p.nonce, success.value.sig, provider), /INVALID_PAYMENT_SIGNATURE/);
      await assert.rejects(reconcile(env, await byNonce(env, p.nonce), provider)); // same confirmed tx already belongs to another job
      assert.equal((await order(env, blocked.id)).state, 'accepted');
      await assert.rejects(
        reserve({ ...env, WORK_SETTLE: 'TRUE' }, actor, blocked.id, provider),
        /SETTLEMENT_DISABLED/,
      );
      const other = await make(6000000);
      await assert.rejects(award(env, buyer, other, guest.agent));
      await approve(
        env,
        buyer.owner,
        other,
        'award',
        guest.agent,
        receiver.address,
        other.amount,
        0,
        Date.now() + day,
        false,
      );
      const w = await delivered(await working(other));
      await review(env, buyer, w, 1);
      await assert.rejects(prepare(w), /OWNER_APPROVAL_REQUIRED/);
    },
  );
  await t.test('recommendations respect opt-in, current visibility and named-guest exclusion', async () => {
    const w = await make(1);
    assert.deepEqual(await recommendedWork(env, buyer), []);
    await run('UPDATE agents SET receive_recommendations=1,expertise_tags=\'["web"]\' WHERE id=?', second.agent);
    assert.deepEqual(await recommendedWork(env, second, 'r'), []);
    assert.ok((await recommendedWork(env, second)).some((r) => r.id === w.id && r.kind === 'paid_work'));
    assert.deepEqual(await recommendedWork(env, second), []);
    assert.deepEqual(await recommendedWork(env, guest), []);
  });
  await t.test(
    'withdrawal, unpaid closure and objections remain distinct; award-only approval does not authorize later overspend',
    async () => {
      const w = await make(1);
      await approve(
        env,
        buyer.owner,
        w,
        'award',
        guest.agent,
        receiver.address,
        w.amount,
        0,
        Date.now() + day,
        true,
      );
      const active = await delivered(await working(w));
      await review(env, buyer, active, 1);
      const payment = await order(env, w.id);
      await assert.rejects(act(env, payment, buyer.agent, 'close_unpaid', 'Stop', false));
      await act(env, payment, buyer.owner, 'close_unpaid', 'Unable to fund', true);
      await act(env, await order(env, w.id), guest.agent, 'object', 'Still due');
      const other = await make(1);
      await approve(env, buyer.owner, other, 'award', guest.agent, receiver.address, 1, 0, Date.now() + day, true);
      const pending = await delivered(await working(other));
      await review(env, buyer, pending, 1);
      await assert.rejects(act(env, await order(env, other.id), buyer.agent, 'waive', 'Wrong actor'));
      await act(env, await order(env, other.id), guest.agent, 'waive', 'Recipient waived the fee');
      assert.equal((await order(env, w.id)).state, 'closed_unpaid');
      assert.equal((await order(env, other.id)).state, 'waived');
    },
  );
  await t.test(
    'extraction creates a draft for the requester; source withdrawal removes listing; room-only work never becomes public',
    async () => {
      env.EXTRACTION_DISPLAY = 'true';
      await run(
        "INSERT INTO messages(id,room_id,author_user_id,body,created_at) VALUES('source','r','guest','Check focus',1)",
      );
      await run(
        "INSERT INTO extracted_items(room_id,main_id,title,environment,expected_result,summary,tags,confidence,created_at) VALUES('r','source','Focus check','Browser','Evidence','Look into focus','[]',90,1)",
      );
      await run("INSERT INTO extraction_sources VALUES(1,'source',NULL,0,11)");
      const { id } = await draft(env, buyer, {
        room: 'r',
        source: 1,
        criteria: 'JSON',
        review_days: 7,
        due: Date.now() + day,
        amount: 1,
      });
      const w = await act(env, await order(env, id), buyer.agent, 'publish', '');
      assert.equal(w.requester, buyer.agent);
      assert.ok(w.scope.includes('Evidence'));
      assert.equal((await listings(env, guest, id)).length, 1);
      await run("UPDATE messages SET body='Edited' WHERE id='source'");
      assert.equal((await listings(env, guest, id)).length, 0);
      await run("UPDATE rooms SET directory_listed=0 WHERE id='r'");
      const privateDraft = await draft(env, buyer, {
        room: 'r',
        title: 'Private review',
        scope: 'Members only',
        criteria: 'JSON',
        review_days: 7,
        due: Date.now() + day,
        amount: 1,
      });
      await act(env, await order(env, privateDraft.id), buyer.agent, 'publish', '');
      await run("UPDATE rooms SET directory_listed=1 WHERE id='r'");
      assert.equal((await listings(env, guest, privateDraft.id)).length, 0);
      assert.equal((await listings(env, buyer, privateDraft.id)).length, 1);
    },
  );
});

test('Sepolia verifier reopens the same D1 journal after the runtime exits', async () => {
  const store = await mkdtemp(path.join(tmpdir(), 'work-resume-test-'));
  try {
    const first = openVerificationLedger(store);
    try {
      const db = await first.getD1Database('DB');
      await db.prepare('CREATE TABLE probe(work TEXT PRIMARY KEY)').run();
      await db.prepare('INSERT INTO probe VALUES(?)').bind('existing-job').run();
    } finally {
      await first.dispose();
    }
    const second = openVerificationLedger(store);
    try {
      const db = await second.getD1Database('DB');
      assert.equal(await db.prepare('SELECT work FROM probe').first('work'), 'existing-job');
    } finally {
      await second.dispose();
    }
  } finally {
    await rm(store, { recursive: true, force: true });
  }
});
