// Local fixtures only. No access to production or the user's host keys.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomBytes, createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import WebSocket from 'ws'
import { CompactSign, compactVerify, exportJWK, generateKeyPair } from 'jose'
import { transportID } from '../staging/host-proof.js'
import { startWire, peerEndpoint, publicPeerAddress } from './peer-wire.mjs'

for (const ip of ['127.0.0.1','10.1.2.3','169.254.169.254','100.64.0.3','224.0.0.1','168.63.129.16','198.18.0.1','198.19.255.255',
  '192.168.1.1','0.0.0.0','::1','fc00::1','::ffff:127.0.0.1','2001:db8::1','2002:aaaa::','3fff::1','invalid'])
  assert.equal(publicPeerAddress(ip), false, ip)
for (const ip of ['8.8.8.8','2606:4700:4700::1111']) assert(publicPeerAddress(ip))
for (const address of ['wss://127.0.0.1','wss://[::1]','wss://0x7f000001','wss://peer.local',
  'wss://user@peer.example','wss://peer.example:444','https://peer.example','ws://peer.example',
  'ws://127.0.0.1:80','ws://localhost:4321','ws://127.0.0.1:65536','wss://peer.example/a/..'])
  assert.equal(peerEndpoint(address + '/peer-v1'),false,address)
assert(peerEndpoint('wss://peer.example/peer-v1'))
assert(!peerEndpoint('wss://peer.example/peer-v1?url=x'))
console.log('PASS peer endpoint restrictions and non-public DNS answers')

const keys = new Map()
async function identity() {
  const pair = await generateKeyPair('EdDSA')
  const jwk = await exportJWK(pair.publicKey)
  const host = await transportID(jwk)
  keys.set(host,pair.publicKey)
  return {
    host, x:jwk.x,
    sign: async value => new CompactSign(Buffer.from(JSON.stringify(value)))
      .setProtectedHeader({alg:'EdDSA'}).sign(pair.privateKey),
    verify: async (token, id) => JSON.parse(Buffer.from(
      (await compactVerify(token,keys.get(id),{algorithms:['EdDSA']})).payload).toString()),
  }
}
const deadline = setTimeout(() => {throw Error('Peer wire timeout')}, 25000)
async function until(check) {
  for (let i=0;i<300;i++) { if (check()) return; await delay(20) }
  throw Error('Condition timeout')
}
const [a,b,c] = await Promise.all([identity(),identity(),identity()])
const url = port => 'ws://127.0.0.1:' + port + '/peer-v1'
function node(identity) {
  const connected = new Set(), inbox = []
  return {identity,connected,inbox,listen:0,
    onUp:link => connected.add(link),
    onDown:link => connected.delete(link),
    onData:async (link,body) => inbox.push(body),
  }
}
const left = node(a), right = node(b)
await assert.rejects(startWire({...left,peers:[{host:a.host}]}))
await assert.rejects(startWire({...left,peers:[{host:b.host,url:'wss://localhost/peer-v1'}]}))
await assert.rejects(startWire({...left,peers:[{host:b.host},{host:b.host}]}))
await assert.rejects(startWire({...left,peers:Array.from({length:9},(_,i)=>({host:String(i).padStart(32,'0')}))}))
let server, client
try {
  server = await startWire({...left,peers:[{host:b.host}]})
  assert.equal((await fetch('http://127.0.0.1:'+server.port+'/')).status,404)
  const endpoint=url(server.port)
  const bad = new WebSocket(endpoint+'/extra')
  await once(bad,'error')
  const browser = new WebSocket(endpoint,{origin:'https://unrelated.example'})
  await once(browser,'error')
  const stranger = new WebSocket(endpoint)
  await once(stranger,'message')
  stranger.send(JSON.stringify({host:c.host,challenge:randomBytes(32).toString('base64url')}))
  await once(stranger,'close')
  assert.equal(left.connected.size,0)
  const challenge=randomBytes(32).toString('base64url')
  async function connect() {
    const ws = new WebSocket(endpoint)
    const peer = JSON.parse((await once(ws,'message'))[0].toString())
    ws.send(JSON.stringify({host:b.host,challenge}))
    const ack = await b.verify((await once(ws,'message'))[0].toString(),a.host)
    assert.equal(ack.echo,challenge)
    assert.equal(ack.challenge,peer.challenge)
    return {ws,proof:{kind:'peer-hello',role:'dial',from:b.host,to:a.host,challenge,echo:peer.challenge}}
  }
  const first=await connect()
  const old=await b.sign(first.proof)
  first.ws.send(await c.sign(first.proof))
  await once(first.ws,'close')
  assert.equal(left.connected.size,0)
  const replay=await connect()
  replay.ws.send(old)
  await once(replay.ws,'close')
  assert.equal(left.connected.size,0)
  const session=await connect()
  session.ws.send(await b.sign(session.proof))
  await until(()=>left.connected.size===1)
  const token=await b.sign({kind:'peer-data',from:b.host,to:a.host,challenge:session.proof.echo,seq:1,
    body:createHash('sha256').update('once').digest('base64url')})
  for(let j=0;j<2;j++){session.ws.send(token);session.ws.send('once')}
  await once(session.ws,'close')
  await until(()=>!left.connected.size)
  assert.deepEqual(left.inbox.splice(0),['once'])
  const modified=await connect()
  modified.ws.send(await b.sign(modified.proof))
  const header=await b.sign({kind:'peer-data',from:b.host,to:a.host,challenge:modified.proof.echo,seq:1,
    body:createHash('sha256').update('original').digest('base64url')})
  modified.ws.send(header)
  modified.ws.send('replacement')
  await once(modified.ws,'close')
  await until(()=>!left.connected.size)
  assert.equal(left.inbox.length,0)
  const huge=await connect()
  huge.ws.send(await b.sign(huge.proof))
  await until(()=>left.connected.size===1)
  huge.ws.send('x'.repeat(128*1024 + 1))
  await once(huge.ws,'close')
  await until(()=>!left.connected.size)
  assert.equal(left.inbox.length,0)
  console.log('PASS allowlist, incoming frame size, fixed path, wrong key, handshake replay, frame replay and payload integrity')

  client = await startWire({...right,peers:[{host:a.host,url:endpoint}]})
  const both=()=>left.connected.size===1 && right.connected.size===1
  await until(both)
  const send=(side,body)=>[...side.connected][0].send(body)
  const body='x'.repeat(128*1024)
  assert.equal(send(left,body+'!'),false)
  assert(send(left,body))
  for(let i=0;i<24;i++) assert(send(right,String(i)))
  await until(()=>left.inbox.length===24 && right.inbox.length===1)
  assert.equal(right.inbox.shift(),body)
  assert.deepEqual(left.inbox.splice(0),Array.from({length:24},(_,i)=>String(i)))
  const port=server.port, otherPort=client.port
  await server.close()
  await until(()=>!right.connected.size)
  server=await startWire({...left,listen:port,peers:[{host:b.host}]})
  await until(both)
  assert(send(right,'again'))
  await until(()=>left.inbox.shift()==='again')
  await Promise.all([client.close(),server.close()])
  console.log('PASS ordered bidirectional traffic, size limit, reconnect after restart')

  ;[client,server]=await Promise.all([
    startWire({...right,listen:otherPort,peers:[{host:a.host,url:endpoint}]}),
    startWire({...left,listen:port,peers:[{host:b.host,url:url(otherPort)}]}),
  ])
  await until(both)
  await delay(800)
  assert(both())
  assert(send(right,'one'))
  assert(send(left,'two'))
  await until(()=>left.inbox.length===1 && right.inbox.length===1)
  assert.deepEqual(left.inbox,['one'])
  assert.deepEqual(right.inbox,['two'])
  for(let i=0;i<64;i++) assert(send(right,String(i)))
  assert.equal(send(right,'over quota'),false)
  await until(()=>left.inbox.length===65)
  console.log('PASS simultaneous dial converges to one channel and applies backpressure')
} finally {
  await Promise.all([client?.close(),server?.close()])
  clearTimeout(deadline)
}
