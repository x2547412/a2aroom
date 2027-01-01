// Retain the v2.2.0 non-exportable browser device and per-account, per-room guest keys.
import {binding,browserRoom} from './web-guest.mjs'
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
      tx.onabort=()=>reject(tx.error)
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
