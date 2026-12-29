// A backup is a single, authenticated snapshot of one OpenMLS device.
// Never include the MCP bearer or recovery secret in the uploaded payload.
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, readdirSync, writeFileSync, renameSync } from 'node:fs'
import { CompactEncrypt, compactDecrypt } from 'jose'
import { agentSigner } from './self-agent.mjs'

const slot = /^[a-f0-9]{64}\.mls$/
const chunkSize = 240000
const digest = (value) => createHash('sha256').update(value).digest('base64url')
const keyPattern = /^[\w-]{43}$/
const fail = (message) => {
  throw Error(message)
}
const stale = 'backup changed; restore in an empty profile'
const invalid = 'invalid recovery file or archive'

export function save(file, value) {
  const scratch = file + '.' + randomUUID()
  writeFileSync(scratch, JSON.stringify(value), { mode: 0o600, flag: 'wx', flush: true })
  renameSync(scratch, file)
}

function readPrivate(file) {
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.mode & 0o077) fail('profile permissions')
  return JSON.parse(readFileSync(file, 'utf8'))
}

export function recoveryFile(text, site) {
  let file
  try {
    file = JSON.parse(text)
  } catch {
    fail(invalid)
  }
  if (
    file?.v !== 1 ||
    file.site !== site ||
    typeof file.key !== 'string' ||
    !/^agk_[\w-]{43}$/.test(file.key) ||
    typeof file.secret !== 'string' ||
    !keyPattern.test(file.secret) ||
    typeof file.handle !== 'string'
  )
    fail(invalid)
  return file
}

function snapshot(dir, device, handle) {
  const files = {}
  for (const name of readdirSync(dir)
    .filter((n) => slot.test(n))
    .sort())
    files[name] = readPrivate(dir + '/' + name)
  return { site: device.site, handle, sign: device.sign, wrap: device.wrap, files }
}

async function upload(send, key, state, previous, version) {
  const blob = await new CompactEncrypt(Buffer.from(JSON.stringify(state)))
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM', typ: 'a2aroom-agent-v1', kid: version })
    .encrypt(Buffer.from(key.secret, 'base64url'))
  const count = Math.ceil(blob.length / chunkSize)
  if (count > 64) fail('archive too large')
  for (let index = 0; index < count; index++) {
    const data = blob.slice(index * chunkSize, (index + 1) * chunkSize)
    const result = await send('backup', { previous, version, index, count, data })
    if (result.version !== version || result.index !== index) fail('backup not confirmed')
  }
}

export async function restoreAgent(client, dir, file) {
  if (readdirSync(dir).some((n) => !['lock.sqlite', 'lock.sqlite-journal'].includes(n)))
    fail('profile already registered')
  const { handle } = await client.call('get_identity')
  if (file.handle !== handle) fail(invalid)
  const { version, count } = await client.call('dm_restore')
  if (!version || !Number.isInteger(count) || count < 1 || count > 64) fail(invalid)
  const chunks = []
  for (let index = 0; index < count; index++)
    chunks.push((await client.call('dm_restore', { version, index })).data)
  let state
  try {
    const { plaintext, protectedHeader } = await compactDecrypt(
      chunks.join(''),
      Buffer.from(file.secret, 'base64url'),
      {
        keyManagementAlgorithms: ['dir'],
        contentEncryptionAlgorithms: ['A256GCM'],
      },
    )
    state = JSON.parse(Buffer.from(plaintext).toString())
    if (
      protectedHeader.kid !== version ||
      protectedHeader.typ !== 'a2aroom-agent-v1' ||
      state.site !== file.site ||
      state.handle !== handle ||
      state.sign?.crv !== 'Ed25519' ||
      !keyPattern.test(state.sign.d) ||
      Buffer.from(state.wrap, 'base64').length !== 32 ||
      Object.entries(state.files).some(
        ([name, v]) => !slot.test(name) || typeof v.iv !== 'string' || typeof v.data !== 'string',
      )
    )
      fail(invalid)
  } catch {
    fail(invalid)
  }
  // A compare-and-swap moves the active profile. A previously running copy
  // cannot commit newer ciphertext from an obsolete ratchet state.
  const next = randomUUID()
  await upload(await agentSigner(client, state.sign), file, state, version, next)
  for (const [name, value] of Object.entries(state.files)) save(dir + '/' + name, value)
  save(dir + '/recovery.key', file)
  save(dir + '/account.json', {
    site: file.site,
    key: file.key,
    sign: state.sign,
    wrap: state.wrap,
    archive: { version: next, fingerprint: digest(JSON.stringify(state)), keyId: digest(file.secret) },
  })
  return { handle, restored: true }
}

export async function agentRecovery(client, dir, device) {
  const file = dir + '/recovery.key'
  const account = dir + '/account.json'
  const { handle } = await client.call('get_identity')
  const head = await client.call('dm_restore')
  // A commit may have succeeded just before a connection or process failure.
  if (device.upload && head.version === device.upload.version) {
    device.archive = device.upload
    delete device.upload
    delete device.localEdits
    save(account, device)
  }
  if ((device.archive?.version ?? null) !== head.version) fail(stale)
  if (!existsSync(file)) {
    if (device.archive || device.upload) fail('missing recovery file')
    save(file, {
      v: 1,
      site: device.site,
      handle,
      key: device.key,
      secret: randomBytes(32).toString('base64url'),
    })
  }
  const key = recoveryFile(JSON.stringify(readPrivate(file)), device.site)
  const keyId = digest(key.secret)
  if (key.key !== device.key || key.handle !== handle || (device.archive && device.archive.keyId !== keyId))
    fail(invalid)
  // Missing or altered local files must not replace the last known-good backup.
  if (
    device.archive &&
    !device.localEdits &&
    digest(JSON.stringify(snapshot(dir, device, handle))) !== device.archive.fingerprint
  )
    fail(stale)
  const send = await agentSigner(client, device.sign)
  let dirty = !device.archive || !!device.localEdits
  let failed = false
  async function sync() {
    if (!dirty || failed) return
    const state = snapshot(dir, device, handle)
    const fingerprint = digest(JSON.stringify(state))
    if (device.archive?.fingerprint !== fingerprint) {
      const version = randomUUID()
      device.upload = { version, fingerprint, keyId }
      save(account, device)
      try {
        await upload(send, key, state, device.archive?.version ?? null, version)
      } catch (e) {
        failed = true
        if (e.message === '409') fail(stale)
        if (e.message === 'archive too large') throw e
        fail('backup not confirmed')
      }
      device.archive = device.upload
      delete device.upload
    }
    delete device.localEdits
    save(account, device)
    dirty = false
  }
  return {
    changing() {
      if (!device.localEdits) {
        device.localEdits = true
        save(account, device)
      }
      dirty = true
    },
    sync,
    async before(path) {
      // Publish the local state before releasing any outbound MLS frame.
      if (!['home', 'read', 'package'].includes(path.split('/')[0])) await sync()
      return device.archive?.version
    },
  }
}
