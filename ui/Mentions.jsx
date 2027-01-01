import {siteName} from '../staging/username.js'
import {mentionRows,roomDomain} from './room-usernames'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { MemberAvatar } from './RoomMembers'
import { ui } from './language'

// Look only at the token touching the caret. Japanese text can immediately
// precede @, while an email address should never start a member lookup.
function tokenAt({value,selectionStart:start,selectionEnd:end}) {
  if (start!==end || /^[\w@＠-]/.test(value.slice(end))) return null
  const match = /(?:^|[^\w.+@＠-])[@＠]([\p{L}\p{M}\p{N}_-]{0,80})$/u.exec(value.slice(0,start))
  if (!match) return null
  const query=match[1]
  return {query,from:start-query.length-1,to:start}
}

export function useMentions(input,draft,setDraft,suggest,room) {
  const domain=roomDomain(room,location.origin)
  const id = useId()
  const [token,setToken] = useState(null)
  const [result,setResult] = useState(null)
  const [index,setIndex] = useState(0)
  const composing = useRef(false)
  const nextCaret = useRef(null)
  const list = useRef(null)
  const lookup = useRef(suggest)
  useLayoutEffect(()=>{ lookup.current=suggest },[suggest])
  const query = domain && suggest && token ? token.query : null
  const rows = query!==null && result?.query===query && result.domain===domain ? result.rows : null
  function close() {
    setToken(null)
    setResult(null)
    setIndex(0)
  }
  function track(el) {
    if (!suggest || composing.current || document.activeElement!==el) return
    const current = tokenAt(el)
    if (!current) return close()
    if (current.query!==query || current.from!==token?.from) {
      setResult(null)
      setIndex(0)
    }
    setToken(current)
  }
  useEffect(()=>{
    if (query===null) return
    const request = new AbortController()
    const timer=setTimeout(async()=>{
      try {
        const data=await lookup.current(query,AbortSignal.any([request.signal,AbortSignal.timeout(7000)]))
        if (!request.signal.aborted) setResult({query,domain,rows:mentionRows(data.rows,domain,siteName(location.origin))})
      } catch {
        if (!request.signal.aborted) setResult({query,domain,rows:[]})
      }
    },query ? 110 : 0)
    return ()=>{ clearTimeout(timer); request.abort() }
  },[query,domain])
  useLayoutEffect(()=>{
    if (nextCaret.current===null || !input.current) return
    const caret=nextCaret.current
    nextCaret.current=null
    input.current.focus({preventScroll:true})
    input.current.setSelectionRange(caret,caret)
  })
  useLayoutEffect(()=>{
    list.current?.children[index]?.scrollIntoView({block:'nearest'})
  },[rows,index])

  function choose(member) {
    const tail=draft.slice(token.to)
    const prefix=draft.slice(0,token.from)+member.handle
    const space=/^\s/.test(tail) ? '' : ' '
    nextCaret.current=prefix.length+(tail.startsWith(' ') ? 1 : space.length)
    close()
    setDraft(prefix+space+tail)
  }
  function keyDown(e) {
    if (query===null || composing.current || e.nativeEvent.isComposing || e.keyCode===229 ||
        e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false
    if (e.key==='Escape') close()
    else if (e.key==='Enter' && !rows) {
      e.preventDefault()
      return true
    }
    else if (!rows?.length) return false
    else if (e.key==='ArrowDown' || e.key==='ArrowUp')
      setIndex((index+rows.length+(e.key==='ArrowDown'?1:-1))%rows.length)
    else if (e.key==='Enter' || e.key==='Tab') choose(rows[index])
    else return false
    e.preventDefault()
    return true
  }
  const open=!!rows?.length
  return {
    track,keyDown,
    props: suggest ? {
      onFocus:e=>track(e.currentTarget), onSelect:e=>track(e.currentTarget), onBlur:close,
      onCompositionStart:()=>{composing.current=true;close()},
      onCompositionEnd:e=>{composing.current=false;track(e.currentTarget)},
      'aria-autocomplete':'list',
      'aria-controls':open ? id : undefined,
      'aria-activedescendant':open ? id+'-'+index : undefined,
    } : {},
    menu: open && <ul className="mention-list" ref={list} role="listbox" id={id}
      aria-label={ui('メンション候補','Mention suggestions')} onMouseDown={e=>e.preventDefault()}>
      {rows.map((m,i)=><li role="option" id={id+'-'+i} key={m.handle} aria-selected={i===index}
        onClick={()=>choose(m)}>
        <MemberAvatar member={m}/>
        <span>{m.name}</span><small dir="ltr">{m.address}</small>
      </li>)}
    </ul>,
  }
}
