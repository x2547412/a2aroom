#!/usr/bin/env node
import { SignJWT, exportJWK, generateKeyPair, importJWK } from 'jose'
import { conversation } from './conversation.mjs'
import { update, guardInstallation, UpdateError } from './update.mjs'
import { linked } from './link.mjs'
import { parseArgs } from 'node:util'
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  lstatSync,
  existsSync,
  unlinkSync,
  readdirSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { privateRoom } from '../ui/private.js'
import { initSync } from '../ui/mls/room_mls.js'

process.umask(0o077)
const root = resolve(process.env.A2AROOM_HOME || homedir() + '/.a2aroom-next')
const json = process.argv.slice(2).includes('--json')
const usage =
  'a2aroom-next cli [--profile NAME] [--json] update [status|check|prepare|apply|rollback] | host-id | mesh-status | host [--production [--mesh FILE] [--web FILE] | --staging] | web-code --web FILE --stdin | web-revoke --web FILE --stdin | create-public ID TITLE | catalog | login | rooms | discover ID | read ID | notices | post ID TEXT [--reply-to SEQUENCE] | post ID --stdin | devices | create NAME | invite ID | join ID CODE | join ID --stdin | dm DEVICE | accept ID | approve ID DEVICE | revoke ID DEVICE | logout | payment list|create|accept|decline|checkout|send|confirm|sync|refund --stdin --json'
const fail = (n) => {
  throw Error(String(n))
}
function save(path, data) {
  const tmp = path + '.' + crypto.randomUUID()
  writeFileSync(tmp, JSON.stringify(data), { mode: 0o600, flag: 'wx', flush: true })
  renameSync(tmp, path)
}
const load = (path) => JSON.parse(readFileSync(path, 'utf8'))
function output(result) {
  if (json) return console.log(JSON.stringify(result))
  // Do not let remote message text control the user's terminal.
  const plain = (value) => String(value).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '�')
  if (Array.isArray(result))
    for (const row of result)
      console.log(
        'text' in row
          ? (row.replyTo ? '  ↪ #' + row.replyTo + ' ' : '') + '#' + row.sequence + ' ' + plain(row.author) + '  ' + plain(row.text)
          : row.event ? row.event + ' ' + row.id : [
              row.id,
              row.kind,
              row.name && plain(row.name),
              row.self ? 'この端末' : '',
              row.waiting ? '承認待ち' : '',
              ...(row.pending || []).map((d) => '申請 ' + d),
            ]
              .filter(Boolean)
              .join('  '),
      )
  else
    console.log(
      Object.entries(result)
        .map(([k, v]) => k + '  ' + v)
        .join('\n'),
    )
}
async function readInput() {
  if (process.stdin.isTTY) fail(400)
  const chunks = []
  let length = 0
  for await (const chunk of process.stdin) {
    length += chunk.length
    if (length > 8192) fail(400)
    chunks.push(chunk)
  }
  try {
    return new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks))
  } catch {
    fail(400)
  }
}
async function main() {
  // Dispatch before global parsing. The offline tools take only their own
  // flags after the command, never global JSON, stdin or host options.
  const command = process.argv[2]
  if (command === 'replica-operator' || command === 'replica-approval') {
    const guard = guardInstallation()
    try {
      const args = process.argv.slice(3)
      if (command === 'replica-operator')
        return await (await import('./replica-operator.mjs')).operatorCLI(args)
      return await (await import('./replica-approval.mjs')).approvalCLI(args)
    } finally { guard?.close() }
  }
  const {
    values,
    positionals: [cmd, ...args],
  } = parseArgs({
    allowPositionals: true,
    options: {
      profile: { type: 'string', default: 'default' },
      'reply-to': { type: 'string' },
      production: { type: 'boolean' },
      mesh: { type: 'string' },
      web: { type: 'string' },
      staging: { type: 'boolean' },
      stdin: { type: 'boolean' },
      json: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  })
  if (values.help || cmd === 'help')
    return output({
      usage,
      replicas: 'replica --json list | create TITLE | read ID | join ID NAME | post ID --stdin | hide ID EVENT | remove ID MEMBER | close ID | receipt | forget EVENT',
      storageLab: 'Local test profiles only. Interactive terminal required. Place options after the command.',
      operator: 'replica-operator opening|transfer|activate|serve --room ID --work DIR --mesh FILE [--profile NAME]',
      approval: 'replica-approval intent|owner|participant --room ID --request FILE --out NEW_FILE [--profile NAME]',
      session: '端末鍵で自動接続します。login は任意です。logout 後も端末鍵は残ります。',
    })
  if (cmd === 'update') {
    if (args.length > 1 || values.profile !== 'default' || Object.keys(values).some(k => !['json','profile'].includes(k))) fail(400)
    return output(await update(root, args[0]))
  }
  if (values.mesh !== undefined && (!values.production || cmd !== 'host' || !values.mesh)) fail(400)
  if(cmd==='web-code' || cmd==='web-revoke'){
    if(!values.web || !values.stdin || values.production || values.staging || args.length || values['reply-to'])fail(400)
    mkdirSync(root,{recursive:true,mode:0o700})
    const input=JSON.parse(await readInput())
    return output((await import('./host.mjs')).controlWeb(root,resolve(values.web),cmd,input))
  }
  if(values.web!==undefined && (cmd!=='host' || !values.production || !values.web))fail(400)
  if (cmd === 'payment') {
    if (!json || args.length!==1 || (!values.stdin && args[0]!=='list')) fail(400)
    const input=values.stdin ? JSON.parse(await readInput()) : {}
    return output(await (await import('./payments.mjs')).payments(args[0],input))
  }
  const arity = {
    host: 0,
    'host-id': 0,
    'mesh-status': 0,
    replica: args.length,
    'create-public': 2,
    catalog: 0,
    login: 0,
    rooms: 0,
    discover: 1,
    read: 1,
    post: values.stdin ? 1 : 2,
    devices: 0,
    notices: 0,
    create: 1,
    invite: 1,
    join: values.stdin ? 1 : 2,
    dm: 1,
    accept: 1,
    approve: 2,
    revoke: 2,
    logout: 0,
  }
  if (
    ((values.staging || values.production) && cmd !== 'host') || (values.staging && values.production) ||
    !Object.hasOwn(arity, cmd) ||
    args.length !== arity[cmd] ||
    (values.stdin && cmd !== 'post' && cmd !== 'join' && cmd !== 'replica') ||
    !/^[a-zA-Z0-9_-]{1,40}$/.test(values.profile)
  )
    fail(400)
  const [id, arg] = args
  const reply = values['reply-to']
  if (reply !== undefined && (cmd !== 'post' || !/^[1-9]\d*$/.test(reply))) fail(400)
  if (id !== undefined && cmd !== 'create' && !/^[a-zA-Z0-9_-]{1,120}$/.test(id)) fail(400)
  mkdirSync(root, { recursive: true, mode: 0o700 })
  if (!lstatSync(root).isDirectory() || lstatSync(root).mode & 0o077) fail(403)
  if (cmd === 'host-id') return output({host:await (await import('./host.mjs')).hostID(root,save)})
  if (cmd === 'host') {
    const guard = guardInstallation()
    try {
      return await (await import('./host.mjs')).host(root, save, output, values.staging,
        values.production, values.mesh && resolve(values.mesh),values.web && resolve(values.web))
    } finally { guard?.close() }
  }
  if (!existsSync(root + '/host')) fail(503)
  const h = load(root + '/host')
  try {
    process.kill(h.pid, 0)
  } catch {
    fail(503)
  }
  if (!h.deviceProof) fail(401)
  if(cmd==='mesh-status'){
    if(h.mesh && !/^http:\/\/127\.0\.0\.1:\d+\/call$/.test(h.mesh))fail(403)
    const {request}=await import('./link.mjs')
    const routes=h.mesh ? await request(h.mesh,{action:'status'},{'X-Local-Key':h.key}) : null
    return output({officialEnabled:!!h.central&&h.official!==false,meshEnabled:!!h.mesh,...routes})
  }
  const dir = root + (h.production ? '/production-device-' : '/device-') + values.profile
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (!lstatSync(dir).isDirectory() || lstatSync(dir).mode & 0o077) fail(403)
  // An OS-backed SQLite lock is released even on process death.
  const { DatabaseSync } = await import('node:sqlite')
  const lock = new DatabaseSync(dir + '/lock')
  try {
    lock.exec('PRAGMA busy_timeout=3000; BEGIN IMMEDIATE')
    if(cmd==='replica') {
      if(!values.json || values['reply-to'])fail(400)
      const {replicaCommand}=await import('./replica-command.mjs')
      return output(await replicaCommand({h,args,dir,save,stdin:values.stdin?readInput:null}))
    }
    const file = dir + '/session'
    const keyFile = dir + '/key'
    const identity = dir + '/identity'
    for (const path of [file, keyFile, identity]) {
      const stat = lstatSync(path, { throwIfNoEntry: false })
      if (stat && (!stat.isFile() || stat.mode & 0o077)) fail(403)
    }
    const session = existsSync(file) ? load(file) : {}
    const device = existsSync(identity) ? load(identity) : {}
    async function proof(url) {
      const { kty, crv, x } = device.jwk
      return new SignJWT()
        .setProtectedHeader({ alg: 'EdDSA', typ: 'cli-session+jwt', jwk: { kty, crv, x } })
        .setSubject(device.id || session.device || '')
        .setAudience(url)
        .setIssuedAt()
        .setExpirationTime('30s')
        .setJti(crypto.randomUUID())
        .sign(await importJWK(device.jwk, 'EdDSA'))
    }
    async function call(sealed, path, body) {
      const origin = sealed ? h.private : h.portal
      if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) fail(403)
      const headers = {
        origin,
        'X-Room-UI': '1',
        'X-Room-Session': (sealed ? session.device : session.sid) || '',
      }
      if (sealed) Object.assign(headers, { 'X-Local-Key': h.key, cookie: session.cookie || '' })
      const url = origin + '/' + path
      if (sealed && path === 'login') headers['X-Device-Proof'] = await proof(url)
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(12000),
      })
      if (!res.ok) fail(res.status)
      if (sealed && path === 'login') session.cookie = res.headers.get('set-cookie').split(';')[0]
      return res.status === 204 ? true : res.json()
    }
    const publicAPI = (...args) => call(false, ...args)
    const api = (...args) => call(true, ...args)
    if (cmd === 'logout' && !existsSync(file)) return output({ loggedOut: true })
    if (!device.jwk) {
      if (existsSync(identity)) fail(401)
      const { privateKey } = await generateKeyPair('EdDSA', { extractable: true })
      device.jwk = await exportJWK(privateKey)
      save(identity, device)
    }
    if (!existsSync(keyFile)) {
      if (readdirSync(dir).some((name) => name.includes(':'))) fail(401)
      save(keyFile, Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64'))
    }
    async function connect() {
      const id = await api('login')
      if ((device.id || session.device) && id !== (device.id || session.device)) fail(401)
      device.id = session.device = id
      save(identity, device)
      save(file, session)
    }
    async function ignoreExpired(fn) {
      try {
        return await fn()
      } catch (e) {
        if (e.message !== '401') throw e
      }
    }
    if (cmd === 'logout') {
      // Bind a legacy session before discarding its only device credential.
      if (!device.id && session.device) await connect()
      if (session.cookie) await ignoreExpired(() => api('logout'))
      if (session.sid) await ignoreExpired(() => publicAPI('logout'))
      unlinkSync(file)
      return output({ loggedOut: true })
    }
    // Renew only during read-only preflight. Never replay a write or consume stdin twice.
    let connected = session.sid && (await ignoreExpired(() => publicAPI('rooms')))
    let home
    if (connected && device.id && session.cookie && session.device === device.id)
      home = await ignoreExpired(() => api('home'))
    if (!home) {
      await connect()
      home = await api('home')
    }
    if (home.me.id !== device.id) fail(401)
    if (!connected) {
      session.sid = await publicAPI('login')
      save(file, session)
      connected = await publicAPI('rooms')
    }
    if (cmd === 'notices') return output(home.notifications.items)
    if (reply && !home.rows.some(r=>r.id===id && r.kind!=='public')) fail(400)
    if (cmd === 'login') return output({ profile: values.profile, device: session.device })
    const remote = /^(stage-|fed-)/.test(id) ||
      (h.central && /^r_[\w-]{43}$/.test(id) && !home.rows.some(row => row.id === id))
    const link = (post) =>
      linked({ cmd, id, arg, post, h, dir, root, save, profile: values.profile, connected })
    if (['create-public', 'catalog'].includes(cmd) || (remote && ['read', 'discover'].includes(cmd))) {
      if (!h.central) fail(503)
      return output(await link())
    }
    if (cmd === 'discover') return output({ connected: await publicAPI('discover/' + id), id })
    if (connected.includes(id) && cmd === 'read') return output((await publicAPI('read/' + id)).messages)
    let post
    if (cmd === 'post') {
      let Text = arg
      if (values.stdin) Text = await readInput()
      if (!Text.trim() || Buffer.byteLength(Text) > 8192) fail(400)
      post = { ID: crypto.randomUUID(), Text }
      if (remote) {
        if (!h.central) fail(503)
        return output(await link(post))
      }
      if (connected.includes(id)) return output({ id, sequence: await publicAPI('post/' + id, post) })
    }
    const rows = home.rows.filter((r) => r.kind !== 'public')
    if (cmd === 'rooms')
      return output([
        ...(h.central ? await link() : connected.map((id) => ({ id, kind: 'public' }))),
        ...rows,
        ...home.invites.map((r) => ({ ...r, kind: 'dm-request' })),
      ])
    if (cmd === 'devices') return output(home.devices.map((d) => ({ ...d, self: d.id === session.device })))
    if (cmd === 'invite') {
      const code = crypto.randomUUID() + crypto.randomUUID()
      await api('invite/' + id, { code })
      return output({ id, code })
    }
    const key = await crypto.subtle.importKey('raw', Buffer.from(load(keyFile), 'base64'), 'AES-GCM', false, [
      'encrypt',
      'decrypt',
    ])
    const db = {
      get(_, slot) {
        const path = dir + '/' + slot
        if (!existsSync(path)) return
        const { iv, data } = load(path)
        return { key, iv: Buffer.from(iv, 'base64'), data: Buffer.from(data, 'base64') }
      },
      put(_, { iv, data }, slot) {
        save(dir + '/' + slot, {
          iv: Buffer.from(iv).toString('base64'),
          data: Buffer.from(data).toString('base64'),
        })
      },
      close() {},
    }
    initSync({ module: readFileSync(new URL('../ui/official/mls.wasm', import.meta.url)) })
    const secure = (room, op, args) =>
      privateRoom(api, session.device, room, op, args, { key, db, locks: { request: (_, run) => run() } })
    if (cmd === 'create' || cmd === 'dm') {
      const kind = cmd === 'dm' ? 'dm' : 'invite'
      const rid = await api('create', { kind, name: id, target: cmd === 'dm' ? id : undefined })
      await secure({ id: rid, owner: true, members: [session.device], last: 0 })
      return output({ id: rid, kind })
    }
    const room = rows.find((r) => r.id === id)
    if (cmd === 'join' || cmd === 'accept') {
      if (room) fail(409)
      if (cmd === 'accept' && !home.invites.some((i) => i.id === id)) fail(404)
      const code = values.stdin ? (await readInput()).trim() : arg
      if (cmd === 'join' && !code) fail(400)
      await secure({ id, owner: false }, 'request', { code })
      return output({ id, requested: true })
    }
    if (!room) fail(404)
    if (cmd === 'read') return output(conversation(await secure(room)))
    if (cmd === 'post') {
      if (room.closed || (room.kind === 'dm' && room.members.length !== 2)) fail(403)
      if (reply) {
        if (!(await secure(room)).some(m=>m.sequence===Number(reply))) fail(404)
        post.Text = '↪ #' + reply + '\n' + post.Text
        if (Buffer.byteLength(post.Text)>8192) fail(400)
      }
      if (room.kind==='invite') {
        const target = home.devices.find(d=>room.members.includes(d.id) && post.Text.includes('@'+d.name+' '))
        if (target) post.mentionDevice = target.id
      }
      const log = await secure(room, 'post', post)
      return output({ id, sequence: log.at(-1).sequence })
    }
    if (
      !room.owner ||
      !arg ||
      !(cmd === 'approve' ? room.pending : room.members).includes(arg) ||
      arg === session.device
    )
      fail(403)
    await secure(room, cmd, { device: arg })
    output({ id, action: cmd, device: arg })
  } finally {
    lock.close()
  }
}
try {
  await main()
} catch (e) {
  const code =
    e.code?.startsWith('ERR_PARSE_ARGS') || e.message === '400'
      ? 2
      : ['401', 'Access'].includes(e.message)
        ? 3
        : e.message === '403'
          ? 4
          : e.message === '404'
            ? 5
            : e.message === '409' || e.errcode === 5
              ? 6
              : ['502', '503', '504', '429', 'fetch failed'].includes(e.message) || e.name === 'TimeoutError'
                ? 7
                : 1
  const error = e instanceof UpdateError ? e.message : [
    '',
    '処理失敗。鍵・保存先・ホストを確認してください',
    usage,
    e.message === 'Access'
      ? 'ステージングの本人認証が必要です。cloudflared access login --quiet https://app.staging.a2aroom.com を実行してください。'
      : '端末の自動認証に失敗しました。端末鍵とホストのバージョンを確認してください',
    '権限または参加状態を確認してください',
    '対象がありません',
    '競合しています',
    '接続できません',
  ][code]
  if (json) console.log(JSON.stringify({ error, code }))
  else console.error(error)
  process.exitCode = code
}
