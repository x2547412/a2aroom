// Retain the v2.2.0 non-exportable browser device and per-account, per-room guest keys.
import {binding,browserRoom,replicaBinding,joinClaim} from './web-guest.mjs'
import {askPass,issuePass,checkPass,visitType} from './replica-pass.mjs'
import {storageFor} from './replica-browser-storage.mjs'
import {descriptor} from '../staging/mesh.js'
import {locale as lang} from '../ui/language'
const t=(ja,en,zh)=>lang==='ja'?ja:lang==='zh-Hans'?zh:en
const enc=new TextEncoder()
function b64(value) {
  const bytes=typeof value==='string'?enc.encode(value):new Uint8Array(value)
  return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','')
}
const encode=s=>b64(JSON.stringify(s))
const sign=async (key,data)=>b64(await crypto.subtle.sign('Ed25519',key.privateKey,enc.encode(data)))
async function store(fn,write=false) {
  const req=indexedDB.open('independent-web',1)
  req.onupgradeneeded=()=>req.result.createObjectStore('keys')
  const db=await new Promise((resolve,reject)=>{
    req.onsuccess=()=>resolve(req.result)
    req.onerror=()=>reject(req.error)
  })
  try {
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction('keys',write?'readwrite':'readonly')
      const result=fn(tx.objectStore('keys'))
      tx.oncomplete=()=>resolve(result?.result)
      tx.onabort=()=>reject(tx.error ?? Error('409'))
    })
  }finally{db.close()}
}
async function keys(slot) {
  const current=await store(s=>s.get(slot))
  if(current)return current
  const pair=await crypto.subtle.generateKey('Ed25519',false,['sign','verify'])
  const key=b64(await crypto.subtle.exportKey('raw',pair.publicKey))
  try{await store(s=>s.add({key,privateKey:pair.privateKey},slot),true)}
  catch(e){if(e?.name!=='ConstraintError')throw e}
  return store(s=>s.get(slot))
}
export const clearAccount=id=>store(s=>s.delete(IDBKeyRange.bound([id,''],[id,'\uffff'])),true)
export function message(e) {
  if(e.status===429)return t('時間をおいてお試しください。','Please wait before trying again.','请稍后再试。')
  if(e.status===401||e.status===403)return t('認証や参加条件を確認してください。','Check your credentials and room access.','请检查身份验证和加入条件。')
  if(e.status===409)return t('状態が変わりました。再読み込みしてください。','Reload to see the latest state.','请重新加载以查看最新状态。')
  if(!e.status&&e.name==='NotSupportedError')return t('このブラウザは端末鍵に対応していません。','This browser does not support device keys.','此浏览器不支持设备密钥。')
  return t('処理できません。接続と入力内容をご確認ください。','Check the connection and your input.','请检查连接和输入。')
}
export async function api(op,body={},anonymous=false,session='') {
  const path='/api/'+op
  let packet=body
  if(!anonymous){
    const key=await keys('device')
    const content=JSON.stringify({url:location.origin+path,id:crypto.randomUUID(),at:Date.now(),body,session})
    packet={key:key.key,signature:await sign(key,content),content}
  }
  const r=await fetch(path,{method:'POST',redirect:'error',credentials:anonymous?'omit':'same-origin',
    headers:{'Content-Type':'application/json','X-Room-UI':'1'},body:JSON.stringify(packet),signal:AbortSignal.timeout(15000)})
  if(!r.ok)throw Object.assign(Error(),{status:r.status})
  return r.json()
}
const audience=room=>'https://app.a2aroom.com/'+(room.startsWith('stage-')?'browse/'+room.slice(6):'relay/'+room)
const identity=(type,pair)=>descriptor(type,{kty:'OKP',crv:'Ed25519',x:pair.key})
const guestSlot='browser-guest' // Account IDs are UUIDs and never enter this namespace.

export function reviewReplica(view,row,call,request){
  return storageFor(view,row,call,store).review(request)
}

// Persist only an opaque receipt, never the text. A second action checks a
// pending receipt first, including on reload. Never silently re-sign a post.
export async function writeReplica(view,row,call,action,value,op=crypto.randomUUID()){
  if(!view.user || !view.session || row.source!=='replica' || row.locked)throw Error('403')
  const room=row.id.slice('replica-'.length)
  const {authorize,keySlot,pendingSlot}=storageFor(view,row,call,store)
  const slot=row.visiting?[view.user.id,'visit-pending:'+row.permit]:pendingSlot
  const pending=await store(s=>s.get(slot))
  if(pending){
    const result=pending.generation===row.generation &&
      await call('replica',{action:'receipt',room,id:pending.id}).catch(()=>null)
    if(!result?.confirmed || result.generation!==row.generation || result.room!==room || result.id!==pending.id)
      throw Object.assign(Error('uncertain'),{discardLocalReceipt:()=>clearPending(slot,pending.id)})
    await clearPending(slot,pending.id)
    if(pending.op!==op)throw Error('checked')
    return result
  }
  const join=action==='join'
  const pair=join?await keys(keySlot):await store(s=>s.get(row.visiting?visitSlot(view,room):keySlot))
  if(!pair || (join?row.joined:!row.joined))throw Error('403')
  const reserve=row.visiting?await visitWrite(view,row,pair,room,slot,action):await authorize(pair,join)
  const typ=row.visiting?visitType:row.generation?'a2aroom-public-event-after-move-v1':'a2aroom-public-event-v1'
  const parts=encode({alg:'EdDSA',typ,kid:pair.key})+'.'+
    encode({room,hosts:row.hosts,generation:row.generation,...(row.visiting && {pass:pair.code}),action,value,op:join?'join-v1':op,at:Date.now()})
  const token=parts+'.'+await sign(pair,parts)
  const proof=await sign(pair,replicaBinding(location.origin,view.session,(await keys('device')).key,token))
  const claim=action==='join'?joinClaim(room,row.hosts,pair.key,value):token
  const id=b64(await crypto.subtle.digest('SHA-256',enc.encode(claim)))
  await reserve({id,op,generation:row.generation,...(row.visiting && {session:view.session,until:row.until})})
  try {
    const result=await call('replica',{room,action,token,binding:proof})
    if(result.room!==room || result.generation!==row.generation || result.id!==id || ![2,3].includes(result.durable))throw Error('uncertain')
    await clearPending(slot,id)
    return result
  }catch(e){
    if(![400,401,403,404,409,413,429].includes(e.status))throw Error('uncertain')
    await clearPending(slot,id)
    throw Error(String(e.status))
  }
}
async function clearPending(slot,id){
  await store(s=>{
    const q=s.get(slot)
    q.onsuccess=()=>{if(q.result?.id===id)s.delete(slot)}
  },true)
}

export async function createBrowserRoom(view,draft,{name,title}) {
  if(!view.placement || !(view.user ? view.accountCreate && view.session : !view.session && view.browserGuests?.create))throw Error()
  // Keep the same signing keys if a response is lost and the user retries this form.
  const owner=await keys(view.user ? [view.user.id,'room:'+draft] : ['browser-room',draft])
  const room=await browserRoom(view.host,owner.key)
  const pair=await keys([view.user?.id ?? guestSlot,room])
  const roomKey=(await identity('r',owner)).key
  const sub=(await identity('u',pair)).id
  const iat=Math.floor(Date.now()/1000)
  const proof=encode({alg:'EdDSA'})+'.'+encode({sub,aud:audience(room),iat,exp:iat+60})
  const roomProof=proof+'.'+await sign(owner,proof)
  await write('create',room,{name,title,host:view.placement,kind:'public',roomKey,roomProof},view)
  return room
}

export async function write(action,room,fields,view,op=crypto.randomUUID()) {
  const permission={react:'post',receipts:'join',mentions:'join',rename:'create',leave:'join'}[action] ?? action
  const guest=!view.user && !view.session && view.browserGuests?.[permission]===true
  if(!guest && (!view.user?.id || !view.session))throw Error()
  const seat=!guest && (action==='claim' || view.seats?.includes(room))
  const pair=await keys([guest || action==='claim' ? guestSlot : view.user.id,room])
  // Existing peer protocol uses this fixed audience even on disconnected hosts.
  const iat=Math.floor(Date.now()/1000)
  const token=encode({typ:'room-guest+jwt',alg:'EdDSA'})+'.'+encode({action,...fields,
    ...(seat && {recipient:view.user.id,session:view.session}),
    aud:seat?location.origin+'/api/'+action+'/'+room:audience(room),iat,exp:iat+60,jti:op})
  const proof={key:pair.key,token:token+'.'+await sign(pair,token)}
  const body={room,proof}
  if(guest || action==='create' || action==='claim'){
    if(guest)body.guest=true
    body.binding=await sign(pair,binding(location.origin,(await keys('device')).key,proof.token))
  }
  return api(action,body,false,view.session)
}

// Ownership stays in this browser. Do not reuse a posting, device or DM key.
// A lost response is resolved by reading the exact opening, never by creating
// another room or falling back to a different placement.
export function replicaCreator(view,call){
  const slot=[view.user.id,'replica-opening']
  const api=(action,fields)=>call('replica',{action,...fields})
  const check=async saved=>{
    const result=await api('read',{room:saved.room})
    if(result.opening!==saved.id || result.generation ||
      JSON.stringify(result.hosts)!==JSON.stringify(saved.hosts))throw Error('409')
    await clearPending(slot,saved.id)
    return 'replica-'+saved.room
  }
  return {
    async preview(){
      const pending=await store(s=>s.get(slot))
      if(pending)return {pending}
      const {hosts}=await api('previewPlacement')
      if(!Array.isArray(hosts) || hosts.length!==3 || !hosts.includes(view.host) ||
        !hosts.every((id,i)=>/^[a-f0-9]{32}$/.test(id) && (!i || hosts[i-1]<id)))throw Error('409')
      return {hosts}
    },
    check,
    forget:id=>clearPending(slot,id),
    async open(hosts,title){
      if(!view.session || !view.replicaCreate)throw Error('403')
      const keys=await crypto.subtle.generateKey('Ed25519',false,['sign','verify'])
      const pair={key:b64(await crypto.subtle.exportKey('raw',keys.publicKey)),privateKey:keys.privateKey}
      const {id:room}=await identity('r',pair)
      const signed=await ownerRequest(view,pair,room,hosts,'open',title)
      const pending={room,id:signed.id,hosts}
      await store(s=>{
        s.add(pending,slot)
        s.add({...pair,opening:signed.id,hosts},[view.user.id,'replica-owner:'+room])
      },true)
      const result=await api('open',signed.body)
      if(result.id!==pending.id || result.room!==room || ![2,3].includes(result.durable))throw Error('uncertain')
      await clearPending(slot,pending.id)
      return 'replica-'+room
    },
  }
}
async function ownerRequest(view,pair,room,hosts,action,value){
  const parts=encode({alg:'EdDSA',typ:'a2aroom-public-event-v1',kid:pair.key})+'.'+
    encode({room,hosts,action,value,op:crypto.randomUUID(),at:Date.now()})
  const token=parts+'.'+await sign(pair,parts)
  const proof=await sign(pair,replicaBinding(location.origin,view.session,(await keys('device')).key,token))
  return {body:{room,token,binding:proof},id:b64(await crypto.subtle.digest('SHA-256',enc.encode(token)))}
}
export async function closeReplica(view,row,call){
  if(!view.user || !view.session || !row.replicaOwner || row.generation)throw Error('403')
  const room=row.id.slice('replica-'.length)
  const pair=await store(s=>s.get([view.user.id,'replica-owner:'+room]))
  if(!pair || pair.opening!==row.opening || JSON.stringify(pair.hosts)!==JSON.stringify(row.hosts) ||
    (await identity('r',pair)).id!==room)throw Error('409')
  const {id,body}=await ownerRequest(view,pair,room,row.hosts,'close',null)
  const result=await call('replica',{action:'close',...body})
  if(result.id!==id || result.room!==room || ![2,3].includes(result.durable))throw Error('uncertain')
}

// One encrypted, pre-authorized pause per account on this browser. A stale
// tab cannot delete another tab's checkpoint or consume it twice. This store
// is covered by clearAccount and is never part of a DM backup.
export function pausedChat(account,session){
  const slot=[account,'direct-paused:'+session]
  async function consume(checkpoint){
    let value
    await store(s=>{
      const request=s.get(slot)
      request.onsuccess=()=>{
        if(!checkpoint || request.result?.checkpoint!==checkpoint || request.result.session!==session)return
        value=request.result
        s.delete(slot)
      }
    },true)
    return value
  }
  return {
    async pending(){
      const entry=await store(s=>s.get(slot))
      if(!entry)return
      if(entry.session!==session)return
      if(entry.expires<=Date.now()){await consume(entry.checkpoint);return}
      const {checkpoint,peer,expires,pair}=entry
      return {checkpoint,peer,expires,group:pair.group}
    },
    consume,
    // Serialize resume and discard across tabs. Keep the saved state until
    // the server acknowledges the transition. Never unlock a stale view.
    async transition(checkpoint,action){
      return navigator.locks.request('dm-paused:'+account,async()=>{
        const entry=await store(s=>s.get(slot))
        if(!checkpoint || entry?.checkpoint!==checkpoint || entry.session!==session || entry.expires<=Date.now())
          throw Error('403')
        let consumed=false
        const commit=async()=>{
          if(!await consume(checkpoint))throw Error('409')
          consumed=true
        }
        try{return await action(entry,commit)}
        catch(e){if(!consumed && entry.expires>Date.now() && (e.name==='TypeError' || e.name==='TimeoutError' ||
          e.name==='AbortError' || e.status===429 || e.status>=500))e.retryPause=true
          throw e
        }
      })
    },
    async save(entry){
      if(!session || !entry.expires || entry.expires<=Date.now())throw Error('403')
      await store(s=>s.add({...entry,session},slot),true)
      setTimeout(()=>consume(entry.checkpoint).catch(()=>{}),Math.max(0,entry.expires-Date.now()+10))
    },
  }
}

const visitSlot=(view,room)=>[view.user.id,'visit:'+room]
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
function requireVisit(yes){if(!yes)throw Error('403')}
async function visitWrite(view,row,pair,room,slot,action){
  requireVisit(action==='post' && !row.generation && pair.session===view.session &&
    pair.until===row.until && pair.until>Date.now() && pair.host===view.host)
  requireVisit(pair.permit===row.permit)
  const pass=await checkPass(pair.code,{start:pair.origin,end:location.origin})
  requireVisit(pass.writer===pair.key && pass.room===room && pass.opening===row.opening &&
    pass.until===pair.until && same(pass.hosts,row.hosts) && pass.to===view.host &&
    row.sites.some(s=>s.origin===pair.origin && s.host===pass.from))
  return receipt=>store(s=>{
    const found=s.get(visitSlot(view,room))
    found.onsuccess=()=>{
      if(found.result?.code!==pair.code || Date.now()>=pass.until)s.transaction.abort()
      else s.add(receipt,slot)
    }
  },true)
}
export function replicaRoute(view,row,call,refresh){
  const room=row.id.slice('replica-'.length)
  const slot=visitSlot(view,room), session=view.session
  const sameRoom=p=>p.opening===row.opening && p.room===room && same(p.hosts,row.hosts)
  const post=async (pair,site,action,token,extra)=>{
    requireVisit(session && row.sites.some(s=>s.host===site.host && s.origin===site.origin) && !row.generation)
    const binding=await sign(pair,replicaBinding(location.origin,session,(await keys('device')).key,token))
    return call('replica',{room,action,other:site.host,token,binding,...extra})
  }
  return {...row,
    async request(site){
      requireVisit(!row.joined && !row.locked)
      const nonce=crypto.randomUUID()
      const kp=await crypto.subtle.generateKey('Ed25519',false,['sign','verify'])
      const pair={key:b64(await crypto.subtle.exportKey('raw',kp.publicKey)),privateKey:kp.privateKey}
      const route={start:site.origin,end:location.origin}
      const request=await askPass(pair,{...row,room,...route,from:site.host,to:view.host})
      const {code}=await post(pair,site,'askVisit',request)
      const ask=await checkPass(code,{...route,request:true,live:true})
      requireVisit(sameRoom(ask) && ask.from===site.host && ask.to===view.host && ask.signer===pair.key)
      await store(s=>s.put({...pair,nonce,session,host:view.host,origin:site.origin,asked:ask.value,until:ask.asked+300000},slot),true)
      expireOnDeadline(view,ask.asked+300000)
      return code
    },
    async grant(site,challenge){
      requireVisit(row.joined && !row.visiting)
      const route={start:location.origin,end:site.origin}
      const request=await checkPass(challenge,{...route,request:true,live:true})
      requireVisit(sameRoom(request) && request.from===view.host && request.to===site.host)
      const storage=storageFor(view,row,call,store)
      const pair=await store(s=>s.get(storage.keySlot))
      requireVisit(pair && !await store(s=>s.get(storage.pendingSlot)))
      await storage.authorize(pair,false)
      const token=await issuePass(pair,request)
      const {code}=await post(pair,site,'grantVisit',token,{challenge})
      const grant=await checkPass(code,{...route,live:true})
      requireVisit(grant.signer===pair.key && grant.writer===request.signer &&
        same(grant.value.slice(0,8),request.value))
      return code
    },
    async accept(site,code){
      const pair=await store(s=>s.get(slot))
      const grant=await checkPass(code,{start:site.origin,end:location.origin,live:true})
      requireVisit(!row.joined && pair && pair.origin===site.origin && pair.session===session &&
        grant.to===view.host && grant.from===site.host && sameRoom(grant) && grant.writer===pair.key &&
        same(grant.value.slice(0,8),pair.asked))
      const permit=b64(await crypto.subtle.digest('SHA-256',enc.encode(code)))
      await store(s=>{
        const q=s.get(slot)
        q.onsuccess=()=>{
          // A transport failure before dispatch must not strand the
          // original key. A manual retry can use only this exact grant.
          const entry=q.result
          if(entry?.nonce!==pair.nonce || entry.session!==session ||
            (entry.code && (entry.code!==code || entry.permit!==permit)))s.transaction.abort()
          else if(!entry.code)s.put({...pair,code,permit,until:grant.until},slot)
        }
      },true)
      expireOnDeadline(view,grant.until)
      try{
        const result=await post(pair,site,'acceptVisit',code)
        requireVisit(result.until===grant.until)
      }finally{await refresh(true)}
    },
    async end(){
      requireVisit(row.visiting && row.until)
      try{
        await call('replica',{room,action:'endVisit',permit:row.permit})
        await store(s=>{
          const q=s.get(slot)
          q.onsuccess=()=>{
            if(q.result?.permit===row.permit && q.result.session===session)s.delete(slot)
            s.delete([view.user.id,'visit-pending:'+row.permit])
          }
        },true)
      }finally{await refresh(true)}
    },
  }
}

// Only ephemeral records. The original member keys, owner keys and permanent
// membership receipts are intentionally outside these ranges.
export function pruneTemporary(account,session,logout=false){
  return store(s=>{
    const prefixes=['direct-paused:','visit:','visit-pending:']
    // Once on startup, also clear expired data from signed-out accounts.
    // Inspect keys before reading a value so unrelated keys aren't loaded.
    for(const prefix of account?prefixes:[null]){
      const q=s.openCursor(prefix?IDBKeyRange.bound([account,prefix],[account,prefix+'\uffff']):undefined)
      q.onsuccess=()=>{
        const cursor=q.result
        if(!cursor)return
        if(Array.isArray(cursor.key) && typeof cursor.key[1]==='string' &&
          prefixes.some(p=>cursor.key[1].startsWith(p))){
          const row=cursor.value
          if((row.until??row.expires)<=Date.now() || (logout && account && row.session===session))cursor.delete()
        }
        cursor.continue()
      }
    }
  },true)
}
function expireOnDeadline(view,until){
  setTimeout(()=>pruneTemporary(view.user.id,view.session).catch(()=>{}),Math.max(0,until-Date.now()+10))
}
