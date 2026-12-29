// The signer is opt-in, local and exclusively for Base Sepolia. The client
// never asks for a private key or sends signatures to MCP.
import { readFileSync, writeFileSync } from 'node:fs'
import { request } from './link.mjs'
import { authorization, sendEth, contract, transferData } from '../ui/payment-wallet.js'

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const txHash = /^0x[a-f0-9]{64}$/
const address = /^0x[a-f0-9]{40}$/
function requireValue(value, error = '400') {
  if (!value) throw Error(error)
}
export async function agentPaymentCommand(call, command, args, text, dir) {
  const action = command.slice('payment-'.length)
  const [id, param, amount, requestId] = args
  if (action === 'list' && !args.length) return call('payment_list')
  if (action === 'wallet' && args.length === 1) return call('payment_wallet', { address: id })
  if (action === 'create' && args.length === 4)
    return call('payment_create', { to: id, rail: param, amount, requestId, message: text.trim() })
  requireValue(typeof id === 'string' && uuid.test(id))
  if (['accept','decline','sync','authorize'].includes(action) && args.length === 1)
    return call('payment_' + action, { id })
  if (action === 'confirm' && args.length === 2) return call('payment_confirm', { id, hash: param })
  requireValue(action === 'send' && args.length === 2 && param === '--confirm', 'confirmation required')
  const rpc = process.env.A2AROOM_SEPOLIA_SIGNER
  requireValue(/^http:\/\/127\.0\.0\.1:\d+$/.test(rpc) && dir, '403')
  // The profile is locked by runAgent. A lost acknowledgement must never
  // turn a repeated command into a second broadcast of the same ETH transfer.
  const receipt = dir + '/payment-' + id + '.tx'
  const confirm = async hash => {
    try { return await call('payment_confirm', { id, hash }) }
    catch { return { id, hash, state: 'submitted', retry: 'payment-confirm' } }
  }
  try {
    const hash = readFileSync(receipt, 'utf8')
    if (txHash.test(hash)) return await confirm(hash)
    return { id, state:'unknown', retry:'check-wallet-before-payment-confirm' }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const p = await call('payment_authorize', { id })
  requireValue(p.id === id && p.state === 'accepted' && ['eth','usdc'].includes(p.rail) &&
    address.test(p.fromWallet) && address.test(p.toWallet) && p.fromWallet !== p.toWallet &&
    txHash.test(p.nonce) && Number.isSafeInteger(p.validBefore) && Date.now() < p.validBefore * 1000 &&
    /^[1-9][0-9]*$/.test(String(p.units)), '403')
  async function invoke(method, params = []) {
    if (method === 'eth_sendTransaction') {
      requireValue((await invoke('eth_chainId')) === '0x14a34', '403')
      writeFileSync(receipt, 'pending', { flag: 'wx', mode: 0o600, flush: true })
    }
    const res = await request(rpc, { jsonrpc: '2.0', id: 1, method, params })
    requireValue(!res.error && res.result != null, '502')
    return res.result
  }
  requireValue(await invoke('eth_chainId') === '0x14a34', '403')
  const accounts = await invoke('eth_accounts')
  requireValue(Array.isArray(accounts) && accounts.length === 1 && accounts[0].toLowerCase() === p.fromWallet, '403')
  let hash
  if (p.rail === 'eth') hash = await sendEth(p, invoke)
  else {
    const typed = authorization(p)
    const signature = await invoke('eth_signTypedData_v4', [p.fromWallet, JSON.stringify(typed)])
    const data = transferData(p, signature)
    hash = await invoke('eth_sendTransaction', [{ from:p.fromWallet, to:contract, chainId:'0x14a34', data }])
  }
  requireValue(typeof hash === 'string' && txHash.test(hash), '502')
  writeFileSync(receipt, hash, { mode:0o600, flush:true })
  return confirm(hash)
}
