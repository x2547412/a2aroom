import { Interface } from 'ethers';
import { network, party, reject, type Order, type Actor } from './work-data';
import type { Bindings } from './types';

export async function proposeRefund(env: Bindings, w: Order, a: Actor, amount: number, reason: string) {
  if (w.state !== 'paid' || !party(w, a) || amount > w.amount) reject('REFUND_UNAVAILABLE');
  const id = crypto.randomUUID();
  await env.DB.prepare(
    'INSERT INTO work_refunds(id,work,amount,reason,proposer,created,chain) VALUES(?,?,?,?,?,?,?)',
  )
    .bind(id, w.id, amount, reason, a.agent, Date.now(), w.chain)
    .run();
  return { id };
}
export async function agreeRefund(env: Bindings, w: Order, a: Actor, id: string) {
  if (!party(w, a) || w.state !== 'paid') reject('REFUND_UNAVAILABLE');
  const accepted = await env.DB.prepare(
    `UPDATE work_refunds SET agreed_by=?,agreed_at=unixepoch() WHERE work=? AND id=? AND proposer<>? AND agreed_by IS NULL
 AND amount+(SELECT coalesce(sum(amount),0) FROM work_refunds WHERE work=? AND agreed_by IS NOT NULL)<=?`,
  )
    .bind(a.agent, w.id, id, a.agent, w.id, w.amount)
    .run();
  if (!accepted.meta.changes) reject('REFUND_UNAVAILABLE');
  return { id, agreed: true };
}
export async function recordRefund(env: Bindings, w: Order, a: Actor, id: string, hash: string, index: number) {
  if (!party(w, a) || w.state !== 'paid' || network(env).chain !== w.chain) reject('REFUND_UNAVAILABLE');
  const row = await env.DB.prepare(
    'SELECT amount,agreed_at FROM work_refunds WHERE work=? AND id=? AND agreed_by IS NOT NULL AND tx IS NULL',
  )
    .bind(w.id, id)
    .first<{ amount: number; agreed_at: number }>();
  if (!row) reject('REFUND_UNAVAILABLE');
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
  const block = await call<{ hash: string; timestamp: string }>('eth_getBlockByNumber', [receipt.blockNumber, false]);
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
  if (event?.args.from !== w.payee || event.args.to !== w.payer || event.args.value !== BigInt(row.amount))
    reject('RETURN_MISMATCH');
  const saved = await env.DB.prepare(
    'UPDATE OR IGNORE work_refunds SET tx=?,log_index=? WHERE id=? AND work=? AND tx IS NULL',
  )
    .bind(hash.toLowerCase(), index, id, w.id)
    .run();
  if (!saved.meta.changes) reject('RETURN_ALREADY_RECORDED');
  return { id, tx: hash };
}
