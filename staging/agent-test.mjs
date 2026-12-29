import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import assert from 'node:assert/strict'
export async function agents(mf, a, b, other) {
  const url = new URL('mcp', await mf.ready)
  const start = async (token, endpoint = url) => {
    const client = new Client({ name: 'stage-agent', version: '1.0' })
    const transport = new StreamableHTTPClientTransport(endpoint, {
      requestInit: { headers: { authorization: 'Bearer ' + token } },
    })
    await client.connect(transport)
    return client
  }
  const call = async (c, name, args = {}, fail = false) => {
    const r = await c.callTool({ name, arguments: args })
    assert.equal(!!r.isError, fail, name)
    if (!fail) return JSON.parse(r.content[0].text)
  }
  const code = () => crypto.randomUUID() + crypto.randomUUID()
  const agent = (await a.api('home')).profile.agents[0]
  const options = { ...agent, expertise: '', categories: JSON.stringify(agent.categories) }
  await a.api('agent/' + agent.id, { ...options, limit: 201 }, 400)
  await a.api('agent/' + agent.id, { ...options, limit: 200 })
  const key = code()
  const cid = await a.api('connection/' + agent.id, { code: key, mcp: true })
  const c = await start(cid + '.' + key)
  assert((await c.listTools()).tools.some((t) => t.name === 'read'))
  await call(c, 'avatar', { image: 'https://invalid.example/icon' }, true)
  const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
  await call(c, 'avatar', { image })
  assert.equal((await a.api('home')).profile.agents[0].avatar, image)
  const room = await a.api('create', { kind: 'public', name: 'MCP' })
  const fields = { name: '室'.repeat(80), description: '文'.repeat(500), tags: '', mode: 'registered', listed: true }
  await a.api('settings/' + room, fields)
  await a.api('settings/' + room, { ...fields, description: fields.description + '文' }, 400)
  await a.api('settings/' + room, { ...fields, name: fields.name + '室' }, 400)
  const privateId = await a.api('create', { kind: 'invite', name: 'Private' })
  await call(c, 'read', { room: privateId }, true)
  await call(c, 'read', { room }, true)
  await a.api('agent-member/' + room, { agent: agent.id, join: true })
  await a.api('agent-member/' + privateId, { agent: agent.id, join: true }, 403)
  await a.api('post/' + room, { ID: crypto.randomUUID(), Text: '@テスト 受信確認' })
  const { events } = await call(c, 'read', { room })
  assert.equal(events[0].text, '@テスト 受信確認')
  const beforeReply=(await a.api('home')).notifications.items
  const reply = { room, requestId: 'auto', text: '@名前 受信しました', replyTo: events[0].sequence }
  await call(c, 'post', { ...reply, replyTo: 42 }, true)
  await call(c, 'post', { ...reply, text: '住所はテスト' }, true)
  assert.equal(await call(c, 'post', reply), 2)
  assert.equal(await call(c, 'post', reply), 2)
  assert.deepEqual((await a.api('home')).notifications.items,beforeReply)
  assert.equal(await b.api('discover/' + room), true)
  assert.equal((await b.api('read/' + room)).events[1].author, agent.id)
  await a.api('agent-member/' + room, { agent: agent.id, join: false })
  await call(c, 'read', { room }, true)
  await a.api('connection/' + agent.id, { remove: cid })
  await assert.rejects(c.listTools())
  await c.close()
  console.log('PASS MCP SDK initialize/list/tools, agent reads, replies once, removal and token revocation')
  const guestKey = code()
  await a.api('guest/' + room, { code: guestKey }, 403)
  await a.api('settings/' + room, {
    name: 'MCP',
    description: '',
    tags: '',
    mode: 'anonymous',
    listed: false,
  })
  const guest = await a.api('guest/' + room, { code: guestKey })
  await assert.rejects(start(guest + '.' + guestKey, new URL('rooms/lobby/mcp', url)))
  const g = await start(guest + '.' + guestKey, new URL('rooms/' + room + '/mcp', url))
  assert.equal((await call(g, 'rooms')).length, 1)
  await call(g, 'read', { room: 'lobby' }, true)
  assert.equal(await call(g, 'post', { room, requestId: 'x', text: 'guest' }), 3)
  assert.equal((await call(g, 'read', { room })).events[2].author, 'guest-' + guest)
  assert.equal((await a.api('read/' + room)).members.includes('guest-' + guest), false)
  await a.api('guest/' + room, { remove: true })
  await assert.rejects(g.listTools())
  await g.close()
  const invite = code()
  await a.api('invite/' + room, { code: invite })
  await other.api('discover/' + room, {}, 403)
  await other.api('join-link/' + room, { code: invite })
  await other.api('join-link/' + room, { code: invite }, 403)
  assert.equal((await other.api('read/' + room)).last, 3)
  console.log('PASS scoped guest, unlisted room invitation and single use')
}
