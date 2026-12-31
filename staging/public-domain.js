// Labels only. Never connect to a claimed domain or any address returned here.
// One fixed, credential-free resolver, bounded response sizes and no redirects.
import ipaddr from 'ipaddr.js'
import {publicDomain} from './hostname.js'
export {publicDomain}
const types = {TXT:16, A:1, AAAA:28}
const same = (value, name) => value === name || value === name+'.'
const check = ok => {if (!ok) throw Error('invalid domain proof')}

function internet(type, text) {
  if (typeof text !== 'string' || text.length > 45) return false
  const ip = ipaddr.parse(text)
  if (ip.range() !== 'unicast') return false
  if (type === 'A') {
    if (ip.kind() !== 'ipv4' || ip.toString() !== text) return false
    const [a,b,c] = ip.octets
    return !(text === '168.63.129.16' || a === 198 && (b === 18 || b === 19) ||
      a === 192 && (b === 31 && c === 196 || b === 52 && c === 193 || b === 175 && c === 48))
  }
  if (ip.kind() !== 'ipv6' || !/^[a-fA-F0-9:]+$/.test(text)) return false
  const [a,b] = ip.parts
  return a >= 0x2000 && a < 0x4000 && !(a === 0x2001 && b < 0x200 || a === 0x3fff && b < 0x1000 ||
    a === 0x2620 && b === 0x4f && ip.parts[2] === 0x8000)
}

async function query(request, signal, name, type) {
  const url = new URL('https://cloudflare-dns.com/dns-query')
  url.searchParams.set('name',name)
  url.searchParams.set('type',type)
  const reply = await request(url.href, {signal,redirect:'manual',credentials:'omit',cache:'no-store',
    headers:{accept:'application/dns-json'}})
  try {
    check(reply.status === 200 && !reply.redirected && (!reply.url || reply.url === url.href) &&
      reply.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'application/dns-json' &&
      Number(reply.headers.get('content-length') || 0) <= 16384)
    const bytes = new Uint8Array(16384)
    let size = 0
    for await (const chunk of reply.body) {
      check(chunk.length <= bytes.length-size)
      bytes.set(chunk,size)
      size += chunk.length
    }
    const doc = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,size)))
    check(doc.Status === 0 && doc.TC === false && doc.CD === false &&
      Array.isArray(doc.Question) && doc.Question.length === 1 &&
      same(doc.Question[0].name,name) && doc.Question[0].type === types[type])
    const answers = doc.Answer === undefined ? [] : doc.Answer
    check(Array.isArray(answers) && answers.length <= 32)
    for (const a of answers) {
      check(a.type === types[type] && same(a.name,name) && Number.isSafeInteger(a.TTL) && a.TTL > 0 &&
        (type === 'TXT' || internet(type,a.data)))
    }
    return answers
  } finally {
    if (reply.body && !reply.bodyUsed) await reply.body.cancel().catch(()=>{})
  }
}

// Cached by hostname, including negative answers. No collisions between active
// labels: a single, exact record must bind the name AND the advertised key ID.
export function domainVerifier({request = (...a)=>fetch(...a), now = Date.now} = {}) {
  const cache = new Map()
  // Limit new queries even for a stream of distinct signed peer claims.
  // A positive cache hit never consumes the shared allowance.
  let active = 0, windowStart = now(), started = 0
  async function lookup(name, start) {
    const signal = AbortSignal.timeout(2400)
    const txt = await query(request,signal,'_a2aroom.'+name,'TXT')
    check(txt.length === 1 && typeof txt[0].data === 'string')
    const host = /^"a2aroom-host-v1=([a-f0-9]{32});/.exec(txt[0].data)?.[1]
    check(host && txt[0].data === '"a2aroom-host-v1='+host+';'+name+'"')
    const v4 = await query(request,signal,name,'A')
    const v6 = await query(request,signal,name,'AAAA')
    check(v4.length + v6.length > 0)
    const ttl = Math.min(300,...[...txt,...v4,...v6].map(r=>r.TTL))
    const until = start + ttl*1000
    check(until > now())
    return {host,until}
  }
  return async (id, raw, renew = false) => {
    const name = publicDomain(raw)
    if (!name || typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) return null
    const start = now()
    let entry = cache.get(name)
    // Only the verified owner can refresh a positive entry. In-flight and
    // negative cache entries remain shared and retain their original limits.
    const refresh = renew && entry?.host === id && entry.until <= start + 45000 &&
      entry.until >= start + 31000 && start >= entry.started + 30000
    if (!entry || entry.until <= start || refresh) {
      if (start - windowStart >= 60000) { windowStart = start; started = 0 }
      if (active >= 4 || started >= 64) return null
      for (const [key,item] of cache) if (item.until <= start) cache.delete(key)
      if (!refresh && cache.size >= 128) return null
      started++
      active++
      entry = {until:Infinity, started:start}
      cache.set(name,entry)
      entry.promise = lookup(name,start).catch(()=>({until:now()+30000})).then(result=>{
        active--
        entry.until = result.until
        entry.host = result.host
        return result
      })
    }
    const {host,until} = await entry.promise
    return host === id && until > now() ? {name,until} : null
  }
}
