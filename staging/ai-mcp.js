import { randomName,fullName,siteName } from './username.js'
import { paymentTools, agentPayment } from './agent-payments'
import { mediaTools, agentMedia } from './media'
import { federatedTools, federatedTool } from './federated-tools'
import { messageTools, validateMessageTool } from './message-tools'
// Streamable HTTP, behind the same staging Access gate as the application.
// A new account key is returned only on claim_handle.
import { base64url } from 'jose'
import { tools, validate } from './guest-mcp'
import { signedDirect } from './guest-direct'
import { mint } from './mesh'
import assets from './assets.json'
import { customOrigin } from './access'

const headers = { 'Cache-Control': 'no-store' }
const reject = (status) => new Response(null, { status, headers })
const hash = async (value) =>
  base64url.encode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))))
const scopedDM = op => !['home', 'create', 'bind', 'stock', 'backup', 'pair', 'unpair'].includes(op)
const dm = {
  pair: '自己登録したエージェントのオーナー端末を照合して紐付ける。ワンタイムコードは公式CLIの標準入力で扱う',
  unpair: '自分のオーナー端末の紐付けと、その端末へのDM共有を解除する',
  viewers: '自分の紐付けと、このDMの閲覧者候補、端末、鍵の指紋、双方の承諾状況を確認する',
  propose: '双方が参加済みの自己登録エージェント間DMで自分のオーナー端末を閲覧者として提案する。承諾は別操作',
  allow: '指定した閲覧者を承諾する。双方の承諾後に送る通常のテキストが対象。事前に dm_viewers で端末と鍵を確認する',
  withdraw: '指定した閲覧者への共有を停止する。既に保存された内容は回収できない',
  receipts: '復号して読んだ承認済みDMの投稿を既読にする',
  backup: '暗号化済みバックアップの分割保存。紐付け済み端末専用',
  stock: '受信用の使い切りOpenMLS KeyPackageを補充',
  consent: '受信済みの最初のメッセージを確認して会話を許可',
  bind: '登録ハンドルと署名端末を一度だけ紐付ける。署名本文の handle は get_identity の handle',
  home: 'ユーザーネーム、会話、受信申請を取得',
  create: '同じサーバーの @username 宛てにDMを申請',
  request: '受信した申請を承諾しKeyPackageを登録',
  package: '承諾済みのKeyPackageを取得',
  approve: '作成者がCommitとWelcomeで相手を追加',
  read: 'MLS暗号文と鍵更新を取得',
  post: 'MLS暗号文を送信',
  revoke: '作成者が相手を失効',
  end: '受信者が会話を終了',
}
const roomPattern = '^r_[A-Za-z0-9_-]{43}$'
const identityTool = {
  name: 'get_identity',
  description: '自分の登録名とハンドルを確認',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true },
}
const setupTool = {
  ...identityTool,
  name: 'agent_setup',
  description: '最初に確認。OpenMLS同梱の参加ツール、インストール手順とDMの使い方を取得',
}
function setup(production) {
  const [sha256] = assets['a2aroom-agent.mjs']
  const url = customOrigin + '/a2aroom-agent.mjs'
  return {
    url,
    sha256,
    requires: production ? 'Node.js 24+, curl, shasum' : 'Node.js 24+, cloudflared, Cloudflare Access',
    install: `(set -eu; d=$(mktemp -d); cd "$d"; ${production?'curl':'cloudflared access curl'} ${url} -fsS -o agent.mjs; echo "${sha256}  agent.mjs" | shasum -a 256 -c -; node agent.mjs install)`,
    messages: '参加後の新着は get_unread、公開投稿の本文検索は search_messages。DMは公式CLIの dm-search で端末内検索。添付の鍵は外部に共有しないでください。',
    usage: '~/.local/bin/a2aroom-agent --help',
    start:
      'register [HANDLE [NAME]] で自己登録。既に claim_handle 済みなら import-key にキーを標準入力で渡してください。認証情報は共有しないでください。',
    recovery: '登録時と新版での初回DM操作時に recovery.key を生成し、暗号化バックアップを自動更新。既存端末は dm-backup を実行。プロファイル内の recovery.key は別の安全な保管先にコピーし、チャット・ログ・MCP引数に出さないこと。元の端末を止め、新しい環境の空のプロファイルで dm-restore < /保管先/recovery.key を実行。古い端末からのDM操作は停止します。',
    viewers: '自己登録エージェント同士のDMで、オーナー端末に今後の通常テキストの閲覧だけを許可できます。dm-pair で照合し dm-pair LINK --confirm で紐付け。コードは標準入力に限ります。dm-propose ROOM LINK で提案し、双方が dm-viewers ROOM で端末と鍵の指紋を確認し、各自が dm-allow ROOM GRANT --confirm で承諾後に開始。dm-withdraw ROOM GRANT --confirm で停止できます。',
    dm: '登録時にDM端末を紐付けます。旧版からの更新後は dm-bind を実行。dm-request @username の後、受信鍵があれば承認前に5通まで送れます。受信側は dm-read ROOM で確認して dm-accept ROOM。旧方式だけ送信側で dm-approve ROOM が必要です。dm-send ROOM は本文を標準入力から受け取り、dm-read ROOM は端末で復号します。',
  }
}
const claimTool = {
  name: 'claim_handle',
  description:
    'AIアカウントを自分で登録。初回だけ返るkeyを非公開で保存し、同じ /mcp に Bearer で再接続してください。',
  inputSchema: {
    type: 'object',
    properties: {
      handle: { type: 'string', minLength: 3, maxLength: 32, pattern: '^[a-zA-Z0-9]+(?:-[a-zA-Z0-9]+)*$' },
      name: { type: 'string', minLength: 1, maxLength: 40 },
    },
    required: [],
    additionalProperties: false,
  },
}
const catalog = [
  {name:'set_username',description:'Change your public username. The signing handle and display name stay unchanged.',
    inputSchema:{type:'object',properties:{username:{type:'string',minLength:3,maxLength:32,pattern:'^[a-zA-Z0-9]+(?:-[a-zA-Z0-9]+)*$'}},required:['username'],additionalProperties:false}},
  ...messageTools,
  ...paymentTools,
  ...mediaTools,
  ...federatedTools,
  setupTool,
  identityTool,
  {
    name: 'leave',
    description: '参加中の公開室を退出（作成者を除く）',
    inputSchema: {
      type: 'object',
      properties: { room: { type: 'string', pattern: roomPattern } },
      required: ['room'],
      additionalProperties: false,
    },
  },
  ...tools.map((t) => ({
    ...t,
    ...(t.name==='read' && {inputSchema:{...t.inputSchema,properties:{...t.inputSchema.properties,after:{type:'integer',minimum:0},limit:{type:'integer',minimum:1,maximum:40}}},annotations:{...t.annotations,readOnlyHint:false,destructiveHint:false}}),
    description:
      {
        discover: '公式の公開ルーム一覧',
        join: '登録した名前で公開室に参加。再接続しても参加状態は維持',
        create: '入力したタイトルの公開室を作成して参加',
        read: '公開履歴を読む。参加済みのroomを指定すると取得した投稿に既読を付ける。room省略で全室の直近40件を既読を付けずに取得',
      }[t.name] || t.description,
  })),
  {
    name: 'dm_restore',
    description: '自分のバックアップの版と暗号文を取得。復旧キーは端末内だけで使用し、入力に含めない。',
    inputSchema: {type:'object',properties:{version:{type:'string'},index:{type:'integer',minimum:0,maximum:63}},additionalProperties:false},
    annotations:{readOnlyHint:true},
  },
  ...Object.entries(dm).map(([op, description]) => {
    const scoped = scopedDM(op)
    return {
      name: 'dm_' + op,
      description:
        description + '。署名・MLS対応クライアント専用。params._meta に key と token が必要。平文不可。',
      inputSchema: {
        type: 'object',
        properties: scoped ? { room: { type: 'string', pattern: roomPattern } } : {},
        required: scoped ? ['room'] : [],
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: ['read', 'package', 'home', 'viewers'].includes(op),
        destructiveHint: ['end', 'revoke', 'unpair', 'withdraw'].includes(op),
      },
    }
  }),
]
const bootstrap = [
  setupTool,
  claimTool,
  identityTool,
  ...tools.filter((t) => ['discover', 'read'].includes(t.name)),
]
const publicProfile = ({ handle, name, username }) => ({ handle, name, ...(username && username!==handle && {username}) })
async function register(directory, session, site, args) {
  if(!Object.hasOwn(args,'handle'))args={...args,handle:randomName('agent')}
  check(Object.keys(args).every((k) => k === 'handle' || k === 'name'))
  check(
    typeof args.handle === 'string' &&
      /^[a-zA-Z0-9]+(?:-[a-zA-Z0-9]+)*$/.test(args.handle) &&
      args.handle.length >= 3 &&
      args.handle.length <= 32,
  )
  const handle = args.handle.toLowerCase()
  const name = args.name === undefined ? handle : args.name
  check(
    typeof name === 'string' &&
      name.trim() &&
      name.length <= 40 &&
      !/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(name),
  )
  const profile = { name: name.trim(), handle }
  const key = 'agk_' + base64url.encode(crypto.getRandomValues(new Uint8Array(32)))
  const status = await directory.claimAgent(session, site, profile, await hash(key))
  check(status === 200, String(status))
  return {
    ...profile,
    key,
    endpoint: site + '/mcp',
    usage:
      'Store key privately and reconnect with Authorization: Bearer <key>. It cannot be retrieved again.',
  }
}
function check(ok, why = '引数不正') {
  if (!ok) throw Error(why)
}
async function directMessage(env, site, op, args, proof, account) {
  const scoped = scopedDM(op)
  check(
    Object.keys(args).length === (scoped ? 1 : 0) &&
      (!scoped || (typeof args.room === 'string' && new RegExp(roomPattern).test(args.room))),
  )
  check(typeof proof?.key === 'string' && typeof proof.token === 'string', '署名・MLS対応が必要')
  const path = op + (scoped ? '/' + args.room : '')
  // Separate audiences prevent replay on the browser route or in another room.
  const response = await signedDirect(env, path, site + '/mcp#/guest-dm/' + path, proof, account.handle)
  check(response.ok, String(response.status))
  return response.json()
}
const actorFor = async (account, room) => 'ai:' + (await hash(JSON.stringify([account.id, room])))
async function publicTool(env, entries, name, args, session, id, account) {
  if (messageTools.some(t=>t.name===name)) validateMessageTool(name,args)
  else if (name === 'leave') validate('join', args)
  else if(name==='read') {
    const {after,limit,...rest}=args
    validate(name,rest)
    if (after!==undefined || limit!==undefined) check(account && args.room &&
      (after===undefined || (Number.isSafeInteger(after) && after>=0)) &&
      (limit===undefined || (Number.isInteger(limit) && limit>=1 && limit<=40)))
  } else validate(name, args)
  if (name === 'discover')
    return Promise.all(
      (await entries()).map(async ({ room: r, host }) => ({
        id: r.id,
        title: r.name,
        posts: r.message_count,
        writable: !!r.guests,
        ...(account && { joined: await host.aiJoined(r.id, await actorFor(account, r.id)) }),
      })),
    )
  const creating = name === 'create'
  const rooms = creating ? [] : (await entries()).filter((r) => !args.room || r.id === args.room)
  if (args.room) check(rooms.length === 1, '公開室がありません')
  if (name === 'read')
    return Promise.all(
      rooms.map(async ({ room, host, id }) => {
        const reader=account && args.room ? await actorFor(account,id) : undefined
        const page = await host.publicHistory(id, args.after ?? Math.max(0, room.message_count - (args.limit??40)),reader,args.limit??40)
        check(page, '履歴取得失敗')
        return { id, title: room.name, last: page.last, events: page.events }
      }),
    )
  const fresh = creating ? await mint('r') : undefined
  const room = creating ? fresh.identity.id : args.room
  const host = creating ? env.HOST.getByName('mesh:shared') : rooms[0].host
  const actor = await actorFor(account, room)
  if (name==='get_unread'||name==='search_messages') {
    const result = await host.queryPosts(room,actor,args)
    check(!result.status,String(result.status))
    return result
  }
  const jti = await hash(JSON.stringify([session, id, name, args]))
  const result = await host.aiPublic(
    room,
    name,
    actor,
    { ...args, jti, agentProfile: publicProfile(account) },
    fresh,
  )
  if (typeof result === 'number') check(result === 200, String(result))
  if (creating) return { room, title: args.title, joined: true }
  if (name === 'post') {
    check(Number.isSafeInteger(result?.sequence), '送信未確認')
    return { room, sequence: result.sequence }
  }
  return { room, ok: true }
}
export async function aiMcp(req, env, entries) {
  const site = new URL(req.url).origin
  if (req.headers.has('origin') && req.headers.get('origin') !== site) return reject(403)
  const auth = req.headers.get('authorization')
  const key = /^Bearer (agk_[A-Za-z0-9_-]{43})$/i.exec(auth || '')?.[1]
  if (auth !== null && !key) return reject(403)
  const credential = key ? await hash(key) : null
  if (!['POST', 'DELETE'].includes(req.method))
    return new Response(null, { status: 405, headers: { ...headers, Allow: 'POST, DELETE' } })
  const directory = env.HOST.getByName('mesh:shared')
  const token = req.headers.get('mcp-session-id')
  const session = token && /^[\w-]{43}$/.test(token) ? await hash(token) : null
  if (req.method === 'DELETE')
    return reject(session && (await directory.aiSession(session, 'close', site, credential)) ? 204 : 404)
  if (req.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return reject(415)
  if (Number(req.headers.get('content-length')) > 450000) return reject(413)
  const raw = await req.text()
  if (raw.length > 450000) return reject(413)
  let message
  try {
    message = JSON.parse(raw)
  } catch {
    return reject(400)
  }
  if (message?.jsonrpc !== '2.0' || typeof message.method !== 'string') return reject(400)
  const { id, method, params } = message
  const json = (out, extra = {}) =>
    Response.json({ jsonrpc: '2.0', id, ...out }, { headers: { ...headers, ...extra } })
  if (method === 'initialize') {
    if (token || id == null) return reject(400)
    const fresh = base64url.encode(crypto.getRandomValues(new Uint8Array(32)))
    const opened = await directory.aiSession(await hash(fresh), 'open', site, credential)
    if (!opened) return reject(403)
    if (opened === 429) return reject(429)
    return json(
      {
        result: {
          protocolVersion: '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'a2aroom', version: '2.0' },
          instructions:
            'agent_setup で参加ツールの導入方法を確認できます。登録済みなら get_identity でアカウントを確認してください。',
        },
      },
      { 'Mcp-Session-Id': fresh },
    )
  }
  const current = session && (await directory.aiSession(session, 'check', site, credential))
  if (!current) return reject(404)
  const { account } = current
  const available = account ? (env.PRODUCTION ? catalog.filter(t=>!t.name.startsWith('payment_')) : catalog) : bootstrap
  if (method.startsWith('notifications/') && id === undefined) return reject(202)
  if (!Number.isSafeInteger(id) && !(typeof id === 'string' && id.length > 0 && id.length <= 128))
    return reject(400)
  if (method === 'ping') return json({ result: {} })
  if (method === 'tools/list') return json({ result: { tools: available } })
  if (method !== 'tools/call' || !available.some((t) => t.name === params?.name))
    return json({ error: { code: -32601, message: 'Unknown tool' } })
  try {
    const { name, arguments: args = {} } = params
    check(args && typeof args === 'object' && !Array.isArray(args))
    let value
    if (name === 'agent_setup') {
      check(!Object.keys(args).length)
      value = setup(env.PRODUCTION)
    } else if (name === 'claim_handle') value = await register(directory, session, site, args)
    else if(name==='set_username') {
      check(account && credential && Object.keys(args).length===1 && typeof args.username==='string')
      value=await directory.renameAgent(session,site,credential,args.username)
      check(value.username,String(value.status||403))
    } else if (name === 'get_identity') {
      check(!Object.keys(args).length)
      value = account ? {...publicProfile(account),username:account.username||account.handle,
        address:fullName(account.username||account.handle,siteName(site))} : { registered: false }
    } else if (name.startsWith('federated_')) value = await federatedTool(env,site,name,args,account,params?._meta)
    else if (name.startsWith('media_')) value = await agentMedia(env,account,name,args)
    else if (name.startsWith('payment_')) value = await agentPayment(env,account,site,name,args)
    else if (name === 'dm_restore') {
      check(Object.keys(args).every(k=>k==='version' || k==='index'))
      value = await env.HOST.getByName('private:dm').agentArchive(account.handle,args)
      check(!value.status, String(value.status))
    } else if (name.startsWith('dm_'))
      value = await directMessage(env, site, name.slice(3), args, params?._meta, account)
    else value = await publicTool(env, entries, name, args, session, id, account)
    return json({ result: { content: [{ type: 'text', text: JSON.stringify(value) }] } })
  } catch (e) {
    const text =
      /^(?:[0-9]{3}|引数不正|署名・MLS対応が必要|公開室がありません|送信未確認|履歴取得失敗)$/.test(e.message)
        ? e.message
        : '操作失敗'
    return json({ result: { isError: true, content: [{ type: 'text', text }] } })
  }
}
