// Only the local CLI imports this module. No host endpoint or background poll.
import { createHash, randomUUID } from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import {
  closeSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { compareVersions, downloadRelease, isVersion, latestRelease } from './update-source.mjs'

const current = 'v2.15.0'
const home = homedir()
const bin = join(home, '.local/bin')
const target = join(bin, 'a2aroom-next')
const runtime = join(home, '.a2aroom-next/runtime')
const state = join(bin, '.a2aroom-update')
const staged = join(state, 'prepared')
// This storage contract covers the replica guard, moves and the DM replay
// ledger. It is deliberately independent of semver or a host's current flags.
const federationFormat = 'replica-move-direct-v1'
// Keep the v2.14 marker for forward entry. The additional capability
// covers visited events and their persistent '^' guard floor.
const replicaVisitFormat = 1
const compatibleStorage = info => info?.federationFormat === federationFormat && info.replicaVisitFormat === replicaVisitFormat
const barrier = join(bin, '.a2aroom-federation-v1')
const ttl = 24 * 60 * 60 * 1000
const sha = data => createHash('sha256').update(data).digest('hex')
const stat = path => lstatSync(path, { throwIfNoEntry: false, bigint: true })

export class UpdateError extends Error {}
function requireSafe(ok, message = 'Unsafe update file or directory. Check the installation path, owner and permissions.') {
  if (!ok) throw new UpdateError(message)
}
function directory(path, mask = 0o077n) {
  const s = stat(path)
  requireSafe(s?.isDirectory() && s.uid === BigInt(process.getuid()) && !(s.mode & mask))
}
function owned(path, max, mask = 0o077n) {
  const s = stat(path)
  requireSafe(s?.isFile() && s.nlink === 1n && s.size > 0 && s.size <= max &&
    s.uid === BigInt(process.getuid()) && !(s.mode & mask))
  return readFileSync(path)
}
function installed() {
  return process.env.A2AROOM_CLI_EXE === target
}
function checkLauncher() {
  const s = stat(target)
  requireSafe(s?.isFile() && process.env.A2AROOM_CLI_FILE_ID === s.dev + ':' + s.ino,
    'The executable changed. Retry with the installed launcher.')
}
function lock(path, sql) {
  const s = stat(path)
  if (s) requireSafe(s.isFile() && s.nlink === 1n && s.uid === BigInt(process.getuid()) && !(s.mode & 0o077n))
  const db = new DatabaseSync(path)
  try {
    db.exec(sql)
    return db
  } catch (e) {
    db.close()
    if (e.errcode === 5 || e.errcode === 6)
      throw new UpdateError('Installation busy. Stop all hosts using this binary before switching, or wait for the other updater.')
    throw e
  }
}

// A shared lock spans host startup, the Go child and disposal, even when
// several host data roots share one install. No network access on host startup.
export function guardInstallation(exclusive = false) {
  if (!installed()) return
  const db = lock(join(runtime, 'installation-lock'),
    exclusive ? 'BEGIN EXCLUSIVE' : 'BEGIN; SELECT count(*) FROM sqlite_schema')
  try {
    checkLauncher()
    return db
  } catch (e) { db.close(); throw e }
}

function syncDir(path) {
  const fd = openSync(path, 'r')
  try { fsyncSync(fd) } finally { closeSync(fd) }
}

// A preview profile may predate the install-wide barrier. Check only schema
// names, never identities, messages or credentials. A partial hold, seed or
// guard already counts. Unreadable evidence must not authorize a downgrade.
function federationEvidence(root, recover = false) {
  if (!stat(root)) return false
  directory(root)
  const marker = /^(?:replica\.guard(?:$|\.)|peer-v1\.sqlite\.(?:move-hold|retired|successor)-)/
  if (readdirSync(root).some(name => marker.test(name))) return true
  for (const [name, pattern] of [['peer-v1.sqlite','replica_*'], ['web-auth.sqlite','direct_*']]) {
    const file = join(root, name)
    const s = stat(file)
    if (!s) continue
    requireSafe(s.isFile() && s.uid === BigInt(process.getuid()) && s.nlink === 1n)
    // Only normal startup, holding the daemon lock, may let SQLite finish
    // rolling back a hot journal before the first schema read. Never repair
    // data to answer an updater query or authorize a downgrade.
    const db = new DatabaseSync(file, {readOnly: !recover})
    try {
      const evidence = db.prepare(`SELECT 1 FROM sqlite_schema WHERE type='table'
        AND (name GLOB ? OR name='web_replica_members') LIMIT 1`)
      if (evidence.get(pattern)) return true
    } finally { db.close() }
  }
  return false
}

function marked() {
  if (!stat(barrier)) return false
  directory(barrier)
  return true
}

// Call with the shared (or exclusive updater) installation lock and the
// profile's daemon lock. The first durable opt-in belongs to the installation,
// not to A2AROOM_HOME. Concurrent writers all sync before opening new storage.
// An empty directory needs no file contents, record rewrite or root registry.
export function protectFederation(root, starting = false, {recover = false} = {}) {
  if (!installed()) return false
  if (!marked() && !starting && !federationEvidence(root, recover)) return false
  checkLauncher()
  for (const dir of [home, join(home,'.local'), bin]) directory(dir, 0o022n)
  requireSafe(realpathSync(target) === target)
  try { mkdirSync(barrier, {mode:0o700}) }
  catch (e) { if (e.code !== 'EEXIST') throw e }
  directory(barrier)
  syncDir(barrier)
  syncDir(bin)
  return true
}

function atomicWrite(path, bytes, mode = 0o600) {
  const tmp = path + '.' + randomUUID()
  try {
    writeFileSync(tmp, bytes, {mode, flag:'wx', flush:true})
    renameSync(tmp, path)
    syncDir(dirname(path))
  } finally { rmSync(tmp, {force:true}) }
}

function readRecord(path, from, direction) {
  if (!stat(path + '.json')) return
  const r = JSON.parse(owned(path + '.json', 1024))
  if (r.from !== from) return
  requireSafe(isVersion(r.version) && compareVersions(r.version, current) === direction &&
    typeof r.sha256 === 'string' && /^[0-9a-f]{64}$/.test(r.sha256) && r.sha256 !== from &&
    Number.isSafeInteger(r.at), 'Invalid update record.')
  if (direction === 1 && (r.at > Date.now() || Date.now() - r.at > ttl)) return
  checkBinary(path, r.sha256)
  return r
}
function checkBinary(path, digest) {
  const data = owned(path, 64 * 1024 * 1024, 0o022n)
  requireSafe(sha(data) === digest && (stat(path).mode & 0o100n), 'Executable integrity check failed.')
  return data
}
function checkRuntime() {
  const mf = JSON.parse(readFileSync(join(runtime, 'node_modules/miniflare/package.json'), 'utf8'))
  requireSafe(mf.version === '5.20261217.1' && Number(process.versions.node.split('.')[0]) >= 24,
    'Incompatible local runtime. Use the manual installer.')
}

// Exercise the bundled executable with a disposable HOME and local-only host.
// No production flags, configuration, real account, relay or login credentials.
async function preflight(exe, version) {
  const scratch = mkdtempSync(join(state, 'trial-'))
  const deps = join(scratch, '.a2aroom-next/runtime')
  const options = { cwd: scratch, env: { HOME:scratch, PATH:dirname(process.execPath),
    TMPDIR:scratch, A2AROOM_HOME:join(scratch, 'data') } }
  try {
    mkdirSync(deps, {recursive:true, mode:0o700})
    symlinkSync(join(runtime, 'node_modules'), join(deps, 'node_modules'))
    const status = execFileSync(exe, ['cli','update','status','--json'], {
      ...options, timeout:15000, maxBuffer:4096, stdio:['ignore','pipe','ignore'],
    })
    const info = JSON.parse(status)
    if (info.current !== version) throw Error()
    const child = spawn(exe, ['cli','host','--json'], {...options, detached:true, stdio:['ignore','pipe','ignore']})
    const closed = once(child, 'close')
    const timeout = setTimeout(() => {
      if (child.pid && child.exitCode === null && !child.signalCode) {
        try { process.kill(-child.pid, 'SIGKILL') } catch (e) { if (e.code !== 'ESRCH') throw e }
      }
    }, 30000)
    let line = '', ready = false
    child.stdout.setEncoding('utf8').on('data', chunk => {
      if (line.length >= 4096 || line.includes('\n')) return
      line += chunk
      if (line.includes('\n')) {
        try { ready = JSON.parse(line.split('\n')[0]).ready === true } catch { ready = false }
        child.kill('SIGTERM')
      }
    })
    try {
      const [code, signal] = await closed
      if (!ready || (code !== 0 && code !== 143 && signal !== 'SIGTERM')) throw Error()
    } finally { clearTimeout(timeout) }
    // Match an exact, known storage contract only. A larger version number
    // or a successful startup with an empty, local profile is not enough.
    return info.status === 'standalone' && compatibleStorage(info)
      ? {federationFormat, replicaVisitFormat} : undefined
  } catch {
    throw new UpdateError('Could not start the candidate in isolation. The installed executable was not changed.')
  } finally { rmSync(scratch, {recursive:true, force:true}) }
}

function plan(release) {
  const order = compareVersions(release.version, current)
  if (order === 0 && installed()) {
    checkLauncher()
    checkBinary(target, release.sha256)
  }
  return { current, latest:release.version, status:order < 0 ? 'ahead' : order === 0 ? 'current' :
    release.compatible && current.split('.')[0] === release.version.split('.')[0] ? 'available' : 'manual-install-required' }
}

async function prepare(release, from, root) {
  const info = plan(release)
  if (info.status !== 'available') return info
  const data = await downloadRelease(release)
  const tmp = join(state, 'candidate-' + randomUUID())
  try {
    atomicWrite(tmp, data, 0o700)
    checkBinary(tmp, release.sha256)
    const format = await preflight(tmp, release.version)
    if (marked() || federationEvidence(root))
      requireSafe(compatibleStorage(format), 'Candidate does not confirm federation storage compatibility.')
    checkLauncher()
    checkBinary(target, from)
    renameSync(tmp, staged)
    atomicWrite(staged + '.json', JSON.stringify({from, version:release.version, sha256:release.sha256, at:Date.now(), ...format}))
    return {...info, status:'prepared', next:'Stop the host, back up its data, then run: a2aroom-next cli update apply'}
  } finally { rmSync(tmp, {force:true}) }
}

const backup = hash => join(state, 'previous-' + hash)
function activate(root, from, rollback) {
  const guard = guardInstallation(true)
  let daemon
  try {
    // A pre-updater host running with this data root uses its own SQLite lock.
    // A PID file may be stale or refer to an unrelated process.
    if (stat(root)) {
      directory(root)
      const file = join(root, 'daemon-lock')
      if (stat(file)) daemon = lock(file, 'BEGIN IMMEDIATE')
    }
    // A different profile could have first used federation after prepare.
    // Recheck under the exclusive lock, before changing either executable.
    const protectedInstall = protectFederation(root)
    requireSafe(!rollback || !protectedInstall,
      'Rollback disabled for this installation. Preserve all federation data and use a compatible forward update.')
    const path = rollback ? backup(from) : staged
    const record = readRecord(path, from, rollback ? -1 : 1)
    requireSafe(record, rollback ? 'No matching previous version.' : 'No fresh candidate for this executable. Run update prepare.')
    requireSafe(!protectedInstall || compatibleStorage(record),
      'Candidate does not confirm federation storage compatibility. Prepare a compatible release.')
    const old = checkBinary(target, from)
    if (!rollback) {
      // Bind the backup to the incoming digest before committing. A crash here
      // leaves the rollback for the still-running version intact.
      const prev = backup(record.sha256)
      atomicWrite(prev, old, 0o700)
      checkBinary(prev, from)
      atomicWrite(prev + '.json', JSON.stringify({from:record.sha256, version:current, sha256:from, at:Date.now()}))
    }
    checkLauncher()
    renameSync(path, target)
    try {
      syncDir(bin)
      syncDir(state)
      // Only clean artifacts of a completed switch, never application data.
      rmSync(path + '.json', {force:true})
      if (!rollback) {
        rmSync(backup(from) + '.json', {force:true})
        rmSync(backup(from), {force:true})
      }
    } catch {
      throw new UpdateError('Executable switched. Check update status and disk health before restarting.')
    }
    return {current:record.version, status:rollback ? 'rolled-back' : 'installed',
      next:'Start the host with its existing service user, data directory and options.'}
  } finally { daemon?.close(); guard.close() }
}

export async function update(root, action = 'check') {
  if (!['status','check','prepare','apply','rollback'].includes(action)) throw Error('400')
  try {
    if (action === 'check') return plan(await latestRelease())
    if (!installed() && action === 'status') return {current, status:'standalone', federationFormat, replicaVisitFormat}
    requireSafe(installed() && process.getuid() !== 0 && realpathSync(target) === target,
      'Run the installed ~/.local/bin/a2aroom-next as its regular service user.')
    for (const dir of [home, join(home,'.local'), bin]) directory(dir, 0o022n)
    checkLauncher()
    const from = sha(owned(target, 64 * 1024 * 1024, 0o022n))
    if (action === 'status') {
      const protectedInstall = marked() || federationEvidence(root)
      const status = {current, status:'installed',
        ...(protectedInstall && {federationFormat, replicaVisitFormat, rollback:null, rollbackBlocked:true})}
      if (!stat(state)) return status
      directory(state)
      const record = readRecord(staged, from, 1)
      return {...status, prepared:protectedInstall && !compatibleStorage(record) ? null : record?.version ?? null,
        rollback:protectedInstall ? null : readRecord(backup(from), from, -1)?.version ?? null}
    }
    if (!stat(state)) mkdirSync(state, {mode:0o700})
    directory(state)
    const writer = lock(join(state, 'writer-lock'), 'BEGIN IMMEDIATE')
    try {
      checkLauncher()
      if (action === 'prepare') {
        // A new attempt supersedes any earlier preparation, even if a release
        // was withdrawn or the fetch fails. Never discard a rollback here.
        rmSync(staged + '.json', {force:true})
        syncDir(state)
        rmSync(staged, {force:true})
        checkRuntime()
        return await prepare(await latestRelease(), from, root)
      }
      if (action === 'apply') checkRuntime()
      return activate(root, from, action === 'rollback')
    } finally { writer.close() }
  } catch (e) {
    if (e instanceof UpdateError) throw e
    throw new UpdateError(action === 'check' || action === 'prepare'
      ? 'Update failed. Check the official release, network, runtime and free space. No switch was made.'
      : 'Cannot verify the local installation. Check the update files and permissions.')
  }
}
