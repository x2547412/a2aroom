import { sign } from './catalog.js'

// Client keys never enter a tenancy RPC. Authorization and the public placement
// have different audiences and contents: the directory never sees the account.
export async function credentials(pair, node, parent, owner, now = Math.floor(Date.now() / 1000)) {
  const common = { iat: now, exp: now + 366 * 86400, aud: node, sub: parent, gen: 1 }
  return {
    grant: await sign(pair, 'tenant-owner+jwt', { ...common, owner }),
    placement: await sign(pair, 'placement+jwt', { ...common, scope: 'public' }),
  }
}
export function command(user, node, action, args = {}, now = Math.floor(Date.now() / 1000)) {
  return sign(user, 'tenant-action+jwt', {
    aud: node,
    action,
    args,
    iat: now,
    exp: now + 90,
    jti: crypto.randomUUID(),
  })
}

// One durable draft per destination and operation. A missing acknowledgement
// leaves the exact same message ID in storage; authentication is renewed on retry.
export class TenantOutbox {
  constructor(storage, send, node, user) {
    this.storage = storage
    this.send = send
    this.node = node
    this.user = user
    this.prefix = 'tenancy:' + node + ':' + user + ':'
  }
  async post(host, room, body, attachment = null, op = crypto.randomUUID()) {
    const key = this.prefix + host + ':' + room + ':' + op
    const draft = { host, room, body, attachment, op }
    const prior = await this.storage.get(key)
    if (prior && JSON.stringify(draft) !== JSON.stringify(prior)) throw Error('message conflict')
    await this.storage.set(key, draft)
    return this.retry(key)
  }
  async retry(key) {
    if (!key.startsWith(this.prefix)) throw Error('destination')
    const draft = await this.storage.get(key)
    if (!draft || key !== this.prefix + draft.host + ':' + draft.room + ':' + draft.op)
      throw Error('destination')
    try {
      const ack = await this.send('post', draft)
      if (
        ack.op !== draft.op ||
        ack.node !== this.node ||
        ack.host !== draft.host ||
        ack.room !== draft.room ||
        ack.user !== this.user
      )
        throw Error('receipt')
      await this.storage.delete(key)
      return ack
    } catch {
      return { pending: true, status: '未送信（受領未確認）', key, op: draft.op }
    }
  }
  async resume(host, room) {
    const scope = host ? this.prefix + host + ':' + room + ':' : this.prefix
    const results = []
    for (const key of await this.storage.keys())
      if (key.startsWith(scope)) results.push(await this.retry(key))
    return results
  }
}
export async function browserOutbox(send, node, user) {
  const { openDB } = await import('idb')
  const db = await openDB('mesh-unsent', 1, {
    upgrade(db) {
      db.createObjectStore('pending')
    },
  })
  return new TenantOutbox(
    {
      get: (k) => db.get('pending', k),
      set: (k, v) => db.put('pending', v, k),
      delete: (k) => db.delete('pending', k),
      keys: () => db.getAllKeys('pending'),
    },
    send,
    node,
    user,
  )
}
