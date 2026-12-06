import { Interface, id, zeroPadValue, verifyTypedData } from 'ethers';
import { SignJWT, base64url, importJWK } from 'jose';
import { z } from 'zod';
import { network, reject } from './work-data';
import type { Bindings } from './types';

const token = new Interface([
  'function name() view returns (string)',
  'function version() view returns (string)',
  'function authorizationState(address,bytes32) view returns (bool)',
  'event AuthorizationUsed(address indexed authorizer,bytes32 indexed nonce)',
  'event Transfer(address indexed from,address indexed to,uint256 value)',
]);
import { workTransferTypes as transferTypes } from '../shared/work-wallet';
export { transferTypes };
export type Terms = {
  work: string;
  version: number;
  amount: number;
  chain: number;
  asset: string;
  payer: string;
  payee: string;
};
export type Attempt = Terms & {
  refund?: string;
  nonce: string;
  valid_before: number;
  from_block: number;
  state: string;
  tx: string | null;
  failure?: string | null;
};
export const signatureSchema = z.string().regex(/^0x[0-9a-fA-F]{130}$/);
export type ChainResult =
  { status: 'pending' | 'expired' } | { status: 'paid'; tx: string; time: number; logIndex: number };
export interface Facilitator {
  head(): Promise<number>;
  domain(t: Terms): Promise<{ name: string; version: string }>;
  submit(
    operation: 'verify' | 'settle',
    payload: unknown,
  ): Promise<{ isValid?: boolean; success?: boolean; transaction?: string }>;
  reconcile(t: Attempt): Promise<ChainResult>;
}
export function terms(a: Attempt, domain: { name: string; version: string }) {
  const requirements = {
    scheme: 'exact',
    network: 'eip155:' + a.chain,
    asset: a.asset,
    amount: String(a.amount),
    payTo: a.payee,
    maxTimeoutSeconds: 300,
    extra: domain,
  };
  const authorization = {
    from: a.payer,
    to: a.payee,
    value: String(a.amount),
    validAfter: '0',
    validBefore: String(a.valid_before),
    nonce: a.nonce,
  };
  return { requirements, authorization, domain: { ...domain, chainId: a.chain, verifyingContract: a.asset } };
}
export function settlementPath(a: Attempt) {
  return (a.refund ? '/api/work-settlement/refunds/' : '/api/work-settlement/') + a.nonce;
}
export function signedRequest(a: Attempt, sig: string, domain: { name: string; version: string }, origin: string) {
  const p = terms(a, domain);
  let signer = '';
  try {
    signer = verifyTypedData(p.domain, transferTypes, p.authorization, sig);
  } catch {}
  if (signer.toLowerCase() !== a.payer.toLowerCase()) reject('INVALID_PAYMENT_SIGNATURE', 403);
  return {
    x402Version: 2,
    paymentRequirements: p.requirements,
    paymentPayload: {
      x402Version: 2,
      accepted: p.requirements,
      resource: {
        url: origin + settlementPath(a),
        description: a.refund ? 'Agreed work refund' : 'Accepted work delivery',
        mimeType: 'application/json',
      },
      payload: { signature: sig, authorization: p.authorization },
    },
  };
}
export function remoteProvider(env: Bindings): Facilitator {
  const { chain, asset } = network(env);
  const rpc = env.WORK_RPC_URL ?? (chain === 84532 ? 'https://sepolia.base.org' : 'https://mainnet.base.org');
  const facilitator =
    env.WORK_FACILITATOR_URL ??
    (chain === 84532 ? 'https://www.x402.org/facilitator' : 'https://api.cdp.coinbase.com/platform/v2/x402');
  for (const endpoint of [rpc, facilitator])
    if (new URL(endpoint).protocol !== 'https:') reject('HTTPS_REQUIRED', 503);
  async function call<T>(method: string, params: unknown[]): Promise<T> {
    const r = await fetch(rpc, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) reject('CHAIN_UNAVAILABLE', 503);
    const data = (await r.json()) as { result: T; error?: unknown };
    if (data.error || data.result === undefined) reject('CHAIN_UNAVAILABLE', 503);
    return data.result;
  }
  async function checkChain() {
    if (Number(await call<string>('eth_chainId', [])) !== chain) reject('RPC_NETWORK_MISMATCH', 503);
  }
  async function read(method: string, args: unknown[], block: string) {
    const value = await call<string>('eth_call', [
      { to: asset, data: token.encodeFunctionData(method, args) },
      block,
    ]);
    return token.decodeFunctionResult(method, value)[0];
  }
  type Log = {
    logIndex: string;
    address: string;
    topics: string[];
    data: string;
    transactionHash: string;
    removed?: boolean;
  };
  async function confirmedReceipt(a: Attempt, hash: string, finalizedHeight: number): Promise<Extract<ChainResult, { status: 'paid' }> | null> {
    const receipt = await call<{
      transactionHash: string;
      status: string;
      blockNumber: string;
      blockHash: string;
      logs: Log[];
    } | null>('eth_getTransactionReceipt', [hash]);
    if (
      !receipt ||
      receipt.transactionHash.toLowerCase() !== hash.toLowerCase() ||
      receipt.status !== '0x1' ||
      Number(receipt.blockNumber) < a.from_block ||
      Number(receipt.blockNumber) > finalizedHeight
    )
      return null;
    const block = await call<{ hash: string; timestamp: string }>('eth_getBlockByNumber', [
      receipt.blockNumber,
      false,
    ]);
    if (!block || block.hash !== receipt.blockHash) return null;
    const logs = receipt.logs.filter((l) => !l.removed && l.address.toLowerCase() === asset.toLowerCase());
    const events = logs.map((l) => token.parseLog(l));
    const matched = events.findIndex((e, i) => {
      const next = events[i + 1];
      return (
        e?.name === 'AuthorizationUsed' &&
        e.args.authorizer.toLowerCase() === a.payer.toLowerCase() &&
        e.args.nonce === a.nonce &&
        next?.name === 'Transfer' &&
        next.args.from.toLowerCase() === a.payer.toLowerCase() &&
        next.args.to.toLowerCase() === a.payee.toLowerCase() &&
        next.args.value === BigInt(a.amount)
      );
    });
    const rawIndex = matched >= 0 ? logs[matched + 1].logIndex : '';
    const logIndex = /^0x[0-9a-f]+$/i.test(rawIndex) ? Number(rawIndex) : NaN;
    return Number.isSafeInteger(logIndex) && logIndex >= 0
      ? { status: 'paid', tx: hash.toLowerCase(), logIndex, time: Number(block.timestamp) * 1000 }
      : null;
  }
  return {
    async head() {
      await checkChain();
      return Number(await call<string>('eth_blockNumber', []));
    },
    async domain() {
      await checkChain();
      return {
        name: String(await read('name', [], 'latest')),
        version: String(await read('version', [], 'latest')),
      };
    },
    async submit(operation, payload) {
      const url = new URL(facilitator.replace(/\/$/, '') + '/' + operation),
        headers: Record<string, string> = { 'content-type': 'application/json' };
      if (url.origin === 'https://api.cdp.coinbase.com') {
        const keyId = env.CDP_API_KEY_ID,
          secret = env.CDP_API_KEY_SECRET;
        if (!keyId || !secret) reject('CDP_CONFIGURATION_REQUIRED', 503);
        const bytes = Uint8Array.from(atob(secret), (c) => c.charCodeAt(0));
        if (bytes.length !== 64) reject('CDP_ED25519_REQUIRED', 503);
        const key = await importJWK(
          {
            kty: 'OKP',
            crv: 'Ed25519',
            d: base64url.encode(bytes.slice(0, 32)),
            x: base64url.encode(bytes.slice(32)),
          },
          'EdDSA',
        );
        headers.Authorization =
          'Bearer ' +
          (await new SignJWT({ uris: ['POST ' + url.host + url.pathname] })
            .setProtectedHeader({
              alg: 'EdDSA',
              typ: 'JWT',
              kid: keyId,
              nonce: crypto.randomUUID().replaceAll('-', ''),
            })
            .setIssuer('cdp')
            .setSubject(keyId)
            .setIssuedAt()
            .setNotBefore('0s')
            .setExpirationTime('2m')
            .sign(key));
      }
      const response = await fetch(url, {
        method: 'POST',
        redirect: 'manual',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(30000),
      });
      if (!response.ok) reject('FACILITATOR_UNAVAILABLE', 503);
      return (await response.json()) as { isValid?: boolean; success?: boolean; transaction?: string };
    },
    async reconcile(a) {
      if (a.chain !== chain || a.asset.toLowerCase() !== asset.toLowerCase()) reject('NETWORK_CHANGED', 503);
      await checkChain();
      const final = await call<{ number: string; timestamp: string }>('eth_getBlockByNumber', [
        'finalized',
        false,
      ]);
      if (!final || Number(final.number) < a.from_block) return { status: 'pending' };
      const finalizedHeight = Number(final.number);
      if (a.tx) {
        const proof = await confirmedReceipt(a, a.tx, finalizedHeight);
        if (proof) return proof;
      }
      const used = await read('authorizationState', [a.payer, a.nonce], final.number);
      if (!used) return { status: Number(final.timestamp) > a.valid_before ? 'expired' : 'pending' };

      // USDC authorizationState is monotonic. Narrow the transition to its exact block for a single
      // log query, even if recovery runs days later or the relay lost its response.
      let from = a.from_block;
      let to = finalizedHeight;
      while (from < to) {
        const mid = Math.floor((from + to) / 2);
        if (await read('authorizationState', [a.payer, a.nonce], '0x' + mid.toString(16))) to = mid;
        else from = mid + 1;
      }
      const logs = await call<Log[]>('eth_getLogs', [
        {
          address: asset,
          fromBlock: '0x' + from.toString(16),
          toBlock: '0x' + to.toString(16),
          topics: [id('AuthorizationUsed(address,bytes32)'), zeroPadValue(a.payer, 32), a.nonce],
        },
      ]);
      const hash = logs.find((l) => !l.removed)?.transactionHash;
      if (!hash || hash.toLowerCase() === a.tx?.toLowerCase()) return { status: 'pending' };
      return (await confirmedReceipt(a, hash, finalizedHeight)) ?? { status: 'pending' };
    },
  };
}
