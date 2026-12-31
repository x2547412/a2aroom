import { privateRoom, resumeDM, wrapDMKey } from './private'
import { rootFor, remember, bindRoot } from './mesh'
import * as sdk from 'juicebox-sdk/juicebox-sdk_bg.js'
import { CompactEncrypt, compactDecrypt } from 'jose'
import { openDB } from 'idb'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const bytes = (s) => encoder.encode(s)
const local = () =>
  openDB(typeof CHECK_ID === 'undefined' ? 'stage-vault' : 'check-keys-' + CHECK_ID, 1, {
    upgrade: (db) => db.createObjectStore('keys'),
  })
let ready
export async function operation(api, owner, pin, secret, code) {
  ready ??= WebAssembly.instantiateStreaming(fetch('/juicebox.wasm'), { './juicebox-sdk_bg.js': sdk })
    .then(({ instance }) => sdk.__wbg_set_wasm(instance.exports))
    .catch((e) => {
      ready = null
      throw e
    })
  await ready
  const { generation, tokens } = await api('vault-open', { owner, write: !!secret, code })
  const realms = [1, 2, 3].map((i) => ({
    id: String(i).padStart(32, '0'),
    address: location.origin + '/realm/' + generation + '/' + i + '/',
  }))
  const client = new sdk.Client(
    new sdk.Configuration({
      realms,
      register_threshold: 3,
      recover_threshold: 2,
      pin_hashing_mode: 'Standard2019',
    }),
    [],
  )
  const pass = bytes(pin.normalize('NFC')),
    info = bytes(owner)
  window.JuiceboxGetAuthToken = async (id) => tokens[id[15] - 1]
  try {
    if (secret) await client.register(pass, secret, info, 20)
    else secret = await client.recover(pass, info)
    return { generation, secret }
  } catch (e) {
    if (e.reason === sdk.RecoverErrorReason.InvalidPin && !secret) {
      const n = e.guesses_remaining
      throw Error(
        n === 0
          ? '上限に達しました。このバックアップはロックされ、復元できません。同期済みの端末で再設定してください。'
          : 'PINまたはパスコードが違います。残り' + n + '回です。',
      )
    }
    throw Error('保管先に接続できません。通信状態を確認してください。')
  } finally {
    delete window.JuiceboxGetAuthToken
    pass.fill(0)
    client.free()
  }
}
export async function importKey(data) {
  try {
    return await crypto.subtle.importKey('raw', data, 'AES-GCM', false, ['encrypt', 'decrypt'])
  } finally {
    data.fill(0)
  }
}
const archivable = (r) => r.kind !== 'public' && r.connected && !(r.guestDM && !r.target)
async function snapshots(owner, rows, partial = false) {
  const db = await openDB(typeof CHECK_ID === 'undefined' ? 'a2aroom-mls' : 'check-mls-' + CHECK_ID, 1, {
    upgrade: (db) => db.createObjectStore('states'),
  })
  const records = []
  try {
    for (const room of rows.filter(archivable)) {
      const slot = owner + ':' + room.id
      const record = await db.get('states', slot)
      // Unopened requests still have only a device-local KeyPackage.
      // They must not prevent archiving the user's existing conversations.
      if (!record && (partial || (!room.owner && room.intro?.waiting))) continue
      if (!record) throw Error('未同期の会話があります。先にその会話を開いてください。')
      const raw = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: record.iv, additionalData: bytes(slot) },
        record.key,
        record.data,
      )
      const state = JSON.parse(decoder.decode(raw))
      if (partial && (state.pending || !state.joined)) continue
      if (state.pending || !state.joined)
        throw Error('未送信または承認待ちの会話があります。同期後にお試しください。')
      records.push({
        id: room.id,
        name: room.name,
        kind: room.kind,
        source: owner,
        closed: !!room.closed,
        state,
      })
    }
  } finally {
    db.close()
  }
  return records
}
export async function pack({ owner, generation, key, code, root }, records) {
  const stream = new Blob([JSON.stringify({ owner, generation, code, records, root })])
    .stream()
    .pipeThrough(new CompressionStream('gzip'))
  const blob = await new CompactEncrypt(new Uint8Array(await new Response(stream).arrayBuffer()))
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM', kid: generation })
    .encrypt(key)
  if (blob.length >= 440000)
    throw Error('バックアップの容量上限を超えました。端末のデータを消さないでください。')
  return blob
}
export async function unpack(key, owner, { generation, blob }) {
  const { plaintext } = await compactDecrypt(blob, key, {
    keyManagementAlgorithms: ['dir'],
    contentEncryptionAlgorithms: ['A256GCM'],
  })
  const stream = new Blob([plaintext]).stream().pipeThrough(new DecompressionStream('gzip'))
  const data = await new Response(stream).json()
  if (data.owner !== owner || data.generation !== generation) throw Error('保存先が一致しません。')
  return data
}
async function locked(fn) {
  return navigator.locks.request('stage-recovery', async () => {
    const db = await local()
    try {
      return await fn(db)
    } finally {
      db.close()
    }
  })
}
const checkpoint = (records) => JSON.stringify(records.map((r) => [r.id, r.state.after]))
export const isBackupPin = (pin) => typeof pin === 'string' && /^[0-9]{4}$/.test(pin)
// A cached key only applies to the generation unlocked on this device.
export async function hasBackupKey(api, {me: {id: me}, archives, dmAccess}) {
  const db = await local()
  try {
    const entries = await Promise.all(archives.map((a) => db.get('keys', me + ':' + a.owner)))
    const current = entries.filter((entry, i) => entry?.key && entry.generation === archives[i].generation)
    if (!current.length) return false
    if (!current.some(entry => entry.generation === dmAccess)) {
      // Authorize existing browsers with the capability from their locally restored archive.
      const { owner, generation, code } = current[0]
      await api('vault-unlock', { owner, generation, code })
    }
    return true
  } finally {
    db.close()
  }
}

export function setupDMBackup(api, me, pin) {
  return saveBackup(api, me, pin, { owner: me, initial: true })
}
export function backup(api, me, rows, pin, owner = me) {
  return saveBackup(api, me, pin, { owner, rows })
}
function saveBackup(api, me, pin, { owner, rows, initial = false }) {
  if (!isBackupPin(pin)) throw Error('PINは半角数字4桁で入力してください。')
  return locked(async (db) => {
    if (initial) {
      const current = await api('home')
      if (current.me.id !== me || current.archives.length) throw Error('409')
      rows = current.rows
    }
    const previous = await db.get('keys', me + ':' + owner)
    const saved = previous && (await api('vault-read', { owner }))
    const old = saved && (await unpack(previous.key, owner, saved))
    if (owner !== me && !old) throw Error('先に復元してください。')
    // Save incoming requests without accepting them or marking them read.
    for (const room of rows.filter((r) => r.kind === 'dm' && r.intro && !r.owner && !r.closed)) {
      try {
        await privateRoom(api, me, room, 'preview')
      } catch (e) {
        if (!initial) throw e
      }
    }
    // Onboarding can precede joining an invite. Omit incomplete states and
    // report them so the user knows which histories still need a sync.
    const localRecords = await snapshots(me, rows, initial || !!old)
    const records = merge(old?.records || [], localRecords, owner !== me)
    const secret = crypto.getRandomValues(new Uint8Array(32))
    const { generation } = await operation(api, owner, pin, secret, old?.code)
    const key = await importKey(secret)
    const code = crypto.randomUUID() + crypto.randomUUID()
    const entry = {
      root: old?.root || (await rootFor(me)),
      key,
      code,
      owner,
      generation,
      checkpoint: checkpoint(records),
    }
    const blob = await pack(entry, records)
    if (saved && (await api('vault-read', { owner })).revision !== saved.revision)
      throw Error('他の端末で会話が更新されました。もう一度お試しください。')
    entry.revision = await api('vault-save', { owner, generation, blob, code, numericPin: true, fourDigitPin: true, initial })
    await db.put('keys', entry, me + ':' + owner)
    if (initial) return rows.filter(archivable).length - localRecords.length
  })
}
export function recover(api, me, owner, pin) {
  return locked(async (db) => {
    const data = await api('vault-read', { owner })
    const slot = me + ':' + owner
    const cached = await db.get('keys', slot)
    const key = pin ? await importKey((await operation(api, owner, pin)).secret) : cached?.key
    if (!key) return null
    const { records, code, root } = await unpack(key, owner, data)
    if (root) {
      const id = await remember(root)
      if ((await api('identity')).userId !== id) throw Error('身元鍵が一致しません。')
      await bindRoot(me, id)
    }
    const entry = { owner, root, key, code, generation: data.generation, revision: data.revision }
    await api('vault-unlock', { owner, generation: data.generation, code })
    await db.put('keys', entry, slot)
    const history = []
    for (const r of records) {
      let active = false
      if (r.kind === 'dm' && !r.closed) {
        try {
          active = await resumeDM(api, me, entry, r)
        } catch (error) {
          if (error.message === '403' || error.message === '404') r.closed = true
          else active = false
        }
      }
      history.push({ id: r.id, name: r.name, kind: r.kind, log: r.state.log, active, closed: r.closed })
    }
    return history
  })
}

// Concurrent saves may come from different leaves. Never replace a newer
// snapshot with a stale one, or drop rooms unavailable on this device.
function merge(remote, local, linked) {
  const records = new Map(remote.map((r) => [r.id, r]))
  for (const r of local) {
    if (linked && r.kind !== 'dm') continue
    const prior = records.get(r.id)
    if (!prior || prior.state.after < r.state.after) {
      if (prior && r.state.log.some((m) => m.missing)) {
        const history = new Map(prior.state.log.map((m) => [m.sequence, m]))
        r.state.log = r.state.log.map((m) =>
          m.missing && history.has(m.sequence) ? history.get(m.sequence) : m,
        )
      }
      records.set(r.id, r)
    }
  }
  return [...records.values()]
}

export function refreshArchive(api, me, rows, archives = [{ owner: me }]) {
  return locked(async (db) => {
    const local = await snapshots(me, rows, true)
    if (!local.length) return
    for (const { owner } of archives) {
      const slot = me + ':' + owner
      const entry = await db.get('keys', slot)
      if (!entry || entry.checkpoint === checkpoint(local)) continue
      for (let attempt = 0; attempt < 3; attempt++) {
        const current = await api('vault-read', { owner })
        if (current.generation !== entry.generation) throw Error('PINを再入力してください。')
        const { records } = await unpack(entry.key, owner, current)
        const next = merge(records, local, owner !== me)
        if (checkpoint(next) !== checkpoint(records)) {
          const blob = await pack(entry, next)
          try {
            entry.revision = await api('vault-sync', {
              owner,
              generation: entry.generation,
              blob,
              code: entry.code,
              revision: current.revision,
              newDM: next.length > records.length,
            })
          } catch (e) {
            if (e.message === '409' && attempt < 2) continue
            throw e
          }
        }
        entry.checkpoint = checkpoint(local)
        await db.put('keys', entry, slot)
        break
      }
    }
  })
}

// Use a PIN-unlocked archive to bootstrap future DMs, even if the device
// that published the reserved KeyPackage is offline. A single-use package
// contains no application messages and is never a writable group.
export function syncLinkedDMs(api, home) {
  const {
    me: { id: me },
    dmPool,
    archives,
    rows,
  } = home
  return locked(async (db) => {
    const ready = []
    for (const archive of archives) {
      const slot = me + ':' + archive.owner
      const entry = await db.get('keys', slot)
      if (!entry || entry.generation !== archive.generation) continue
      ready.push(entry)
      if (archive.revision > entry.revision) {
        const remote = await api('vault-read', { owner: archive.owner })
        const { records } = await unpack(entry.key, archive.owner, remote)
        for (const record of records) {
          if (
            record.kind !== 'dm' ||
            record.closed ||
            rows.some((r) => r.id === record.id) ||
            (record.source || archive.owner) === me
          )
            continue
          try {
            await resumeDM(api, me, entry, record)
          } catch (e) {
            if (!['403', '404'].includes(e.message)) throw e
          }
        }
        entry.revision = remote.revision
        await db.put('keys', entry, slot)
      }
    }
    if (!ready.length) return false
    if (!dmPool) return true
    for (const { id, source, generation, keyId } of dmPool.waiting) {
      const entry = ready.find((e) => e.generation === generation)
      if (!entry || source === me) continue
      const { wrapped } = await api('link-log/' + id, {
        after: 0,
        archive: entry.owner,
        source,
        code: entry.code,
        generation,
        keyId,
      })
      const {
        records: [state],
      } = await unpack(entry.key, 'package:' + keyId, { generation, blob: wrapped })
      await resumeDM(api, me, entry, { id, source, state, keyId })
    }
    const current = ready.find((e) => e.generation === dmPool.generation)
    if (current && dmPool.count >= 5) return true
    if (dmPool.generation && !current && archives.some((a) => a.generation === dmPool.generation)) return true
    const { key, generation, owner, code } = current || ready[0]
    const keys = []
    for (let i = 0; i < 8; i++) {
      keys.push(
        await wrapDMKey(api, me, (id, state) => pack({ key, generation, owner: 'package:' + id }, [state])),
      )
    }
    await api('linked-stock', { archive: owner, generation, code, version: dmPool.version, keys })
    return true
  })
}
