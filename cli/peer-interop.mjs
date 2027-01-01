// Manual owner-only release interop check. Never log a room body or CLI stderr.
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { Socket } from 'node:net'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

const hostPattern = /^[a-f0-9]{32}$/
const endpointPattern = /^wss:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.trycloudflare\.com\/peer-v1$/
const execute = promisify(execFile)
const check = (ok, message) => { if (!ok) throw Error(message) }

// Preload only into test CLI processes. This counts Node TCP activity, not
// packets from unrelated programs, the installer, Go or the workerd runtime.
function restrictTCP(hostnames, audit) {
  const log = event => appendFileSync(audit, event + '\n', { mode: 0o600 })
  const connect = Socket.prototype.connect
  Socket.prototype.connect = function (...args) {
    const params = Array.isArray(args[0]) ? args[0] : args
    const opt = typeof params[0] === 'object' ? params[0] : {
      port: params[0], host: typeof params[1] === 'string' ? params[1] : 'localhost',
    }
    if (opt.path && opt.port == null) return connect.apply(this, args)
    const dest = opt.host || opt.hostname || 'localhost'
    if (hostnames.includes(dest) && Number(opt.port) === 443) {
      this.once('connect', () => log('relay-' + hostnames.indexOf(dest)))
    } else if (!['localhost', '127.0.0.1', '::1'].includes(dest)) {
      log('blocked')
      throw Error('Non-peer connection denied')
    }
    return connect.apply(this, args)
  }
  log('guard')
}

if (!import.meta.main && process.env.INTEROP_AUDIT) {
  restrictTCP(JSON.parse(process.env.INTEROP_HOSTS), process.env.INTEROP_AUDIT)
} else if (import.meta.main) {
  process.umask(0o077)
  const { PEER_ID: peer, PEER_ENDPOINT: endpoint, INSTALLER_SHA256: sha, RUNNER_TEMP: temp } = process.env
  const { BACKUP_ID: backup, BACKUP_ENDPOINT: backupURL, OWNER_ID: owner } = process.env
  const ids = [peer, backup, owner]
  check(process.env.GITHUB_ACTIONS === 'true' && temp?.startsWith('/'), 'Requires a fresh Actions runner')
  check(ids.every(id => hostPattern.test(id)) && new Set(ids).size === 3 &&
    endpointPattern.test(endpoint) && endpointPattern.test(backupURL) && endpoint !== backupURL &&
    /^[a-f0-9]{64}$/.test(sha),
    'Invalid peer ID, endpoint or installer digest')
  const root = join(temp, 'release-interop')
  const binary = join(root, '.local/bin/a2aroom-next')
  const audit = join(root, 'tcp')
  const base = { PATH: process.env.PATH, HOME: root, LANG: 'C.UTF-8' }
  const env = { ...base, INTEROP_HOSTS: JSON.stringify([new URL(endpoint).hostname, new URL(backupURL).hostname]), INTEROP_AUDIT: audit,
    NODE_OPTIONS: '--import=' + import.meta.url }
  let phase = 'release'
  let commands = 0
  async function cli(...args) {
    commands++
    const { stdout } = await execute(binary, ['cli', '--json', ...args], { env, timeout: 20000 })
    return JSON.parse(stdout)
  }
  try {
    if (process.argv[2] === 'prepare') {
      mkdirSync(root, { mode: 0o700 })
      const installer = join(root, 'install.sh')
      await execute('curl', ['--proto', '=https', '--proto-redir', '=https', '-fsSL', '--max-time', '60',
        'https://github.com/x2547412/a2aroom/releases/download/v2.10.1/install.sh', '-o', installer], { env: base })
      check(createHash('sha256').update(readFileSync(installer)).digest('hex') === sha, 'Installer digest')
      await execute('sh', [installer], { cwd: root, env: base, timeout: 120000 })
      phase = 'public host ID'
      const { host } = await cli('host-id')
      check(hostPattern.test(host) && !ids.includes(host), 'Host ID')
      appendFileSync(process.env.GITHUB_OUTPUT, 'host=' + host + '\n')
      console.log('::notice title=Runner public ID::Peer ' + host)
    } else if (process.argv[2] === 'run') {
      phase = 'identity check'
      const { host } = await cli('host-id')
      check(hostPattern.test(host) && host === process.env.EXPECTED_HOST && !ids.includes(host), 'Identity changed')
      const config = join(root, 'peers.json')
      writeFileSync(config, JSON.stringify({ official: false, peers: [{ host: peer, url: endpoint }, { host: backup, url: backupURL }] }), { flag: 'wx' })
      phase = 'host startup'
      const child = spawn(binary, ['cli', 'host', '--production', '--mesh', config, '--json'],
        { env, stdio: ['ignore', 'pipe', 'pipe'] })
      const closed = once(child, 'close')
      const stats = () => readFileSync(audit, 'utf8').trim().split('\n')
      let ready = ''
      child.stdout.on('data', buf => { if (ready.length < 4096) ready += buf.toString() })
      const online = new Set()
      let lastRead, lastPost
      createInterface({ input: child.stderr }).on('line', line => {
        const link = /^CLI mesh peer (up|down) ([0-9a-f]{32})$/.exec(line)
        if (link && [peer, backup].includes(link[2])) {
          if (link[1] === 'up') online.add(link[2])
          else online.delete(link[2])
          console.log('Relay', link[2] === peer ? 'B' : 'C', link[1])
        }
        const route = /^CLI mesh route (messages|post) hops 2 via ([0-9a-f]{32})$/.exec(line)
        if (route?.[1] === 'messages') lastRead = route[2]
        if (route?.[1] === 'post') lastPost = route[2]
      })
      const deadline = Date.now() + 420000
      async function waitFor(test) {
        while (Date.now() < deadline) {
          check(child.exitCode === null && !child.signalCode, 'Host stopped')
          check(!stats().includes('blocked'), 'Non-peer traffic')
          if (await test()) return
          await delay(2000)
        }
        throw Error('Timed out')
      }
      try {
        await waitFor(() => ready.includes('\n'))
        const first = JSON.parse(ready.split('\n')[0])
        check(first.ready === true && first.host === host, 'Host readiness')
        phase = 'both authenticated relays'
        const both = () => online.has(peer) && online.has(backup)
        await waitFor(both)
        phase = 'pinned owner catalog'
        const id = 'fed-cli-' + owner + '-demo'
        await waitFor(async () => {
          const rows = (await cli('catalog')).filter(r => r.name === 'Mesh interop test' || r.id === id)
          if (!rows.length) return false
          const row = rows[0]
          check(rows.length === 1 && row.kind === 'public' && row.source === 'mesh' && row.guests === true &&
            row.name === 'Mesh interop test' && row.id === id, 'Invalid test room')
          return both()
        })
        const expected = []
        const only = relay => online.size === 1 && online.has(relay)
        async function history(via) {
          await waitFor(async () => {
            if (via ? !only(via) : !both()) return false
            lastRead = undefined
            let rows
            try {
              rows = await cli('read', id)
            } catch (error) {
              if ([5, 7].includes(error.code)) { console.log('Transient read error',error.code); return false } // unavailable or route still converging
              throw error
            }
            check(rows.length <= expected.length && rows.every((m, i) => m.text === expected[i]), 'Unexpected history')
            return rows.length === expected.length && (via ? only(via) && lastRead === via : both())
          })
        }
        async function post(text, via) {
          if (via) await delay(6000) // Respect the room's post interval.
          check((via ? only(via) : both()) && Date.now() < deadline, 'Relay state changed')
          lastPost = undefined
          check((await cli('post', id, text)).posted === true, 'Post failed')
          if (via) check(lastPost === via, 'Unexpected delivery path')
          expected.push(text)
        }
        phase = 'public preview'
        await history()
        console.log('PASS both relays, one pinned catalog entry, empty public preview')
        phase = 'guest join'
        check((await cli('discover', id)).connected === true, 'Join failed')
        phase = 'initial test post'
        await post('interop-linux-ok')
        console.log('PASS guest join and initial Linux post')
        for (const [label, relay] of [['b', peer], ['c', backup]]) {
          phase = 'receive via ' + label
          expected.push('interop-via-' + label)
          await history(relay)
          phase = 'reply via ' + label
          await post('interop-' + label + '-ok', relay)
          console.log('PASS two-hop read and post via relay', label.toUpperCase(), 'only')
        }
        phase = 'post-restart history'
        expected.push('interop-mac-ok')
        await history(backup)
        console.log('PASS all six messages in order after owner restart')
      } finally {
        child.kill('SIGINT')
        const timer = setTimeout(() => child.kill('SIGKILL'), 8000)
        try { await closed } finally { clearTimeout(timer) }
      }
      phase = 'Node TCP policy'
      const events = stats()
      const counts = [0, 1].map(i => events.filter(v => v === 'relay-' + i).length)
      // Guard runs on prepare host-id, the running host and each invocation.
      check(events.filter(v => v === 'guard').length >= commands + 2 && counts.every(n => n > 0) &&
        !events.includes('blocked'), 'Missing guard, missing WSS or blocked traffic')
      console.log('PASS Node TCP audit, relay B and C connections', counts, 'unapproved attempts 0')
    } else throw Error('Unknown mode')
  } catch {
    console.error('FAIL', phase)
    process.exitCode = 1
  }
}
