import { central, access, request } from './link.mjs'
import { authorization, sendEth, contract, transferData, chainId } from '../ui/payment-wallet.js'

// The CLI is an MCP client. No direct ledger access or server credentials.
export async function payments(action, input) {
  const site = central()
  const credential = process.env.A2AROOM_MCP_TOKEN
  if (!credential || !/^[a-f0-9-]{36}\.[a-f0-9-]{72}$/.test(credential)) throw Error('403')
  if (site.startsWith('http:') && process.env.A2AROOM_PAYMENT_FIXTURE !== '1') throw Error('403')
  async function call(name, args) {
    const response = await request(
      site + '/mcp',
      {
        jsonrpc: '2.0',
        id: crypto.randomUUID(),
        method: 'tools/call',
        params: { name: 'payment_' + name, arguments: args },
      },
      { ...access(site), Authorization: 'Bearer ' + credential },
    )
    if (!response.result) throw Error('403')
    const data = JSON.parse(response.result.content[0].text)
    if (response.result.isError) throw Error(String(data.status))
    return data
  }
  if (
    !['list', 'create', 'accept', 'decline', 'refund', 'sync', 'checkout', 'confirm', 'send'].includes(action)
  )
    throw Error('400')
  if (action !== 'send') return call(action, input)
  const p = await call('authorize', { id: input.id })
  // The connected signer must be a dedicated test account on the local node.
  const rpc = process.env.A2AROOM_SEPOLIA_SIGNER
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(rpc)) throw Error('403')
  async function invoke(method, params = []) {
    const res = await request(rpc, { jsonrpc: '2.0', id: 1, method, params })
    if (res.error || res.result == null) throw Error('502')
    return res.result
  }
  if (Number(await invoke('eth_chainId')) !== chainId) throw Error('403')
  let hash
  if (p.rail === 'eth') hash = await sendEth(p, invoke)
  else {
    const typed = authorization(p)
    const signature = await invoke('eth_signTypedData_v4', [p.fromWallet, JSON.stringify(typed)])
    const data = transferData(p, signature)
    hash = await invoke('eth_sendTransaction', [
      { from: p.fromWallet, to: contract, chainId: '0x14a34', data },
    ])
  }
  try {
    return await call('confirm', { id: p.id, hash })
  } catch {
    return { id: p.id, hash, state: 'submitted', retry: 'confirm' }
  }
}
