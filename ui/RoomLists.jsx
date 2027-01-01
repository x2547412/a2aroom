import { ChevronRight, Hash } from 'lucide-react'
import { VisuallyHidden } from '@radix-ui/themes'
import { ui } from './language'
import { HostSelect, HostScope, hostName } from './HostPath'
import { MemberAvatar } from './RoomMembers'
import { ListSearch } from './ListSearch'
import { ExploreRoomTitle, ScrollLabel, OverflowText } from './ExploreRoomTitle'
import { RoomParticipantCounts } from './RoomParticipantCounts'
import { roomOrders } from './room-order'
import { SelectField } from './parity/SelectField'

function ListedHost({name}) {
  return <><span>{ui('ホスト', 'Host')}</span>{' · '}
    <strong className="listed-host" aria-label={name}><ScrollLabel name={name}/></strong></>
}

export function DirectoryToolbar({tab, query, setQuery, hosts, matches, chooseHost, api, host, publicOnly,
  count, sort, setSort, managed, search, actions, searchable = true}) {
  const dm = tab === 'dm'
  const label = dm ? ui('DMを検索', 'Search DMs') : ui('ルームを検索', 'Search rooms')
  return <>
    {searchable && <ListSearch
      filter={!dm && <HostSelect {...{hosts,host,matches,managed,search}} choose={chooseHost}/>}
      label={label} value={query} onChange={setQuery}
      placeholder={tab === 'public' ? ui('ルーム名・説明・タグで検索', 'Search name, description or tags') : label}/>}
    {host && <HostScope key={host.id} {...{host,api,publicOnly,count}} clear={chooseHost}/>}
    {tab === 'public' ? <PublicSort {...{sort,setSort,count}}/> :
      <header className="page-heading inbox-heading">
        <h1>{dm ? 'DM' : ui('ルーム', 'Rooms')}</h1>{actions}
      </header>}
  </>
}

export function ListShell({ inbox, nav, header, children }) {
  if (!inbox)
    return (
      <div className="discovery-shell with-primary-nav">
        {nav}
        <main className="discovery">
          {header}
          {children}
        </main>
      </div>
    )
  return (
    <div className="app-shell with-primary-nav room-list-page">
      {nav}
      <div className="app-bar list-bar">{header}</div>
      <main className="main-panel">
        <section className="settings-page inbox">{children}</section>
      </main>
    </div>
  )
}

function PublicSort({ sort, setSort, count }) {
  return (
    <header className="stage-sort">
      <h1>{ui('公開ルーム', 'Explore')}</h1>
      <VisuallyHidden aria-live="polite">{count}</VisuallyHidden>
      <div className="discover-sort">
        <SelectField
          inlineMenu
          label="ルームの並び順"
          options={roomOrders}
          value={sort}
          onChange={setSort}
        />
      </div>
    </header>
  )
}

export function RoomFaces({room,people}) {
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

export function RoomRows({ rooms, open, title = id => id, id }) {
  return (
    <ul className="room-rows" id={id}>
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
                  {room.label && <span className="dm-row-status">{room.label}</span>}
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

export function PublicRooms({ rooms, open, query, setQuery, title = id => id, id }) {
  return (
    <ul id={id} className="discover-list explore-room-list">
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
              {room.host && <ListedHost name={hostName(room)} />}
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
            {(room.tags || []).map((tag) => (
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
