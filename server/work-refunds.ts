import { Interface } from 'ethers';
import { network, party, reject, type Order, type Actor } from './work-data';
import type { Bindings } from './types';

export async function proposeRefund(
  env: Bindings,
  w: Order,
  a: Actor,
  amount: number,
  reason: string,
  operation?: string,
) {
  if (w.state !== 'paid' || !party(w, a) || !Number.isSafeInteger(amount) || amount <= 0)
    reject('REFUND_UNAVAILABLE');
  const id = crypto.randomUUID();
  const key = operation ?? id;
  await env.DB.prepare(
    `INSERT INTO work_refunds(id,work,amount,reason,proposer,created,chain,method,operation_id)
    SELECT ?,work,?,?,?,?,chain,'x402',? FROM work_payments WHERE work=? AND state='paid' AND tx IS NOT NULL AND amount>=?
    ON CONFLICT(work,proposer,operation_id) DO NOTHING`,
  )
    .bind(id, amount, reason, a.agent, Date.now(), key, w.id, amount)
    .run();
  const row = await env.DB.prepare(
    'SELECT id,method FROM work_refunds WHERE work=? AND proposer=? AND operation_id=? AND amount=? AND reason=?',
  )
    .bind(w.id, a.agent, key, amount, reason)
    .first<{ id: string; method: string }>();
  return row ?? reject('REFUND_UNAVAILABLE');
}
export async function agreeRefund(env: Bindings, w: Order, a: Actor, id: string) {
  if (!party(w, a) || w.state !== 'paid') reject('REFUND_UNAVAILABLE');
  await env.DB.prepare(
    `UPDATE work_refunds SET agreed_by=?,agreed_at=unixepoch() WHERE work=? AND id=? AND proposer<>? AND agreed_by IS NULL AND cancel_requested_by IS NULL
     AND amount+(SELECT coalesce(sum(amount),0) FROM work_refunds WHERE work=? AND agreed_by IS NOT NULL AND cancelled_at IS NULL)
     <=(SELECT amount FROM work_payments WHERE work=? AND state='paid' AND tx IS NOT NULL)`,
  )
    .bind(a.agent, w.id, id, a.agent, w.id, w.id)
    .run();
  const row = await env.DB.prepare(
    'SELECT method FROM work_refunds WHERE work=? AND id=? AND agreed_by=? AND cancelled_at IS NULL',
  )
    .bind(w.id, id, a.agent)
    .first<{ method: string }>();
  if (!row) reject('REFUND_UNAVAILABLE');
  return {
    id,
    agreed: true,
    method: row.method,
    next: row.method === 'manual' ? 'record_work_refund' : 'prepare_work_refund',
  };
}
export async function endRefund(env: Bindings, w: Order, a: Actor, id: string) {
  if (!party(w, a)) reject('REFUND_UNAVAILABLE', 403);
  const row = await env.DB.prepare(
    `UPDATE work_refunds SET
    cancelled_at=CASE WHEN cancel_requested_by<>? THEN coalesce(cancelled_at,unixepoch()) ELSE cancelled_at END,
    cancel_requested_by=coalesce(cancel_requested_by,?)
    WHERE work=? AND id=? AND method='x402' AND tx IS NULL
    AND NOT EXISTS(SELECT 1 FROM work_refund_attempts WHERE refund=? AND state<>'expired')
    RETURNING id,cancel_requested_by,cancelled_at`,
  )
    .bind(a.agent, a.agent, w.id, id, id)
    .first();
  return row ?? reject('REFUND_CANNOT_END');
}
export async function recordRefund(env: Bindings, w: Order, a: Actor, id: string, hash: string, index: number) {
  if (!party(w, a) || w.state !== 'paid' || network(env).chain !== w.chain) reject('REFUND_UNAVAILABLE');
  const row = await env.DB.prepare(
    `SELECT r.method,r.amount,r.agreed_at,p.payee AS sender,p.payer AS recipient FROM work_refunds r JOIN work_payments p ON p.work=r.work
      WHERE r.work=? AND r.id=? AND r.agreed_by IS NOT NULL AND r.tx IS NULL AND p.state='paid' AND p.tx IS NOT NULL
      AND p.chain=r.chain AND p.chain=? AND lower(p.asset)=lower(?)`,
  )
    .bind(w.id, id, w.chain, network(env).asset)
    .first<{ method: string; amount: number; agreed_at: number; sender:string;recipient:string }>();
  if (!row) reject('REFUND_UNAVAILABLE');
  if (row.method !== 'manual') reject('USE_PREPARE_WORK_REFUND');
  const rpc = env.WORK_RPC_URL ?? (w.chain === 84532 ? 'https://sepolia.base.org' : 'https://mainnet.base.org');
  async function call<T>(method: string, params: unknown[]): Promise<T> {
    const response = await fetch(rpc, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      redirect: 'manual',
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) reject('CHAIN_UNAVAILABLE', 503);
    const { result } = (await response.json()) as { result: T };
    if (result == null) reject('RETURN_NOT_CONFIRMED');
    return result;
  }
  if (Number(await call<string>('eth_chainId', [])) !== w.chain) reject('NETWORK_CHANGED');
  const receipt = await call<{
    transactionHash: string;
    blockHash: string;
    blockNumber: string;
    status: string;
    logs: { logIndex: string; address: string; topics: string[]; data: string }[];
  }>('eth_getTransactionReceipt', [hash]);
  const finalized = await call<{ number: string }>('eth_getBlockByNumber', ['finalized', false]);
  const block = await call<{ hash: string; timestamp: string }>('eth_getBlockByNumber', [
    receipt.blockNumber,
    false,
  ]);
  const log = receipt.logs.find((l) => Number(l.logIndex) === index);
  if (
    receipt.transactionHash.toLowerCase() !== hash.toLowerCase() ||
    receipt.status !== '0x1' ||
    block.hash !== receipt.blockHash ||
    !(Number(block.timestamp) >= row.agreed_at) ||
    Number(finalized.number) < Number(receipt.blockNumber) ||
    log?.address.toLowerCase() !== network(env).asset.toLowerCase()
  )
    reject('RETURN_NOT_CONFIRMED');
  const event = new Interface(['event Transfer(address indexed from,address indexed to,uint256 value)']).parseLog(
    log,
  );
  if (event?.args.from.toLowerCase() !== row.sender.toLowerCase() || event.args.to.toLowerCase() !== row.recipient.toLowerCase() || event.args.value !== BigInt(row.amount))
    reject('RETURN_MISMATCH');
  // An x402 authorization transfer (even for the exact same amount) is never manual evidence.
  const tx = await call<{ hash: string; from: string; to: string | null; input: string }>(
    'eth_getTransactionByHash',
    [hash],
  );
  const direct = new Interface(['function transfer(address,uint256)']).encodeFunctionData('transfer', [
    row.recipient,
    row.amount,
  ]);
  if (
    tx.hash.toLowerCase() !== hash.toLowerCase() ||
    tx.to?.toLowerCase() !== network(env).asset.toLowerCase() ||
    tx.from.toLowerCase() !== row.sender.toLowerCase() ||
    tx.input.toLowerCase() !== direct.toLowerCase()
  )
    reject('RETURN_MISMATCH');
  const saved = await env.DB.prepare(
    `UPDATE work_refunds SET tx=?,log_index=? WHERE id=? AND work=? AND tx IS NULL AND method='manual'
      AND NOT EXISTS(SELECT 1 FROM work_transfer_proofs WHERE chain=work_refunds.chain AND tx=? AND log_index IN (-1,?))`,
  )
    .bind(hash.toLowerCase(), index, id, w.id, hash.toLowerCase(), index)
    .run();
  if (!saved.meta.changes) reject('RETURN_ALREADY_RECORDED');
  return { id, tx: hash };
}
