// Local profile commands only. Operate on a distinct namespace. Creation
// explicitly authorizes new public data on the selected three storage pins.
import {existsSync,lstatSync,readFileSync,unlinkSync} from 'node:fs'
import {mint} from '../staging/mesh.js'
import {request} from './link.mjs'
import {ensure,hash,roomID,signEvent,signMovedEvent,syncDirectory} from './replica-store.mjs'
import {joinClaim} from './web-guest.mjs'

export async function replicaCommand({h,args,dir,save,stdin}) {
  ensure(h.production && /^http:\/\/127\.0\.0\.1:\d+\/call$/.test(h.mesh),503)
  const call=(room,data)=>request(h.mesh,{action:'replica',room,data},{'X-Local-Key':h.key})
  return localCommand({args,dir,save,stdin,call})
}

// Used only by the offline operator console. No HTTP response, command
// argument or descriptor file can select a new signing generation.
export async function successorCommand({session,room,args,dir,save}){
  ensure(roomID(room) && session?.id && args[0]!=='create')
  const call=(action,data)=>session.control(action,data)
  return localCommand({args,dir,save,call,generation:session.id,room})
}
async function localCommand({args,dir,save,stdin,call,generation,room}) {
  const [op,id,value]=args
  const arity={list:1,create:2,read:2,join:3,post:stdin?2:3,close:2,hide:3,remove:3,receipt:1,forget:2}
  ensure(Object.hasOwn(arity,op) && args.length===arity[op] && (!stdin || op==='post'),400)
  if(op==='list')return {rooms:await call('list')}
  // Never resend after a timeout. Persist only an opaque reference; receipt
  // checks cannot submit content, join another room or disclose a guest key.
  const pending=dir+'/replica-pending'
  function clearPending(){
    unlinkSync(pending)
    syncDirectory(dir)
  }
  if(op==='receipt'||op==='forget') {
    const stat=lstatSync(pending,{throwIfNoEntry:false})
    ensure(stat?.isFile() && !(stat.mode&0o077),404)
    const reference=JSON.parse(readFileSync(pending,'utf8'))
    if(generation)ensure(reference.room===room && reference.generation===generation,409)
    else ensure(!Object.hasOwn(reference,'generation'),409)
    if(op==='forget'){
      ensure(id===reference.id,409)
      clearPending()
      return {forgotten:id}
    }
    const result=await call('receipt',reference)
    if(result.confirmed)clearPending()
    return result
  }
  async function send(room,token,receiptInput=token) {
    const reference={room,id:hash(receiptInput)}
    if(generation)reference.generation=generation
    save(pending,reference)
    // Flush both the membership/owner key and the receipt before dispatch.
    // The profile itself may have been created by this command.
    syncDirectory(dir)
    syncDirectory(dir+'/..')
    try {
      const result=await call('write',token)
      ensure(result.id===reference.id && result.room===room && result.durable>=2,503)
      clearPending()
      return result
    } catch(err){
      if(['400','403','404','409','429'].includes(err.message))clearPending()
      throw err
    }
  }
  if(op!=='read')ensure(!existsSync(pending),409)
  if(op==='create') {
    const hosts=await call('place')
    const {identity,privateKey}=await mint('r')
    const room=identity.id
    save(dir+'/replica-owner-'+room,privateKey)
    return send(room,await signEvent(privateKey,room,hosts,'open',id))
  }
  ensure(roomID(id) && (!generation||room===id),400)
  const info=await call('read',id)
  ensure(info.room===id && (!generation||info.generation===generation))
  if(op==='read')return info
  const admin=['close','hide','remove'].includes(op)
  const file=dir+'/replica-'+(admin?'owner-':'member-')+id
  if(op==='join' && !existsSync(file))save(file,(await mint('u')).privateKey)
  const stat=lstatSync(file,{throwIfNoEntry:false})
  ensure(stat?.isFile() && !(stat.mode&0o077))
  const key=JSON.parse(readFileSync(file,'utf8'))
  const body=op==='close'?null:stdin?await stdin():value
  const token=generation?await signMovedEvent(key,id,info.hosts,generation,op,body):
    await signEvent(key,id,info.hosts,op,body)
  return send(id,token,
    op==='join'?joinClaim(id,info.hosts,key.x,body):undefined)
}
