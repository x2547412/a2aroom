import { checkChange } from './message-controls.js'
import init, { mls } from './mls/room_mls.js'
import { openDB } from 'idb'

let ready
function receiveEvent(state, group, event) {
  const link = event.action === 'link'
  const input = link
    ? {
        op: 'accept-link',
        device: event.device,
        commit: event.commit,
        signature: event.signature,
        sponsor: event.sponsor,
      }
    : { op: 'receive', data: event.action === 'post' ? event.cipher : event.commit }
  const [result, next] = JSON.parse(mls(state.name, group, state.snapshot, JSON.stringify(input)))
  if (result.denied) throw Error('MLS拒否')
  state.snapshot = next
  if (event.action === 'post')
    state.log.push({
      sequence: event.sequence,
      postedAt: event.postedAt,
      op: event.op,
      payer: !!event.payer,
      ...(event.reaction && { reaction: true }),
      text: decode(result.data),
      author: event.author,
    })
}
const paramsFor = (slot, iv) => ({ name: 'AES-GCM', iv, additionalData: encoder.encode(slot) })
async function sealState(key, slot, state) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = await crypto.subtle.encrypt(paramsFor(slot, iv), key, encoder.encode(JSON.stringify(state)))
  return { iv, key, data }
}
export async function openState(record, slot) {
  return JSON.parse(
    decoder.decode(await crypto.subtle.decrypt(paramsFor(slot, record.iv), record.key, record.data)),
  )
}

export async function wrapDMKey(api, me, key) {
  const id = crypto.randomUUID()
  const value = await privateRoom(api, me, { id, owner: false }, 'stock')
  const db = await openStates()
  try {
    const slot = me + ':' + id
    const state = await openState(await db.get('states', slot), slot)
    return { id, package: value, wrapped: await key(id, state) }
  } finally {
    db.close()
  }
}

// The archive is an input to external join only. Write the fresh leaf before
// publishing its commit, so a lost response can be retried with the exact op.
export async function resumeDM(api, me, archive, record, storage = {}) {
  const { id } = record
  const slot = me + ':' + id
  const source = record.source || archive.owner
  const auth = { archive: archive.owner, source, code: archive.code, generation: archive.generation }
  return navigator.locks.request('mls:' + slot, async () => {
    ready ??= init({ module_or_path: '/mls.wasm' })
    await ready
    const db = await openStates(storage.dbName || (typeof CHECK_ID === 'undefined' ? undefined : 'check-mls-' + CHECK_ID))
    const pending = 'link:' + slot
    try {
      if (await db.get('states', slot)) return true
      if (source === me) return false
      const retry = await db.get('states', pending)
      const key = retry?.key || (await wrappingKey())
      let packet = retry && (await openState(retry, pending))
      for (let attempt = 0; attempt < 3; attempt++) {
        if (!packet) {
          // Replay on a disposable copy. We can decrypt later peer posts,
          // but the original sender cannot decrypt its own unarchived posts.
          const state = structuredClone(record.state)
          if (state.pending || (!state.joined && !record.keyId)) return false
          let data
          do {
            data = await api('link-log/' + id, { ...auth, after: state.after })
            if (data.linked || data.sponsor !== state.name || data.last < state.after) return false
            for (const event of data.events) {
              if (event.sequence !== state.after + 1) throw Error('欠番')
              if (!state.joined) {
                if (event.action !== 'approve' || event.device !== source || data.group !== record.keyId)
                  return false
                const [joined, snapshot] = JSON.parse(
                  mls(
                    source,
                    data.group,
                    state.snapshot,
                    JSON.stringify({ op: 'join', data: event.welcome }),
                  ),
                )
                if (!joined.joined) return false
                state.snapshot = snapshot
                state.joined = true
              } else if (event.action === 'post' && (event.leaf || event.author) === source) {
                if (!event.reaction)
                  state.log.push({
                    sequence: event.sequence,
                    author: event.author,
                    postedAt: event.postedAt,
                    text: '（バックアップ後に送信されたメッセージ）',
                    missing: true,
                  })
              } else receiveEvent(state, data.group, event)
              state.after = event.sequence
            }
          } while (state.after < data.last)
          if (!state.joined) return false
          storage.checkSponsor?.(state, data)
          const [proof, snapshot] = JSON.parse(
            mls(state.name, data.group, state.snapshot, JSON.stringify({ op: 'link', device: me })),
          )
          packet = {
            body: { ...proof, ID: crypto.randomUUID(), after: state.after },
            source,
            next: { snapshot, name: me, joined: true, after: state.after + 1, log: state.log },
          }
          await db.put('states', await sealState(key, pending, packet), pending)
        }
        try {
          const seq = await api('link/' + id, { ...auth, source: packet.source, ...packet.body })
          if (seq !== packet.next.after) throw Error('端末追加の順序が一致しません。')
        } catch (error) {
          if (error.message !== '409') throw error
          packet = null
          await db.delete('states', pending)
          continue
        }
        const sealed = await sealState(key, slot, packet.next)
        const tx = db.transaction('states', 'readwrite')
        await tx.store.add(sealed, slot)
        await tx.store.delete(pending)
        await tx.done
        return true
      }
      return false
    } finally {
      db.close()
    }
  })
}
const encoder = new TextEncoder()
const decoder = new TextDecoder()
const encode = (s) => btoa(String.fromCharCode(...encoder.encode(s)))
const decode = (s) => decoder.decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)))

function openStates(name = 'a2aroom-mls') {
  return openDB(name, 1, { upgrade: (db) => db.createObjectStore('states') })
}
const wrappingKey = () =>
  crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])

// An invitation is visible immediately. Check non-extractable key storage before
// sending it, without leaving a probe record or downgrading key protection.
export async function prepareDMKey() {
  const db = await openStates()
  try {
    const key = await wrappingKey()
    const slot = 'probe:' + crypto.randomUUID()
    const tx = db.transaction('states', 'readwrite')
    await tx.store.add(key, slot)
    await tx.store.delete(slot)
    await tx.done
    return key
  } finally {
    db.close()
  }
}

// The private half never leaves this device. A package's random identifier
// is also the MLS group identifier, independent of the host's room address.
export async function replenishDM(api, me, home, storage = {}) {
  if (!home.dmStock) return
  const locks = storage.locks || navigator.locks
  return locks.request('dm-stock:' + me, async () => {
    const { dmStock } = await api('home')
    if (!dmStock) return
    const keys = []
    for (let n = 0; n < Math.min(8, dmStock.remaining); n++) {
      const id = crypto.randomUUID()
      const value = await privateRoom(api, me, { id, owner: false }, 'stock', {}, storage)
      keys.push({ id, package: value })
    }
    await api('stock', { version: dmStock.version, keys })
  })
}

export async function beginDM(api, me, body, storage = {}) {
  return (await createDM(api, me, body, storage, false)).id
}

// Only the server can resolve a username. Confirm the requested local address
// before sending a Welcome, then bind subsequent sends to the immutable partner.
export async function beginNamedDM(api, me, body, storage = {}) {
  if (typeof body.partner !== 'string' || !body.partner) throw Error('400')
  return (await createDM(api, me, body, storage, true)).room
}

async function createDM(api, me, body, storage, named) {
  await prepareDMKey()
  const id = await api('create', { ...body, intro: true })
  const room = (await api('home')).rows.find((r) => r.id === id)
  if (named && (room?.kind !== 'dm' || room.closed || !room.partner || room.partnerAddress !== body.partner))
    throw Error('403')
  if (room?.intro && room.pending.length)
    await privateRoom(api, me, room, 'approve', { device: room.target, automatic: true }, storage)
  else if (room && !room.guestDM && !room.intro) await privateRoom(api, me, room, 'sync', {}, storage)
  return { id, room }
}

// Serialize ratchet updates across tabs. Persist both the advanced snapshot and
// the exact outbound frame before exposing it to the network.
export async function privateRoom(api, me, room, action = 'sync', args = {}, storage = {}) {
  const id = room.id
  const slot = me + ':' + id
  const locks = storage.locks || navigator.locks
  return locks.request('mls:' + slot, async () => {
    ready ??= init({ module_or_path: '/mls.wasm' })
    await ready
    const db = storage.db || (await openStates(storage.dbName))
    try {
      const groupId = room.intro?.id || id
      const source = !room.owner && room.intro ? me + ':' + groupId : slot
      let record = await db.get('states', slot)
      let from = slot
      if (!record && source !== slot) {
        record = await db.get('states', source)
        from = source
      }
      const key = record?.key || storage.key || (await wrappingKey())
      const state = record
        ? await openState(record, from)
        : { snapshot: '', after: 0, log: [], joined: room.owner, name: room.owner ? 'owner' : me }
      const save = async () => {
        await db.put('states', await sealState(key, slot, state), slot)
        if (from !== slot) {
          await db.delete('states', from)
          from = slot
        }
      }
      function run(op, data, device) {
        const [reply, snapshot] = JSON.parse(
          mls(state.name, groupId, state.snapshot, JSON.stringify({ op, data, device })),
        )
        if (reply.denied) throw Error('MLS拒否')
        state.snapshot = snapshot
        return reply
      }
      // The independent one-to-one adapter checks the actual OpenMLS roster
      // before trusting cached history, accepting a Welcome or sending a commit.
      function verifyGroup(sequence=state.after) {
        storage.verifyDMGroup?.(room, JSON.parse(mls(state.name, groupId, state.snapshot, '{"op":"status"}'))[0],sequence)
      }
      if (record && state.joined && !(action === 'approve' && !state.after && !state.pending)) verifyGroup()
      if (action === 'direct-setup') {
        if (record || !storage.directPreview || room.intro || room.kind !== 'dm') throw Error('403')
        const kp = room.owner ? null : run('package').data
        const signer = run('direct-public')
        await save()
        return { kp, signer }
      }
      if (action === 'stock') {
        if (record) throw Error('duplicate key package')
        const value = run('package').data
        await save()
        return value
      }
      if (action === 'request') {
        if (state.joined && room.owner) throw Error('参加済み')
        if (state.joined) {
          // A refused request must leave the original membership intact.
          const [reply, snapshot] = JSON.parse(mls(me, id, '', JSON.stringify({ op: 'package' })))
          const result = await api('request/' + id, { package: reply.data, code: args.code })
          Object.assign(state, {
            snapshot,
            name: me,
            joined: false,
            after: result.after,
            package: reply.data,
          })
          delete state.pending
          await save()
          return result
        }
        if (!state.package) {
          state.package = run('package').data
          await save()
        }
        return api('request/' + id, { package: state.package, code: args.code })
      }
      // A list preview can consume new ciphertext, but must never retry
      // a pending outbound post, create a group or send a read receipt.
      if (action === 'preview') {
        if (!record) throw Error('端末の鍵がありません')
        if (state.pending?.action === 'post' && storage.readDMReceipt && room.timelineVersion > state.after) {
          const receipt = await storage.readDMReceipt(id, state.pending.body)
          if (receipt) await flush(receipt)
        }
        if (state.pending || (state.joined && (room.timelineVersion !== undefined
          ? state.after >= room.timelineVersion
          : state.log.filter((m) => !m.reaction).length >= room.last))) {
          if (storage.localInvite) storage.verifyRoster(room,run('status'))
          return state.log
        }
      }
      if (!record) {
        if (!room.owner || room.members.length > 1 || room.last > 0) throw Error('端末の鍵がありません')
        run('status')
        await save()
      }
      async function flush(confirmed) {
        const pending = state.pending
        if (!pending) return
        try {
          const receipt = confirmed ?? await api(
            pending.action + '/' + id,
            pending.action === 'post' ? { ...pending.body, timedReceipt: true } : pending.body,
          )
          const seq = receipt?.sequence ?? receipt
          if (pending.action === 'post')
            state.log.push({
              sequence: seq,
              postedAt: receipt?.postedAt,
              op: pending.body.ID,
              payer: !!pending.body.payment,
              ...(pending.body.reaction && { reaction: true }),
              text: pending.text,
              author: room.self || me,
            })
          state.after = seq
          state.sent = pending.body.ID
          delete state.pending
          await save()
        } catch (e) {
          // A rejected stale frame has not been accepted. Rebase on the new epoch.
          if (
            e.message === '409' ||
            ((room.guestDM || room.intro) && ['400', '403', '429'].includes(e.message)) ||
            (storage.localInvite && ['400','403','404','429'].includes(e.message)) ||
            (pending.body.payment && ['400', '403', '404', '422'].includes(e.message))
          ) {
            state.snapshot = pending.before
            delete state.pending
            await save()
          }
          throw e
        }
      }
      await flush()
      let data
      do {
        data = await api('read/' + id, { after: state.after })
        if (storage.localInvite && !state.joined) {
          const first=data.events[0]
          if (!Number.isSafeInteger(data.first) || data.first<=state.after || data.first>data.last ||
            first?.action!=='approve' || first.device!==me || !first.welcome) throw Error('403')
          state.after = data.first-1
        }
        for (const e of data.events) {
          if (e.sequence !== state.after + 1) throw Error('欠番')
          if (!state.joined) {
            if (e.action === 'approve' && e.device === me) {
              run('join', e.welcome)
              verifyGroup()
              state.joined = true
              delete state.package
            }
          } else {
            storage.verifyInbound?.(room,e)
            receiveEvent(state, groupId, e)
            if(e.action==='link')verifyGroup(e.sequence)
          }
          state.after = e.sequence
        }
        if (!storage.localInvite && data.events.length) await save()
      } while (state.after < data.last)
      if (!state.joined) throw Error('承認待ち')
      if (storage.localInvite) {
        storage.verifyRoster(data,run('status'))
        await save()
      }
      if (args.automatic && action === 'approve' && data.members.includes(args.device)) return state.log
      if (action === 'preview') return state.log
      if (action !== 'sync' && (!args.ID || args.ID !== state.sent)) {
        const before = state.snapshot
        const body = { ID: args.ID || crypto.randomUUID(), after: state.after }
        if (action === 'post') {
          if (args.payment) body.payment = args.payment
          if (args.reaction) {
            if (args.Text.startsWith('[change:')) checkChange(state.log, room.self || me, args.Text)
            body.reaction = true
          }
          if (data.viewerTargets?.length && !args.payment && !args.reaction) {
            if (args.media) body.viewerSkip='media'
            else {
              if (!storage.viewerCopies) throw Error('403')
              body.viewerCopies = await storage.viewerCopies(id,data.viewerTargets,body.ID,args.Text)
            }
          }
          body.cipher = run('seal', encode(args.Text)).data
          if (args.mentioned === true) body.mentioned = true
          if (args.mentionDevice) body.mentionDevice = args.mentionDevice
        } else {
          body.device = args.device
          const kp = action === 'approve' ? await api('package/' + id, { device: args.device }) : undefined
          Object.assign(body, run(action, kp, args.device))
          if (action === 'approve') verifyGroup()
          if (storage.localInvite) storage.verifyRoster(data,run('status'),action,args.device)
        }
        state.pending = { action, before, body, text: args.Text }
        await save()
        await flush()
      }
      return state.log
    } finally {
      db.close()
    }
  })
}
