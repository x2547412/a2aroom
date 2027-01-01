// Direct preview is live-only. Keep all local MLS state encrypted in memory.
// Neither device credentials nor recovery archives are sent to the other host.
import {base64url} from 'jose'
import {privateRoom} from '../ui/private.js'
import {approvePair,verifyPair,verifyPairRoster,side,fresh,fingerprint,packageHash} from './dm-pair.mjs'

const random=()=>base64url.encode(crypto.getRandomValues(new Uint8Array(32)))
function check(ok){if(!ok)throw Error('403')}
export async function directClient(api,host,peer,ticket='') {
  const role=Number(!!ticket)
  const [group,nonce]=ticket?ticket.split('.'):[crypto.randomUUID(),random()]
  check(!ticket || (ticket===group+'.'+nonce && /^[a-f0-9-]{36}$/.test(group) && /^[\w-]{43}$/.test(nonce)))
  const leaf='w_'+random()
  const key=await crypto.subtle.generateKey('Ed25519',false,['sign','verify'])
  const device=base64url.encode(new Uint8Array(await crypto.subtle.exportKey('raw',key.publicKey)))
  const room={id:group,kind:'dm',owner:!role,self:leaf,members:[leaf],last:0}
  const state=new Map()
  const expires=Date.now()+300000
  let ended=false,pair,code,approving=false,approved,established,packageData
  const storage={directPreview:true,db:{
    async get(_,id){check(!ended);return state.get(id)},
    async put(_,value,id){check(!ended);state.set(id,value)},
    close(){},
  }}
  const rpc=async(op,data={})=>{
    check(!ended)
    const reply=await api('direct',{op,group,...data})
    check(!ended)
    return reply
  }
  const {kp,signer}=await privateRoom(()=>{throw Error('403')},leaf,room,'direct-setup',{},storage)
  check(signer.algorithm===0x807)
  const signerKey=base64url.encode(Uint8Array.from(atob(signer.public),c=>c.charCodeAt(0)))
  const {local}=await rpc(role?'match':'offer',{nonce,peer:peer.host,leaf,device,signer:signerKey,...(role && {kp})})
  side(local)
  check(local.host===host && local.origin===location.origin && local.leaf===leaf &&
    local.device===device && local.signer===signerKey)
  async function exchange(path,body){
    const [action,id]=path.split('/')
    check(!ended && id===group)
    if(action==='read'){
      const {after}=body
      const data=await rpc('read',{after})
      check(data?.kind==='dm' && Array.isArray(data.events) && data.events.length<=50 &&
        Number.isSafeInteger(data.last) && data.last<=256 && data.last>=after+data.events.length &&
        (data.last===after || data.events.length>0))
      const members=pair.endpoints.slice(0,data.last?2:1).map(p=>p.leaf)
      check(JSON.stringify(data.members)===JSON.stringify(members))
      for(const e of data.events){
        check(e.sequence===1 ? e.action==='approve' && e.device===members[1] && e.author===members[0] &&
          typeof e.welcome==='string' && !e.commit : e.action==='post' && e.author===pair.endpoints[1-role].leaf &&
          typeof e.cipher==='string' && !e.reaction && !e.commit && !e.welcome)
      }
      return {events:data.events,last:data.last,members}
    }
    if(action==='package'){
      check(await packageHash(packageData)===pair.keyPackage)
      return packageData
    }
    check(action==='approve'||action==='post')
    try{
      return await rpc(action==='approve'?'welcome':'cipher',{after:body.after,id:body.ID,
        data:action==='approve'?body.welcome:body.cipher})
    }catch(error){
      // privateRoom retries pending writes on sync. Live pairs cannot resume
      // after an uncertain result, so discard state before releasing the lock.
      void finish().catch(()=>{})
      throw error
    }
  }
  const run=(op,args)=>privateRoom(exchange,leaf,room,op,args,storage)
  async function poll() {
    const info=await rpc('status')
    if(!info.pair){check(!pair);return {ticket:group+'.'+nonce}}
    const next=info.pair
    fresh(next)
    check(next.group===group && next.nonce===nonce &&
      JSON.stringify(side(next.endpoints[role]))===JSON.stringify(side(local)))
    const remote=next.endpoints[1-role]
    check(remote.host===peer.host && remote.origin===peer.origin)
    if(role)check(await packageHash(kp)===next.keyPackage)
    if(!pair){pair=next;code=await fingerprint(pair)}
    check(code===await fingerprint(next))
    if(!info.proofs)return {code,approved}
    check(approved && info.proofs.length===2 && info.proofs[role]===approved)
    for(const i of [0,1])await verifyPair(pair,i,info.proofs[i])
    if(role && !info.last)return {code,approved}
    const [owner,recipient]=pair.endpoints
    Object.assign(room,{intro:{id:group,waiting:false},target:recipient.leaf,members:[owner.leaf,recipient.leaf]})
    storage.verifyDMGroup=(_,status)=>verifyPairRoster(pair,status)
    storage.verifyInbound=(_,event)=>check(event.action==='post' && event.author===remote.leaf)
    if(!role){
      check(!info.last)
      packageData=info.kp
      await run('approve',{device:recipient.leaf,automatic:true})
      packageData=null
    }else await run('sync')
    established=true
    return {ready:true}
  }
  async function confirm(value) {
    check(!approving && !approved && code && value===code)
    approving=true
    approved=await approvePair(pair,role,key.privateKey,value)
    await rpc('confirm',{signature:approved})
  }
  async function finish(block=false) {
    if(ended)return
    ended=true
    state.clear()
    await api('direct',{op:block?'block':'end',group})
  }
  return {room,poll,confirm,finish,peer,expires,
    resumable:()=>!ended && !approving && !established && Date.now()<(pair?.expires??expires),
    read(){check(established && !ended);return run('sync')},
    send(ID,Text){check(established && !ended && Text.trim());return run('post',{ID,Text})},
  }
}
