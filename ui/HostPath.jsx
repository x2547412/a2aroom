import {tenantReachable} from '../staging/tenant-browser.js'
import {distinguish} from './mesh'
import { useRef, useState } from 'react'
import { MetadataList, MetadataListItem } from '@astryxdesign/core/MetadataList'
import { Dialog } from '@astryxdesign/core/Dialog'
import '@astryxdesign/theme-neutral/theme.css'
import { Info, X, Check, Ellipsis, ListFilter, Server, House, MessageCircle } from 'lucide-react'
import { BrandPlay } from './DirectoryBrand'
import { ScrollLabel } from './ExploreRoomTitle'
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu'
import { SelectField } from './parity/SelectField'
import { ui } from './language'

export const hostName = row => !row.origin || row.tenant ? row.host.name : row.relay ? row.origin : new URL(row.origin).host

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

export function RoomDestination({ host, hosts }) {
  return <MetadataList className="room-destination" label={{width:'max-content'}} aria-live="polite">
    <MetadataListItem label={ui('作成先', 'Host server')} icon={<Server size={16} aria-hidden="true" />}>
      <bdi>{hosts.get(host.id)?.name || host.name}</bdi>
      {host.local && <span>{ui('公式サーバー', 'Official server')}</span>}
    </MetadataListItem>
  </MetadataList>
}

export function HostSelect({ hosts, host, choose, showCounts }) {
  if (!hosts.size) return null
  return <SelectField inlineMenu label={ui('ホストを選択','Choose host')}
    triggerClassName={host ? 'host-crumb' : 'host-filter'}
    placeholder={<ListFilter size={19} aria-hidden="true"/>}
    value={host?.id || ''} triggerValue={host && <ScrollLabel name={host.name}/>}
    options={Object.fromEntries([...hosts.values()].map(h => [h.id, showCounts ? h.name+' · '+h.count : h.name]))} onChange={choose}/>
}

export function HostPath({ hosts, current, api, choose, publicOnly, room, root, rooms, enter }) {
  const checkId = useRef(0)
  const [open,setOpen] = useState(false)
  const [online,setOnline] = useState(null)
  const host = hosts.get(current)
  async function inspect() {
    setOpen(true)
    setOnline(null)
    const request = ++checkId.current
    const available = await reachable(host,api)
    if (request===checkId.current) setOnline(available)
  }
  const status = online===null ? ui('確認中…','Checking…') : online ? ui('接続可能','Available') : ui('接続できません','Unavailable')
  const toHost = () => choose(host.id)
  const selected = <Check size={16} aria-label={ui('選択中','Selected')}/>
  function scrollToLatest() {
    const pane = document.querySelector('.chat-scroll')
    if (pane) { pane.scrollTop = pane.scrollHeight; pane.focus({ preventScroll:true }) }
  }
  const siblings = room ? rooms.filter(r => r.host?.id === current && r.id !== room.id) : []
  const roomOptions = room ? Object.fromEntries(distinguish([room, ...siblings]).map(r => [r.id, r.name])) : {}
  return <>
    <nav className="host-path" aria-label={ui('居場所','Location')}>
      <BrandPlay />
      {host || room
        ? <button className="brand-root" onClick={root}>a2aroom</button>
        : <span className="brand-root">a2aroom</span>}
      {room && host && <DropdownMenu presentation="popover" menuWidth={232}
        renderTrigger={props => <button {...props} className="ancestor-crumb" aria-label={ui('階層を表示', 'Show hierarchy')}><Ellipsis size={18}/></button>}
        items={[
        { label: 'a2aroom', icon: <House size={16}/>, onClick: root },
        { label: host.name, icon: <Server size={16}/>, onClick: toHost },
        { label: room.name, icon: <MessageCircle size={16}/>, endContent: selected, onClick: scrollToLatest },
      ]}/>}
      {!room && host && <>/<HostSelect hosts={hosts} host={host} choose={choose}/></>}
      {host && !room && <button className="host-info" aria-label={ui('居場所','Location')} aria-haspopup="dialog"
        aria-expanded={open} onClick={inspect}><Info size={16}/></button>}
      {room && host && <>/<button className="host-crumb" onClick={toHost}><ScrollLabel name={host.name}/></button></>}
      {room && <>/<SelectField inlineMenu triggerClassName="room-crumb" currentPage
        label={ui('ルームを選択','Choose room')} value={room.id} triggerValue={<ScrollLabel name={room.name}/>}
        options={roomOptions} onChange={enter} onReselect={scrollToLatest}/></>}
    </nav>
    {open && host && <Dialog className="host-dialog" isOpen onOpenChange={setOpen} purpose="info"
      aria-labelledby="place-heading" width={408} padding={0} maxHeight="86dvh">
      <header className="modal-header"><h2 id="place-heading" tabIndex={-1} data-autofocus="dialog-title">{ui('居場所','Location')}</h2>
        <button className="icon-button" aria-label={ui('閉じる','Close')} onClick={()=>setOpen(false)}><X size={19}/></button>
      </header>
      <div className="place-body">
        <dl>
          <dt>{ui('ホスト名','Host name')}</dt><dd>{host.name}</dd>
          <dt>{ui('種別','Type')}</dt><dd>{host.type}</dd>
          <dt>{ui('状態','Status')}</dt><dd role="status">{status}</dd>
          <dt>{host.row || publicOnly ? ui('公開ルーム','Public rooms') : host.settings ? ui('管理対象のルーム','Managed rooms') : ui('参加中のルーム','Joined rooms')}</dt><dd>{host.count}{ui('室',' rooms')}</dd>
          {host.address && <><dt>{ui('アドレス','Address')}</dt><dd>{room?.address ? location.origin+room.address+(room.tenant?location.search:'') : host.address}</dd></>}
        </dl>
      </div>
    </Dialog>}
  </>
}
