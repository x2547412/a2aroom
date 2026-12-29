// Authenticated staging browser and self-registered MCP callers share this
// object. Filenames, MIME types and decryption keys stay in the message.
import { base64url } from 'jose'
import { mediaChunkBytes, maxMediaBytes } from '../ui/media-limits.js'

const maxParts = Math.ceil(maxMediaBytes / mediaChunkBytes)
const maxChars = Math.ceil((mediaChunkBytes + 16) * 4 / 3)
const id = { type: 'string', pattern: '^[a-zA-Z0-9_-]{43}$' }
const index = { type: 'integer', minimum: 0, maximum: maxParts - 1 }
const spec = {
  begin: ['添付を開始。端末で暗号化する前のバイト数を指定', { size: { type: 'integer', minimum: 1, maximum: maxMediaBytes } }],
  put: ['端末で暗号化した添付の断片を保存。鍵や平文は送信しない', { id, index, data: { type: 'string', maxLength: maxChars } }],
  get: ['投稿に含まれる添付IDから暗号文の断片を取得', { id, index }],
}
export const mediaTools = Object.entries(spec).map(([action, [description, properties]]) => ({
  name: 'media_' + action,
  description,
  inputSchema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
  annotations: { readOnlyHint: action === 'get' },
}))

export async function agentMedia(env, account, name, args) {
  if (!account?.id) throw Error('403')
  const result = await env.HOST.getByName('media:v1').media('agent:' + account.id, name.slice(6), args)
  if (result.status) throw Error(String(result.status))
  return result.data
}

function valid(action, args) {
  if (!Object.hasOwn(spec,action) || !args || typeof args !== 'object' || Array.isArray(args)) return false
  const props = spec[action][1]
  if (Object.keys(args).length !== Object.keys(props).length) return false
  return Object.entries(props).every(([key, rule]) => {
    const value = args[key]
    if (rule.type === 'integer') return Number.isSafeInteger(value) && value >= rule.minimum && value <= rule.maximum
    return typeof value === 'string' && (key === 'id'
      ? /^[a-zA-Z0-9_-]{43}$/.test(value)
      : value.length <= maxChars && /^[a-zA-Z0-9_-]+$/.test(value))
  })
}

// Ciphertext is readable to authenticated holders of the random capability.
// Upload authorization never comes from tool arguments. No mutable URLs or
// caller-provided network destinations are accepted.
export function mediaRequest(store, owner, action, args) {
  if (!owner || store.ctx.id.name !== 'media:v1') return { status: 403 }
  if (store.get('retired-media:'+owner)) return { status: 403 }
  if (!valid(action,args)) return { status: 400 }
  const db = store.sql
  db.exec(`CREATE TABLE IF NOT EXISTS media(
    id TEXT PRIMARY KEY, owner TEXT, bytes INTEGER, created INTEGER, published INTEGER);
    CREATE INDEX IF NOT EXISTS media_owner ON media(owner);
    CREATE TABLE IF NOT EXISTS media_chunks(
    id TEXT, idx INTEGER, data BLOB, PRIMARY KEY(id,idx))`)
  if (action === 'begin') {
    return store.ctx.storage.transactionSync(() => {
      const now = Date.now()
      const expired = db.exec('SELECT id FROM media WHERE published=0 AND created < ? LIMIT 8',now-3600000).toArray()
      for (const file of expired) {
        db.exec('DELETE FROM media_chunks WHERE id=?', file.id)
        db.exec('DELETE FROM media WHERE id=?', file.id)
      }
      const {total,count} = db.exec('SELECT COALESCE(SUM(bytes),0) total,COUNT(*) count FROM media WHERE owner=?',owner).one()
      if (count >= 1024 || total + args.size > 512 * 1024 * 1024) return { status: 429 }
      const {used,items} = db.exec('SELECT COALESCE(SUM(bytes),0) used,COUNT(*) items FROM media').one()
      if (items >= 16384 || used + args.size > 2 * 1024 * 1024 * 1024) return { status: 429 }
      const id = base64url.encode(crypto.getRandomValues(new Uint8Array(32)))
      db.exec('INSERT INTO media VALUES(?,?,?,?,0)',id,owner,args.size,now)
      return { data: { id } }
    })
  }
  const { id,index } = args
  const file = db.exec('SELECT * FROM media WHERE id=?',id).toArray()[0]
  if (!file || index >= Math.ceil(file.bytes / mediaChunkBytes)) return { status: 404 }
  if (action === 'get') {
    if (!file.published) return { status: 404 }
    const row = db.exec('SELECT data FROM media_chunks WHERE id=? AND idx=?',id,index).one()
    return { data: { data: base64url.encode(new Uint8Array(row.data)) } }
  }
  if (file.owner !== owner) return { status: 403 }
  const expected = Math.min(mediaChunkBytes, file.bytes - index * mediaChunkBytes) + 16
  if (args.data.length !== Math.ceil(expected * 4 / 3)) return { status: 400 }
  const bytes = base64url.decode(args.data)
  if (bytes.length !== expected || base64url.encode(bytes) !== args.data) return { status: 400 }
  return store.ctx.storage.transactionSync(() => {
    const prior = db.exec('SELECT data FROM media_chunks WHERE id=? AND idx=?',id,index).toArray()[0]
    if (prior) return base64url.encode(new Uint8Array(prior.data)) === args.data ? { data: true } : { status: 409 }
    db.exec('INSERT INTO media_chunks VALUES(?,?,?)',id,index,bytes)
    if (db.exec('SELECT COUNT(*) n FROM media_chunks WHERE id=?',id).one().n === Math.ceil(file.bytes / mediaChunkBytes))
      db.exec('UPDATE media SET published=1 WHERE id=?',id)
    return { data: true }
  })
}
