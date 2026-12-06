import { getAddress, type Signer } from 'ethers';

// Called inside the agent wallet. Expected terms must come from the locally approved contract.
export const workAssets = {
  8453: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
  84532: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
} as const;
export const workTransferTypes = {
  TransferWithAuthorization: [
    { name: 'from', type: 'address' },
    { name: 'to', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'validAfter', type: 'uint256' },
    { name: 'validBefore', type: 'uint256' },
    { name: 'nonce', type: 'bytes32' },
  ],
};
export type WalletContract = {
  origin: string;
  refund?: string;
  work: string;
  version: number;
  chain: 8453 | 84532;
  payee: string;
  amount: number;
};
type SigningRequest = {
  refund?: string;
  work: string;
  version: number;
  submit_url: string;
  domain: { name: string; version: string; chainId: number; verifyingContract: string };
  authorization: {
    from: string;
    to: string;
    value: string;
    validAfter: string;
    validBefore: string;
    nonce: string;
  };
};
export async function signContractPayment(signer: Signer, contract: WalletContract, request: SigningRequest) {
  const official = workAssets[contract.chain];
  const a = request.authorization,
    now = Math.floor(Date.now() / 1000),
    origin = new URL(contract.origin).origin;
  if (
    (contract.refund !== undefined && !origin.startsWith('https://') &&
      !['localhost','127.0.0.1','[::1]'].includes(new URL(origin).hostname)) ||
    request.work !== contract.work ||
    request.refund !== contract.refund ||
    request.version !== contract.version ||
    request.domain.chainId !== contract.chain ||
    getAddress(request.domain.verifyingContract) !== official ||
    getAddress(a.from) !== getAddress(await signer.getAddress()) ||
    getAddress(a.to) !== getAddress(contract.payee) ||
    !Number.isSafeInteger(contract.amount) ||
    contract.amount <= 0 ||
    a.value !== String(contract.amount) ||
    a.validAfter !== '0' ||
    !/^\d+$/.test(a.validBefore) ||
    Number(a.validBefore) <= now ||
    Number(a.validBefore) > now + 300 ||
    !/^0x[0-9a-f]{64}$/.test(a.nonce) ||
    request.submit_url !== origin + (contract.refund ? '/api/work-settlement/refunds/' : '/api/work-settlement/') + a.nonce
  ) {
    throw new Error('Wallet request differs from the approved contract');
  }
  return signer.signTypedData(request.domain, workTransferTypes, a);
}
