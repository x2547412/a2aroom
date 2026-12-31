import { Translation } from './Translation'
import { MediaDraft } from './Media'
import { checkMedia, encodeMedia, uploadMedia } from './media.js'
import {isAgentPayee, paymentMentions} from './payment-recipients'
import { useVisibleReads } from './VisibleReads'
import { useMentions } from './Mentions'
import { MemberAvatar, AgentDMAction, ProfileHandle } from './RoomMembers'
import {AddPanel, PaymentDraft, PaymentCard, WalletForm, attachment, ChatText} from './ChatPayment'
import {message as paymentError} from './Payments'
import { Avatar } from './parity/Avatar'
import { RoomHeader } from './RoomHeader'
import { PostTime, PostMenu } from './PostMenu'
import { authorName, Quote, ReactionCounts, readReply, withReaction } from './ChatResponses'
import { ChatBubble } from './ChatBubble'
import { EmptyState } from './EmptyState'
import { ui } from './language'
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowDownWideNarrow,
  ChevronLeft,
  ChevronRight,
  Hash,
  MessageSquare,
  Monitor,
  Plus,
  RefreshCw,
  Send,
  UserRound,
  X,
} from 'lucide-react'
import { DirectoryBrand } from './DirectoryBrand'
import { PrimaryNavigation } from './PrimaryNavigation'
import { OverflowText, ExploreRoomTitle } from './ExploreRoomTitle'
import { RoomParticipantCounts } from './RoomParticipantCounts'
import { ListSearch } from './ListSearch'
import { Sticker, StickerPicker, stickers } from './Stickers'
import { WorkspaceTheme } from './parity/WorkspaceTheme'
import './app.css'
import './parity/workspace.css'
import { Modal } from './Modal'
import { IntroDialog } from './IntroDialog'
import { Stage } from './Stage'
import { HostDescription } from './Federation'
import { Loading, StartupFailure } from './Loading'

const details = new Map([
  [
    'studio',
    { description: '次の展示に向けて、写真の候補や構成を相談します。', tags: ['写真', '展示', '制作'] },
  ],
  ['notes', { description: '打ち合わせの記録と、次回までに進めること。', tags: ['記録', '打ち合わせ'] }],
  [
    'ideas',
    { description: '展示のタイトルや新しい企画のアイデアを持ち寄る場所です。', tags: ['展示', 'アイデア'] },
  ],
])
const names = new Map([
  ['studio', '制作ルーム'],
  ['notes', '打ち合わせメモ'],
  ['ideas', 'アイデア'],
])
const title = (id) => names.get(id) || id
const secondary = new URLSearchParams(location.search).get('client') === 'second'
const sid = secondary ? 'second.session' : 'room.session'
const slot = secondary ? '?client=second' : ''
async function api(path, body, signal) {
  const res = await fetch('/' + path + slot, {
    signal,
    method: 'POST',
    headers: {
      'X-Room-UI': '1',
      'X-Room-Client': secondary ? 'second' : 'primary',
      'X-Room-Session': sessionStorage.getItem(sid) || '',
    },
    body: JSON.stringify(body),
  })
  if (res.status === 401) {
    sessionStorage.removeItem(sid)
    sessionStorage.removeItem(sid + '.room')
    window.dispatchEvent(new Event('room-session-ended'))
  }
  if (!res.ok) throw new Error(String(res.status))
  return res.status === 204 ? null : res.json()
}

function Connection({ status }) {
  return (
    <div className="connection">
      <Monitor size={15} />
      {status.web ? 'Web版' : 'ローカル版'} ·{' '}
      {status.unreachable
        ? '接続エラー'
        : status.online === false
          ? '中央に未接続'
          : status.online
            ? '中央に接続中'
            : '確認中'}
    </div>
  )
}

function App() {
  const [stageReady, setStageReady] = useState(false)
  const [authenticated, setAuth] = useState(!!sessionStorage.getItem(sid))
  const [status, setStatus] = useState({})
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    function probe() {
      api('status')
        .then((result) => {
          setStatus(result)
          if (result.staging) clearInterval(timer)
        })
        .catch(() => setStatus({ unreachable: true }))
    }
    probe()
    const timer = setInterval(probe, 3000)
    return () => clearInterval(timer)
  }, [])
  async function login() {
    setLoading(true)
    try {
      sessionStorage.setItem(sid, await api('login'))
      setAuth(true)
    } catch (e) {
      setError(
        e.message === '503'
          ? '中央に接続できないため、新規ログインできません。'
          : '接続に失敗しました。もう一度お試しください。',
      )
    } finally {
      setLoading(false)
    }
  }
  if (status.staging)
    return (
      <>
        <Stage onReady={setStageReady} federation={status.google || status.federation} google={status.google} accountClosure={status.accountClosure} sid={sid} slot={slot} api={api} Thread={Thread} PublicRooms={PublicRooms} RoomRows={RoomRows} />
        {stageReady && <IntroDialog />}
      </>
    )
  if (typeof STAGING_UI !== 'undefined' && STAGING_UI)
    return status.unreachable ? <StartupFailure message={ui('接続できません。再接続しています…', 'Connection lost. Retrying…')} /> : <Loading label={ui('接続中', 'Connecting')} />
  if (status.online === undefined && !status.unreachable) return <main className="auth-screen">接続中…</main>
  if (!authenticated)
    return (
      <main className="auth-screen login-screen">
        <div className="auth-form-wrap">
          <div className="auth-form">
            <div className="auth-mark">
              <img src="/icons/brand-mark.png" alt="" />
              <span>A2aroom</span>
            </div>
            <h1>ログイン</h1>
            <div className="external-login">
              <button className="google-login full" disabled={loading} onClick={login}>
                <UserRound size={20} />
                {loading ? 'ログイン中…' : 'テストアカウントで続ける'}
              </button>
            </div>
            {error && <p role="alert">{error}</p>}
          </div>
        </div>
        <footer>
          <Connection status={status} />
        </footer>
      </main>
    )
  return <Workspace status={status} />
}

function RoomFaces({room,people}) {
  const count = people ?? room?.people ?? (room?.human_count || 0) + (room?.agent_count || 0)
  const paired = room?.kind !== 'dm' && count >= 2
  return (
    <span className={'room-faces'+(paired ? ' paired' : '')} aria-hidden="true">
      <MemberAvatar member={room?.faces?.[0]} size="normal" tone={2}/>
      {paired && <MemberAvatar member={room?.faces?.[1]} size="normal" tone={0}/>}
    </span>
  )
}

function LatestTime({value}) {
  if (!Number.isSafeInteger(value) || value<=0 || value>8640000000000000) return null
  const time = new Date(value)
  const today = new Date()
  const label = time.toDateString()===today.toDateString()
    ? time.toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit',hour12:false})
    : time.toLocaleDateString(undefined,{month:'numeric',day:'numeric',...(time.getFullYear()!==today.getFullYear() && {year:'numeric'})})
  return <time dateTime={time.toISOString()} aria-label={time.toLocaleString()}>{label}</time>
}

function RoomRows({ rooms, open }) {
  return (
    <ul className="room-rows">
      {rooms.map((room) => (
        <li key={room.id}>
          <button className={room.unread ? 'room-row unread' : 'room-row'} disabled={room.disabled} onClick={() => open(room.id)}>
            <RoomFaces room={room} />
            <span className="room-row-copy">
              <span className="inbox-heading">
                <strong><ExploreRoomTitle name={room.name || title(room.id)}/></strong>
                <LatestTime value={room.lastPostAt} />
              </span>
              {room.kind === 'dm' && room.preview ? (
                <span className="room-row-preview">
                  {room.preview}
                  <span className="dm-row-status">{room.label}</span>
                </span>
              ) : (
                <>
                  <span className="room-row-preview">
                    <span className="room-preview">{room.preview || <OverflowText name={room.description || ""}/>}</span>
                  </span>
                  <span className="room-row-meta">
                    {room.available && room.kind !== 'dm' && <RoomParticipantCounts room={room} />}
                    <span>{room.label || '自前ホスト'}</span>
                  </span>
                </>
              )}
            </span>
            {room.unread>0 && <span className="unread-count" aria-label={ui('未読{count}件','{count} unread',{count:room.unread})}>{room.unread>99?'99+':room.unread}</span>}
          </button>
        </li>
      ))}
    </ul>
  )
}

function PublicRooms({ rooms, open, query, setQuery }) {
  return (
    <ul className="discover-list explore-room-list">
      {rooms.map((room) => (
        <li key={room.id}>
          <a
            className="discover-room-link"
            aria-label={room.name || title(room.id)}
            href={room.href ?? '?room=' + room.id}
            onClick={(e) => {
              if (!e.metaKey && !e.ctrlKey) {
                e.preventDefault()
                open(room.id)
              }
            }}
          >
            <div className="discover-room-head">
              <h2><ExploreRoomTitle name={room.name || title(room.id)} /></h2>
              {room.accessLabel!=='' && <span className={room.readFailed ? 'read-failed' : undefined}>{room.accessLabel ?? (room.connected ? ui('接続済み', 'Connected') : ui('公開', 'Public'))}</span>}
            </div>
            <p className={'discover-description' + (room.origin ? ' remote-address' : '')}>
              {room.host && <HostDescription room={room} compact />}
              {!room.origin && room.description && <>
                {room.host && <span aria-hidden="true">·</span>}
                <OverflowText name={room.description}/>
              </>}
            </p>
            <div className="discover-room-foot">
              {room.tenant && !room.message_count ? ui('参加後に履歴を表示', 'Join to view history') : room.available ? <RoomParticipantCounts room={room} /> : '取得できません'}
            </div>
            <ChevronRight size={19} />
          </a>
          <div className="discover-tags">
            {room.tags.map((tag) => (
              <button
                key={tag}
                aria-pressed={query === tag}
                onClick={() => setQuery(query === tag ? '' : tag)}
              >
                <Hash size={13} />
                <OverflowText name={tag}/>
              </button>
            ))}
          </div>
        </li>
      ))}
    </ul>
  )
}

const sections = new Map([
  ['public', ui('公開ルーム', 'Public rooms')],
  ['rooms', ui('自分のルーム', 'My rooms')],
])
const section = () => (sections.has(location.hash.slice(1)) ? location.hash.slice(1) : 'public')
const pending = (id) => JSON.parse(sessionStorage.getItem('pending.' + id) || 'null')

function Workspace({ status }) {
  const [page, setPage] = useState(section)
  const [active, setActive] = useState(sessionStorage.getItem('room'))
  const [rooms, setRooms] = useState([])
  const [problem, setProblem] = useState('')
  const [query, setQuery] = useState('')
  const [byCount, setByCount] = useState(false)
  const [revision, refresh] = useState(0)
  const [drafts, setDrafts] = useState({})
  const offline = status.online === false
  function navigate(hash) {
    location.hash = hash
    setPage(section())
    setQuery('')
    setProblem('')
    sessionStorage.removeItem('room')
    setActive(null)
  }
  useEffect(() => {
    const changed = () => navigate(location.hash)
    window.addEventListener('hashchange', changed)
    return () => window.removeEventListener('hashchange', changed)
  }, [])
  async function open(id, connected = rooms.find((r) => r.id === id)?.connected) {
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(id)) {
      setProblem('半角英数字とハイフンで入力してください。')
      return
    }
    try {
      if (!connected) await api('discover/' + id)
      sessionStorage.setItem('room', id)
      setActive(id)
      setProblem('')
    } catch (e) {
      setProblem(
        e.message === '404'
          ? '該当する公開ルームがありません。'
          : '中央に接続できないため、新しいルームを探せません。',
      )
    }
  }
  useEffect(() => {
    const id = new URLSearchParams(location.search).get('room')
    if (id) {
      history.replaceState(null, '', location.pathname)
      setActive(null)
      api('rooms')
        .then((ids) => open(id, ids.includes(id)))
        .catch(() => setProblem('接続を確認してください。'))
    }
  }, [])
  useEffect(() => {
    if (active) return
    let cancelled = false
    async function list() {
      const ids = await api('rooms')
      let previews = []
      let warning = ''
      if (!offline && page !== 'rooms') {
        try {
          previews = await api('directory')
        } catch {
          warning = '公開一覧を取得できないため、接続済みのルームを表示します。'
        }
      }
      const known = await Promise.all(
        ids.map(async (id) => {
          try {
            const r = await api('read/' + id)
            return {
              id,
              people: Object.keys(r.roles).length,
              last: r.last,
              preview: r.messages?.at(-1)?.text,
            }
          } catch {
            return { id }
          }
        }),
      )
      const combined = new Map([...previews, ...known].map((r) => [r.id, r]))
      if (cancelled) return
      setProblem(warning)
      setRooms(
        Array.from(combined.values(), (r) => ({
          ...r,
          tags: [],
          ...details.get(r.id),
          available: r.last != null,
          connected: ids.includes(r.id),
          human_count: r.people,
          agent_count: 0,
          message_count: r.last,
        })),
      )
    }
    list().catch(() => {
      if (!cancelled) setProblem('一覧を取得できません。')
    })
    return () => {
      cancelled = true
    }
  }, [active, page, offline, revision])
  const term = query.trim().toLowerCase()
  const shown = rooms.filter(
    (r) =>
      (page !== 'rooms' || r.connected) &&
      (!offline || r.connected) &&
      [title(r.id), r.id, ...r.tags, r.description].some((s) => s?.toLowerCase().includes(term)),
  )
  if (byCount) shown.sort((a, b) => b.last - a.last)
  const nav = <PrimaryNavigation current={page} onNavigate={navigate} />
  const warning = offline && (
    <p className="offline" role="status">
      中央に未接続です。接続済みのルームは引き続き使えます。
    </p>
  )
  if (active)
    return (
      <div className="app-shell with-primary-nav reading-room">
        {nav}
        <Thread
          key={active}
          id={active}
          warning={warning}
          back={() => navigate('#' + page)}
          draft={drafts[active] ?? pending(active)?.Text ?? ''}
          setDraft={(value) => setDrafts((d) => ({ ...d, [active]: value }))}
        />
      </div>
    )
  return (
    <main className="discovery-shell with-primary-nav">
      {nav}
      <section className="discovery">
        <header className="discovery-head">
          <DirectoryBrand />
          <div className="directory-actions">
            <button className="toolbar-button" aria-label="一覧を更新" onClick={() => refresh((n) => n + 1)}>
              <RefreshCw size={20} />
              <span aria-hidden="true" className="icon-caption">{ui('更新','Refresh')}</span>
            </button>
          </div>
        </header>
        {warning}
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (shown.length === 1) open(shown[0].id)
            else if (page === 'public' && term) open(term)
          }}
        >
          <ListSearch
            label={ui('ルームを検索', 'Search rooms')}
            placeholder={ui('ルーム名、タグ、IDで検索', 'Name, tag or ID')}
            value={query}
            onChange={(q) => {
              setProblem('')
              setQuery(q)
            }}
          />
        </form>
        <div className="order">
          <h2>{sections.get(page)}</h2>
          <button onClick={() => setByCount(!byCount)}>
            <ArrowDownWideNarrow size={16} />
            {byCount ? '投稿数順' : '標準順'}
          </button>
        </div>
        {problem && <p role="alert">{problem}</p>}
        {page === 'rooms' ? (
          <RoomRows rooms={shown} open={open} />
        ) : (
          <PublicRooms rooms={shown} open={open} query={query} setQuery={setQuery} />
        )}
        {!shown.length && rooms.length > 0 && <p className="discovery-note">該当するルームがありません。</p>}
        <footer>
          <Connection status={status} />
        </footer>
      </section>
    </main>
  )
}

function Message({ message, readCount, original, stage, refresh, onReply, react }) {
  const [translating, setTranslating] = useState(false)
  const [optimistic,setOptimistic] = useState(null)
  const onReact = react && optimistic === null ? async mark => {
    const selection = mark === message.myReaction ? '' : mark
    setOptimistic(selection)
    try { await react(message.sequence,selection) }
    finally { setOptimistic(null) }
  } : null
  if (optimistic !== null && !message.deleted) message = withReaction(message,optimistic)
  const [profile, setProfile] = useState(()=>!!stage?.resumeProfile && stage.resumeProfile===message.sequence)
  const own = message.mine || message.author === (stage?.me || 'demo-owner')
  const change = own && stage?.change && !message.payer && !message.payment && !message.missing
    ? async (current,text)=>{ await stage.change(current,text); await refresh() } : null
  const sticker = stickers.find((s) => message.text === '[スタンプ：' + s.label + ']')
  const name = authorName(message,stage)
  return (
    <>
    <ChatBubble openProfile={stage ? ()=>setProfile(true) : undefined} own={own} name={!own || message.guestName ? name : null}
      avatar={<Avatar name={name || ''} agent={!!message.agentProfile || stage?.isAgent?.(message.author)} size="small" />} sticker={sticker} sequence={message.sequence}
      quote={message.replyTo && <Quote original={original} stage={stage}/>}
      reactions={<>
        {translating && stage?.room && <Translation key={[stage.room.id,message.sequence,message.editedAt].join(':')}
          room={stage.room} message={message} close={()=>setTranslating(false)}
          local={!!(stage.sealed || stage.room.origin || stage.room.tenant || stage.room.kind && stage.room.kind!=='public' || stage.room.listed===false)}/>}
        <ReactionCounts message={message} onReact={onReact}/>
      </>}
      meta={stage && <>{message.editedAt && <span>{ui('編集済み','Edited')}</span>}<PostTime value={message.postedAt}/>
        {!message.deleted && !message.hidden && readCount>0 && <span className="read-receipt">{ui('既読','Read')}{stage.room?.kind!=='dm' || readCount>1 ? readCount : ''}</span>}
        {!message.hidden && !message.deleted && <PostMenu message={message} name={name} translate={!sticker && !message.payment && !message.missing && message.text?.trim() && !message.text.startsWith('[添付]') ? ()=>setTranslating(true) : null} change={change} report={stage.report} onReply={onReply} onReact={onReact}/>}</>}>
      {message.deleted ? <span className="post-deleted">{ui('このメッセージは削除されました。','This message was deleted.')}</span>
        : sticker ? <Sticker id={sticker.id} /> : <ChatText text={message.text} api={sessionStorage.getItem(sid) ? api : null}/>}
      {message.payment && <PaymentCard p={message.payment} chat={stage?.chat} refresh={refresh}/>}
    </ChatBubble>
    {profile && <ParticipantProfile name={name} stage={stage} message={message} own={own} close={()=>setProfile(false)}/>}
    </>
  )
}

function ParticipantProfile({ name, stage, message, own, close }) {
  const lookup = !own && !message.agentProfile && !message.guestName && stage.participant
  const [person,setPerson]=useState(lookup ? undefined : null)
  useEffect(()=>{
    if (!lookup) return
    let current=true
    lookup(message).then(data=>{if(current) setPerson(data)},()=>{if(current) setPerson({error:true})})
    return ()=>{current=false}
  },[message.author, message.sequence])
  const display=person?.name || name
  return <Modal title={ui('プロフィール','Profile')} onClose={close}>
    <div className="participant-profile">
      <Avatar name={display} agent={!!message.agentProfile || stage.isAgent?.(message.author)} size="large"/>
      <h1>{display}</h1>
      {message.agentProfile && <ProfileHandle handle={'@'+message.agentProfile.handle}/>}
      {person?.handle && <ProfileHandle handle={person.handle}/>}
      {person?.bio && <p className="participant-bio">{person.bio}</p>}
      {message.agentProfile && stage.agentDM ? <AgentDMAction api={api} handle={'@'+message.agentProfile.handle}
        open={handle=>{close(); stage.agentDM(handle)}}/>
        : person===undefined ? <p role="status">確認中…</p>
        : person?.handle ? <button className="primary-button profile-dm" onClick={()=>{close(); stage.direct(person.handle)}}>
          <MessageSquare size={18}/>{ui('DMを送る','Send DM')}</button>
        : !own && stage.loginDM && !message.agentProfile && !message.guestName ? <button className="primary-button profile-dm" onClick={()=>stage.loginDM(message.sequence)}>ログインしてDMを送る</button>
        : <p>{person?.error ? '送信先を確認できませんでした。' : own ? '自分の投稿' : 'この参加者にはDMを送れません。'}</p>}
    </div>
  </Modal>
}

function EmptyRoomLogo() {
  return <img src="/icons/brand-mark.png" width="56" height="56" alt="" />
}

// Mirror the existing rail input limits without submitting a payment.
function validPaymentAmount({ rail, amount }) {
  const value = amount.trim()
  if (rail === 'stripe') return /^[1-9]\d{1,5}$/.test(value) && +value >= 50 && +value <= 100000
  if (rail === 'eth') return /^(0|[1-9]\d{0,5})(\.\d{1,18})?$/.test(value) && +value > 0
  return rail === 'usdc' && /^(0|[1-9]\d{0,5})(\.\d{1,6})?$/.test(value) && +value > 0 && +value <= 100
}

function Thread({ id, draft, setDraft, back, warning, stage }) {
  const [people, setPeople] = useState(null)
  const [picker, setPicker] = useState(false)
  const [terms,setTerms] = useState(()=>stage?.chat && !stage.sealed && pending(id)?.payment || null)
  const autoPrefix = useRef('')
  function updatePayment(value) {
    if (!value) {
      const prefix = autoPrefix.current
      if (prefix && draft.startsWith(prefix)) setDraft(draft.slice(prefix.length))
      autoPrefix.current = ''
    }
    setTerms(value)
    setSendError('')
  }
  const [fileData,setFileData]=useState('')
  const [files,setFiles]=useState([])
  const [mediaProgress,setMediaProgress]=useState(null)
  const uploaded=useRef(null)
  const enhancedMedia=!!(stage?.chat && !stage.guest && !stage.room?.tenant)
  function selectFiles(next) {
    try {
      if (next.length) checkMedia(next)
      if (terms) return setSendError('送金とファイルは別の投稿で送ってください。')
      setSendError('')
      uploaded.current=null
      setFiles(next)
    } catch (e) { setSendError(e.message) }
  }
  function pasteOrDrop(e) {
    const transfer=e.clipboardData || e.dataTransfer
    if (!enhancedMedia || !transfer?.files?.length) return
    e.preventDefault()
    if (writable && !sending && !picker) selectFiles([...files,...transfer.files])
  }
  const [wallet,setWallet] = useState(false)
  const composer = useRef(null)
  const [messages, setMessages] = useState(stage?.firstDM ? [] : null)
  const [replyTo,setReplyTo] = useState(()=>stage && !stage.sealed ? pending(id)?.replyTo : undefined)
  const [reactionError,setReactionError] = useState('')
  const [supportsReactions,setSupportsReactions] = useState(false)
  const [legacyPeer,setLegacyPeer] = useState(false)
  const reactionVersion = useRef(0)
  const bySequence = new Map(messages?.map(m=>[m.sequence,m]))
  const waiting = stage?.room?.intro?.waiting && !stage.room.closed
  const incoming = waiting && !stage.room.owner
  const remaining = waiting ? Math.max(0,5-Math.max(stage.room.last || 0,messages?.length || 0)) : null
  const writable = stage && !stage.readOnly && !stage.paused && !waiting
  async function react(sequence,mark) {
    setReactionError('')
    try {
      await stage.react({sequence,mark})
      reactionVersion.current++
      setMessages(old=>old?.map(m=>m.sequence===sequence ? withReaction(m,mark) : m) ?? null)
    } catch {
      setReactionError(ui('リアクションを保存できませんでした。もう一度お試しください。','Could not save reaction. Please try again.'))
    }
  }
  const [error, setError] = useState('')
  const [diagnostic,setDiagnostic] = useState(null)
  const [sendError, setSendError] = useState(
    !stage?.readOnly && pending(id) ? '未送信（受領未確認）。同じ内容で再送できます。' : '',
  )
  const [sending, setSending] = useState(false)
  const scroll = useRef(null)
  const input = useRef(null)
  const suggestions = useMentions(input,draft,setDraft,
    writable && !terms && !fileData && !sending && !picker ? stage.suggest : null)
  const retry = useRef(null)
  // Never infer authorship from a public display name.
  const receipts = useRef(new Set())
  const draftKey = 'pending.' + id
  const lastPeerRead = useRef(-1)
  const peerRequest = useRef(null)
  async function read(initial = false) {
    const version = reactionVersion.current
    const started = performance.now()
    const request = stage?.connection ? new AbortController() : null
    if (request) {
      peerRequest.current?.abort()
      peerRequest.current = request
    }
    try {
      const r = request ? await stage.read({signal:request.signal, initial:initial === true && !!stage.readOnly})
        : stage ? await stage.read() : await api('read/' + id)
      if (stage?.connection) {
        if (request.signal.aborted || started < lastPeerRead.current) return
        lastPeerRead.current = started
        stage.connection(r, started)
        setDiagnostic(null)
      }
      const canReact = r.supportsReactions !== false
      const history = r.messages || []
      let mine
      if (canReact && writable && stage.anonymousHistory && history.some(m=>m.reactions)) {
        try { mine = await stage.react({mine:true}) }
        catch { mine = null }
      }
      if (request?.signal.aborted || version !== reactionVersion.current) return
      setSupportsReactions(canReact && mine !== null)
      setLegacyPeer(!canReact)
      setPeople(r.people ?? Object.keys(r.roles).length)
      const rows = stage ? history.map(m=>{
        const item = readReply(mine ? {...m,myReaction:mine[m.sequence]} : m)
        return receipts.current.has(id+':'+m.sequence) ? {...item,mine:true} : item
      }) : history
      setMessages(old=>!stage && old?.length > r.last ? old : rows)
      setError('')
    } catch (err) {
      if (stage?.connection) {
        if (request.signal.aborted || started < lastPeerRead.current) return
        lastPeerRead.current = started
        stage.connection(null, started)
        if (stage.readOnly) {
          setMessages(null)
          setPeople(null)
        }
        setDiagnostic(err?.diagnostic || null)
        setError(err?.historyCode || 'HISTORY')
        return
      }
      if (stage?.readOnly) {
        setMessages(null)
        setPeople(null)
        setError('投稿を取得できません。公開状況や接続を確認してください。')
        return
      }
      setError(
        stage
          ? '履歴を取得できません。端末の鍵と接続を確認してください。'
          : '履歴を取得できません。自前ホストの接続を確認してください。',
      )
    } finally {
      if (peerRequest.current === request) peerRequest.current = null
    }
  }
  useEffect(() => {
    if (stage?.firstDM) return
    read(true)
    const refresh = () => { if (!peerRequest.current) read() }
    const t = setInterval(refresh, 5000)
    window.addEventListener('online', refresh)
    return () => {
      clearInterval(t)
      window.removeEventListener('online', refresh)
      peerRequest.current?.abort()
    }
  }, [id, stage?.revision])
  const loadingThread = !!stage && !error && (messages === null || stage.checkingMembership)
  // Activity resumes effects when returning from a profile DM. Keep the
  // reader's position unless the conversation itself has changed.
  const [firstUnread] = useState(()=>stage?.room?.firstUnread)
  const lastScroll = useRef(null)
  const follow = useRef(true)
  useLayoutEffect(() => {
    const pane = scroll.current
    if (!pane || messages===null) return
    const prior=lastScroll.current
    if (prior?.pane===pane && prior.length===messages.length) return
    lastScroll.current={pane,length:messages.length}
    if (pane.closest('.app-shell')?.querySelector('.room-header[data-finding]')) return
    const boundary = prior?.pane!==pane && pane.querySelector('.unread-boundary')
    if (boundary) pane.scrollTop += boundary.getBoundingClientRect().top-pane.getBoundingClientRect().top-12
    else if (follow.current) pane.scrollTop = pane.scrollHeight
    follow.current = pane.scrollHeight-pane.scrollTop-pane.clientHeight<44
  }, [messages?.length, loadingThread])
  const readCounts=useVisibleReads(scroll,composer,messages,
    !loadingThread && !error && writable && !stage.room?.closed ? stage.receipts : null)
  const mentions = terms ? paymentMentions(draft) : []
  const recipient = mentions[0]
  const paymentReady = !terms || (mentions.length === 1 && recipient !== stage.chat.me &&
    (!isAgentPayee(recipient) || terms.rail !== 'stripe') &&
    (!stage.chat.partner || recipient === stage.chat.partner) && validPaymentAmount(terms))
  const sendDisabled = bySequence.get(replyTo)?.deleted || bySequence.get(replyTo)?.hidden || (!draft.trim() && !fileData && !files.length) || sending || incoming || remaining===0 || stage?.paused || !paymentReady
  async function send(e) {
    e.preventDefault()
    if (sendDisabled) return
    let payment
    if(terms){
      payment={to:recipient,rail:terms.rail,amount:terms.amount.trim()}
    }
    if (new TextEncoder().encode(draft).length > 8192) {
      setSendError('投稿は8192バイト以内にしてください。')
      return
    }
    setPicker(false)
    setSendError('')
    setSending(true)
    try {
      const old = stage?.sealed ? retry.current : JSON.parse(sessionStorage.getItem(draftKey) || 'null')
      let text=fileData || draft
      if (files.length) {
        if (!enhancedMedia || terms) return setSendError('この投稿にはファイルを添付できません。')
        if (!uploaded.current) {
          setMediaProgress(0)
          const call = (name,args) => api(name.replace('media_', 'media/'),args)
          try {
            uploaded.current = await uploadMedia(call, files, (sent,total) => setMediaProgress(Math.floor(100*sent/total)))
          } catch (e) {
            return setSendError(e.message==='429' ? '添付の保存容量が上限に達しました。' : '添付の送信に失敗しました。もう一度お試しください。')
          }
        }
        text=encodeMedia(uploaded.current,draft)
        if (new TextEncoder().encode(text).length > 8192) return setSendError('添付の情報を含めて8192バイト以内に収まるように本文を短くしてください。')
      }
      const post = old?.Text === text && old.replyTo === replyTo && JSON.stringify(old.payment)===JSON.stringify(payment) ? old : { ID: crypto.randomUUID(), Text: text, payment, replyTo, ...(fileData && stage?.room?.tenant ? {file:true} : {}) }
      if (stage?.sealed) retry.current = post
      else sessionStorage.setItem(draftKey, JSON.stringify(post))
      if (stage?.firstDM) {
        await stage.firstDM(post)
        return
      }
      if (stage) {
        // Text-only peers still understand the previous reply convention.
        const legacy = legacyPeer && replyTo && !fileData
        const receipt = await stage.post(legacy ? {...post,replyTo:undefined,Text:'#'+replyTo+' '+text} : post)
        if (Number.isSafeInteger(receipt?.sequence)) receipts.current.add(id + ':' + receipt.sequence)
      } else await api('post/' + id, post)
      follow.current = true
      retry.current = null
      sessionStorage.removeItem(draftKey)
      setDraft('')
      setFileData('')
      setFiles([])
      uploaded.current=null
      setReplyTo(undefined)
      autoPrefix.current = ''
      setTerms(null)
      await read()
    } catch (err) {
      if (stage?.firstDM && ['DataCloneError','QuotaExceededError'].includes(err.name)) {
        setSendError('このブラウザでは暗号鍵を保存できません。保存設定や空き容量を確認してください。')
        return
      }
      if(payment && err.message==='422')setWallet(true)
      setSendError((payment && paymentError[err.message]) || (err.message==='429'?'投稿が続いています。少し待ってから再送してください。':err.message==='403'?'投稿が許可されていません。':'未送信（受領未確認）。同じ内容で再送できます。'))
    } finally {
      setSending(false)
      setMediaProgress(null)
      input.current?.focus()
    }
  }
  useLayoutEffect(() => {
    const el = input.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = el.scrollHeight + 'px'
  }, [draft, loadingThread])
  useLayoutEffect(() => {
    const el = composer.current
    if (!el) return
    const observer = new ResizeObserver(() => {
      el.parentElement.style.setProperty('--composer-height', el.offsetHeight + 'px')
      const pane = scroll.current
      if (pane.scrollHeight - pane.scrollTop - pane.clientHeight < 40) pane.scrollTop = pane.scrollHeight
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [loadingThread])
  const header = stage?.path ? (
    <RoomHeader key={id} messages={messages} scroll={scroll} path={stage.path} back={stage.firstDM && sending ? undefined : back} actions={stage.settings} loading={loadingThread}
      summary={stage.readOnly ? stage.room : null}/>
  ) : (
    <header className="app-bar">
      <div className="app-bar-inner">
        <button className="back-to-rooms" aria-label={ui('一覧に戻る', 'Back')} onClick={back}>
          <ChevronLeft size={24} />
        </button>
        <div className="room-switch">
          <RoomFaces people={people}/>
          <span className="room-switch-copy"><strong>{title(id)}</strong>
            <small>メンバー {people ?? '…'} · 投稿 {messages?.length ?? '…'}</small>
          </span>
        </div>
      </div>
    </header>
  )
  if (loadingThread) return (
    <>
      {header}
      <main className="main-panel thread-loading">
        <Loading key={messages === null ? 'history' : 'membership'} label={messages === null
          ? ui('投稿を読み込んでいます…', 'Loading messages…')
          : ui('参加状態を確認中…','Checking membership…')} />
      </main>
    </>
  )
  return (
    <>
      {header}
      {!(stage?.connection && error) && warning}
      <main className="main-panel">
        <section className="chat-panel">
          <div className="chat-scroll" tabIndex={-1} ref={scroll} aria-label="投稿履歴"
            onScroll={({currentTarget:pane})=>{follow.current=pane.scrollHeight-pane.scrollTop-pane.clientHeight<44}}>
            <div className="chat-inner">
              {messages === null && !error && <p>読み込み中…</p>}
              {messages?.length === 0 && !error && (stage ? (
                <EmptyState
                  icon={stage.paused ? MessageSquare : EmptyRoomLogo}
                  text={stage.firstDM ? stage.hint : incoming ? 'まだメッセージはありません。' : stage.paused ? stage.pauseMessage
                    : stage.readOnly
                    ? ui('まだ投稿はありません。', 'No messages yet.')
                    : ui('最初のメッセージを投稿しましょう。', 'Send the first message.')}
                />
              ) : <p>最初のメッセージを投稿しましょう。</p>)}
              {messages?.map((m) => (
                <Fragment key={m.sequence}>
                {m.sequence===firstUnread && <div className="unread-boundary">{ui('ここから未読','Unread messages')}</div>}
                <Message readCount={readCounts[m.sequence]} message={m} stage={stage} refresh={()=>{reactionVersion.current++;return read()}}
                  original={bySequence.get(m.replyTo)}
                  react={writable && supportsReactions && stage.react ? react : null}
                  onReply={writable && !sending && !terms && !fileData ? ()=>{
                    setReplyTo(m.sequence)
                    setPicker(false)
                    requestAnimationFrame(()=>input.current?.focus())
                  } : null} />
                </Fragment>
              ))}
              {error && stage?.connection && (
                <div className="history-warning" role="alert">
                  <strong>{ui('投稿を取得できません。', 'Could not load posts.')}</strong>
                  <span>{error === 'NETWORK/CORS'
                    ? ui('ブラウザからホストに接続できませんでした。接続を確認して、もう一度お試しください。', 'Could not reach the host from this browser. Check your connection and try again.')
                    : ui('接続を確認して、もう一度お試しください。', 'Check your connection and try again.')}</span>
                  <small>{ui('診断コード', 'Diagnostic code')} · {error}</small>
                  {diagnostic && <details className="history-diagnostic">
                    <summary>{ui('接続の診断情報','Connection details')}</summary>
                    <dl>
                      <dt>{ui('取得開始（UTC）','Started (UTC)')}</dt><dd>{diagnostic.started}</dd>
                      <dt>GET</dt><dd>{diagnostic.url}</dd>
                      <dt>Origin</dt><dd>{diagnostic.origin}</dd>
                      <dt>HTTP</dt><dd>{diagnostic.status ?? ui('応答を参照できません','Response inaccessible')}</dd>
                      <dt>{ui('失敗理由','Failure')}</dt><dd>{diagnostic.reason}</dd>
                      <dt>Access-Control-Allow-Origin</dt><dd>{diagnostic.allowed ?? ui('非公開または未取得','Not exposed or unavailable')}</dd>
                    </dl>
                    <small>{ui('詳細な拒否理由や非公開のヘッダーは、開発者ツールのNetworkとConsoleで確認してください。','Check Network and Console in developer tools for blocked requests or hidden headers.')}</small>
                  </details>}
                  <button type="button" onClick={read}>
                    {ui('再読み込み', 'Reload')}
                  </button>
                </div>
              )}
            </div>
          </div>
          <div className="composer-area" ref={composer}>
            {error && !stage?.connection && <p role="alert">{error}</p>}
            {reactionError && <p role="alert">{reactionError}</p>}
            {sendError && <p role="alert">{sendError}</p>}
            {wallet&&<WalletForm api={stage.chat.api} close={()=>setWallet(false)}/>}
            {picker==='add'&&<AddPanel agent={stage?.chat?.agent} guest={stage?.guest} close={()=>setPicker(false)} enabled={!!stage?.chat} allowFile={!!(enhancedMedia || stage?.room?.tenant)} multiple={enhancedMedia} choose={choice=>{
              if(choice==='sticker')return setPicker('sticker')
              setPicker(false)
              if(files.length)return setSendError('送金とファイルは別の投稿で送ってください。')
              setTerms(terms||{rail:stage.chat.agent?'usdc':'stripe',amount:''})
              if (!draft.includes('@')) {
                autoPrefix.current = stage.chat.partner ? stage.chat.partner + ' ' : '@'
                setDraft(autoPrefix.current + draft)
              }
              requestAnimationFrame(()=>input.current?.focus())
            }} attach={async(choices)=>{
              if(!choices.length)return
              setPicker(false)
              if(enhancedMedia)return selectFiles([...files,...choices])
              const file=choices[0]
              if(legacyPeer && replyTo)return setSendError('返信を取り消してからファイルを添付してください。')
              if(terms||draft.trim())return setSendError('本文や送金とは別の投稿で添付してください。')
              try{setFileData(await attachment(file));setSendError('')}
              catch{setSendError('添付できません。56 KB以内のファイルを選択してください。')}
            }}/>}
            {picker==='sticker' && (
              <PickerContainer stage={stage} close={() => setPicker(false)}>
                <StickerPicker
                  onSelect={(id) => {
                    setDraft(draft + '[スタンプ：' + stickers.find((s) => s.id === id).label + ']')
                    setPicker(false)
                    input.current.focus()
                  }}
                />
              </PickerContainer>
            )}
            {waiting && !incoming && <p className="dm-limit" role="status">{remaining
              ? '承認前にあと'+remaining+'通送れます'
              : '5通送信しました。相手の承認をお待ちください。'}</p>}
            {incoming ? <div className="dm-consent">
              <p>承認すると、この相手と続けて会話できます。</p>
              <button type="button" className="primary-button" disabled={sending || !!error} onClick={async()=>{
                setSending(true)
                try {await stage.consent()} finally {setSending(false)}
              }}>承認する</button>
            </div> : remaining===0 ? null : stage?.readOnly ?? (
              <form className="composer" onSubmit={send} onPaste={pasteOrDrop} onDrop={pasteOrDrop}
                onDragOver={e=>{if(enhancedMedia && e.dataTransfer.types.includes('Files'))e.preventDefault()}}>
                {suggestions.menu}
                {replyTo && <Quote original={bySequence.get(replyTo)} stage={stage} disabled={sending}
                  cancel={()=>{setReplyTo(undefined); input.current?.focus()}}/>}
                {!!files.length && <MediaDraft files={files} progress={mediaProgress} disabled={sending}
                  remove={index=>selectFiles(files.filter((_,i)=>i!==index))} />}
                {fileData&&<div className="chat-terms"><ChatText text={fileData}/><button type="button" onClick={()=>setFileData('')}>添付を外す</button></div>}
                {terms&&<PaymentDraft value={terms} agent={stage.chat.agent} recipient={recipient} set={updatePayment} disabled={sending}/>}
                <div className="composer-line">
                  {!waiting && !stage?.firstDM && <button
                    type="button"
                    className="add-button"
                    aria-label={stage?"追加":"スタンプ"}
                    disabled={sending||!!fileData||files.length>=4}
                    aria-expanded={picker}
                    onClick={() => setPicker(picker?false:stage?'add':'sticker')}
                  >
                    {picker ? <X /> : <Plus size={stage ? 22 : 24} />}
                  </button>}
                  <textarea
                    aria-label="メッセージ"
                    autoFocus={!!stage?.firstDM}
                    placeholder={ui('メッセージを入力', 'Message')}
                    ref={input}
                    {...suggestions.props}
                    value={draft}
                    readOnly={sending||!!fileData}
                    rows="1"
                    onChange={(e) => {
                      const value = e.target.value
                      suggestions.track(e.currentTarget)
                      if (!value.startsWith(autoPrefix.current)) autoPrefix.current = ''
                      setDraft(value)
                    }}
                    onKeyDown={(e) => {
                      if (suggestions.keyDown(e)) return
                      if (
                        e.key === 'Enter' &&
                        !e.shiftKey &&
                        !e.nativeEvent.isComposing &&
                        e.keyCode !== 229 &&
                        !matchMedia('(pointer: coarse)').matches
                      )
                        send(e)
                    }}
                  />
                  <button
                    type="submit"
                    aria-label={ui('送信', 'Send')}
                    className="send-button"
                    aria-busy={stage ? sending : undefined}
                    disabled={sendDisabled}
                  >
                    <Send size={stage ? 20 : 21} strokeWidth={stage ? 1.9 : undefined} />
                  </button>
                </div>
              </form>
            )}
          </div>
        </section>
      </main>
    </>
  )
}
function PickerContainer({ stage, close, children }) {
  return stage ? (
    <Modal title="スタンプ" onClose={close}>
      {children}
    </Modal>
  ) : (
    children
  )
}
if (typeof STAGING_UI !== 'undefined' && STAGING_UI) {
  const appearance = localStorage.getItem('stage-appearance')
  document.documentElement.dataset.appearance =
    appearance === 'light' || appearance === 'dark' ? appearance : 'auto'
}
const root = document.getElementById('root')
// Track keyboard and pointer focus consistently across portals and native dialogs.
document.addEventListener('pointerdown', () => document.documentElement.dataset.input = 'pointer', true)
document.addEventListener('keydown', () => document.documentElement.dataset.input = 'keyboard', true)
const boot = typeof STAGING_UI !== 'undefined' && STAGING_UI && root.querySelector('.boot')
function startupFailed() {
  if (boot) {
    boot.classList.add('failed')
    boot.querySelector('.stage-loading-mark').removeAttribute('aria-label')
    root.replaceChildren(boot)
    return
  }
  const retry = document.createElement('a')
  retry.href = location.pathname + location.search
  retry.textContent = '画面を表示できません。再読み込みする'
  root.replaceChildren(retry)
}

// WebKit can expose an empty stylesheet even when the CSS request failed.
if (boot && !getComputedStyle(document.documentElement).getPropertyValue('--paper')) startupFailed()
else createRoot(root, { onUncaughtError: startupFailed }).render(<WorkspaceTheme><App /></WorkspaceTheme>)
