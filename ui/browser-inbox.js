// A browsing identity is scoped to this origin and device. Only the transport
// differs. Use the normal OpenMLS store so an explicit passkey claim can keep
// both the device UUID and the ratchet, including pending ciphertext.
import {browserCall,browserEnable,browserStatus,browserSignup} from './browser-direct'
import {beginNamedDM,privateRoom,replenishDM,prepareDMKey} from './private'
import {dmAddress} from './dm-address'

const officialDMID=/^@u_[\w-]{43}$/
export async function guestStatus(local,api) {
  const result=local?await api('browser-dm',{action:'status'}):await browserStatus()
  return result?.id || null
}
export async function enableGuest(local,api){
  await prepareDMKey()
  const result=local?await api('browser-dm',{action:'enable'}):await browserEnable()
  if(!result?.id)throw Error('403')
  return result.id
}
export function signupWithDM(call,id,local) {
  if(!local)return browserSignup(call,id)
  return data=>call(data.action==='signup'?{action:'browser-signup',guestDM:id}:data)
}

export function officialGuest(id,onLock) {
  let stopped=false
  const active=()=>{if(stopped)throw Error('401')}
  const call=async(path,body={})=>{
    active()
    const name=path==='block' || path==='unblock' || path.startsWith('report/') ? 'dm-'+path :
      path==='guest-dm-policy'?'guest-incoming':path
    try{
      const value=await browserCall(id,name,body)
      active()
      if(name==='home'){
        if(!officialDMID.test(value.dmHandle) || value.rows.some(r=>r.self!==id || !r.intro || r.closed))throw Error('403')
        return {...value,me:id,enabled:true,blocked:value.dmBlocked,guestDMs:value.browserIncoming}
      }
      return value
    }catch(e){
      if(!stopped && (e.status===401 || name==='home' && e.status===403)){
        stopped=true
        onLock()
      }
      throw e
    }
  }
  const home=()=>call('home')
  const open=async row=>{
    if(row.owner && row.pending.length)return []
    const log=await privateRoom(call,id,row,'preview')
    active()
    return log
  }
  async function send({id:room,partner,text,op,reaction}){
    if(!text.trim() || !room && reaction)throw Error('400')
    let destination
    if(!room){
      destination=dmAddress(partner)
      if(!destination)throw Error('400')
      const current=await home()
      if(destination===current.address)throw Error('400')
      const target=current.rows.find(r=>r.partnerAddress===destination)
        || await beginNamedDM(call,id,{kind:'dm',partner:destination})
      room=target.id
      partner=target.partner
    }
    const current=await home()
    const row=current.rows.find(r=>r.id===room)
    if(!row || !officialDMID.test(partner) || row.partner!==partner || partner===current.dmHandle ||
      destination && row.partnerAddress!==destination || row.intro.waiting && (!row.owner || reaction))throw Error('403')
    if(row.owner && row.pending.length)await privateRoom(call,id,row,'approve',{device:row.target,automatic:true})
    await privateRoom(call,id,row,'post',{ID:op,Text:text,reaction})
    return {id:room}
  }
  async function accept(room){
    const row=(await home()).rows.find(r=>r.id===room)
    if(!row || row.owner || !row.intro.waiting || !(await open(row)).length)throw Error('403')
    await call('consent/'+room)
  }
  return {call,home,send,accept,open,official:true,stop:()=>{stopped=true},topUp:data=>replenishDM(call,id,data)}
}
