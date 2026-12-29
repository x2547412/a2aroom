// Explicit staging view only. The selected node supplies an index; all content
// requests, including retries, use the placement's storage node.
import { openDB } from 'idb'
import { generateKeyPair, exportJWK } from 'jose'
import { distinguish } from '../ui/mesh.js'
import { descriptor } from './mesh.js'
import { browserOutbox, command } from './tenant-client.js'

async function call(slot, action, body) {
  if (!['north', 'south', 'west'].includes(slot)) throw Error('placement')
  const res = await fetch('/tenancy/' + slot + '/' + action, {
    method: 'POST',
    redirect: 'error',
    credentials: 'same-origin',
    headers: { 'X-Room-UI': '1' },
    body,
  })
  if (!res.ok) throw Error(String(res.status))
  return res.json()
}
export async function tenantRows() {
  const source = new URLSearchParams(location.search).get('tenancy')
  if (!['north', 'south', 'west'].includes(source)) return []
  const rows = await call(source, 'list')
  const hosts = distinguish(rows.map(r => r.host))
  return rows.map((r, i) => ({ ...r, tenant: true, description: hosts[i].name }))
}
export async function tenantReachable(row) {
  const rows = await call(row.slot, 'list')
  return rows.some((r) => r.host.id === row.host.id && r.host.nodeId === row.host.nodeId && !r.offline)
}
let device
async function localKey() {
  const db = await openDB('staging-tenant-device', 1, { upgrade: (db) => db.createObjectStore('keys') })
  try {
    const stored = await db.get('keys', 'user')
    if (stored) return stored
    const pair = await generateKeyPair('EdDSA', { extractable: false })
    const identity = await descriptor('u', await exportJWK(pair.publicKey))
    try {
      await db.add('keys', { identity, privateKey: pair.privateKey }, 'user')
    } catch (e) {
      if (e.name !== 'ConstraintError') throw e
    }
    return db.get('keys', 'user')
  } finally {
    db.close()
  }
}
export async function tenantDirect(row, joined, action, body) {
  const path = { host: row.host.id, room: row.id },
    node = row.host.nodeId
  if (action === 'messages' && !joined) return { messages: [], people: 0 }
  const key = await (device ??= localKey())
  const send = async (verb, args) => call(row.slot, 'command', await command(key, node, verb, args))
  if (action === 'messages') {
    const messages = []
    let page
    do {
      page = await send('read', { ...path, after: messages.length })
      for (const e of page.events) {
        let text = e.body
        if (e.attached && text.startsWith('[添付]')) {
          let meta
          try { meta = JSON.parse(text.slice(4)) } catch {}
          if (Array.isArray(meta) && meta.length === 2 && meta.every(v => typeof v === 'string')) {
            const data = await send('attachment', { ...path, sequence: e.sequence })
            text = '[添付]' + JSON.stringify([...meta, data])
          }
        }
        messages.push({ text, postedAt: e.at * 1000, sequence: e.sequence })
      }
    } while (messages.length < page.last)
    return { messages, people: page.people }
  }
  const outbox = await browserOutbox(send, node, key.identity.id)
  if (action === 'join') {
    const ack = await send('join', path)
    const receipts = await outbox.resume(path.host, path.room)
    const slot = 'pending.' + path.room
    const pending = JSON.parse(sessionStorage.getItem(slot) || 'null')
    if (pending && receipts.some((ack) => !ack.pending && ack.op === pending.ID))
      sessionStorage.removeItem(slot)
    return ack
  }
  let text = body.Text, data = null
  if (body.file && text.startsWith('[添付]')) {
    const [name, type, bytes] = JSON.parse(text.slice(4))
    text = '[添付]' + JSON.stringify([name, type])
    data = bytes
  }
  const receipt = await outbox.post(path.host, path.room, text, data, body.ID)
  if (receipt.pending) throw Error('pending')
  return receipt.sequence
}
