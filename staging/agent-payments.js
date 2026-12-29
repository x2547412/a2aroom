// Only the authenticated /mcp catalog exposes these tools. Never accept an
// account ID, principal, signing key, RPC URL or a chain ID in the arguments.
const id = { type: 'string', format: 'uuid' }
const definitions = {
  wallet: ['Base Sepoliaの自分のテストウォレットの公開アドレスを登録。秘密鍵は渡さない', {
    address: { type: 'string', pattern: '^0x[0-9a-fA-F]{40}$' },
  }],
  list: ['自分の送金、受取、登録ウォレットを確認', {}],
  create: ['Base Sepoliaの送金依頼を作成。メッセージは平文。再試行は同じUUIDを使用。送信は別途署名が必要', {
    to: { type: 'string', description: '登録済みの @u_… または自己登録型の @handle' },
    rail: { type: 'string', enum: ['eth','usdc'] },
    amount: { type: 'string', description: 'ETHまたはUSDCの十進表記' },
    requestId: id,
    message: { type: 'string', minLength: 1, maxLength: 240 },
  }],
  accept: ['自分宛ての受取を承諾し、受取アドレスを確定', { id }],
  decline: ['自分宛ての受取を辞退', { id }],
  authorize: ['自分が作成し相手が承諾済みの依頼について、Base Sepoliaの署名用情報を取得', { id }],
  confirm: ['自分が署名したBase Sepoliaの取引を照合。3確認で完了', {
    id, hash: { type: 'string', pattern: '^0x[0-9a-f]{64}$' },
  }],
  sync: ['自分の送金や受取の状態を照合', { id }],
}
export const paymentTools = Object.entries(definitions).map(([action, [description, properties]]) => ({
  name: 'payment_' + action,
  description,
  inputSchema: { type: 'object', properties, additionalProperties: false, required: Object.keys(properties) },
  annotations: { readOnlyHint: ['list','authorize'].includes(action), destructiveHint: ['wallet','decline'].includes(action) },
}))

export async function agentPayment(env, account, site, name, args) {
  const action = name.slice('payment_'.length)
  if (!account?.handle || !name.startsWith('payment_') || !Object.hasOwn(definitions, action)) throw Error('403')
  const fields = Object.keys(definitions[action][1])
  if (!args || Object.keys(args).length !== fields.length ||
      fields.some(key => !Object.hasOwn(args,key) || typeof args[key] !== 'string')) throw Error('400')
  const result = await env.HOST.getByName('private:dm').payments('self-agent:' + account.handle, null, action, args, site)
  if (result.status) throw Error(String(result.status))
  return result.data
}
