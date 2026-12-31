import WebSocket from 'ws'
import { readFileSync, existsSync } from 'node:fs'
import { access, local } from './link.mjs'

// The relay can request only the public catalog, guest participation or public history.
export function tunnel(root, h, authenticate) {
  let stopped = false,
    ws,
    retry,
    timer,
    delay = 1000
  let revision=0
  // Same-process local and pinned-peer writes have no CLI catalog-change file.
  h.catalogChanged=()=>{ revision++ }
  const stamp = () => revision + ':' +
    (existsSync(root + '/catalog-change') ? readFileSync(root + '/catalog-change', 'utf8') : '')
  function open(headers) {
    if (stopped) return
    const socket = (ws = new WebSocket(h.central.replace(/^http/, 'ws') + '/relay/connect?host=' + h.host, {
      headers,
      origin: h.central,
      handshakeTimeout: 10000,
      maxPayload: 65536,
      followRedirects: false,
    }))
    let change = stamp()
    const send = (data) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(data))
    }
    async function sync(reason) {
      const rows = await local(h, 'catalog')
      send({
        action: 'catalog',
        reason,
        rows: rows.map((r) => ({
          id: r.id,
          name: r.name,
          kind: 'public',
          count: r.message_count,
          people: r.human_count,
          lastPostAt: r.lastPostAt,
        })),
      })
    }
    socket.on('message', async (raw) => {
      let msg
      try {
        msg = JSON.parse(raw)
        if (msg.action === 'catalog') return await sync(msg.reason)
        if (msg.action === 'listed') {
          delay = 1000
          console.error('CLI relay', msg.reason, new Date(msg.at).toISOString(), 'rooms', msg.count)
          return
        }
        if (
          !['join', 'post', 'messages'].includes(msg.action) ||
          !msg.id?.startsWith('fed-cli-' + h.host + '-')
        )
          return
        const value = await local(h, msg.action, msg.id, msg.data)
        send({ action: 'reply', request: msg.request, status: 200, value })
        if (msg.action !== 'messages') await sync('update')
      } catch (e) {
        if (msg?.request) send({ action: 'reply', request: msg.request, status: Number(e.message) || 502 })
        else socket.close()
      }
    })
    socket.on('open', () => {
      let ticks = 0,
        pong = true
      socket.on('pong', () => {
        pong = true
      })
      timer = setInterval(() => {
        if (++ticks % 20 === 0) {
          if (!pong) return socket.terminate()
          pong = false
          socket.ping()
        }
        const next = stamp()
        if (next !== change) {
          change = next
          sync('update').catch(() => socket.close())
        }
      }, 1000)
    })
    socket.on('error', () => console.error('CLI relay unavailable'))
    socket.on('close', () => {
      clearInterval(timer)
      reconnect()
    })
  }
  function reconnect() {
    if (stopped) return
    retry = setTimeout(connect, delay)
    delay = Math.min(60000, delay * 2)
  }
  function connect() {
    try {
      if (authenticate) {
        authenticate().then(headers => { if (!stopped) open(headers) }).catch(reconnect)
      } else open(access(h.central))
    } catch (error) {
      if (process.env.A2AROOM_RESIDENT !== '1') {
        if (!ws) throw error
        console.error('Cloudflare Access authentication required')
        return
      }
      // A resident host can outlive Access. Keep serving local visitors
      // and retry the normal helper after the operator renews their login.
      console.error('CLI relay unavailable, retrying')
      reconnect()
    }
  }
  connect()
  return () => {
    stopped = true
    clearInterval(timer)
    clearTimeout(retry)
    ws?.close()
  }
}
