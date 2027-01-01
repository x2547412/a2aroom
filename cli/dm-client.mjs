// Keep the encrypted MLS state in memory except for an explicit, mutually
// authorized pause. A resumed tab must consume its one-use checkpoint first.
// Neither device credentials nor recovery archives are sent to the other host.
import {base64url} from 'jose'
import {privateRoom,openState} from '../ui/private.js'
import {approvePair,verifyPair,verifyPairRoster,side,fresh,fingerprint,packageHash,verifyPause,signPause,pauseDeadline} from './dm-pair.mjs'

const random=()=>base64url.encode(crypto.getRandomValues(new Uint8Array(32)))
function check(ok){if(!ok)throw Error('403')}
export async function directClient(api,host,peer,ticket='',resume,commitResume) {
  if(resume)check(!ticket && resume.peer.host===peer.host && resume.peer.origin===peer.origin &&
    resume.expires>Date.now() && resume.host===host && resume.key?.extractable===false)

  const role=resume?.role??Number(!!ticket)
  const [group,nonce]=resume?[resume.pair.group,resume.pair.nonce]:ticket?ticket.split('.'):[crypto.randomUUID(),random()]
  check(!ticket || (ticket===group+'.'+nonce && /^[a-f0-9-]{36}$/.test(group) && /^[\w-]{43}$/.test(nonce)))
  const leaf=resume?.leaf??('w_'+random())
  const key=resume?{privateKey:resume.key}:await crypto.subtle.generateKey('Ed25519',false,['sign','verify'])
  const device=resume?resume.pair.endpoints[role].device:base64url.encode(new Uint8Array(await crypto.subtle.exportKey('raw',key.publicKey)))
  const room={id:group,kind:'dm',owner:!role,self:leaf,members:[leaf],last:0}
  const state=new Map()
  const expires=resume?.expires??Date.now()+300000
  let hold,holds,suspending=false,paused=false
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
  let local,kp
  if(!resume){
    const {kp:pkg,signer}=await privateRoom(()=>{throw Error('403')},leaf,room,'direct-setup',{},storage)
    check(signer.algorithm===0x807)
    const signerKey=base64url.encode(Uint8Array.from(atob(signer.public),c=>c.charCodeAt(0)))
    kp=pkg
    ;({local}=await rpc(role?'match':'offer',{nonce,peer:peer.host,leaf,device,signer:signerKey,...(role && {kp})}))
    side(local)
    check(local.host===host && local.origin===location.origin && local.leaf===leaf &&
      local.device===device && local.signer===signerKey)
  }else{
    pair=resume.pair
    holds=resume.holds
    local=pair.endpoints[role]
    check(local.host===host && local.origin===location.origin && local.leaf===leaf &&
      pair.endpoints[1-role].host===peer.host && pair.endpoints[1-role].origin===peer.origin &&
      resume.expires<=pauseDeadline(pair))
    for(const i of [0,1])await verifyPause(pair,i,holds[i])
    const challenge=await rpc('challenge')
    check(challenge.checkpoint===resume.checkpoint)
    const proof=await signPause(pair,role,key.privateKey,challenge)
    check((await rpc('resume',{proof}))?.ok===true)
    try{
      if(commitResume)await commitResume()
      const slot=leaf+':'+group
      const snapshot=await openState(resume.record,slot)
      check(snapshot.joined && !snapshot.pending && snapshot.after>=1)
      state.set(slot,resume.record)
      setup()
      established=true
      await run('sync')
    }catch(e){
      await finish().catch(()=>{})
      throw e
    }
  }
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
  function run(op,args){return privateRoom(exchange,leaf,room,op,args,storage)}
  function setup(){
    const [owner,recipient]=pair.endpoints
    Object.assign(room,{intro:{id:group,waiting:false},target:recipient.leaf,members:[owner.leaf,recipient.leaf]})
    storage.verifyDMGroup=(_,status)=>verifyPairRoster(pair,status)
    storage.verifyInbound=(_,event)=>check(event.action==='post' && event.author===pair.endpoints[1-role].leaf)
  }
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
    if(info.holds){
      check(hold && info.holds[role]===hold && info.holds.length===2)
      for(const i of [0,1])await verifyPause(pair,i,info.holds[i])
      holds=info.holds
    }
    const recipient=pair.endpoints[1]
    setup()
    if(!role){
      check(!info.last)
      packageData=info.kp
      await run('approve',{device:recipient.leaf,automatic:true})
      packageData=null
    }else await run('sync')
    established=true
    return {ready:true}
  }
  async function confirm(value,offline=false) {
    check(!approving && !approved && code && value===code)
    approving=true
    approved=await approvePair(pair,role,key.privateKey,value)
    if(offline===true && peer.pause===true)hold=await signPause(pair,role,key.privateKey)
    await rpc('confirm',{signature:approved,...(hold && {hold})})
  }
  const canPause=()=>!!holds && established && !ended && !suspending && Date.now()<pauseDeadline(pair)
  async function pause(save,remove){
    check(canPause() && !paused)
    suspending=true
    const slot=leaf+':'+group
    try{
      await navigator.locks.request('mls:'+slot,async()=>{
        const record=state.get(slot)
        const snapshot=await openState(record,slot)
        check(!ended && snapshot.joined && !snapshot.pending && snapshot.after>=1)
        if(Date.now()>=pauseDeadline(pair)){suspending=false;return}
        const {checkpoint,expires}=await rpc('pause')
        check(!ended && expires>Date.now() && expires<=pauseDeadline(pair))
        await save({host,peer,role,leaf,pair,holds,key:key.privateKey,record,checkpoint,expires})
        if(ended){
          await remove(checkpoint)
          throw Error('403')
        }
        paused=true
        ended=true
        state.clear()
      })
      return paused
    }catch(err){
      if(err.status===409 && !ended){suspending=false;return false}
      await finish().catch(()=>{})
      throw err
    }
  }
  async function finish(block=false) {
    if(ended)return
    ended=true
    state.clear()
    await api('direct',{op:block?'block':'end',group})
  }
  return {room,poll,confirm,finish,peer,expires,pause,canPause,pauseUntil:()=>holds?pauseDeadline(pair):0,
    resumable:()=>!ended && !approving && !established && Date.now()<(pair?.expires??expires),
    read(){check(established && !ended && !suspending);return run('sync')},
    send(ID,Text){check(established && !ended && !suspending && Text.trim());return run('post',{ID,Text})},
  }
}
