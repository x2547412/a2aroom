// Static pins and explicitly authorized introductions only. Never dial catalog data.
import { randomBytes, createHash } from 'node:crypto'
import { lookup } from 'node:dns'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { isIP } from 'node:net'
import ipaddr from 'ipaddr.js'
import WebSocket, { WebSocketServer } from 'ws'
import { discoveryPolicy, permitsDial, validateDiscovery } from './peer-discovery.mjs'

const path = '/peer-v1'
const max = 128 * 1024
const options = { maxPayload: max, maxFragments: 128, perMessageDeflate: false, autoPong: false }
const hostID = /^[a-f0-9]{32}$/
const nonce = /^[A-Za-z0-9_-]{43}$/
const digest = body => createHash('sha256').update(body).digest('base64url')
const validPort = n => Number.isInteger(n) && n >= 1024 && n <= 65535

export function publicPeerAddress(address) {
  if (!isIP(address) || address.includes('%')) return false
  const ip = ipaddr.parse(address)
  if (ip.range() !== 'unicast') return false
  if (ip.kind() === 'ipv4') return address !== '168.63.129.16' &&
    !ip.match(ipaddr.parse('198.18.0.0'),15)
  return ip.match(ipaddr.parse('2000::'), 3) &&
    !ip.match(ipaddr.parse('2001::'), 23) && !ip.match(ipaddr.parse('3fff::'), 20)
}

// Resolve at connection time and hand just these addresses to TLS. Reject mixed answers.
function safeLookup(host, opts, callback) {
  lookup(host, { ...opts, all: true }, (error, rows) => {
    if (error || !rows.length || rows.some(r => !publicPeerAddress(r.address)))
      return callback(Error('Invalid peer address'))
    if (opts.all) callback(null, rows)
    else callback(null, rows[0].address, rows[0].family)
  })
}
export function peerEndpoint(value) {
  if (typeof value !== 'string' || value.length > 280) return false
  const local = /^ws:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/peer-v1$/.exec(value)
  if (local) return validPort(Number(local[1]))
  if (!/^wss:\/\/[a-z0-9.-]+\/peer-v1$/.test(value)) return false
  let url
  try { url = new URL(value) } catch { return false }
  const domain = url.hostname
  return url.href === value && !isIP(domain) && domain.length <= 253 &&
    /\.[a-z][a-z0-9-]*$/.test(domain) &&
    !/\.(localhost|local|internal|invalid|test|onion|arpa)$/.test(domain) &&
    domain.split('.').every(s => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s))
}

export async function startWire({ identity, listen, peers, onUp, onDown, onData, discovery, replicas, replicaRoutes, direct, db, log = () => {} }) {
  const self = identity.host
  if (!hostID.test(self) || !Array.isArray(peers) || peers.length > 8 ||
      (listen != null && listen !== 0 && !validPort(listen))) throw Error('Invalid peer settings')
  const neighbors = new Map()
  for (const {host, url} of peers) {
    if (typeof host !== 'string' || !hostID.test(host) || host === self || neighbors.has(host) ||
        (url != null && !peerEndpoint(url))) throw Error('Invalid peer configuration')
    neighbors.set(host, {host, url, retry: 500})
  }

  validateDiscovery(discovery,peers,listen)
  if(discovery?.via && !db)throw Error('Missing discovery storage')
  const sockets = new Set()
  const replicaPin=peer=>!peer.via && replicas?.partners.some(p=>p.host===peer.host)
  let stopped = false, server, wss
  let policy
  function dial(peer) {
    if (!policy.eligible(peer) || !peer.url || peer.dialing || peer.active) return
    peer.dialing = true
    if(peer.via) {
      // Don't block receipt of other frames on DNS. Re-check consent and
      // object identity after asynchronous work and before opening the socket.
      permitsDial(peer).catch(()=>false).then(ok=>{
        if(!ok || !policy.eligible(peer) || peer.active){
          peer.dialing=false
          return retry(peer)
        }
        connect(peer)
      })
    } else connect(peer)
  }
  function connect(peer) {
    const socket = new WebSocket(peer.url, {
      ...options, lookup: safeLookup, agent: false, followRedirects: false,
      handshakeTimeout: 10000, rejectUnauthorized: true,
    })
    peer.outgoing=socket
    attach(socket, peer)
  }
  function retry(peer) {
    if (!policy.eligible(peer) || !peer.url || peer.active || peer.timer || peer.dialing) return
    peer.timer = setTimeout(() => {
      peer.timer = null
      dial(peer)
    }, peer.retry + Math.random()*250)
    peer.retry = Math.min(peer.retry * 2, 30000)
  }

  function attach(ws, outgoing) {
    sockets.add(ws)
    const challenge = randomBytes(32).toString('base64url')
    const role = outgoing ? 'dial' : 'accept'
    let peer = outgoing, remote, link, header
    let rx = 0, tx = 0, pending = 0, queued = 0, buffered = 0, seen = 0, pong = true
    let input = Promise.resolve(), output = Promise.resolve()
    let windowStart = Date.now(), pingTimer
    const close = () => ws.terminate()
    const deadline = setTimeout(close, 15000)
    const open = () => !stopped && ws.readyState === WebSocket.OPEN
    const hello = () => ws.send(JSON.stringify({host:self,challenge}))
    if (outgoing) ws.once('open', hello)
    else hello()
    ws.on('error', close)
    ws.on('close', () => {
      clearTimeout(deadline)
      clearInterval(pingTimer)
      sockets.delete(ws)
      if (outgoing) {outgoing.dialing=false;outgoing.outgoing=null}
      if (link && peer.active?.link === link) {
        peer.active = null
        log('peer down ' + peer.host)
        onDown(link)
      }
      retry(peer)
    })
    function admit() {
      if (Date.now() - windowStart >= 1000) { windowStart = Date.now(); seen = 0 }
      if (++seen > 192) { close(); return false }
      return true
    }
    ws.on('ping', data => { if (admit() && open()) ws.pong(data) })
    ws.on('pong', () => { if (admit()) pong = true })

    // Two frames per message: a small signed header and the exact UTF-8 payload.
    // Each hop binds the body to this connection, direction and sequence.
    function send(body) {
      if (!open() || peer.active?.link !== link || typeof body !== 'string') return false
      const bytes = Buffer.byteLength(body)
      if (bytes > max || queued + bytes + ws.bufferedAmount > 4*max || pending >= 64) return false
      queued += bytes
      pending++
      output = output.then(async () => {
        if (!open()) return
        const token = await identity.sign({kind:'peer-data',from:self,to:peer.host,
          challenge:remote,seq:++tx,body:digest(body)})
        if (!open()) return
        if (ws.bufferedAmount + bytes + token.length > 5*max) return close()
        ws.send(token)
        ws.send(body)
      }).catch(close).finally(() => { queued -= bytes; pending-- })
      return true
    }
    async function receive(raw) {
      if (!open()) return
      if (!header && raw.length > 4096) return close()
      const data = raw.toString()
      if (!remote) {
        const hello = JSON.parse(data)
        if (typeof hello.challenge !== 'string' || !nonce.test(hello.challenge) ||
            hello.challenge === challenge || (outgoing && hello.host !== outgoing.host)) return close()
        peer = neighbors.get(hello.host)
        if (!policy.eligible(peer) || (outgoing && peer!==outgoing)) return close()
        remote = hello.challenge
        const proof = await identity.sign({kind:'peer-hello',from:self,to:peer.host,role,
          challenge,echo:remote,...policy.hello(peer),...(identity.domains?.peer && {domainV1:true}),
          ...(replicaPin(peer) && {replicasV1:true,...(replicaRoutes && {replicaRoutesV1:true,replicaVisitV1:true})}),
          ...(!peer.via && direct?.hello(peer.host))})
        if (open()) ws.send(proof)
        return
      }
      if (header) {
        if (header.body !== digest(data) || peer.active?.link !== link) return close()
        header = null
        if(!await policy.receive(peer,data))await onData(link,data)
        return
      }
      const msg = await identity.verify(data, peer.host)
      if (!open() || !policy.eligible(peer) || msg.from !== peer.host || msg.to !== self) return close()
      if (link) {
        if (msg.kind !== 'peer-data' || msg.challenge !== challenge || msg.seq !== ++rx ||
            typeof msg.body !== 'string' || !nonce.test(msg.body)) return close()
        header = msg
        return
      }
      if (msg.kind !== 'peer-hello' || msg.role !== (outgoing ? 'accept':'dial') ||
          msg.challenge !== remote || msg.echo !== challenge) return close()
      if(!!peer.via !== (msg.discoveryV1==='direct'))return close()
      // If both nodes dial simultaneously, keep the lower host's outbound link.
      const preferred = !!outgoing === (self < peer.host)
      if (peer.active) {
        if (peer.active.preferred || !preferred) return close()
        const prior = peer.active.link
        peer.active = null
        prior.close()
        onDown(prior)
      }
      clearTimeout(deadline)
      peer.retry = 500
      const labels = identity.domains?.peer || identity.domains?.publish
      link = {host:peer.host,send,close,domainV1:!!labels && msg.domainV1===true,
        directPauseV1:!peer.via && msg.directPauseV1===true,
        directV1:!peer.via && direct?.accepts(peer.host,msg.directV1)===true,
        replicasV1:!!replicaPin(peer) && msg.replicasV1===true,
        replicaVisitV1:!!replicaRoutes && !!replicaPin(peer) && msg.replicasV1===true && msg.replicaVisitV1===true,
        replicaRoutesV1:!!replicaRoutes && !!replicaPin(peer) && msg.replicasV1===true && msg.replicaRoutesV1===true,
        learned:!!peer.via,transit:!!peer.via && discovery?.transit===true && msg.transit===true}
      peer.active = {link,preferred}
      await policy.up(peer,msg)
      if(!open() || peer.active?.link!==link)return close()
      pingTimer = setInterval(() => {
        if (!open() || !pong) return close()
        pong = false
        ws.ping()
      }, 20000)
      log('peer up ' + peer.host)
      await onUp(link)
    }
    let waiting = 0
    ws.on('message', (raw, binary) => {
      if (!admit() || binary || waiting >= 128 || buffered + raw.length > max*5) return close()
      buffered += raw.length
      waiting++
      input = input.then(() => receive(raw)).catch(close).finally(() => {
        buffered -= raw.length
        waiting--
      })
    })
  }

  policy=discoveryPolicy({identity,config:discovery,db,neighbors,dial,log})
  if (listen != null) {
    let since = Date.now(), attempts = 0
    wss = new WebSocketServer({...options, noServer:true, clientTracking:false})
    server = createServer({maxHeaderSize:8192, headersTimeout:5000, requestTimeout:5000},
      (_, res) => res.writeHead(404, {Connection:'close'}).end())
    server.maxConnections = 24
    server.setTimeout(6000)
    server.on('upgrade', (req, socket, head) => {
      if (Date.now() - since >= 10000) { since = Date.now(); attempts = 0 }
      if (stopped || req.method !== 'GET' || req.url !== path || req.headers.origin ||
          req.headers['sec-websocket-protocol'] || ++attempts > 32 || sockets.size >= 16)
        return socket.destroy()
      wss.handleUpgrade(req, socket, head, ws => attach(ws))
    })
    try {
      server.listen(listen, '127.0.0.1')
      await once(server, 'listening')
    } catch(error) {
      policy.stop()
      wss.close()
      server.close()
      throw error
    }
  }
  for (const peer of neighbors.values()) dial(peer)
  return {
    port:server?.address().port ?? null,
    async close() {
      if (stopped) return
      stopped = true
      policy.stop()
      for (const peer of neighbors.values()) clearTimeout(peer.timer)
      const done = [...sockets].map(ws => new Promise(resolve => ws.once('close', resolve)))
      for (const ws of sockets) ws.terminate()
      if (server) {
        wss.close()
        done.push(new Promise(resolve => server.close(resolve)))
        server.closeAllConnections()
      }
      await Promise.all(done)
    },
  }
}
