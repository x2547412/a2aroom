import {fullName,siteName,username} from '../staging/username.js'
import {t} from './SignInMethods'
import { useEffect, useRef, useState } from 'react'
import { Check, Copy, ChevronLeft, ChevronRight, UserRound, MessageSquare } from 'lucide-react'
import { Modal } from './Modal'
import { Avatar } from './parity/Avatar'
import { ListSearch } from './ListSearch'
import { ui } from './language'

export function MemberAvatar({ member, size = 'small', tone = 0 }) {
  const {name = '', photo, agent} = member || {}
  if (photo || agent) return <Avatar name={name} agent={agent} size={size} credentialedSrc={photo}/>
  const initial = Array.from(name.replace(/^@u_/, '').trim())[0]
  const hash = Array.from(name).reduce((n,c)=>(31*n+c.codePointAt(0))>>>0,name ? 0 : tone)
  return <span className={'avatar avatar-'+size+' color-'+hash%5} aria-hidden="true">
    {initial || <UserRound size="58%"/>}
  </span>
}

export function ProfileHandle({handle}) {
  const text = useRef(null)
  const split = handle.indexOf('@',1)
  const [status,setStatus] = useState('')
  useEffect(()=>{
    if (!status) return
    const timer=setTimeout(()=>setStatus(''),2200)
    return ()=>clearTimeout(timer)
  },[status])
  async function copy() {
    try {
      await navigator.clipboard.writeText(handle)
      setStatus('copied')
    } catch {
      if (!text.current) return
      const range=document.createRange()
      range.selectNodeContents(text.current)
      const selection=window.getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      setStatus('select')
    }
  }
  return <div className="profile-handle">
    <button type="button" aria-label={t('ユーザーネームをコピー','Copy username','复制用户名')+' '+handle} onClick={copy}>
      <span ref={text} dir="ltr" translate="no">
        {split>0 ? <>{handle.slice(0,split)}<wbr/>{handle.slice(split)}</> : handle}
      </span>
      {status==='copied' ? <Check size={16}/> : <Copy size={15}/>}
    </button>
    <small role="status">{status==='copied' ? ui('コピーしました','Copied')
      : status==='select' ? t('選択したユーザーネームをコピーしてください','Copy the selected username','请复制选中的用户名') : ''}</small>
  </div>
}

export function AgentDMAction({handle, name, api, open}) {
  const [ready,setReady] = useState(null)
  // The readiness endpoint verifies the signing identity. Only the current
  // username belongs in the DM composer or the pending sign-in target.
  useEffect(()=>{
    const request = new AbortController()
    api('agent-dm/'+encodeURIComponent(handle.slice(1)),{},request.signal).then(
      data=>{if (!request.signal.aborted) setReady(data.ready)},
      ()=>{if (!request.signal.aborted) setReady('error')},
    )
    return ()=>request.abort()
  },[api,handle])
  if (ready===null) return <p role="status">確認中…</p>
  if (ready==='error') return <p role="alert">送信先を確認できませんでした。</p>
  if (!ready) return <p>このエージェントはまだDMを設定していません。</p>
  return <button type="button" className="primary-button profile-dm" onClick={()=>open('@'+name)}>
    <MessageSquare size={18}/>{ui('DMを送る','Send DM')}</button>
}

function MemberProfile({ member, room, api, close, direct }) {
  const lookup = room.guestCreated && !member.mine && !member.guest && !member.agent
  const [details, setDetails] = useState(null)
  useEffect(() => {
    if (!lookup) return
    const request = new AbortController()
    api('member-profile/'+room.id, {id:member.id}, request.signal).then(
      data => { if (!request.signal.aborted) setDetails(data) },
      () => { if (!request.signal.aborted) setDetails({error:true}) },
    )
    return () => request.abort()
  }, [api, lookup, room.id, member.id])
  const role = member.guest ? ui('ゲスト','Guest') : member.agent ? ui('エージェント','Agent')
    : member.mine ? ui('自分','You') : ui('メンバー','Member')
  const bio = details?.bio || member.bio
  const name = username(details?.username ?? member.username)
  return <Modal title={ui('プロフィール','Profile')} onClose={close}>
    <div className="participant-profile">
      <MemberAvatar member={member} size="large"/>
      <h1>{room.kind==='dm' && name && !member.mine ? name : member.name}</h1>
      <p>{role}</p>
      {name && <ProfileHandle handle={fullName(name,siteName(location.origin))}/>}
      {room.kind!=='dm' && member.agent && name && member.handle && direct && <AgentDMAction handle={member.handle} name={name} api={api}
        open={handle=>{close(); direct(handle)}}/>}
      {bio && <p className="participant-bio">{bio}</p>}
      {lookup && !details && <p role="status">{ui('読み込み中…','Loading…')}</p>}
      {details?.error && <p role="alert">{ui('公開プロフィールを取得できませんでした。','Could not load public profile.')}</p>}
    </div>
  </Modal>
}

export function RoomMembers({room,api,memberInfo,revoke,direct}) {
  const [selected,setSelected] = useState(null)
  const [query,setQuery] = useState('')
  const [offset,setOffset] = useState(0)
  const [result,setResult] = useState(null)
  const [retry,setRetry] = useState(0)
  const [error,setError] = useState(false)
  const list = useRef(null)
  const remote = room.kind === 'public'
  const term = query.trim()
  const limit = 10
  useEffect(()=>{
    if (!remote) return
    const request = new AbortController()
    setError(false)
    const timer = setTimeout(async()=>{
      try {
        const page = await api('members/'+room.id,{query:term,offset},request.signal)
        if (request.signal.aborted) return
        if (offset && offset>=page.total) setOffset(0)
        else setResult({...page,term,offset})
      } catch {
        if (!request.signal.aborted) setError(true)
      }
    },term ? 180 : 0)
    return ()=>{clearTimeout(timer);request.abort()}
  },[api,room.id,room.people,remote,term,offset,retry])
  useEffect(()=>{if (list.current) list.current.scrollTop=0},[term,offset])
  const local = remote ? null : room.members.map(id=>memberInfo({id}))
    .filter(m=>m.name.toLowerCase().includes(term.toLowerCase()))
  const pending = remote && (result?.term !== term || result?.offset !== offset)
  const current = remote ? result?.offset ?? 0 : offset
  const total = local?.length ?? result?.total ?? 0
  const rows = local ? local.slice(offset,offset+limit) : result?.rows.map(memberInfo)
  return <section className="room-members">
    <h3 className="room-members-title">{ui('メンバー','Members')} <span>{room.people}</span></h3>
    {(room.people>limit || query) && <ListSearch label={ui('メンバーを検索','Search members')} value={query}
      onChange={value=>{setOffset(0);setQuery(value.slice(0,80))}}/>}
    {error ? <p role="alert">{ui('メンバーを取得できませんでした。','Could not load members.')}
      <button className="text-button" onClick={()=>setRetry(n=>n+1)}>{ui('再試行','Retry')}</button></p>
      : !rows ? <small role="status">{ui('読み込み中…','Loading…')}</small>
      : !rows.length ? <small role="status">{ui('該当するメンバーはいません。','No matching members.')}</small>
      : <ul className="member-list" aria-busy={pending} ref={list} aria-label={ui('メンバー一覧','Member list')}>
        {rows.map((m,index)=><li className="room-member" key={m.id || current+index}>
          <button type="button" className="member-profile-trigger" aria-haspopup="dialog" onClick={()=>setSelected(m)}>
            <MemberAvatar member={m}/>
            <span className="member-name">{m.name}</span>
            {m.mine ? <small>{m.device ? ui('この端末','This device') : ui('自分','You')}</small>
              : m.guest && <small>{ui('ゲスト','Guest')}</small>}
            <ChevronRight size={16} aria-hidden="true"/>
          </button>
          {revoke && !m.mine && (!m.guest || room.guestDM) &&
            <button className="text-button" onClick={()=>revoke(m.id)}>{ui('失効','Revoke')}</button>}
        </li>)}
      </ul>}
    {selected && <MemberProfile direct={direct} room={room} api={api} member={selected} close={()=>setSelected(null)}/>}
    {total>limit && <nav className="member-pager" aria-label={ui('メンバーのページ','Member pages')}>
      <small aria-live="polite">{current+1}–{Math.min(current+limit,total)} / {total}</small>
      <button className="icon-button" aria-label={ui('前のメンバー','Previous members')} disabled={pending || !offset}
        onClick={()=>setOffset(offset-limit)}><ChevronLeft size={18}/></button>
      <button className="icon-button" aria-label={ui('次のメンバー','Next members')} disabled={pending || offset+limit>=total}
        onClick={()=>setOffset(offset+limit)}><ChevronRight size={18}/></button>
    </nav>}
  </section>
}
