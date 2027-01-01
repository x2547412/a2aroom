// Inbound-only peer-v1 for a storage peer. The enclosing Durable Object handles
// HTTP admission, global socket limits and durable storage. No endpoint dialing.
import {Buffer} from 'node:buffer'
import {createHash,randomBytes} from 'node:crypto'

const max=128*1024
const hostID=v=>typeof v==='string' && /^[0-9a-f]{32}$/.test(v)
const nonce=v=>typeof v==='string' && /^[\w-]{43}$/.test(v)
const digest=s=>createHash('sha256').update(s).digest('base64url')
const requireValid=value=>{if(!value)throw Error('Invalid peer frame')}

// Returns an idempotent closer. A connection never inherits the authentication,
// unfinished frame or sequence counters of an earlier socket for the same pin.
export function acceptReplicaSocket({socket,identity,hosts,network,links,onClose}) {
  const self=identity.host,challenge=randomBytes(32).toString('base64url')
  let host,remote,link,bodyHash,deadline,closed=false
  let rx=0,tx=0,seen=0,windowStart=Date.now()
  let pending=0,queued=0,waiting=0,buffered=0,rpcs=0,rpcBytes=0
  let input=Promise.resolve(),output=Promise.resolve(),requests=Promise.resolve()
  const open=()=>!closed && socket.readyState===1
  const current=()=>open() && !!link && links.get(host)===link
  function close(){
    if(closed)return
    closed=true
    clearTimeout(deadline)
    try{
      if(link && links.get(host)===link) {
        links.delete(host)
        network.down(link)
      }
    }finally{
      try{if(socket.readyState!==3)socket.close(4000,'Peer closed')}
      finally{onClose()}
    }
  }
  function expire(ms) {
    clearTimeout(deadline)
    deadline=setTimeout(close,ms)
  }
  function send(body) {
    if(!current() || typeof body!=='string' || body.length>max)return false
    const bytes=Buffer.byteLength(body)
    if(bytes>max || queued+bytes+(socket.bufferedAmount||0)>4*max || pending>=64)return false
    queued+=bytes
    pending++
    output=output.then(async()=>{
      if(!current())return
      const token=await identity.sign({kind:'peer-data',from:self,to:host,
        challenge:remote,seq:++tx,body:digest(body)})
      if(!current())return
      if((socket.bufferedAmount||0)+bytes+token.length>5*max)return close()
      socket.send(token)
      socket.send(body)
    }).catch(close).finally(()=>{queued-=bytes;pending--})
    return true
  }
  async function payload(raw,bytes) {
    requireValid(current() && digest(raw)===bodyHash)
    bodyHash=null
    const frame=JSON.parse(raw)
    // Every legacy CLI sends signed catalog advertisements at connection time
    // and periodically. Consume their authenticated frames, never route or store.
    if(typeof frame.token==='string' && Array.isArray(frame.path) &&
       Object.keys(frame).length===2 && frame.path.at(-1)===host)return
    requireValid(Object.keys(frame).length===1 && Array.isArray(frame.replicaV1) &&
      frame.replicaV1.length===3)
    // An inbound call may need a response from this same link. Verify all wire
    // frames in order, but never queue a response behind an unanswered request.
    const op=frame.replicaV1[1]
    if(typeof op==='number')return network.receive(link,frame)
    requireValid(['roster','inventory','get','ready','endorse','copy'].includes(op))
    requireValid(rpcs<24 && rpcBytes+bytes<=5*max)
    rpcs++
    rpcBytes+=bytes
    requests=requests.then(()=>current() && network.receive(link,frame))
      .catch(close).finally(()=>{rpcs--;rpcBytes-=bytes})
  }
  async function receive(raw,bytes) {
    if(!open())return
    if(bodyHash)return payload(raw,bytes)
    requireValid(bytes<=4096)
    if(!remote){
      const hello=JSON.parse(raw)
      requireValid(hostID(hello.host) && hosts.has(hello.host) &&
        nonce(hello.challenge) && hello.challenge!==challenge)
      host=hello.host
      remote=hello.challenge
      const token=await identity.sign({kind:'peer-hello',from:self,to:host,role:'accept',
        challenge,echo:remote,replicasV1:true})
      if(open())socket.send(token)
      return
    }
    const msg=await identity.verify(raw,host)
    if(!open())return
    requireValid(hosts.has(host) && msg.from===host && msg.to===self)
    if(!link){
      requireValid(msg.kind==='peer-hello' && msg.role==='dial' && msg.echo===challenge &&
        msg.challenge===remote && msg.replicasV1===true && msg.discoveryV1!=='direct' &&
        !links.has(host))
      link={host,send,close,replicasV1:true,learned:false}
      links.set(host,link)
      // Even an otherwise idle CLI periodically sends catalog frames.
      expire(90000)
      Promise.resolve(network.up(link)).catch(close)
      return
    }
    requireValid(current() && msg.kind==='peer-data' && msg.challenge===challenge &&
      msg.seq===rx+1 && nonce(msg.body))
    rx++
    bodyHash=msg.body
    expire(90000)
  }
  function message({data}) {
    if(!open())return
    const now=Date.now()
    if(now-windowStart>=1000){windowStart=now;seen=0}
    if(++seen>192 || waiting>=128 || typeof data!=='string' || data.length>max)return close()
    const bytes=Buffer.byteLength(data)
    if(bytes>max || buffered+bytes>5*max)return close()
    waiting++
    buffered+=bytes
    input=input.then(()=>receive(data,bytes)).catch(close)
      .finally(()=>{waiting--;buffered-=bytes})
  }
  try{
    requireValid(open() && hostID(self) && hosts.size===2 && [...hosts].every(hostID) && !hosts.has(self))
    socket.addEventListener('message',message)
    socket.addEventListener('close',close)
    socket.addEventListener('error',close)
    expire(15000)
    socket.send(JSON.stringify({host:self,challenge}))
  }catch{close()}
  return close
}
