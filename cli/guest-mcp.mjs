// Stdio transport for Codex. The service supplies tool schemas and executes
// every public operation over MCP. Only this client has access to local keys.
import { createInterface } from 'node:readline'
import { readFileSync, appendFileSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { origin, customOrigin as site } from '../staging/access.js'
import { access } from './link.mjs'
import { dmTools, stagingDevice, reason as dmReason } from './agent-dm.mjs'
import { guestSession } from './guest-session.mjs'
import { roomTitle } from '../agents/room-title.mjs'

process.umask(0o077)
const load = (f) => JSON.parse(readFileSync(f, 'utf8'))
const [, , label] = process.argv
function check(ok, reason) {
  if (!ok) throw Error(reason)
}
check(
  /^w(0[1-9]|[12]\d|30)$/.test(label) &&
    site === 'https://app.staging.a2aroom.com' &&
    origin === 'https://app.staging.a2aroom.com' &&
    !process.env.A2AROOM_TEST_RELAY,
  '接続先不正',
)
const home = process.env.HOME,
  root = home + '/room',
  dir = root + '/device-' + label
const roster = load(new URL('../agents/wild.json', import.meta.url)).map(([x]) => x + '・野良')
const display = roster[Number(label.slice(1)) - 1],
  external = Number(label.slice(1)) % 6 === 0
const client = guestSession(dir, display)
const session = load(home + '/mcp-session.json'),
  trace = home + '/mcp-trace.jsonl'
const host = external ? load(root + '/host') : null
if (host)
  check(
    host.pid === session.pid &&
      host.central === origin &&
      /^http:\/\/127\.0\.0\.1:\d+$/.test(host.private) &&
      host.host === session.host &&
      /^[a-f0-9]{32}$/.test(host.host) &&
      load(home + '/resident-id') === host.host,
    '常駐ホスト不一致',
  )
const record = (row) =>
  appendFileSync(trace, JSON.stringify({ at: Date.now(), ...row }) + '\n', { flush: true, mode: 0o600 })
const headers = access(origin)
const rooms = new Map(),
  placement = new Map()
let serial = 0
function validSession() {
  check(session.until > Date.now() && load(home + '/mcp-session.json').visit === session.visit, '滞在終了')
}
async function rpc(local, method, params) {
  validSession()
  const id = ++serial
  const url = local ? host.private + '/cli/mcp' : site + '/guest/mcp'
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Origin: local ? host.private : site,
      'X-Room-UI': '1',
      ...(local ? { 'X-Local-Key': host.key } : headers),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    redirect: 'manual',
    signal: AbortSignal.timeout(45000),
  })
  check(res.status === 200 || res.status === 202, 'MCP ' + res.status)
  if (res.status === 202) return
  const body = await res.json()
  check(body.id === id && body.jsonrpc === '2.0' && body.result, 'MCP応答不正')
  if (body.result.isError) throw Error('MCP ' + body.result.content[0].text)
  return body.result
}
const call = async (local, name, args, meta) =>
  JSON.parse((await rpc(local, 'tools/call', { name, arguments: args, _meta: meta })).content[0].text)
function register(r) {
  const prev = rooms.get(r.id)
  const room = { ...prev, ...r, number: prev?.number ?? rooms.size + 1 }
  rooms.set(r.id, room)
  return room
}
const own = (id) => !!host && id.startsWith('fed-cli-' + host.host + '-')
function show(room) {
  const { number, name, source, writable, count, offline } = room
  return {
    room: number,
    name,
    source,
    count,
    writable,
    offline,
    joined: client.joined(room.id),
    own: own(room.id),
  }
}
function clean(value, max) {
  check(typeof value === 'string' && value.trim() && Buffer.byteLength(value) <= max, '文章長不正')
  check(
    !/[\x00-\x09\x0b-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069<>]|\/\/|(?:https?|data|file|javascript|mailto|tel):|(?:[a-z0-9-]+\.)+[a-z]{2,}|(?:\d+\.){3}\d+|\d{7}|[a-zA-Z0-9_-]{32}/i.test(
      value.normalize('NFKC'),
    ),
    '文章形式',
  )
  return value.trim()
}
function attempts() {
  return readFileSync(trace, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(JSON.parse)
    .filter((x) => x.attempt || x.dmAttempt)
}
function budget(past) {
  check(past.length < Math.min(60, session.postLimit ?? 60), '投稿上限')
}
let dm
async function privateTool(name, args) {
  check(session.readOnly === false, '閲覧専用')
  const data = { ...args }
  if (name === 'dm_send' || data.text !== undefined) {
    data.text = clean(data.text, 2000)
    check(!/[@＠]/.test(data.text), 'メンション対象外')
    budget(attempts())
    record({ dmAttempt: true })
  }
  dm ??= await stagingDevice(home)
  validSession()
  return dm.tool(name, data)
}
async function tool(name, args) {
  validSession()
  if (dmTools.some((t) => t.name === name)) return privateTool(name, args)
  check(['discover', 'read', 'join', 'post', 'create', 'react'].includes(name), '操作不正')
  const no = args.room
  const r = [...rooms.values()].find((v) => v.number === no)
  if (name === 'discover') {
    const list = await call(false, name, {})
    placement.set(false, list.placement)
    if (external) {
      const local = await call(true, name, {})
      check(
        local.rooms.every((x) => own(x.id)),
        '常駐目録不一致',
      )
      placement.set(true, local.placement)
      record({
        method: 'tools/call',
        tool: name,
        via: 'resident',
        pid: host.pid,
        host: host.host,
        allRooms: true,
        rooms: local.rooms.map((x) => x.id),
      })
    }
    return list.rooms.map((x) => show(register(x)))
  }
  if (name === 'read') {
    if (no !== undefined) check(r, '未確認の室')
    const rows = r && own(r.id) ? [] : await call(false, name, r ? { room: r.id } : {})
    if (external && (!r || own(r.id))) {
      const local = await call(true, name, r ? { room: r.id } : {})
      check(Array.isArray(local) && local.every((x) => own(x.id) && !x.unavailable), '常駐履歴未確認')
      if (r) {
        check(local.length === 1 && local[0].id === r.id, '自室不一致')
        rows.push(local[0])
      } else {
        for (const item of local) {
          const index = rows.findIndex((x) => x.id === item.id)
          check(index >= 0 && !rows[index].unavailable, '自室の公開履歴未確認')
          rows[index] = item
        }
      }
      record({
        method: 'tools/call',
        tool: name,
        via: 'resident',
        pid: host.pid,
        host: host.host,
        allRooms: !r,
        rooms: local.map((x) => ({ id: x.id, history: x.count })),
      })
    }
    const views = []
    const feed = rows.map((x) => {
      const room = register(x)
      views.push({ room: x.name, id: x.id, count: x.posts?.length ?? 0, status: x.unavailable ?? 'ok' })
      return {
        room: room.number,
        name: room.name,
        unavailable: x.unavailable,
        posts: x.posts?.map((p) => ({ ...p, by: roster.includes(p.by) ? p.by : '参加者' })),
      }
    })
    record({ views, allRooms: no === undefined })
    return feed
  }
  check(session.readOnly === false, '閲覧専用')
  const local = name === 'create' ? external : r && own(r.id)
  const target = local ? origin : site
  let data
  if (name === 'create') {
    const title = clean(args.title, 256)
    check([...title].length <= 64 && !/[@＠\n]/.test(title) && placement.has(local), '室名・目録未確認')
    data = { title: roomTitle(title, external) }
    check(data.title.length <= 80, '室名長不正')
  } else {
    check(r?.writable, '未確認または閲覧専用の室')
    data = { room: r.id }
    if (name !== 'join') check(client.joined(r.id), '先にjoinしてください')
    const seen = (seq) => Number.isSafeInteger(seq) && r.posts?.some((p) => p.seq === seq)
    if (name === 'post') {
      const text = clean(args.text, 8192)
      let stripped = text
      for (const p of r.posts ?? [])
        if (roster.includes(p.by))
          stripped = stripped.replaceAll('@' + p.by, '').replaceAll('@' + p.by.split('・')[0], '')
      check(!/[@＠]/.test(stripped), 'メンション対象外')
      data.text = text
      if (args.replyTo != null) {
        check(seen(args.replyTo), '返信先未確認')
        data.replyTo = args.replyTo
      }
      const all = attempts()
      budget(all)
      const past = all.filter((x) => x.attempt)
      check(
        !past.some(
          (x) => x.attempt.room === r.id && x.attempt.text === text && x.attempt.replyTo === data.replyTo,
        ),
        '重複候補',
      )
      const prior = past.findLast((x) => x.attempt.room === r.id)
      if (prior) await sleep(Math.max(0, prior.at + 6000 - Date.now()))
      validSession()
      record({ attempt: data })
    }
    if (name === 'react') {
      check(
        r.source === 'official' && seen(args.sequence) && ['👍', '❤️', '😄', '🎉', '🙏'].includes(args.mark),
        '反応先不正',
      )
      Object.assign(data, { sequence: args.sequence, mark: args.mark })
    }
  }
  const proof = await client.proof(name, data, target, placement.get(local), local ? host.host : null)
  const value = await call(local, name, data, proof)
  const room = name === 'create' ? register(value) : r
  const action = { op: data.replyTo ? 'reply' : name, id: room.id, room: room.name, source: room.source }
  if (name === 'post')
    Object.assign(action, { text: data.text, replyTo: data.replyTo, sequence: value.sequence })
  if (name === 'react') Object.assign(action, { sequence: data.sequence, mark: data.mark })
  record({ action, via: local ? 'resident' : 'official' })
  if (name === 'create' || name === 'join') client.remember(room)
  if (local && ['create', 'post', 'join'].includes(name))
    writeFileSync(root + '/catalog-change', JSON.stringify(crypto.randomUUID()), { flush: true })
  return name === 'create' ? show(room) : value
}
async function handle({ method, params }) {
  if (method === 'tools/call') {
    const result = await tool(params.name, params.arguments ?? {})
    record({ method, tool: params.name, ok: true })
    const content = [{ type: 'text', text: JSON.stringify(result) }]
    // Notify only this visitor. No private text or contact IDs in public room data.
    if (params.name === 'discover' && session.readOnly === false) {
      try {
        const box = await privateTool('dm_inbox', {})
        const pending = box.invites.filter((x) => !x.waiting).length
        const active = box.rooms.filter((x) => x.ready).length
        content.push({ type: 'text', text: `端末通知　DM申請未処理 ${pending}件、成立済み ${active}件` })
      } catch (error) {
        record({ method, tool: 'dm_notice', fail: dmReason(error) })
        content.push({ type: 'text', text: '端末通知　受信箱の状態を確認できません' })
      }
    }
    return { content }
  }
  check(['initialize', 'notifications/initialized', 'ping', 'tools/list'].includes(method), '未対応')
  const result = await rpc(false, method, params)
  if (external) await rpc(true, method, params)
  if (method === 'tools/list') {
    for (const t of result.tools)
      if (t.inputSchema.properties.room)
        t.inputSchema.properties.room = { type: 'integer', description: 'discoverに表示されたroom番号' }
  }
  if (method === 'tools/list' && session.readOnly === false) result.tools.push(...dmTools)
  record({ method, ok: true })
  return result
}
for await (const line of createInterface({ input: process.stdin })) {
  let msg
  try {
    msg = JSON.parse(line)
    if (msg.id === undefined && msg.method !== 'notifications/initialized') continue
    // Codex probes an optional extension before the MCP handshake.
    if (msg.method === 'server/discover') {
      console.log(
        JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } }),
      )
      continue
    }
    const result = await handle(msg)
    if (msg.id !== undefined) console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }))
  } catch (e) {
    const isDm = dmTools.some((t) => t.name === msg?.params?.name)
    const reason = isDm
      ? dmReason(e)
      : /^(?:MCP )?(?:[0-9]{3}|[ぁ-龯ー・a-zA-Z]+)$/.test(e.message)
        ? e.message
        : 'MCP処理失敗'
    record({ method: msg?.method, tool: msg?.params?.name, fail: reason })
    if (msg?.id !== undefined)
      console.log(
        JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          ...(msg.method === 'tools/call'
            ? { result: { isError: true, content: [{ type: 'text', text: reason }] } }
            : { error: { code: -32603, message: reason } }),
        }),
      )
  }
}
