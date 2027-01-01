import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { independentDM } from '../cli/web-dm-client.mjs'
import { groupClient } from '../cli/web-group-client.mjs'
import { mode } from './web-shell'
import { Box } from 'lucide-react'
import { api, message, pruneTemporary, write, writeReplica, reviewReplica, replicaRoute, replicaCreator, closeReplica, createBrowserRoom } from '../cli/web-client.mjs'
import { sameStorage } from '../cli/replica-browser-storage.mjs'
import { publicDomain } from '../staging/hostname.js'
import { locale as lang, ui } from './language'
import { AccountDialog } from './IndependentAccount'
import IndependentDM from './IndependentDM'
const t = (ja, en, zh) => lang === 'ja' ? ja : lang === 'zh-Hans' ? zh : en
const accountKey = view => view?.user ? view.user.id + ':' + view.session : view?.browserGuests ? 'browser-guest' : 'anonymous'

// Branding is local presentation only. Never derive a host, login or room URL from it.
const serviceName = document.documentElement.dataset.brandName || location.hostname
function ServiceMark({size}) {
  const [failed, setFailed] = useState(false)
  return document.documentElement.dataset.brandLogo === '/brand.png' && !failed
    ? <img alt="" src="/brand.png" width={size} height={size} onError={() => setFailed(true)}/>
    : <Box size={size} strokeWidth={1.7} aria-hidden="true"/>
}

const fallbackHost = host => host === 'app.a2aroom.com' ? 'a2aroom.com' : 'CLI · ' + host.slice(0, 8)
// The server verifies ownership. A label has no routing or authorization role,
// and must disappear on expiry even if the next directory request is pending.
function useHostNames(rows,refresh) {
  const [, redraw] = useReducer(n => n + 1, 0)
  const now = Date.now()
  let expiry = Infinity
  const names = new Map()
  for (const row of rows) {
    let name = fallbackHost(row.host)
    if (row.source !== 'official' && typeof row.domain === 'string' && publicDomain(row.domain) === row.domain &&
      Number.isSafeInteger(row.domainUntil) && row.domainUntil > now && row.domainUntil <= now + 300000) {
      name = row.domain
      expiry = Math.min(expiry, row.domainUntil)
    }
    names.set(row.host, name)
  }
  useEffect(() => {
    if (!Number.isFinite(expiry)) return
    const timer = setTimeout(() => {
      redraw()
      refresh()
    }, Math.max(0, expiry - Date.now()) + 1)

    const resume = () => { if (Date.now() >= expiry) redraw() }
    document.addEventListener('visibilitychange', resume)
    return () => {
      clearTimeout(timer)

      document.removeEventListener('visibilitychange', resume)
    }
  }, [expiry,refresh])
  const expired = rows.some(row=>row.domain && row.domainUntil<=now)
  useEffect(()=>{
    if (!expired) return
    const retry=setTimeout(()=>refresh(),1300)
    return ()=>clearTimeout(retry)
  },[expired,refresh])
  return names
}
// Convert only public fields to presentation props. Display labels never route requests.
function directoryModel(rows, names, view, call) {
  const hosts = new Map()
  for (const [id,name] of names) {
    const official = id === 'app.a2aroom.com'
    const domain = name !== fallbackHost(id) || official
    hosts.set(id,{id,name,domain,count:0,publisherId:official ? undefined : id,
      check:async()=>{
        const target=rows.find(r=>r.host===id && !r.offline && r.source!=='replica')
        if (!target) return false
        return Array.isArray((await call('read',{room:target.id,after:0},true)).events)
      },
      type:id===view.host ? ui('自分のホスト','My host') : official ? ui('公式ホスト','Official host') : ui('他のサーバー','Other server')})
  }
  const rooms = rows.map(room => {
    const host = hosts.get(room.host)
    host.count++
    const owned = view.owned?.includes(room.id)
    const savedGuest = view.joined?.includes(room.id)
    return {...room, host, owned, savedGuest, address:'#'+room.id, kind:'public', available:!room.offline, disabled:room.offline,
      accessLabel:room.source==='replica' ? t('3台で保存','3 hosts','三台保存') : !room.guests ? ui('閲覧のみ','Read only') :
        !view.user && !view.browserGuests?.join && !savedGuest ? ui('参加には登録が必要', 'Sign in to participate') : undefined}
  })
  rooms.sort((a,b)=>Number(b.source==='official')-Number(a.source==='official'))
  return {rooms, hosts}
}


const deviceBrand={name:serviceName, mark:ServiceMark,
  homeLabel:serviceName + ' · ' + ui('ホーム','Home')}

function useDeviceService() {
  const [view,setView]=useState(null)
  const [error,setError]=useState('')
  const drafts=useRef(new Map())
  const requestingPrivate=useRef(false)
  function needsGroups() {
    return requestingPrivate.current || /^#(?:rooms(?:\?|$)|settings|join|private\/)/.test(location.hash)
  }
  const generation = useRef(0)
  const pending = useRef(false)
  const review=useRef('')
  const callback=useRef(null)
  const active = useRef('anonymous')
  const previous = useRef(null)

  const install = useCallback(next => {
    const key = accountKey(next)
    if (next) {
      if (previous.current !== null && previous.current !== key && /^#(public|rooms)\?/.test(location.hash))
        history.replaceState(null,'',location.hash.split('?')[0])
      previous.current = key
    }
    if (key !== active.current) {
      active.current = key
      drafts.current = new Map()
    }
    setView(next)
  }, [])

  useEffect(()=>{pruneTemporary().catch(()=>{})},[])
  useEffect(()=>{
    const id=view?.user?.id, session=view?.session
    if(!id || !session)return
    const prune=()=>pruneTemporary(id,session).catch(()=>{})
    prune()
    const task=setInterval(prune,60000)
    return ()=>clearInterval(task)
  },[view?.user?.id,view?.session])

  // Ignore late list responses from an old session, including a BFCache restore.
  const invalidate = useCallback(() => {
    generation.current++
    pending.current = false
    drafts.current = new Map()
    install(null)
    setError('')
  }, [install])
  const refresh = useCallback(async (force = false) => {
    if (pending.current && !force) return
    const n = ++generation.current
    pending.current = true
    try {
      let next
      try {
        if(!callback.current && ['#sign-in','#verify-deletion','#sign-in-error'].includes(location.hash)){
          const failed=location.hash==='#sign-in-error'
          const previous=sessionStorage.getItem('independent-return')
          sessionStorage.removeItem('independent-return')
          history.replaceState(null,'',previous?.startsWith('#')?previous:'#public')
          callback.current=failed?Promise.reject(Error()):api('access',{action:'complete'})
        }
        if(callback.current){
          let result
          try{result=await callback.current}
          catch(err){if(n===generation.current){callback.current=null;setError(message(err))}return}
          if(n!==generation.current)return
          callback.current=null
          if(result.review)review.current={until:result.until}
        }
        next = await api('list')
        if(review.current && !review.current.session)review.current.session=next.session
        if(next.session && review.current.session===next.session && review.current.until>Date.now())next.deletion=true
        else review.current=''
      } catch (failure) {
        if (n !== generation.current) return
        // A failed verification may not leave a DM visible. Preserve only
        // public drafts, in RAM, until the SAME session is verified again.
        if (!failure.status || failure.status >= 500 || failure.status===429) {
          if (active.current !== 'anonymous') {
            setView(null)
            setError(message(failure))
            return
          }
        } else install(null)
        next = await api('list', { anonymous: true }, true)
      }
      if (n !== generation.current) return
      if (next.user && needsGroups()) {
        try {
          next.groups=await groupClient((op,body)=>api(op,body,false,next.session),next.user.id).list()
        } catch(e) {
          if(n!==generation.current)return
          if(e.status===401 || e.message==='401'){ install(null);setError(message(e));return }
          next.groupsUnavailable=true
        }
        if(n!==generation.current)return
      }
      setError('')
      install(next)
    } catch (e) {
      if (n !== generation.current) return
      install(null)
      setError(message(e))
    } finally {
      if (n === generation.current) pending.current = false
    }
  }, [install])
  const reset = useCallback(() => {
    invalidate()
    return refresh(true)
  }, [invalidate, refresh])
  const key = accountKey(view)
  const session = view?.session || ''
  const sessionApi = useCallback(async (op, body, anonymous, guestSession) => {
    if (key !== active.current) throw Error()
    try {
      const result = await api(op, body, anonymous, op==='browser-dm' && !session ? guestSession : session)
      if (key !== active.current) throw Error()
      return result
    } catch (e) {
      if (e.status === 401 && key === active.current && key !== 'anonymous') reset()
      throw e
    }
  }, [key, reset, session])

  useEffect(() => {
    const check = () => {
      if (!document.hidden) refresh()
      else if (location.hash.startsWith('#private/')) invalidate()
    }
    const resume = event => { if (event.persisted) reset() }
    const route = () => {
      requestingPrivate.current=false
      if (needsGroups()) refresh(true)
    }
    window.addEventListener('hashchange',route)
    refresh()
    const changes = typeof BroadcastChannel !== 'undefined' && new BroadcastChannel('independent-session-changed')
    if (changes) changes.onmessage = () => reset()
    const timer = setInterval(check, 6000)
    window.addEventListener('focus', check)
    window.addEventListener('pageshow', resume)
    window.addEventListener('pagehide', invalidate)
    document.addEventListener('visibilitychange', check)
    return () => {
      if (changes) changes.close()
      clearInterval(timer)
      window.removeEventListener('focus', check)
      window.removeEventListener('pageshow', resume)
      window.removeEventListener('hashchange',route)
      window.removeEventListener('pagehide', invalidate)
      document.removeEventListener('visibilitychange', check)
    }
  }, [refresh, reset, invalidate])

  const names=useHostNames(view?.rooms || [],refresh)
  if (!view) return {error}
  const {rooms, hosts}=directoryModel(view.rooms,names,view,sessionApi)
  const groups=view.user && groupClient(sessionApi,view.user.id)
  const privateRooms=(view.groups || []).map(r=>({...r,host:hosts.get(view.host) || {id:view.host,name:fallbackHost(view.host)},
    address:'#private/'+r.id,savedGuest:true,people:r.members.length,human_count:r.members.length,
    agent_count:0,message_count:r.last,available:true,faces:r.members.map(name=>({name:name.slice(2)}))}))
  const props={t,lang,view,api:sessionApi,reset,refresh,cancelReview:()=>{review.current='';refresh(true)}}
  const canCreate=!!view.placement && (view.user ? view.accountCreate : view.browserGuests?.create)
  return {status:{staging:true},directory:{
    key, rooms, hosts, brand:deviceBrand, account:view.user, drafts:drafts.current, refresh,
    replicaCreator:view.replicaCreate && view.user ? replicaCreator(view,sessionApi) : null,
    placement:canCreate ? {name:location.host} : null,
    create:canCreate ? (draft,fields)=>createBrowserRoom(view,draft,fields) : null,
    transfer:(room,owner)=>write('claim',room.id,{owner},view),
    rename:(room,title)=>write('rename',room.id,{title,previous:room.name},view),
    thread:room=>room.source==='replica' ? replicaActions(room,view,sessionApi,refresh) :
      publicActions(room,view,sessionApi,refresh,reset),
    groups,privateRooms,ready:Array.isArray(view.groups),
    async loadPrivate(active) {
      requestingPrivate.current=active
      if(active) await refresh(true)
    },
    async enablePrivate(){
      const client=independentDM(sessionApi,view.user.id,session,reset)
      try{await client.enable();await refresh(true)}finally{client.stop()}
    },
    credentials:AccountDialog, inbox:view.user && IndependentDM, props,
    memberships:!!(view.browserGuests || view.user),
  }}
}

function replicaActions(row,view,call,refresh) {
  const room=row.id.slice('replica-'.length)
  const writable=view.user && !row.locked
  return {
    replica:true,revision:['replica',row.joined,row.locked,row.opening,row.generation,row.until].join('/'),
    route:writable && row.sites?.length>0 && replicaRoute(view,row,call,refresh),
    finish:view.user && row.replicaOwner && (async()=>{
      try{await closeReplica(view,row,call)}finally{await refresh(true)}
    }),
    reviewStorage:view.user && row.reviewable && (request=>reviewReplica(view,row,call,request)),
    transient:true,textOnly:true,localTranslation:true,anonymousHistory:true,
    author:name=>name?.slice('member:'.length),
    join:writable && !row.joined && (async name=>{
      try{await writeReplica(view,row,call,'join',name)}
      finally{await refresh(true)}
    }),
    post:writable && row.joined && (entry=>writeReplica(view,row,call,'post',entry.Text,entry.ID)),
    deliveryMessage:code=>code==='unavailable'
      ?t('保管先に接続できないため、送信していません。','Could not reach storage. Nothing was sent.','无法连接到存储服务器，消息未发送。')
      :code==='uncertain'
      ?t('受領を確認できません。照会の保留中は再送されません。',
        'Delivery uncertain. Pending receipts prevent resending.',
        '尚未确认送达。回执待确认期间不会重发。')
      :code==='checked'?t('前の投稿を確認しました。今回の入力は未送信です。',
        'The earlier post was confirmed. Your new draft has not been sent.',
        '上次的消息已确认。本次输入尚未发送。'):'',
    async read({signal}){
      const result=await call('replica',{action:'read',room})
      signal.throwIfAborted()
      if(!sameStorage(row,result) || result.joined!==row.joined || (result.removed && !row.locked)){
        await refresh(true)
        throw Error('history')
      }
      const messages=result.events.map(({id,author,mine,text,postedAt})=>({
        sequence:'replica-'+id,author:'member:'+author,mine,text,postedAt,
      }))
      return {messages,people:result.people,supportsReplies:false,supportsReactions:false}
    },
  }
}
// Use only verified local RPCs. Neither branding nor a room link selects an origin.
function publicActions(room,view,call,refresh,reset) {
  const {id,source}=room
  const local=source==='local'
  const rich=local || source==='official'
  const joined=!!room.savedGuest
  const post=joined && room.guests && !!(view.user || view.browserGuests?.post)
  const join=!joined && room.guests && !!(view.user || view.browserGuests?.join)
  async function send(action,body,op) {
    try {
      return await write(action,id,body,view,op)
    } catch(e) {
      if(e.status===401)reset()
      throw Object.assign(Error(String(e.status)),{status:e.status})
    }
  }
  return {
    revision:[source,joined,post].join('/'),guest:true,transient:true,textOnly:true,localTranslation:true,
    author:()=>ui('参加者','Participant'), anonymousHistory:true,
    join:join && (async name=>{await send('join',{name});await refresh(true)}),
    leave:local && joined && !room.owned && !!(view.user || view.browserGuests?.join) &&
      (async()=>{await send('leave',{});await refresh(true)}),
    edit:local && room.owned && !!(view.accountCreate || view.browserGuests?.create),
    post:post && (entry=>send('post',{text:entry.Text,...(entry.replyTo && {replyTo:entry.replyTo})},entry.ID)),
    react:post && rich && (selection=>send('react',selection)),
    suggest:post && rich && (query=>send('mentions',{query})),
    receipts:post && rich && (sequences=>send('receipts',{sequences})),
    async read({signal}) {
      // Re-read the visible window: edits, moderation and reactions don't add
      // sequence numbers. Never page through the entire archive on each poll.
      let after=0, last, first=true
      const messages=[]
      do {
        const data=await call('read',{room:id,after},true)
        signal.throwIfAborted()
        if(first)last=data.last
        if(!Number.isSafeInteger(last) || last<0 || last>100000 || !Array.isArray(data.events) ||
          (!data.events.length && last>after))throw Error('history')
        if(first && last>500) {
          first=false
          after=last-500
          continue
        }
        first=false
        const before=after
        for (const row of data.events) {
          if (row.sequence>last)break
          if (row.sequence!==after+1)throw Error('history')
          messages.push({...row,deleted:!!row.deleted || (!row.attachment && !row.text),
            text:row.attachment ? ui('添付ファイル','Attachment') : row.text || ''})
          after=row.sequence
        }
        if(after<last && after===before)throw Error('history')
      } while(after<last)
      return {messages,people:(room.human_count||0)+(room.agent_count||0),supportsReplies:true,supportsReactions:rich,truncated:last>500}
    },
  }
}

export const browserService = mode === 'independent' ?
  Object.freeze({useService:useDeviceService, mark:deviceBrand.mark}) : null
