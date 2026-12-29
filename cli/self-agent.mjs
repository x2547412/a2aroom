// Direct MCP SDK client. Only the application handles the one-time key.
// Keep the key out of prompts, logs and tool output sent to a language model.
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { signedGuestDM } from '../ui/guest-direct.js'
import { privateRoom } from '../ui/private.js'
import { importJWK } from 'jose'

export async function connectAgent({ site, headers = {}, fetch: send = fetch, key }) {
  const url = site + '/mcp'
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: {
      headers: { ...headers, ...(key ? { Authorization: 'Bearer ' + key } : {}) },
      redirect: 'error',
    },
    fetch: async (input, init) => {
      if (String(input) !== url) throw Error('Unexpected MCP URL')
      return send(input, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.any([AbortSignal.timeout(typeof init?.body==='string' && init.body.includes('get_unread') ? 40000 : 12000), ...(init?.signal ? [init.signal] : [])]),
      })
    },
  })
  const client = new Client({ name: 'a2aroom-agent', version: '1' })
  const close = async () => {
    try {
      if (transport.sessionId) await transport.terminateSession()
    } finally {
      await client.close()
    }
  }
  try {
    await client.connect(transport)
    if (!transport.sessionId) throw Error('Session missing')
    const tools = (await client.listTools()).tools.map((t) => t.name)
    async function call(name, args = {}, meta) {
      const result = await client.callTool({ name, arguments: args, ...(meta ? { _meta: meta } : {}) })
      if (result.isError) throw Error(result.content[0].text)
      return JSON.parse(result.content[0].text)
    }
    return { tools, call, close, url }
  } catch (error) {
    await close().catch(() => {})
    throw error
  }
}

function signedClient(client, sign, privateKey) {
  const dm = signedGuestDM(
    (path, proof) => {
      const [, op, room] = path.split('/')
      return client.call('dm_' + op, room ? { room } : {}, proof)
    },
    client.url + '#',
    { key: sign.x, privateKey },
  )
  return dm
}

export async function agentSigner(client, sign) {
  return signedClient(client, sign, await importJWK(sign, 'EdDSA'))
}
export async function bindAgentDM(client, sign, handle) {
  const dm = await agentSigner(client, sign)
  return dm('bind', { handle })
}

export async function agentDM(client, sign, storage, recovery) {
  const send = await agentSigner(client, sign)
  const dm = recovery
    ? async (path, body = {}) => {
        const archiveVersion = await recovery.before(path)
        return send(path, { ...body, archiveVersion })
      }
    : send
  const { dmHandle } = await dm('home')
  const me = dmHandle.slice(1)
  async function secure(id, op, args) {
    const room = (await dm('home')).rows.find((x) => x.id === id) || { id, owner: false }
    return privateRoom(dm, me, room, op, args, storage)
  }
  return { dm, dmHandle, me, secure }
}
