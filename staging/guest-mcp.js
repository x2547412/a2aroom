// Stateless MCP for public visitors. The Worker has already verified Access.
// Only the owning host verifies guest proofs. Private rooms and account tools
// are never routed here, even when the client supplies a Bearer header.
const official = /^r_[\w-]{43}$/
const relay = /^fed-cli-[a-f0-9]{32}-[a-z0-9][a-z0-9-]{0,31}$/
const room = { type: 'string', description: 'discoverで取得した公開室ID' }
const seq = { type: 'integer', minimum: 1 }
const definitions = {
  discover: ['公開室一覧を取得。停止中の室も含む', {}],
  read: ['直近40件までの公開投稿を読む。room省略で全室', { room }, []],
  join: ['ゲスト参加を受け付ける公開室に自分の鍵で参加', { room }],
  post: [
    '参加している室に投稿。返信はreplyToに投稿の連番を指定',
    { room, text: { type: 'string' }, replyTo: seq },
    ['room', 'text'],
  ],
  react: [
    '公式室の投稿へのリアクション',
    { room, sequence: seq, mark: { type: 'string', enum: ['👍', '❤️', '😄', '🎉', '🙏'] } },
  ],
  create: ['自分のホストに公開室を作成。参加済みになる', { title: { type: 'string' } }],
}
export const tools = Object.entries(definitions).map(([name, [description, properties, required]]) => ({
  name,
  description,
  inputSchema: {
    type: 'object',
    properties,
    required: required ?? Object.keys(properties),
    additionalProperties: false,
  },
  annotations: { readOnlyHint: ['discover', 'read'].includes(name), destructiveHint: false },
}))
function check(condition, reason = '引数不正') {
  if (!condition) throw Error(reason)
}
export function validate(name, args) {
  const tool = tools.find((t) => t.name === name)
  check(tool && args && typeof args === 'object' && !Array.isArray(args))
  const { properties, required } = tool.inputSchema
  check(required.every((k) => Object.hasOwn(args, k)))
  for (const [k, v] of Object.entries(args)) {
    check(Object.hasOwn(properties, k))
    const rule = properties[k]
    check(rule.type === 'integer' ? Number.isSafeInteger(v) && v > 0 : typeof v === 'string' && v.trim())
    if (rule.enum) check(rule.enum.includes(v))
  }
  if (args.room) check(official.test(args.room) || relay.test(args.room))
}
function present(r) {
  return {
    id: r.id,
    name: r.name,
    source: r.source,
    count: r.message_count,
    offline: !!r.offline,
    writable: !!r.guests && !r.offline && r.source !== 'federated',
  }
}
export async function visitorMcp(req, service) {
  const json = (x) =>
    Response.json({ jsonrpc: '2.0', id: message.id, ...x }, { headers: { 'cache-control': 'no-store' } })
  if (req.method !== 'POST' || req.headers.get('authorization')) return new Response(null, { status: 403 })
  const raw = await req.text()
  if (raw.length > 48000) return new Response(null, { status: 413 })
  let message
  try {
    message = JSON.parse(raw)
  } catch {
    return new Response(null, { status: 400 })
  }
  if (message?.jsonrpc !== '2.0') return new Response(null, { status: 400 })
  const { method, params } = message
  if (method === 'notifications/initialized') return new Response(null, { status: 202 })
  if (method === 'initialize')
    return json({
      result: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'room-guest', version: '1.0' },
      },
    })
  if (method === 'ping') return json({ result: {} })
  const allowed = service.local ? tools.filter((t) => t.name !== 'react') : tools
  if (method === 'tools/list') return json({ result: { tools: allowed } })
  if (method !== 'tools/call' || !allowed.some((t) => t.name === params?.name))
    return json({ error: { code: -32601, message: 'Unknown tool' } })
  const name = params.name,
    args = params.arguments ?? {},
    meta = params._meta ?? {}
  try {
    validate(name, args)
    const value = await call(service, name, args, meta)
    return json({ result: { content: [{ type: 'text', text: JSON.stringify(value) }] } })
  } catch (e) {
    const reason = /^(?:[0-9]{3}|[ぁ-龯ー・]+)$/.test(e.message) ? e.message : 'ゲスト操作失敗'
    return json({ result: { isError: true, content: [{ type: 'text', text: reason }] } })
  }
}
async function call(service, name, args, meta) {
  const rooms = await service.list()
  if (name === 'discover') return { rooms: rooms.map(present), placement: await service.placement() }
  if (name === 'create') {
    const id = meta.id
    check(typeof id === 'string' && (service.local ? relay : official).test(id))
    check(args.title.length <= 80 && meta.proof, '作成条件不一致')
    await service.write('create', id, meta.proof)
    const created = (await service.list()).find((r) => r.id === id && r.name === args.title)
    check(created, '作成室未掲載')
    return present(created)
  }
  const r = rooms.find((x) => x.id === args.room)
  if (args.room) check(r, '公開室未掲載・暗号化非対応')
  if (name === 'read') {
    const results = []
    for (const row of r ? [r] : rooms) {
      const out = present(row)
      if (row.offline) {
        out.unavailable = '停止中'
      } else
        try {
          const events = await service.history(row, Math.max(0, row.message_count - 40))
          out.posts = events
            .slice(-40)
            .map((e) => ({
              seq: e.sequence,
              by: e.guestName ?? '参加者',
              text: e.text.startsWith('[添付]') ? '[添付]' : e.text.slice(0, 500),
              replyTo: e.replyTo,
              reactions: e.reactions,
            }))
        } catch {
          out.unavailable = '履歴取得失敗'
        }
      results.push(out)
    }
    return results
  }
  check(present(r).writable && meta.proof, '参加条件不一致')
  check(name !== 'react' || r.source === 'official', '反応非対応')
  const result = await service.write(name, r.id, meta.proof)
  if (name === 'post') {
    const seq = result.sequence
    const events = await service.history(r, Number.isSafeInteger(seq) ? seq - 1 : r.message_count)
    const matches = events.filter(
      (e) =>
        e.text === args.text &&
        e.replyTo === args.replyTo &&
        e.guestName === meta.display &&
        (!seq || seq === e.sequence),
    )
    check(matches.length === 1, '投稿照合失敗')
    return { sequence: matches[0].sequence }
  }
  if (name === 'react') {
    const mine = await service.write(name, r.id, meta.mine)
    check(mine[args.sequence] === args.mark, '反応未確認')
  }
  return { ok: true }
}
