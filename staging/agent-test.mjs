import { privacyLabels } from '../ui/parity/privacyLabels.ts'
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
  const registration = { name: 'Managed sample', handle: 'sample-agent' }
  await a.api('agent/', { ...registration, manage: true }, 400)
  await a.api('agent/', { name: registration.name, handle:'no spaces' }, 400)
  await a.api('agent/', { name: registration.name })
  const automatic=(await a.api('home')).profile.agents.find(row=>row.name===registration.name)
  assert.match(automatic.handle,/^bot-[a-f0-9]{8}$/)
  assert(!automatic.manage && !automatic.connections.length)
  await a.api('agent/'+automatic.id,{remove:true})
  await a.api('agent/', registration)
  await a.api('agent/', registration, 400)
  const readSample = async () => (await a.api('home')).profile.agents.find(row => row.handle === registration.handle)
  const created = await readSample()
  assert.equal(created.policy, 'mention')
  assert.equal(created.limit, 20)
  assert.equal(created.manage, false)
  assert.equal(created.recommend, false)
  assert.deepEqual(created.expertise, [])
  assert.deepEqual(created.categories, Object.keys(privacyLabels))
  assert.deepEqual(created.connections, [])
  assert(!Object.hasOwn(created, 'platform'))
  const path = 'agent/' + created.id
  const sampleKey = code()
  const sampleCid = await a.api('connection/' + created.id, { code: sampleKey, mcp: true })
  const sample = await start(sampleCid + '.' + sampleKey)
  const canManage = async () => (await sample.listTools()).tools.some(t => t.name === 'create')
  assert(!await canManage())
  const edit = { section: 'profile', ...registration, revision: created.revision, expertise: 'data, 文書', recommend: true }
  await a.api(path, { ...edit, manage: true }, 400)
  await a.api(path, edit)
  await a.api(path, edit, 409)
  const edited = await readSample()
  assert.deepEqual(edited.expertise, ['data', '文書'])
  assert.equal(edited.recommend, true)
  assert.equal(edited.policy, 'mention')
  assert.deepEqual(edited.categories, created.categories)
  assert(!await canManage())
  const permissions = {
    section: 'access', revision: edited.revision, policy: 'mention',
    limit: 12, start: '21:00', end: '08:00', manage: true, categories: JSON.stringify(created.categories),
  }
  await a.api(path, { ...permissions, name: 'forbidden' }, 400)
  await a.api(path, { ...permissions, limit: 201 }, 400)
  await a.api(path, { ...permissions, end: '' }, 400)
  await a.api(path, permissions)
  assert(await canManage())
  const permitted = await readSample()
  assert.deepEqual(permitted.expertise, edited.expertise)
  assert.deepEqual(permitted.connections, [sampleCid])
  assert.deepEqual(permitted.categories, created.categories)
  assert.equal(permitted.limit, 12)
  // Old clients sent one form with optional AI preferences and a platform label.
  const oldFields = { platform: 'Other', tone: 'legacy', private: 'sample', shared: 'example' }
  await a.api(path, { ...edit, ...permissions, ...oldFields, section: undefined, revision: permitted.revision, manage: false })
  const old = await readSample()
  assert(!await canManage())
  await a.api(path, { ...edit, revision: old.revision })
  const kept = await readSample()
  for (const [key, value] of Object.entries(oldFields)) assert.equal(kept[key], value)
  assert.equal(kept.limit, 12)
  assert.equal(kept.start, '21:00')
  assert.equal(kept.end, '08:00')
  assert.equal(kept.manage, false)
  await a.api(path, { remove: true })
  await assert.rejects(sample.listTools())
  await sample.close()
  console.log('PASS minimal managed registration, private defaults, separate access, revisions, legacy settings and MCP permissions')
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
