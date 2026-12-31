import { ChatPanel, ComposerLine } from './Conversation'
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
import { MessageCircle } from 'lucide-react'
import { createBrowserRoom, message, write } from '../cli/web-client.mjs'
import { publicDomain } from '../staging/hostname.js'
import { ui } from './language'
import { ChatBubble } from './ChatBubble'
import { EmptyRooms, EmptyState } from './EmptyState'
import { OverflowText } from './ExploreRoomTitle'
import { HostPath } from './HostPath'
import { ListShell, DirectoryToolbar, PublicRooms, RoomRows } from './RoomLists'
import { matchesRoom, orderPublicRooms } from './room-order'
import { distinguish } from './mesh'
import { Loading } from './Loading'
import { Modal } from './Modal'
import { PublicGuestForm } from './PublicGuestForm'
import { RoomHeader } from './RoomHeader'
import { Avatar } from './parity/Avatar'
import { GlassButton } from './parity/GlassControls'
import { JoinActions } from './parity/Join'
import { NavigationPlacement } from './parity/PrimaryNavigation'

const fallbackHost = host => host === 'app.a2aroom.com' ? 'a2aroom.com' : 'CLI · ' + host.slice(0, 8)
// The server verifies ownership. A label has no routing or authorization role,
// and must disappear on expiry even if the next directory request is pending.
function useHostNames(rows) {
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
    const timer = setTimeout(redraw, Math.max(0, expiry - Date.now()) + 1)
    const resume = () => { if (Date.now() >= expiry) redraw() }
    document.addEventListener('visibilitychange', resume)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [expiry])
  return names
}
// Convert only public fields to presentation props. Display labels never route requests.
function directoryModel(rows, names) {
  const hosts = new Map()
  for (const [id,name] of names) {
    const official = id === 'app.a2aroom.com'
    hosts.set(id,{id,name,count:0,publisherId:official ? undefined : id,
      type:official ? ui('公式ホスト','Official host') : ui('他のサーバー','Other server')})
  }
  const rooms = rows.map(room => {
    const host = hosts.get(room.host)
    host.count++
    return {...room, host, href:'#'+room.id, kind:'public', available:!room.offline, disabled:room.offline,
      accessLabel:room.guests ? ui('ゲスト参加可','Guests welcome') : ui('閲覧のみ','Read only')}
  })
  return {rooms, hosts}
}

export function Directory({ view, tab, header, query, setQuery, scope, setScope, order, setOrder, select, t, missing }) {
  const inbox = tab === 'rooms'
  const rows = inbox ? view.joinedRooms ?? view.rooms.filter(r => view.joined?.includes(r.id)) : view.rooms
  const names = useHostNames(rows)
  // Keep the selected filter on peer loss; only the name falls back.
  if (scope !== 'all' && !names.has(scope)) names.set(scope, fallbackHost(scope))
  const {rooms,hosts} = directoryModel(rows,names)
  const host = hosts.get(scope)
  const matches = rooms.filter(r => matchesRoom(r,query,r.host.name))
  const shown = matches.filter(r => !host || host.id === r.host.id)
  // Presentation order does not affect the transport's local/mesh preference.
  if (!inbox) shown.sort((a,b) => Number(b.source==='official') - Number(a.source==='official'))
  orderPublicRooms(shown, inbox ? 'latest' : order)
  const listed = distinguish(shown, r => JSON.stringify([r.name,r.host.name]))
  return <ListShell inbox={inbox} nav={<NavigationPlacement current={tab}/>} header={header}>
    <DirectoryToolbar {...{tab,query,setQuery,host,hosts,matches}} sort={order} setSort={setOrder}
      chooseHost={id => setScope(id || 'all')} count={shown.length} publicOnly={!inbox}/>
    {missing && <p className="independent-note" role="status">{t('ルームに接続できません。', 'Room unavailable.', '无法连接到房间。')}</p>}
    {!shown.length && <EmptyRooms tab={host ? 'host' : tab} query={query}>
      {inbox && !query.trim() && <GlassButton className="primary-button" onClick={()=>select('public')}>
        {ui('公開ルームを探す','Explore public rooms')}</GlassButton>}
    </EmptyRooms>}
    {inbox ? <RoomRows id="rooms" open={select} rooms={listed.map(r => ({
      ...r, preview:<OverflowText name={r.host.name}/>,
      label:r.offline ? t('オフライン','Offline','离线') : ui('ゲスト参加中','Joined as guest'),
    }))}/> : <PublicRooms id="rooms" rooms={listed} open={select} query={query} setQuery={setQuery}/>}
  </ListShell>
}

// Poll only this room's public events. Never retry writes, and never append
// a late response from a previous room, account or device session.
function useHistory(room, api, scroll) {
  const [rows, setRows] = useState(null)
  const [error, setError] = useState('')
  const refetch = useRef(null)
  const follow = useRef(true)
  useEffect(() => {
    let stopped = false, pending = false, again = false, last = 0, timer
    async function next() {
      if (stopped) return
      if (pending) { again = true; return }
      pending = true
      clearTimeout(timer)
      let delay = 4000
      try {
        const data = await api('read', { room, after: last }, true)
        if (stopped) return
        const pane = scroll.current
        const events = data.events.filter(row => row.sequence > last)
        if (events.length || !last) {
          follow.current = !last || pane.scrollHeight - pane.scrollTop - pane.clientHeight < 55
          if (events.length) last = events.at(-1).sequence
          setRows(old => [...(old ?? []), ...events].slice(-500))
        }
        if (events.length && last < data.last) delay = 350
        setError('')
      } catch (e) { if (!stopped) setError(message(e)) }
      finally {
        pending = false
        if (!stopped && !document.hidden) timer = setTimeout(next, again ? 0 : delay)
        again = false
      }
    }
    function visibility() {
      if (document.hidden) clearTimeout(timer)
      else next()
    }
    refetch.current = next
    next()
    document.addEventListener('visibilitychange', visibility)
    return () => {
      refetch.current = null
      stopped = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [room, api, scroll])
  useLayoutEffect(() => {
    if (rows && follow.current) scroll.current.scrollTop = scroll.current.scrollHeight
  }, [rows, scroll])
  return { rows, error, reload: () => refetch.current?.() }
}

function Post({ event, t }) {
  const name = event.guestName || t('参加者', 'Member', '成员')
  const date = event.postedAt && new Date(event.postedAt)
  const time = date && Number.isFinite(date.valueOf()) && <time dateTime={date.toISOString()} aria-label={date.toLocaleString()}>
    {date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}
  </time>
  return <ChatBubble name={<bdi>{name}</bdi>} sequence={event.sequence} avatar={<Avatar name={name}/>} meta={time}>
    <span className="message-body" dir="auto">{event.attachment ? t('添付ファイル', 'Attachment', '附件') : event.text || t('削除された投稿', 'Deleted post', '已删除的帖子')}</span>
  </ChatBubble>
}

export function CreatePublicRoom({ view, close, saved, t }) {
  const [draft] = useState(() => crypto.randomUUID())
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  async function submit(fields) {
    if (busy) return
    setBusy(true)
    setProblem('')
    try {
      await saved(await createBrowserRoom(view, draft, fields))
    } catch (e) {
      setProblem(message(e))
    } finally { setBusy(false) }
  }
  return <Modal title="公開ルームを作成" onClose={close} closeDisabled={busy}>
    <PublicGuestForm host={location.host} busy={busy} error={problem} onSubmit={submit}
      ownerNotice={t('所有権の鍵はこのブラウザに保存されます。ブラウザのデータを消すと所有権を失います。',
        'Your ownership key stays in this browser. Clearing browser data removes your ownership.',
        '所有权密钥保存在此浏览器中。清除浏览器数据后将失去所有权。')}/>
  </Modal>
}

export function PublicThread({ room, tab, back, select, showHost, view, api, refresh, reset, signIn, t }) {
  const scroll = useRef(null)
  const composer = useRef(null)
  const area = useRef(null)
  const { rows, error, reload } = useHistory(room.id, api, scroll)
  const [joining, setJoining] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [draft, setDraft] = useState('')
  const joined = view.joined?.includes(room.id)
  const guestJoin = !view.user && view.browserGuests?.join && !joined
  const siblings = view.rooms.filter(r => r.host === room.host)
  const tooLong = new TextEncoder().encode(draft).length > 8192
  const label = view.user ? ui('ルームに参加', 'Join room') : guestJoin
    ? ui('ゲストとして参加', 'Join as guest') : ui('ログインして参加', 'Sign in to join')
  const canWrite = room.guests && joined && (view.user || view.browserGuests?.post)
  const {hosts, rooms} = directoryModel(siblings, useHostNames(siblings))
  const host = hosts.get(room.host).name
  const path = <HostPath {...{hosts,rooms}} room={rooms.find(r => r.id === room.id)} choose={showHost} enter={select}/>

  useLayoutEffect(() => {
    const el = composer.current
    const measure = () => el.parentElement.style.setProperty('--composer-height', el.offsetHeight + 'px')
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    measure()
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    if (!area.current) return
    area.current.style.height = 'auto'
    area.current.style.height = area.current.scrollHeight + 'px'
  }, [draft, canWrite])
  async function submit(event) {
    event.preventDefault()
    if (busy || !room.guests || (joining ? !view.user && !guestJoin : !canWrite)) return
    const name = joining ? new FormData(event.currentTarget).get('name').trim() : ''
    if (joining ? !name : !joined || !draft.trim() || tooLong) return
    setBusy(true)
    setProblem('')
    try {
      if (joining) {
        await write('join', room.id, { name }, view)
        setJoining(false)
        await refresh(true)
      } else {
        await write('post', room.id, { text: draft }, view)
        setDraft('')
        reload()
      }
    } catch (e) {
      if (e.status === 401) reset()
      else setProblem(message(e))
    } finally { setBusy(false) }
  }
  return <div className="app-shell with-primary-nav reading-room independent-thread">
    <NavigationPlacement current={tab} readingRoom/>
    <RoomHeader path={path} summary={room} back={back} messages={rows} scroll={scroll} loading={!rows}/>
    <ChatPanel scroll={scroll} messagesId="messages" history={<>
          {!rows && !error && <Loading/>}
          {rows?.length === 0 && <EmptyState icon={MessageCircle} text={ui('まだ投稿はありません。', 'No posts yet.')}/>}
          {rows?.map(event => <Post key={event.sequence} event={event} t={t}/>)}
          {error && <p role="alert">{error} <button className="text-button" onClick={reload}>{t('再試行', 'Retry', '重试')}</button></p>}
        </>}>
      <div id="action" className="composer-area" ref={composer}>
        {!joining && problem && <p role="alert">{problem}</p>}
        {!room.guests ? <div className="guest-join"><small>{ui('閲覧のみ','Read only')}</small></div>
          : !canWrite ? <div className="guest-join">
            {joined && <small>{ui('閲覧のみ','Read only')}</small>}
            <JoinActions label={label} disabled={busy || !rows} onJoin={view.user || guestJoin ? () => setJoining(true) : signIn}
              onLogin={guestJoin ? signIn : undefined}/>
          </div> : <form className="composer" onSubmit={submit}>
            {tooLong && <small role="alert">{t('投稿は8192バイトまでです。', 'Limit posts to 8192 bytes.', '帖子不能超过 8192 字节。')}</small>}
            <ComposerLine busy={busy} disabled={busy || !draft.trim() || tooLong}>
              <textarea ref={area} rows="1" aria-label={ui('メッセージ', 'Message')} placeholder={ui('メッセージを入力', 'Message')}
                value={draft} readOnly={busy} onChange={event => setDraft(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229 &&
                      !matchMedia('(pointer: coarse)').matches) {
                    event.preventDefault()
                    event.currentTarget.form.requestSubmit()
                  }
                }}/>
            </ComposerLine>
          </form>}
      </div>
    </ChatPanel>
    {joining && <Modal title={room.name} subtitle={host} closeDisabled={busy}
      onClose={() => { setJoining(false); setProblem('') }}>
      <form className="modal-form stage-form" onSubmit={submit}>
        <p>{t('ゲストとして参加します。表示名と投稿は他のサーバーからも閲覧できます。',
          'Join as a guest. People on other servers can read your display name and posts.',
          '你将以访客身份加入。其他服务器的用户也能看到你的显示名称和帖子。')}</p>
        <label>{t('公開する表示名', 'Public display name', '公开显示名称')}
          <input name="name" maxLength={40} required autoComplete="off" pattern=".*\S.*"/>
        </label>
        {problem && <p role="alert">{problem}</p>}
        <GlassButton flat className="primary-button" disabled={busy}>{t('参加する', 'Join', '加入')}</GlassButton>
      </form>
    </Modal>}
  </div>
}
