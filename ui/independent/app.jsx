import React, {useEffect, useRef, useState} from 'react'
import {createRoot} from 'react-dom/client'
import {Theme} from '@astryxdesign/core/theme'
import {neutralTheme} from '@astryxdesign/theme-neutral/built'
import {Button} from '@astryxdesign/core/Button'
import {TextInput} from '@astryxdesign/core/TextInput'
import {ArrowLeft, ArrowUp, CloudOff, Hash, Monitor, RefreshCw, Search, MessagesSquare, Check} from 'lucide-react'
import {NoticeCenter} from './NoticeCenter'
import './app.css'

const names = new Map([['studio','制作ルーム'],['notes','打ち合わせメモ'],['ideas','アイデア']])
const title = id => names.get(id) || id
const sid = 'room.session'
async function api(path, body) {
  const res = await fetch('/'+path, {method:'POST', headers:{'X-Room-UI':'1','X-Room-Session':sessionStorage.getItem(sid)||''},body:JSON.stringify(body)})
  if (res.status===401) {sessionStorage.removeItem(sid);sessionStorage.removeItem("room");location.reload()}
  if (!res.ok) throw new Error(String(res.status))
  return res.status===204 ? null : res.json()
}

function Brand(){
  return <div className="brand"><MessagesSquare size={22}/>{document.title}</div>
}

function App(){
  const [authenticated,setAuth]=useState(!!sessionStorage.getItem(sid))
  const [status,setStatus]=useState({})
  const [error,setError]=useState('')
  const [loading,setLoading]=useState(false)
  useEffect(()=>{
    function probe(){api('status').then(setStatus).catch(()=>setStatus({unreachable:true}))}
    probe()
    const timer=setInterval(probe,3000)
    return ()=>clearInterval(timer)
  },[])
  async function login(){
    setLoading(true)
    try{sessionStorage.setItem(sid,await api('login'));setAuth(true)}
    catch(e){setError(e.message==='503'?'中央に接続できないため、新規ログインできません。':'接続に失敗しました。もう一度お試しください。')}
    finally{setLoading(false)}
  }
  if (!authenticated) return <main className="login">
    <section><Brand/><h1>{status.independent?'独立版':status.web?'Web版':'ローカル版'}にログイン</h1>
    <p>{status.independent ? '独立インスタンス内の公開ルームを開きます。外部との相互接続はありません。' : 'この端末のテストアカウントで、公開ルームを開きます。'}</p>
    <Button label="ログイン" size="lg" variant="primary" width="100%" onClick={login} isLoading={loading}/>
    {error && <p role="alert">{error}</p>}</section></main>
  return <Workspace status={status}/>
}

function Workspace({status}){
  const [rooms,setRooms]=useState([])
  const [query,setQuery]=useState('')
  const [problem,setProblem]=useState('')
  const [active,setActive]=useState(sessionStorage.getItem('room')||'studio')
  const [detail,setDetail]=useState(true)
  const [drafts,setDrafts]=useState({})
  useEffect(()=>{
    api('rooms').then(ids=>{
      setRooms(ids)
      const id=new URLSearchParams(location.search).get('room')
      if(id){
        history.replaceState(null,'',location.pathname)
        if(ids.includes(id)) open(id)
        else discover(id)
      }
    }).catch(()=>setProblem('ルーム一覧を取得できません。'))
  },[])
  function open(id){
    setActive(id);sessionStorage.setItem('room',id);setDetail(true);setProblem('')
  }
  function search(e){
    e.preventDefault()
    discover(query.trim())
  }
  async function discover(id){
    if(!/^[a-z0-9][a-z0-9-]{0,62}$/.test(id)){setProblem('半角英数字とハイフンで入力してください。');return}
    try{
      await api('discover/'+id)
      setRooms(old=>Array.from(new Set([...old,id])))
      open(id);setQuery('')
    }catch(e){setProblem(e.message==='404'?'自前ホストに該当する公開ルームがありません。':'中央に接続できないため、新しいルームを探せません。')}
  }
  const offline=status.online===false
  return <div className={'workspace '+(detail?'detail':'list')}>
    <aside>
      <Brand/>
      <form onSubmit={search} className="search">
        <TextInput label="ルームID" isLabelHidden placeholder="ルームIDで探す" value={query} onChange={setQuery} width="100%"/>
        <Button label="探す" isIconOnly icon={<Search size={17}/>} type="submit" variant="secondary"/>
      </form>
      {problem&&<p role="alert">{problem}</p>}
      <h2>接続済みのルーム</h2>
      <nav>{rooms.map(id=><button key={id} aria-current={id===active?'page':undefined} onClick={()=>open(id)}><Hash size={16}/>{title(id)}</button>)}</nav>
      <footer><Monitor size={17}/>{status.independent?'独立版':status.web?'Web版':'ローカル版'}<span className={offline?'warn':''}>{offline?'中央に未接続':status.online?'中央に接続中':'確認中'}</span></footer>
    </aside>
    <main className="conversation">
      <header><div className="back"><Button label="一覧に戻る" variant="ghost" isIconOnly icon={<ArrowLeft size={19}/>} onClick={()=>setDetail(false)}/></div>
        <Hash size={20}/><h1>{title(active)}</h1><span className="host">自前ホスト</span>{status.independent&&<NoticeCenter api={api}/>}</header>
      {offline&&<div className="notice" role="status"><CloudOff size={17}/>中央に接続できません。接続済みのルームは引き続き使えます。</div>}
      <Thread key={active} id={active} draft={drafts[active]||''} setDraft={value=>setDrafts(d=>({...d,[active]:value}))}/>
    </main>
  </div>
}

function Thread({id,draft,setDraft}){
  const [messages,setMessages]=useState(null)
  const [error,setError]=useState('')
  const [sendError,setSendError]=useState('')
  const [sending,setSending]=useState(false)
  const scroll=useRef(null)
  const input=useRef(null)
  const draftKey='pending.'+id
  async function read(){
    try{
      const r=await api('read/'+id)
      setMessages(old=>old?.length>r.last?old:r.messages)
      setError('')
    }catch{setError('履歴を取得できません。自前ホストの接続を確認してください。')}
  }
  useEffect(()=>{read();const t=setInterval(read,5000);return ()=>clearInterval(t)},[id])
  useEffect(()=>{scroll.current.scrollTop=scroll.current.scrollHeight},[messages?.length])
  async function send(e){
    e.preventDefault()
    if(!draft.trim() || sending)return
    setSendError('');setSending(true)
    const old=JSON.parse(sessionStorage.getItem(draftKey)||'null')
    const post=old?.Text===draft?old:{ID:crypto.randomUUID(),Text:draft}
    sessionStorage.setItem(draftKey,JSON.stringify(post))
    try{
      await api('post/'+id,post)
      sessionStorage.removeItem(draftKey)
      setDraft('')
      await read()
    }catch{setSendError('未送信（受領未確認）。同じ内容で再送できます。')}
    finally{setSending(false);input.current?.focus()}
  }
  return <>
    <section className="history" ref={scroll} aria-label="投稿履歴">
      <div className="inner">
        <div className="intro"><Hash size={26}/><h2>{title(id)}</h2><span>公開ルーム · {id}</span></div>
        {messages===null&&!error&&<p>読み込み中…</p>}
        {messages?.length===0&&<p>最初のメッセージを投稿しましょう。</p>}
        {messages?.map(m=><article key={m.sequence}><div className="avatar">{m.author.charAt(0).toUpperCase()}</div><div><strong>{m.guestName?'ゲスト · '+m.guestName:m.author}</strong><small>#{m.sequence}</small><p>{m.text}</p></div></article>)}
      </div>
    </section>
    <div className="compose inner">
      {error&&<p role="alert">{error}</p>}
      {sendError&&<p role="alert">{sendError}</p>}
      <form onSubmit={send}>
        <textarea aria-label="メッセージ" placeholder="メッセージを入力" ref={input} value={draft} readOnly={sending} rows="2"
          onChange={e=>setDraft(e.target.value)}
          onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.keyCode!==229&&!matchMedia('(pointer: coarse)').matches)send(e)}}/>
        <div className="controls">
          <Button label="履歴を更新" variant="ghost" isIconOnly icon={<RefreshCw size={15}/>} onClick={read}/>
          <span>{messages&&<><Check size={14}/>{messages.length}件の投稿</>}</span>
          <Button label="送信" variant="primary" size="lg" isIconOnly icon={<ArrowUp size={19}/>} isDisabled={!draft.trim()} isLoading={sending} type="submit"/>
        </div>
      </form>
    </div>
  </>
}
createRoot(document.getElementById('root')).render(<Theme mode="light" theme={neutralTheme}><App/></Theme>)
