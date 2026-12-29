import { discovery } from './federation'
import { visitorMcp } from './guest-mcp'

// Public, staging-only feeds without a CLI relay. Never forward headers,
// follow redirects or accept a user-supplied origin.
const peers = new Set()

export function federationTransport(env, site) {
  const relay = env.HOST.getByName('directory:cli-relay')
  const headers = { origin: site, 'X-Room-UI': '1' }
  const directory = async () =>
    (await discovery(new Request(site + '/federation/list', { method: 'POST', headers }), env)).json()

  const forward = async (id, action, data) => {
    const result = await relay.relayRequest(id, action, data)
    if (result.status !== 200) throw Error(String(result.status))
    return result.value
  }
  // Resolve each operation against today's public directory. A transport
  // address must never be accepted from tool arguments or user metadata.
  function endpoint(r) {
    if (r.tenant || !peers.has(r.origin) || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(r.remoteId)) return null
    return r.origin + '/federation/' + r.remoteId
  }
  async function direct(r, action, proof) {
    const base = endpoint(r)
    if (!base || !['messages', 'guest-join', 'guest-post'].includes(action)) throw Error('403')
    const response = await fetch(base + '/' + action, {
      headers: { origin: site, ...(proof && { 'content-type': 'application/json' }) },
      ...(proof && { method: 'POST', body: JSON.stringify({ key: proof.key, token: proof.token }) }),
      redirect: 'manual',
      credentials: 'omit',
      signal: AbortSignal.timeout(8000),
    })
    if (!response.ok) throw Error(String(response.status))
    if (!response.headers.get('content-type')?.startsWith('application/json')) throw Error('502')
    const sizeLimit = proof ? 1024 : 8 * 1024 * 1024
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let raw = '',
      size = 0
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > sizeLimit) {
        await reader.cancel()
        throw Error('413')
      }
      raw += decoder.decode(value, { stream: true })
    }
    return JSON.parse(raw + decoder.decode())
  }
  return { directory, forward, endpoint, direct }
}

export async function visitorService(req, env, officialRooms) {
  const site = new URL(req.url).origin
  const shared = env.HOST.getByName('mesh:shared')
  const { directory, forward, direct } = federationTransport(env, site)
  let hosts, official, remote
  return visitorMcp(req, {
    async list() {
      if (!official) {
        const [entries, peers] = await Promise.all([officialRooms(), directory()])
        hosts = new Map(entries.map((e) => [e.id, e.host]))
        official = entries.map((e) => ({ ...e.room, source: 'official' }))
        remote = peers.map((r) => ({
          ...r,
          id: r.relay ? r.transportId : r.id,
          source: r.relay ? 'relay' : 'federated',
        }))
      }
      return [...official, ...remote]
    },
    placement: async () => (await shared.ensureHost()).id,
    async history(r, after) {
      if (r.source === 'federated') return (await direct(r, 'messages')).messages
      const page =
        r.source === 'relay'
          ? await forward(r.id, 'messages', { after })
          : await hosts.get(r.id).publicHistory(r.id, after)
      if (!page.events.every((e, i) => e.sequence === after + i + 1)) throw Error('履歴連番異常')
      return page.events
    },
    async write(action, id, proof) {
      const { key, token } = proof
      if (typeof key !== 'string' || typeof token !== 'string') throw Error('署名不正')
      if (id.startsWith('fed-cli-')) return forward(id, action, { key, token, site })
      const host = action === 'create' ? shared : hosts.get(id)
      const result = await host.participate(id, site + '/guest/mcp#' + id, action, {
        key,
        token,
        receipt: true,
      })
      if (typeof result === 'number' && result !== 200) throw Error(String(result))
      if (action === 'create') {
        const row = (await shared.publicRooms()).find((r) => r.id === id)
        if (row) official.push({ ...row, source: 'official' })
      }
      return result
    },
  })
}
