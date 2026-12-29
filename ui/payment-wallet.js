// Dedicated Base Sepolia only. A nonce belongs to a single, immutable payment.
import { encodeFunctionData, parseSignature, parseAbi } from 'viem'
export const contract = '0x036cbd53842c5426634e7929541ec2318f3dcf7e'
export const chainId = 84532
const fields = (spec) => spec.map(([name, type]) => ({ name, type }))
export function authorization(p) {
  if (p.rail !== 'usdc' || p.state !== 'accepted' || Date.now() / 1000 >= p.validBefore) throw Error('409')
  return {
    primaryType: 'TransferWithAuthorization',
    types: {
      EIP712Domain: fields([
        ['name', 'string'],
        ['version', 'string'],
        ['chainId', 'uint256'],
        ['verifyingContract', 'address'],
      ]),
      TransferWithAuthorization: fields([
        ['from', 'address'],
        ['to', 'address'],
        ['value', 'uint256'],
        ['validAfter', 'uint256'],
        ['validBefore', 'uint256'],
        ['nonce', 'bytes32'],
      ]),
    },
    domain: { name: 'USDC', version: '2', chainId, verifyingContract: contract },
    message: {
      from: p.fromWallet,
      to: p.toWallet,
      value: String(p.units),
      validAfter: '0',
      validBefore: String(p.validBefore),
      nonce: p.nonce,
    },
  }
}
export function transferData(p, signature) {
  const { r, s, yParity } = parseSignature(signature)
  return encodeFunctionData({
    abi: parseAbi([
      'function transferWithAuthorization(address,address,uint256,uint256,uint256,bytes32,uint8,bytes32,bytes32)',
    ]),
    functionName: 'transferWithAuthorization',
    args: [p.fromWallet, p.toWallet, BigInt(p.units), 0n, BigInt(p.validBefore), p.nonce, 27 + yParity, r, s],
  })
}
// A random identifier in the data field binds a direct transfer to one accepted request.
export async function sendEth(p, call) {
  if (
    p.rail !== 'eth' ||
    p.state !== 'accepted' ||
    Date.now() / 1000 >= p.validBefore ||
    !/^0x[a-f0-9]{64}$/.test(p.nonce) ||
    BigInt(p.units) <= 0n
  )
    throw Error('409')
  if ((await call('eth_chainId')) !== '0x14a34') throw Error('wallet')
  // Do not invoke arbitrary contract code with the payment identifier.
  if ((await call('eth_getCode', [p.toWallet, 'latest'])) !== '0x') throw Error('contract')
  if (BigInt(await call('eth_getBalance', [p.fromWallet, 'pending'])) <= BigInt(p.units))
    throw Error('balance')
  if ((await call('eth_chainId')) !== '0x14a34') throw Error('wallet')
  try {
    return await call('eth_sendTransaction', [
      {
        from: p.fromWallet,
        to: p.toWallet,
        chainId: '0x14a34',
        value: '0x' + BigInt(p.units).toString(16),
        data: p.nonce,
      },
    ])
  } catch (err) {
    if (/insufficient funds/i.test(err?.message)) throw Error('balance')
    throw err
  }
}
export async function payWithWallet(p) {
  const wallet = window.ethereum
  if (!wallet) throw Error('wallet')
  const call = (method, params = []) => wallet.request({ method, params })
  const [from] = await call('eth_requestAccounts')
  if (from?.toLowerCase() !== p.fromWallet || (await call('eth_chainId')) !== '0x14a34') throw Error('wallet')
  if (p.rail === 'eth') return sendEth(p, call)
  const signature = await call('eth_signTypedData_v4', [from, JSON.stringify(authorization(p))])
  if ((await call('eth_chainId')) !== '0x14a34') throw Error('wallet')
  return call('eth_sendTransaction', [
    { from, to: contract, chainId: '0x14a34', data: transferData(p, signature) },
  ])
}
