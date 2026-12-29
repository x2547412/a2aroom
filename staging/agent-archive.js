// The /mcp gateway supplies the registered handle, never a caller-selected account.
// Reads return opaque data. Writes also require the already bound signing device.
const versionId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const root = (alias) => 'agent-archive:' + alias
const part = (key, bank, index) => key + ':' + bank + ':' + index

export function readAgentArchive(store, alias, { version, index }) {
  const key = root(alias)
  const head = store.get(key)
  if (version === undefined && index === undefined)
    return head ? { version: head.version, count: head.count } : { version: null, count: 0 }
  if (!head || head.version !== version) return { status: 409 }
  if (!Number.isInteger(index) || index < 0 || index >= head.count) return { status: 400 }
  return { data: store.get(part(key, head.bank, index)) }
}

// Called inside the direct-message transaction. Keep the last complete snapshot
// readable during uploads and switch banks only after every part is present.
export function writeAgentArchive(store, alias, { previous, version, index, count, data }) {
  const key = root(alias)
  const head = store.get(key)
  if ((head?.version ?? null) !== previous || previous === version) return { status: 409 }
  if (
    typeof version !== 'string' ||
    !versionId.test(version) ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 64 ||
    !Number.isInteger(index) ||
    index < 0 ||
    index >= count ||
    typeof data !== 'string' ||
    !data.length ||
    data.length > 240000 ||
    !/^[A-Za-z0-9_.-]+$/.test(data) ||
    (index === 0 && !data.startsWith('eyJ'))
  )
    return { status: 400 }
  const staging = key + ':upload'
  const upload = store.get(staging)
  if (index && (upload?.version !== version || upload.count !== count || upload.next !== index))
    return { status: 409 }
  const bank = head?.bank === 1 ? 0 : 1
  store.put(part(key, bank, index), data)
  if (index + 1 === count) {
    store.put(key, { version, count, bank })
    store.put(staging, null)
    if (head) for (let i = 0; i < head.count; i++) store.put(part(key, head.bank, i), null)
  } else store.put(staging, { version, count, next: index + 1 })
  return { data: { version, index } }
}
