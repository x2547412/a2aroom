import { Modal } from './Modal'
import { useMenuAction } from './parity/WorkspaceTheme'
import {publicDomain} from '../staging/hostname.js'
import {tenantReachable} from '../staging/tenant-browser.js'
import {distinguish} from './mesh'
import { useContext, useRef, useState, useSyncExternalStore } from 'react'
import '@astryxdesign/theme-neutral/theme.css'
import { Info, X, Ellipsis, ListFilter, Server } from 'lucide-react'
import { ScrollLabel } from './ExploreRoomTitle'
import { DropdownMenu, Dialog } from '@radix-ui/themes'
import { NativePickers, SelectField } from './parity/SelectField'
import { locale, ui } from './language'

// The directory's h_ projection and the publishing CLI's transport ID are
// distinct. A DNS name is a temporary display label, never a routing target.
function relayHostId(row) {
  if (row?.relay === true && typeof row.transportId === 'string')
    return /^fed-cli-([0-9a-f]{32})-[a-z0-9][a-z0-9-]{0,31}$/.exec(row.transportId)?.[1]
}

// Proof lifetime is capped at five minutes. Allow up to 30 seconds of
// client clock skew at receipt, with no grace period after expiry.
export function relayExpiry(row, now) {
  const until = row.domainUntil
  return row.relay === true && Number.isSafeInteger(until) && until > now && until <= now + 330000 ? until : 0
}

export const checkingDomain = Symbol('checkingDomain')
export function hostName(row) {
  if (row[checkingDomain]) return ui('確認中…','Checking…')
  if (!row.relay) return !row.origin || row.tenant ? row.host.name : new URL(row.origin).host
  const id = relayHostId(row)
  if (!id) return typeof row.origin === 'string' && /^CLI · [0-9a-f]{8}$/.test(row.origin) ? row.origin : 'CLI'
  const fallback = 'CLI · ' + id.slice(0,8)
  const {domain} = row
  return row.origin === fallback && relayExpiry(row, Date.now()) && typeof domain === 'string' &&
    domain === row.host?.name && publicDomain(domain) === domain ? domain : fallback
}

// Listing a host never contacts it. Only an explicit room visit or status check does.
export function locations(servers, remote, current, managed) {
  const hosts = new Map()
  for (const server of servers.values()) {
    const official = server.local === true
    hosts.set(server.id, {
      id:server.id, name:server.name, count:server.rows.size,
      type:official ? ui('公式ホスト','Official host') :
        server.managed ? ui('自分のホスト','My host') : ui('他のサーバー','Other server'),
      address:official ? location.origin + server.path : null, settings:official && managed && server.managed,
    })
  }
  for (const row of remote) {
    if (!row.origin || (row.offline && current?.id !== row.id) || hosts.has(row.host.id)) continue
    const rows = remote.filter(r=>r.host.id===row.host.id && !r.offline)
    hosts.set(row.host.id, {id:row.host.id, name:hostName(row), count:rows.length,
      address:row.tenant ? location.origin+'/'+location.search : row.relay ? null : row.origin, type:ui('他のサーバー','Other server'), row, rows})
  }
  return new Map(distinguish([...hosts.values()]).map(h=>[h.id,h]))
}

async function reachable(host, api) {
  try {
    if (!host.row) return (await api('status')).online === true
    const row = host.row
    if (row.tenant) return tenantReachable(row)
    if (row.relay) return Array.isArray((await api('relay/'+row.transportId+'/messages',{after:0})).events)
    const res = await fetch(row.origin+'/federation/'+row.remoteId+'/messages', {
      credentials:'omit', referrerPolicy:'no-referrer', redirect:'error', signal:AbortSignal.timeout(5000),
    })
    if (!res.ok) return false
    const data = await res.json()
    return Array.isArray(data.messages) && Number.isSafeInteger(data.people)
  } catch { return false }
}

export function RoomVisibility({ kind }) {
  return <small id="room-visibility" aria-live="polite">
    {kind === 'public' && ui('誰でも閲覧できる公開ルームです。', 'Anyone can read posts in this public room.')}
    {kind === 'invite' && ui('招待を受けて参加を承認されたメンバーだけが投稿を読めます。', 'Only invited members approved to join can read posts.')}
    {kind === 'dm' && ui('あなたと相手だけがメッセージを読めます。', 'Only you and the recipient can read these messages.')}
  </small>
}

export function RoomDestination({ host, hosts }) {
  return <div className="room-destination" aria-live="polite">
    <dl>
      <dt><Server size={16} aria-hidden="true"/>{ui('作成先', 'Host server')}</dt>
      <dd><bdi>{hosts.get(host.id)?.name || host.name}</bdi>
        {host.local && <span>{ui('公式サーバー', 'Official server')}</span>}
      </dd>
    </dl>
  </div>
}

function hostCrumbClass(host) {
  const domain = host.row ? host.row.relay && host.row.domain === host.name : host.name === 'a2aroom.com'
  return domain ? 'host-crumb domain-crumb' : 'host-crumb'
}

export function HostSelect({ hosts, host, matches, choose, managed, search }) {
  if (!hosts.size) return null
  const counts = new Map()
  for (const r of matches) counts.set(r.host.id, (counts.get(r.host.id) || 0) + 1)
  if (managed) for (const h of managed.values()) counts.set(h.id, search([...h.rows.values()]).length)
  const label = ui('ホストを選択','Choose host')
  const all = ui('すべて','All')
  const options = { all: all+' · '+matches.length }
  for (const h of hosts.values()) options[h.id] = h.name+' · '+(counts.get(h.id) || 0)
  return <SelectField inlineMenu label={label+' · '+(host?.name || all)}
    triggerClassName={host ? 'host-filter active' : 'host-filter'}
    value={host?.id || 'all'} triggerValue={<ListFilter size={19} aria-hidden="true"/>}
    options={options} onChange={value => choose(value==='all' ? '' : value)}/>
}

const narrowPath = window.matchMedia('(max-width: 360px)')
function subscribePath(update) {
  narrowPath.addEventListener('change', update)
  return () => narrowPath.removeEventListener('change', update)
}
const hideHost = () => narrowPath.matches

export function HostPath({ hosts, choose, room, rooms, enter }) {
  const menu = useMenuAction()
  const native = useContext(NativePickers)
  const compact = useSyncExternalStore(subscribePath, hideHost)
  const host = hosts.get(room.host.id)
  const toHost = () => choose(host.id)
  function scrollToLatest() {
    const pane = document.querySelector('.chat-scroll')
    if (pane) { pane.scrollTop = pane.scrollHeight; pane.focus({ preventScroll:true }) }
  }
  const siblings = rooms.filter(r => r.host?.id === room.host.id && r.id !== room.id)
  const roomOptions = Object.fromEntries(distinguish([room, ...siblings]).map(r => [r.id, r.name]))
  return <nav className="host-path" aria-label={ui('居場所','Location')}>
    {host && <>
      {compact ? <DropdownMenu.Root modal={!native}>
        <DropdownMenu.Trigger ref={menu.trigger}>
          <button className="ancestor-crumb" aria-label={ui('階層を表示', 'Show hierarchy')}><Ellipsis size={18}/></button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content onCloseAutoFocus={menu.restore} className="workspace-menu host-ancestors" variant="soft" align="start">
          <DropdownMenu.Item onSelect={menu.select(toHost)}><Server size={16}/><ScrollLabel name={host.name}/></DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Root> : <button className={hostCrumbClass(host)} onClick={toHost}><ScrollLabel name={host.name}/></button>}
      <span aria-hidden="true">/</span>
    </>}
    <SelectField inlineMenu triggerClassName="room-crumb" currentPage
      label={ui('ルームを選択','Choose room')} value={room.id} triggerValue={<ScrollLabel name={room.name}/>}
      options={roomOptions} onChange={enter} onReselect={scrollToLatest}/>
  </nav>
}

const roomCount = n => n + (locale==='en' && n===1 ? ' room' : ui('室',' rooms'))

export function HostScope({ host, api, publicOnly, count, clear }) {
  const checkId = useRef(0)
  const [open,setOpen] = useState(false)
  const [online,setOnline] = useState(null)
  const publisher = api ? relayHostId(host.row) : host.publisherId
  async function inspect() {
    setOnline(null)
    const request = ++checkId.current
    const available = await reachable(host,api)
    if (request===checkId.current) setOnline(available)
  }
  const status = online===null ? ui('確認中…','Checking…') : online ? ui('接続可能','Available') : ui('接続できません','Unavailable')
  function reset() {
    clear('')
    document.querySelector('.discover-search :is(button.host-filter, .host-filter select)')?.focus({preventScroll:true})
  }
  const info = <button type="button" className="host-info" aria-label={ui('居場所','Location')} aria-haspopup="dialog"
        onClick={api ? inspect : () => setOpen(true)}><Info size={16}/></button>
  const controls = <div className="host-scope">
      <bdi className="host-label"><ScrollLabel name={host.name}/></bdi>
      <span role="status">{roomCount(count)}</span>
      {api ? <Dialog.Trigger>{info}</Dialog.Trigger> : info}
      <button type="button" className="clear-host" aria-label={ui('ホスト','Host')+' · '+ui('すべて','All')} onClick={reset}><X size={16}/></button>
    </div>
  const body = <div className="place-body">
        <dl>
          <dt>{ui('ホスト名','Host name')}</dt><dd>{host.name}</dd>
          {publisher && <><dt>{ui('ホスト','Host')} ID</dt><dd className="host-id"><bdi>{publisher.slice(0,16)}<wbr/>{publisher.slice(16)}</bdi></dd></>}
          <dt>{ui('種別','Type')}</dt><dd>{host.type}</dd>
          {api && <><dt>{ui('状態','Status')}</dt><dd role="status">{status}</dd></>}
          <dt>{host.row || publicOnly ? ui('公開ルーム','Public rooms') : host.settings ? ui('管理対象のルーム','Managed rooms') : ui('参加中のルーム','Joined rooms')}</dt><dd>{roomCount(host.count)}</dd>
          {host.address && <><dt>{ui('アドレス','Address')}</dt><dd>{host.address}</dd></>}
        </dl>
      </div>
  if (!api) return <>{controls}{open && <Modal title={ui('居場所','Location')} onClose={() => setOpen(false)}>{body}</Modal>}</>
  return <Dialog.Root open={open} onOpenChange={setOpen}>
    {controls}
    <Dialog.Content className="host-dialog" maxWidth="408px" maxHeight="86dvh" aria-describedby={undefined}>
      <header className="modal-header"><Dialog.Title size="4" mb="0">{ui('居場所','Location')}</Dialog.Title>
        <button className="icon-button" aria-label={ui('閉じる','Close')} onClick={()=>setOpen(false)}><X size={19}/></button>
      </header>
      {body}
    </Dialog.Content>
  </Dialog.Root>
}
