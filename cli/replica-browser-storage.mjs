// A browser pin is separate from the server's account binding. Only the
// browser that approved this exact snapshot may reuse its original room key.
import {reviewMove,signMove} from './replica-browser-approval.mjs'

const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
const hash=s=>typeof s==='string' && /^[\w-]{43}$/.test(s)
function check(value){if(!value)throw Error('409')}
export const sameStorage=(row,state)=>row.opening===state.opening && row.generation===state.generation &&
  same(row.hosts,state.hosts)

export function storageFor(view,row,call,store){
  const account=view.user?.id
  const room=row.id.slice('replica-'.length)
  const keySlot=[account,'replica:'+room], pinSlot=[account,'replica-storage:'+room]
  const pendingSlot=[account,'replica-pending:'+room]
  const {hosts,opening,generation}=row
  const target={hosts,opening,generation}
  check(account && view.session && row.source==='replica' && /^r_[\w-]{43}$/.test(room) &&
    hash(opening) && (generation===undefined || hash(generation)) && Array.isArray(hosts) &&
    hosts.length===3 && hosts.includes(view.host) &&
    hosts.every((h,i)=>typeof h==='string' && /^[0-9a-f]{32}$/.test(h) && (!i || hosts[i-1]<h)))

  // Compare inside one IndexedDB transaction. A stale tab cannot overwrite
  // an accepted generation, a concurrently issued receipt, or a deleted key.
  async function update(pair,previous,next,receipt){
    await store(s=>{
      const key=s.get(keySlot), pending=s.get(pendingSlot), current=s.get(pinSlot)
      current.onsuccess=()=>{
        if(key.result?.key!==pair.key || pending.result || !same(current.result,previous)){
          s.transaction.abort()
          return
        }
        if(receipt)s.add(receipt,pendingSlot)
        else s.put(next,pinSlot)
      }
    },true)
  }
  // Right after a reconnect the directory can be ready before the
  // surviving pair has mutually authenticated its storage channel. Wait
  // briefly on a read only, before signing or reserving any operation.
  async function inspect(action){
    const started=performance.now()
    for(const delay of [0,250,600]){
      if(delay)await new Promise(resolve=>setTimeout(resolve,delay))
      try{return await call('replica',{action,room})}
      catch(err){
        if(err?.status!==503)throw err
        if(performance.now()-started>1200)break
      }
    }
    throw Error('unavailable')
  }
  async function binding(pair,reviewing=false){
    const state=await inspect('storage')
    if(reviewing)check(state.reviewable===true)
    check(sameStorage(row,state) && state.actor===pair.key && (state.joined || state.removed))
    return state
  }
  async function pinned(pair,join=false){
    let pin=await store(s=>s.get(pinSlot))
    if(!pin){
      // Pre-preview devices may have an existing v1 room key but no local
      // pin. Bootstrap those only from their own authenticated v1 binding.
      if(!join){
        check(!generation)
        await binding(pair)
      }
      pin={...target,actor:pair.key}
      await update(pair,undefined,pin)
    }
    check(pin.actor===pair.key && pin.opening===opening)
    return pin
  }
  async function authorize(pair,join){
    let pin=await pinned(pair,join)
    if(generation && !join && sameStorage(pin,target)){
      const state=await binding(pair)
      check(state.joined && !state.removed && state.move?.generation===generation)
    }
    if(!sameStorage(pin,target)){
      check(generation && !pin.generation)
      if(join){
        check(!row.joined && !row.locked && !pin.approvals)
        const state=await inspect('read')
        check(sameStorage(row,state) && state.canStart && !state.joined && !state.removed)
      }else{
        check(row.joined)
        const {move,joined,removed}=await binding(pair)
        const approval=pin.approvals?.find(a=>a.proof===move?.proof)
        check(joined && !removed && move?.generation===generation && approval &&
          move.intent===approval.intent && move.root===approval.root && same(approval.to,hosts))
      }
      const next={...target,actor:pair.key}
      await update(pair,pin,next)
      pin=next
    }
    // Check the pin and reserve the receipt atomically just before dispatch.
    return receipt=>update(pair,pin,null,receipt)
  }
  async function review(request){
    check(row.reviewable && !generation)
    const pair=await store(s=>s.get(keySlot))
    check(pair)
    await binding(pair,true)
    const pending=await store(s=>s.get(pendingSlot))
    if(pending){
      // A removed participant may have lost the response to a now-erased
      // post. They retain no write action through which to clear the receipt.
      throw Object.assign(Error('uncertain'),{discardLocalReceipt:async()=>{
        await binding(pair,true)
        await store(s=>{
          const key=s.get(keySlot), current=s.get(pendingSlot)
          current.onsuccess=()=>{
            if(key.result?.key!==pair.key || !same(current.result,pending))s.transaction.abort()
            else s.delete(pendingSlot)
          }
        },true)
      }})
    }
    if(request===undefined)return {room,actor:pair.key}
    const pin=await pinned(pair)
    check(sameStorage(pin,target))
    const input={room,actor:pair.key,hosts,opening,request:structuredClone(request)}
    const details=await reviewMove(input)
    return {details,async approve(){
      const current=await store(s=>s.get(keySlot))
      check(current?.key===pair.key && !await store(s=>s.get(pendingSlot)))
      await binding(current,true)
      const proof=await signMove({...input,pair:current,reviewHash:details.reviewHash})
      const prior=pin.approvals || []
      const approvals=prior.some(a=>a.proof===proof)?prior:
        [...prior,{proof,intent:input.request.intent,root:details.root,to:details.to}]
      check(approvals.length<=16)
      // Persist before releasing the signature, without storing the request
      // file, roster of participants, account credentials or any private key.
      await update(pair,pin,{...pin,approvals})
      await binding(current,true)
      check(Date.now()<details.expires)
      return {actor:pair.key,proof}
    }}
  }
  return {review,authorize,keySlot,pendingSlot}
}
