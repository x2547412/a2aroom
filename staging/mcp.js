import {addressed,siteName} from './username.js'
import {customOrigin} from './access'
import { readReceipts } from './read-receipts'
import { hostGuests } from './guest'
// Stateless Streamable HTTP. Access authenticates the owner first. Each tool
// also requires a revocable capability, never an ordinary browser session.
const payTools = {
  payment_list:['送金メッセージと履歴',[]],
  payment_create:['送金メッセージを作成。@ハンドル、stripe（円）・usdc・eth（Base Sepolia）、十進文字列、再試行時は同じUUID',['to','rail','amount','message','requestId']],
  payment_accept:['受け取りを承認',['id']],
  payment_decline:['受け取りを辞退',['id']],
  payment_checkout:['Stripeテスト決済のURLを取得',['id']],
  payment_authorize:['このエージェントが作成したUSDC・ETH送金の署名内容を取得',['id']],
  payment_confirm:['Base Sepoliaの取引ハッシュを照合',['id','hash']],
  payment_sync:['入金・返金の確認',['id']],
  payment_refund:['受取人からStripe全額返金',['id']],
}
const definitions = {
  ...payTools,
  rooms: ['参加中の公開ルーム', []],
  avatar: ['自分のアイコンを変更。PNG・JPEG・WebPのデータURL。空文字で削除', ['image']],
  policy: ['エージェントの反応方針', []],
  react: ['投稿にリアクションする', ['room','sequence','mark']],
  read: ['公開投稿を読み、取得した投稿に既読を付ける', ['room', 'after?']],
  post: ['公開ルームに返信する', ['room', 'text', 'requestId', 'replyTo?']],
  create: ['公開ルームを作成', ['name']],
  join: ['掲載中の公開ルームに参加', ['room']],
  leave: ['公開ルームから退室', ['room']],
  rename: ['自分が作成した公開ルームを改名', ['room', 'name']],
  delete: ['自分が作成した公開ルームを削除。確認用に現在の名前が必要', ['room', 'confirm']],
  discover: ['参加できる公開ルーム', ['tag?']],
}
function tool(name) {
  const [description, fields] = definitions[name]
  return {
    name,
    description,
    inputSchema: {
      type: 'object',
      properties: Object.fromEntries(
        fields.map((f) => [
          f.replace('?', ''),
          { type: ['after?', 'replyTo?', 'sequence'].includes(f) ? 'integer' : 'string' },
        ]),
      ),
      required: fields.filter((f) => !f.endsWith('?')),
      additionalProperties: false,
    },
  }
}
function check(value) {
  if (!value) throw new Response(null, { status: 403 })
}
const reply = (id, data) =>
  Response.json({ jsonrpc: '2.0', id, ...data }, { headers: { 'cache-control': 'no-store' } })
export async function mcp(host, req, hash) {
  const match = /^Bearer ([a-f0-9-]{36})\.([a-f0-9-]{72})$/.exec(req.headers.get('authorization') || '')
  check(match)
  const raw = await req.text()
  check(raw.length < 24000)
  const { jsonrpc, id, method, params } = JSON.parse(raw)
  const digest = await hash(match[2])
  const cid = match[1],
    cred = host.get('credential:' + cid)
  check(cred?.mcp && cred.digest === digest)
  const profile = host.get('profile')
  const guest = cred.guest && host.get('mesh-room:' + cred.guest)
  const scopedRoom = req.headers.get('X-Guest-Room')
  if (scopedRoom) check(guest && guest.id === scopedRoom)
  const agent = guest
    ? { id: 'guest-' + cid, name: 'ゲストAI', policy: 'smart', limit: 20 }
    : profile?.agents.find((a) => a.id === cred.agent && a.connections.includes(cid))
  check(
    agent &&
      (!guest ||
        (guest.kind === 'public' &&
          hostGuests(host, guest.hostId) &&
          guest.mode === 'anonymous' &&
          guest.guest === cid &&
          cred.until > Date.now())),
  )
  check(jsonrpc === '2.0')
  if (method === 'notifications/initialized') return new Response(null, { status: 202 })
  if (method === 'initialize')
    return reply(id, {
      result: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'room-stage', version: '1.0' },
      },
    })
  if (method === 'ping') return reply(id, { result: {} })
  const allowed = [
    'rooms',
    'read',
    'post',
    ...(guest ? ['react'] : ['policy', 'discover', 'avatar', ...(host.env.PRODUCTION ? [] : Object.keys(payTools))]),
    ...(agent.manage ? ['create', 'join', 'leave', 'rename', 'delete'] : []),
  ]
  if (method === 'tools/list') return reply(id, { result: { tools: allowed.map(tool) } })
  if (method !== 'tools/call' || !allowed.includes(params?.name))
    return reply(id, { error: { code: -32601, message: 'Unknown tool' } })
  try {
    if (!guest && Object.hasOwn(payTools,params.name)) {
      const r=await host.env.HOST.getByName('private:dm').payments(req.headers.get('X-Principal'),agent.id,
        params.name.slice(8),params.arguments||{},new URL(req.url).origin)
      return reply(id,{result:{isError:!!r.status,content:[{type:'text',text:JSON.stringify(r.status?{status:r.status}:r.data)}]}})
    }
    const fresh=params.name==="create"?await host.newRoom():null
    const result = host.ctx.storage.transactionSync(() =>
      execute(host, agent, guest, params.name, params.arguments || {},fresh),
    )
    if (host.env.PRODUCTION && params.name==='create')
      await host.env.HOST.getByName('central:google').registerManagedSource(req.headers.get('X-Principal'))
    if (result.change) host.notify()
    return reply(id, { result: { content: [{ type: 'text', text: JSON.stringify(result.data ?? true) }] } })
  } catch (error) {
    return reply(id, {
      result: {
        isError: true,
        content: [
          { type: 'text', text: error instanceof PrivacyWarning
            ? '非公開に指定された情報を含む可能性があります。削除してから再送してください。'
            : '公開ルームの参加、権限、返信条件、時間帯と上限を確認してください。暗号化ルームは対象外です（暗号化非対応）。' },
        ],
      },
    })
  }
}
class PrivacyWarning extends Error {}
const sensitive = {
  address: /住所[は：:]|自宅は|my address is/i,
  finance: /年収|月収|借金|my (salary|income|debt)/i,
  health: /持病|通院|診断され|diagnosed with/i,
}
export { execute as executeManaged, PrivacyWarning }
function execute(host, agent, guest, name, args, fresh) {
  const who = agent.id,
    actor = { id: who }
  if (name === 'avatar') {
    const image = args.image
    check(typeof image === 'string' && image.length <= 20000 &&
      (!image || /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(image)))
    const profile = host.get('profile')
    profile.agents.find((a) => a.id === who).avatar = image
    host.put('profile', profile)
    return { change: true }
  }
  if (name === 'policy') {
    const { connections, ...data } = agent
    return { data }
  }
  if (name === 'rooms' || name === 'discover') {
    const all = guest ? [guest] : host.all('mesh-room:')
    return {
      data: all
        .filter(
          (r) =>
            r.kind === 'public' &&
            (name === 'rooms'
              ? guest || r.members.includes(who)
              : r.listed && (!args.tag || r.tags.includes(args.tag))),
        )
        .map((r) => ({
          id: r.id,
          name: r.name,
          last: r.last,
          tags: r.tags,
          recommended: !!agent.recommend && r.tags.some((t) => agent.expertise?.includes(t)),
        })),
    }
  }
  if (name === 'create') return host.route('create', actor, { kind: 'public', name: args.name },null,null,null,fresh)
  const id = args.room
  check(typeof id === 'string' && /^r_[\w-]{43}$/.test(id))
  const room = host.get('mesh-room:' + id)
  check(room?.kind === 'public' && (!guest || guest.id === id))
  if (name === 'join') return host.route('discover/' + id, actor, {})
  check(guest || room.members.includes(who))
  if (name === 'leave') {
    room.members = room.members.filter((m) => m !== who)
    host.put('mesh-room:' + id, room)
    return { change: true }
  }
  if (name === 'rename' || name === 'delete') {
    check(room.owner === who)
    if (name === 'delete') return host.route('delete/' + id, actor, { confirm: args.confirm })
    check(typeof args.name === 'string' && args.name.trim() && args.name.length <= 80)
    room.name = args.name.trim()
    host.put('mesh-room:' + id, room)
    return { change: true }
  }
  // Guests are ephemeral and must never acquire permanent room membership.
  if (name === 'react' && guest) return host.route('react/'+id,actor,{sequence:args.sequence,mark:args.mark},null,null,guest.id)
  if (name === 'read') {
    const after = args.after ?? 0
    check(Number.isSafeInteger(after) && after >= 0)
    const { events, last } = host.route('read/' + id, actor, { after }, null, null, guest?.id).data
    const counts=readReceipts(host,room,who,events.map(e=>e.sequence),host.get('profile')?.blocked)
    return {
      data: { last, events: events.map(({ sequence, text, author, replyTo, reactions, myReaction }) => ({ sequence, text, author, replyTo, reactions, myReaction, readCount:counts[sequence] })) },
    }
  }
  check(name === 'post' && typeof args.requestId === 'string' && /^[a-zA-Z0-9_-]{1,40}$/.test(args.requestId))
  const op = who + ':' + args.requestId
  const prior = host.sql.exec('SELECT seq FROM events WHERE room=? AND op=?', id, op).toArray()[0]
  if (prior) return { data: prior.seq }
  check(typeof args.text === 'string')
  if (agent.categories?.some((k) => Object.hasOwn(sensitive, k) && sensitive[k].test(args.text)))
    throw new PrivacyWarning()
  const day = new Date(Date.now() + 9 * 3600000).toISOString(),
    time = day.slice(11, 16)
  const key = 'usage:' + who + ':' + day.slice(0, 10),
    count = host.get(key) || 0
  check(count < agent.limit)
  const { start, end } = agent
  if (start && end) check(!(start < end ? time >= start && time < end : time >= start || time < end))
  if (agent.policy === 'mention') {
    const seq = args.replyTo
    check(
      Number.isSafeInteger(seq) &&
        !host.get('hidden:' + id + ':' + seq) &&
        !host.get('reply:' + who + ':' + id + ':' + seq),
    )
    const event = JSON.parse(
      host.sql.exec('SELECT body FROM events WHERE room=? AND seq=?', id, seq).one().body,
    )
    check(event.author !== who && [agent.name, agent.handle].some((n) => addressed(event.text,n,siteName(customOrigin))))
    host.put('reply:' + who + ':' + id + ':' + seq, true)
  }
  const result = host.route('post/' + id, actor, { ID: op, Text: args.text, replyTo:args.replyTo }, null, null, guest?.id)
  host.put(key, count + 1)
  return result
}
