import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
import { ChevronRight, Info, ListFilter, MessageCircle, Send, X } from 'lucide-react'
import { message, write } from '../cli/web-client.mjs'
import { publicDomain } from '../staging/hostname.js'
import { locale, ui } from './language'
import { ChatBubble } from './ChatBubble'
import { EmptyRooms, EmptyState } from './EmptyState'
import { ExploreRoomTitle, ScrollLabel } from './ExploreRoomTitle'
import { ListSearch } from './ListSearch'
import { Loading } from './Loading'
import { Modal } from './Modal'
import { RoomHeader } from './RoomHeader'
import { Avatar } from './parity/Avatar'
import { GlassButton } from './parity/GlassControls'
import { JoinActions } from './parity/Join'
import { NavigationPlacement } from './parity/PrimaryNavigation'

// A native control uses the shared select styling without injecting inline
// stylesheets into the independent host's strict same-origin document.
function RoomSelect({ label, options, value, onChange }) {
  return <span className="room-select-native independent-select">
    <select aria-label={label} value={value} onChange={event => onChange(event.currentTarget.value)}>
      {Object.entries(options).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </select>
  </span>
}

const normalize = value => value.normalize('NFKC').toLowerCase().trim()
const fallbackHost = host => host === 'app.a2aroom.com' ? 'a2aroom.com' : 'CLI · ' + host.slice(0, 8)
const byName = new Intl.Collator(locale, { numeric:true, sensitivity:'base' })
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
function HostLabel({name}) {
  return <bdi className="independent-label" dir="ltr">{name}</bdi>
}
const participation = (room, t) => room.guests
  ? ui('ゲスト参加可', 'Guests welcome')
  : t('閲覧のみ', 'Read only', '仅限阅读')

function HostFilter({hosts, matches, scope, setScope, t, control}) {
  const counts = new Map()
  for (const row of matches) counts.set(row.host, (counts.get(row.host) || 0) + 1)
  return <span className="independent-filter" data-active={scope !== 'all'}>
    <ListFilter size={19} aria-hidden="true"/>
    <select ref={control} aria-label={t('ホストで絞り込む', 'Filter by host', '按主机筛选')}
      value={scope} onChange={event => setScope(event.currentTarget.value)}>
      <option value="all">{t('すべて', 'All hosts', '全部')} · {matches.length}</option>
      {Array.from(hosts, ([host, name]) =>
        <option key={host} value={host}>{name} · {counts.get(host) || 0}</option>)}
    </select>
  </span>
}

function HostScope({host, name, clear, t}) {
  const [details, setDetails] = useState(false)
  const place = ui('居場所', 'Location')
  return <div className="independent-scope">
    <HostLabel name={name}/>
    {host !== 'app.a2aroom.com' && <button type="button" aria-haspopup="dialog"
      aria-label={place + ' · ' + name} onClick={() => setDetails(true)}><Info size={16} aria-hidden="true"/></button>}
    <button type="button" className="clear-host"
      aria-label={t('絞り込みを解除', 'Clear filter', '清除筛选') + ' · ' + name} onClick={clear}>
      <X size={16} aria-hidden="true"/>
    </button>
    {details && <Modal title={place} onClose={() => setDetails(false)}>
      <div className="place-body"><dl>
        <dt>{ui('ホスト名', 'Host name')}</dt><dd><bdi>{name}</bdi></dd>
        <dt>{t('ホストID', 'Host ID', '主机 ID')}</dt><dd><bdi>{host}</bdi></dd>
      </dl></div>
    </Modal>}
  </div>
}

export function Directory({ view, tab, header, query, setQuery, scope, setScope, order, setOrder, select, t, missing }) {
  const control = useRef(null)
  const inbox = tab === 'rooms'
  const rows = inbox ? view.joinedRooms ?? view.rooms.filter(r => view.joined?.includes(r.id)) : view.rooms
  const hosts = useHostNames(rows)
  // If a peer drops out, don't silently switch a filtered view to unrelated rooms.
  const filtered = scope !== 'all'
  if (filtered && !hosts.has(scope)) hosts.set(scope, fallbackHost(scope))
  const term = normalize(query)
  const matches = rows.filter(r => normalize([r.name, r.host, hosts.get(r.host)].join(' ')).includes(term))
  const rooms = filtered ? matches.filter(r => r.host === scope) : matches
  if (!inbox && order === 'name') rooms.sort((a,b) => byName.compare(a.name,b.name))
  const search = <>
    <ListSearch label={ui('ルームを検索', 'Search rooms')} value={query} onChange={setQuery}
      filter={!!hosts.size && <HostFilter {...{hosts, matches, scope, setScope, t, control}}/>}/>
    {filtered && <HostScope key={scope} host={scope} name={hosts.get(scope)} t={t}
      clear={() => { setScope('all'); control.current?.focus({preventScroll:true}) }}/>}
  </>
  if (inbox) return <div className="app-shell with-primary-nav room-list-page">
    <NavigationPlacement current="rooms"/>
    <div className="app-bar list-bar">{header}</div>
    <main className="main-panel"><section className="settings-page inbox">
      {search}
      <div className="page-heading"><h1>{ui('ルーム', 'Rooms')} <small aria-live="polite">{rooms.length}</small></h1></div>
      {!rooms.length && <EmptyRooms tab={filtered ? 'host' : 'rooms'} query={query}>
        {!term && <a href="#public" className="text-button">{ui('公開ルーム', 'Public rooms')}</a>}
      </EmptyRooms>}
      <ul id="rooms" className="room-rows">
        {rooms.map(room => <li key={room.id}>
          <button type="button" className="room-row" disabled={room.offline} onClick={() => select(room.id)}>
            <span className="room-faces independent-face" aria-hidden="true"><MessageCircle size={23}/></span>
            <span className="room-row-copy">
              <span className="inbox-heading"><strong><ExploreRoomTitle name={room.name}/></strong></span>
              <span className="room-row-meta"><HostLabel name={hosts.get(room.host)}/>{room.offline && ' · ' + t('オフライン', 'Offline', '离线')}</span>
            </span>
          </button>
        </li>)}
      </ul>
    </section></main>
  </div>
  return <div className="discovery-shell with-primary-nav">
    <NavigationPlacement current="public"/>
    <main className="discovery">
      {header}
      {search}
      <header className="stage-sort">
        <h1>{ui('公開ルーム', 'Explore')} <small aria-live="polite">{rooms.length}</small></h1>
        <div className="discover-sort">
          <RoomSelect label={t('並べ替え', 'Sort by', '排序')}
            options={{default:t('標準', 'Default', '默认'), name:t('名前順', 'Name', '按名称')}}
            value={order} onChange={setOrder}/>
        </div>
      </header>
      {missing && <p className="independent-note" role="status">{t('ルームに接続できません。', 'Room unavailable.', '无法连接到房间。')}</p>}
      {!rooms.length && <EmptyRooms tab={filtered ? 'host' : 'public'} query={query}/>}
      <ul id="rooms" className="discover-list explore-room-list">
        {rooms.map(room => <li key={room.id}>
          <a className="discover-room-link" href={'#' + room.id}>
            <div className="discover-room-head">
              <h2><ExploreRoomTitle name={room.name}/></h2>
              <span>{participation(room, t)}</span>
            </div>
            <p className="discover-description remote-address"><HostLabel name={hosts.get(room.host)}/></p>
            <ChevronRight size={18} aria-hidden="true"/>
          </a>
        </li>)}
      </ul>
    </main>
  </div>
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

export function PublicThread({ room, tab, back, select, showHost, view, api, refresh, reset, signIn, t }) {
  const scroll = useRef(null)
  const composer = useRef(null)
  const area = useRef(null)
  const { rows, error, reload } = useHistory(room.id, api, scroll)
  const [joining, setJoining] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [draft, setDraft] = useState('')
  const joined = !!view.user && view.joined?.includes(room.id)
  const siblings = view.rooms.filter(r => r.host === room.host)
  const tooLong = new TextEncoder().encode(draft).length > 8192
  const label = view.user ? ui('ルームに参加', 'Join room') : ui('ログインして参加', 'Sign in to join')
  const canWrite = room.guests && joined
  const host = useHostNames([room]).get(room.host)
  const place = ui('居場所', 'Location')
  const path = <nav className="host-path" aria-label={place}>
    <button type="button" className="host-crumb independent-source" onClick={showHost}>
      <HostLabel name={host}/>
    </button>
    <span aria-hidden="true">/</span>
    {siblings.length > 1
      ? <RoomSelect label={t('ルームを選択', 'Choose room', '选择房间')} value={room.id}
          options={Object.fromEntries(siblings.map(r => [r.id, r.name]))}
          onChange={select}/>
      : <strong className="independent-current"><ScrollLabel name={room.name}/></strong>}
  </nav>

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
    if (busy || !room.guests || !view.user) return
    const name = joining ? new FormData(event.currentTarget).get('name').trim() : ''
    if (joining ? !name : !joined || !draft.trim() || tooLong) return
    setBusy(true)
    setProblem('')
    try {
      if (joining) {
        await write('join', room.id, { name }, view.user.id, view.session)
        setJoining(false)
        await refresh(true)
      } else {
        await write('post', room.id, { text: draft }, view.user.id, view.session)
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
    <RoomHeader path={path} back={back} messages={rows} scroll={scroll} loading={!rows}/>
    <main className="main-panel"><section className="chat-panel">
      <div className="chat-scroll" ref={scroll} tabIndex={-1}>
        <div className="chat-inner" id="messages">
          {!rows && !error && <Loading/>}
          {rows?.length === 0 && <EmptyState icon={MessageCircle} text={ui('まだ投稿はありません。', 'No posts yet.')}/>}
          {rows?.map(event => <Post key={event.sequence} event={event} t={t}/>)}
          {error && <p role="alert">{error} <button className="text-button" onClick={reload}>{t('再試行', 'Retry', '重试')}</button></p>}
        </div>
      </div>
      <div id="action" className="composer-area" ref={composer}>
        {!joining && problem && <p role="alert">{problem}</p>}
        {!room.guests ? <div className="guest-join"><small>{participation(room, t)}</small></div>
          : !canWrite ? <div className="guest-join">
            <JoinActions label={label} disabled={busy || !rows} onJoin={view.user ? () => setJoining(true) : signIn}/>
          </div> : <form className="composer" onSubmit={submit}>
            {tooLong && <small role="alert">{t('投稿は8192バイトまでです。', 'Limit posts to 8192 bytes.', '帖子不能超过 8192 字节。')}</small>}
            <div className="composer-line">
              <textarea ref={area} rows="1" aria-label={ui('メッセージ', 'Message')} placeholder={ui('メッセージを入力', 'Message')}
                value={draft} readOnly={busy} onChange={event => setDraft(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229 &&
                      !matchMedia('(pointer: coarse)').matches) {
                    event.preventDefault()
                    event.currentTarget.form.requestSubmit()
                  }
                }}/>
              <button className="send-button" aria-label={ui('送信', 'Send')} disabled={busy || !draft.trim() || tooLong}><Send size={20}/></button>
            </div>
          </form>}
      </div>
    </section></main>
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
