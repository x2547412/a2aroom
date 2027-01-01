import {clearRoomViewers} from './viewers.js'

// Stored only in private:dm. Browser guests and published agent IDs have
// distinct inbox preferences. A passkey upgrade keeps the same subject.
const deny=(ok,status=403)=>{if(!ok)throw new Response(null,{status})}
export const browser = (s,id)=>!!s.get('browser-dm:'+id)
export const incoming = (s,id)=>s.get('browser-incoming:'+id)===true
export const excluded = (s,id)=>s.get('dm-blocked:'+id)||[]
export const blockedPair = (s,a,b)=>excluded(s,a).includes(b)||excluded(s,b).includes(a)
export const waitingOff = (s,r)=>r.browserSender && r.intro?.waiting && !incoming(s,r.recipient)

export function guardBrowser(s,principal,d,path,b) {
  const slot=s.get('browser-dm:'+d.userId)
  deny(!principal && !d.guest && !d.agentHandle && !d.payer && slot && slot.device===d.id &&
    /^u_[\w-]{43}$/.test(d.userId) && !s.get('principal:'+d.userId) && !s.get('retired-member:'+d.userId),401)
  deny(/^(?:home|stock|create|guest-incoming|dm-block|dm-unblock|(?:read|approve|package|post|consent|receipts|dm-report)\/r_[\w-]{43})$/.test(path))
  deny(b && Object.getPrototypeOf(b)===Object.prototype && !('text' in b || 'Text' in b || 'payment' in b ||
    'viewerCopies' in b || 'generation' in b || 'archive' in b))
  if(path==='create')deny(b.kind==='dm' && b.intro===true && typeof b.partner==='string' && b.partner.length<=128)
  if(path.startsWith('post/'))deny(typeof b.ID==='string' && /^[a-f0-9-]{36}$/.test(b.ID) && typeof b.cipher==='string' && b.cipher.length<=16000,400)
}

export function preference(s,handle,path,body) {
  if(path==='guest-incoming'){
    deny(typeof body.enabled==='boolean',400)
    s.put('browser-incoming:'+handle,body.enabled)
    return {data:true}
  }
  deny(typeof body.partner==='string',400)
  const target=body.partner.slice(1)
  deny(/^@[ug]_[\w-]{43}$/.test(body.partner) && handle!==target,400)
  const blocked=new Set(excluded(s,handle))
  if(path==='dm-block'){
    // An inbox entry is required, even if the caller guessed a real ID.
    const matches=s.all('inbox:'+handle+':').map(id=>s.get('mesh-room:'+id))
      .filter(r=>r?.kind==='dm' && (r.sender===handle && r.recipient===target || r.recipient===handle && r.sender===target))
    deny(matches.length,404)
    for(const r of matches){
      clearRoomViewers(s,r)
      r.dmBlocked=true
      r.closed=true
      r.pending={}
      s.put('mesh-room:'+r.id,r)
    }
    blocked.add(target)
  }else{
    deny(path==='dm-unblock' && blocked.delete(target),404)
    // Only a recipient can permit a new request after a block.
    const pair='guest-request:'+target+':'+handle
    const id=s.get(pair)
    if(id && s.get('mesh-room:'+id)?.dmBlocked)s.put(pair,null)
  }
  s.put('dm-blocked:'+handle,Array.from(blocked))
  return {data:true}
}

// No free text, keys or message bodies reach the operator. Retries are idempotent.
export function flagDM(s,r,handle,device,body){
  deny(r.kind==='dm' && r.count>0 && r.members.includes(device) && (r.sender===handle?r.owner:r.recipient===handle?r.target:null)===device)
  deny(!Object.keys(body).length,400)
  const key='dm-report:'+r.id+':'+handle
  if(!s.get(key))s.put(key,{room:r.id,reporter:handle,at:Date.now()})
  return {data:true}
}
