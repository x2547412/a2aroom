// One-hop, mutually configured, authenticated transport. No routing by URL.
// The operator-provided HTTPS origins are comparison strings only.
import {randomUUID} from 'node:crypto'
import {publicDomain} from '../staging/hostname.js'

function check(ok){if(!ok)throw Error('403')}
const valid=v=>typeof v==='string' && v.startsWith('https://') &&
  !!publicDomain(v.slice(8)) && new URL(v).origin===v
export function validateDirect(list,peers) {
  if(list===undefined)return
  check(Array.isArray(list) && list.length>0 && list.length<=8 &&
    list.every(p=>p && Object.keys(p).sort().join()==='host,origin' &&
      typeof p.host==='string' && /^[a-f0-9]{32}$/.test(p.host) &&
      peers.some(pin=>pin.host===p.host) && valid(p.origin)) &&
    new Set(list.map(p=>p.host)).size===list.length && new Set(list.map(p=>p.origin)).size===list.length)
}

export function directNetwork(config,self,origin,pause=false) {
  validateDirect(config.directPreview,config.peers)
  const partners=new Map(config.directPreview.map(p=>[p.host,p.origin]))
  check(valid(origin) && !partners.has(self) && ![...partners.values()].includes(origin))
  const links=new Map(),pending=new Map()
  let client
  const active=link=>link && links.get(link.host)===link && link.directV1 && !link.learned
  function down(link) {
    if(!active(link))return
    links.delete(link.host)
    for(const p of pending.values())if(p.link===link)p.finish(false)
    client?.down(link)
  }
  function send(link,id,op,body) {
    return active(link) && link.send(JSON.stringify({directV1:[id,op,body]}))
  }
  async function receive(link,msg) {
    check(active(link) && Object.keys(msg).length===1 && Array.isArray(msg.directV1) &&
      msg.directV1.length===3 && JSON.stringify(msg).length<26000)
    const [id,op,data]=msg.directV1
    check(typeof id==='string' && /^[a-f0-9-]{36}$/.test(id))
    if(typeof op==='boolean'){
      const p=pending.get(id)
      if(p?.link===link)p.finish(op,data)
      return
    }
    try {
      check(client && ['match','confirm','message','end'].includes(op))
      const answer=await client.receive(link,op,data)
      send(link,id,true,answer)
    } catch {send(link,id,false,null)}
  }
  // Teardown callers handle a rejected promise even when no slot is free.
  async function request(link,op,data) {
    check(active(link) && pending.size<32)
    return new Promise((resolve,reject)=>{
      const id=randomUUID()
      const finish=(ok,result)=>{
        clearTimeout(timer)
        pending.delete(id)
        if(ok)resolve(result)
        else reject(Error('403'))
      }
      const timer=setTimeout(()=>finish(false),4000)
      pending.set(id,{link,finish})
      if(!send(link,id,op,data))finish(false)
    })
  }
  return {
    hello:host=>partners.has(host)?{directV1:[origin,partners.get(host)],...(pause && {directPauseV1:true})}:{},
    accepts:(host,claim)=>partners.has(host) && Array.isArray(claim) && claim.length===2 &&
      claim[0]===partners.get(host) && claim[1]===origin,
    up(link){if(link.directV1 && !link.learned && partners.has(link.host))links.set(link.host,link)},
    receive,down,request,
    live:(host,name,link)=>active(link) && link.host===host && partners.get(host)===name,
    partner(host){check(links.has(host));return {host,origin:partners.get(host),link:links.get(host)}},
    list:()=>[...links.keys()].map(host=>({host,origin:partners.get(host),...(pause && links.get(host).directPauseV1 && {pause:true})})),
    bind(handler){check(!client);client=handler;return ()=>{client=null}},
    stop(){for(const link of links.values())down(link)},
  }
}
