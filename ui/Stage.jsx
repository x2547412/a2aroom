import {BrowserDM} from './IndependentDM'
import {DMReport,DMBlock} from './DMSafety'
import {Username, RecipientField, usernameLabel} from './Username'
import {dmAddress} from './dm-address'
import {agentName} from './room-usernames'
import {addressed,localName,siteName} from '../staging/username.js'
import {SignInMethods,t as authText} from './SignInMethods'
import { InvitationDialog, PrivateThread, CreatePrivate } from './IndependentGroups'
import { RoomKind, InvitationFields } from './ConversationFields'
import { BrowserSettings } from './IndependentAccount'
import { SettingsMenu, SettingsGroup } from './SettingsMenu'
import { PreferenceRow, SecuritySettings, PrivacySettings } from './AccountPreferences'
import { Withdrawal } from './Withdrawal'
// Only the official entry uses the official site's guide and staging controls.
// Server-side authorization remains authoritative for each operation.
const production=location.origin==='https://app.a2aroom.com'
const landingOrigin=production ? 'https://a2aroom.com' : 'https://staging.a2aroom.com'
import { changeControl } from './message-controls'
import { dmRow } from './DMPreview'
import { ProfileDM, finishGuestRequests } from './GuestDM'
import { RoomMembers } from './RoomMembers'
import {distinguish,meshLogin} from './mesh'
import { OverflowText } from './ExploreRoomTitle'
import { RoomActions } from './RoomActions'
import { DirectoryBrand } from './DirectoryBrand'
import { HostPath, RoomDestination, locations, hostName } from './HostPath'
import { Notifications, NotificationSettings } from './Notifications'
import { Payments } from './Payments'
import { Wallet } from 'lucide-react'
import { About, ServiceDocument, Contact } from './About'
import { orderPublicRooms, matchesRoom } from './room-order'
import { ListShell, DirectoryToolbar } from './RoomLists'
import { EmptyRooms, EmptyState } from './EmptyState'
import { ReplicaCreate } from './ReplicaCreate'
import { MemberThread, GuestThread, GuestEditor, GuestTransfers, browserRooms } from './Guest'
import { RegisterInstance, FederatedRoom, peers, usePeerStatus } from './Federation'
import { agentPath } from '../staging/display'
import { GlassButton, GlassCheckbox } from './parity/GlassControls'
import { SettingsPage } from './parity/SettingsPage'
import { privateHistory, excerpt } from './ChatResponses'
import { JoinPanel, JoinActions, guestCall } from './parity/Join'
import { AccountPhoto } from './parity/AccountPhoto'
import { AgentSettings } from './AgentSettings'
import { OwnerSettings, OwnerRooms } from './OwnerDM'
import { RoomAgents } from './AgentFields'
import { Activity, useState, useEffect, useLayoutEffect, useRef } from 'react'
import { Avatar } from './parity/Avatar'
import { UsersRound, Bot, Bell, Link } from 'lucide-react'
import { ui } from './language'
import { Languages, Flag, MessageCircle, Terminal, Info, Server } from 'lucide-react'
import { Modal } from './Modal'
import { Loading, StartupFailure } from './Loading'
import { NavigationShell, NavigationPlacement } from './parity/PrimaryNavigation'
import { ListHeader, DirectoryAccountMenu } from './parity/ListHeader'
import { RoomListRefresh, useListRefreshProgress } from './parity/RoomListRefresh'
import { SelectField } from './parity/SelectField'
import { SettingsRow } from './parity/SettingsRow'
import { RoomAccessField } from './parity/RoomAccess'
import { RoomTags, useRoomTags } from './parity/RoomTags'
import { LogoutDialog } from './parity/LogoutDialog'
import { ArrowRight, BookOpen, ChevronRight } from 'lucide-react'
import { Recovery, DMPin } from './Recovery'
import { hasBackupKey, refreshArchive, syncLinkedDMs } from './backup'
import { Shield, Palette, LockKeyhole } from 'lucide-react'
import { privateRoom, beginNamedDM } from './private'

const domain=siteName(location.origin)
const unavailableDM=authText('この相手にはDMを送れません。ユーザーネームをご確認ください。','Cannot send a DM to this person. Check the username.','无法给此用户发送私信。请检查用户名。')

const labels = {
  payments: ui('送金', 'Payments'),
  hosting: ui('自分のサーバーを接続する', 'Connect your own server'),
  recovery: ui('鍵と履歴のバックアップ', 'Key and history backup'),
  appearance: ui('外観', 'Appearance'),
  language: ui('言語', 'Language'),
  reports: ui('通報', 'Reports'),
  inquiries: ui('お問い合わせ', 'Support'),
  developers: ui('開発者向け', 'Developers'),
  terms: '利用規約',
  privacy: 'プライバシーポリシー',
  about: ui('このサービスについて', 'About'),
  acceptDM: 'DM',
  create: ui('新しい会話', 'New conversation'),
  join: ui('招待から参加', 'Join by invitation'),
  settings: ui('設定', 'Settings'),
  room: ui('ルーム設定', 'Room settings'),
  profile: ui('プロフィール', 'Profile'),
  agents: ui('エージェント', 'Agents'),
  notifications: ui('通知', 'Notifications'),
  notify: ui('通知とWebhook', 'Notifications and webhooks'),
  security: ui('セキュリティ', 'Security'),
  safety: ui('プライバシー', 'Privacy'),
  external: ui('ログインと連携', 'Sign-in and connections'),
  logout: ui('ログアウト', 'Sign out'),
}
const settingsGroups = [
  { id: 'preferences', title: ui('表示と通知', 'Display and notifications'), pages: [
    ['appearance', Palette],
    ['language', Languages],
    ['notify', Bell],
  ] },
  { id: 'account', title: ui('アカウント', 'Account'), pages: [
    ['external', Link],
    ['security', Shield],
    ['safety', LockKeyhole],
    ['agents', Bot],
    ...(production ? [] : [['payments',Wallet]]),
  ] },
  { id: 'own-server', title: ui('自分のサーバー', 'My server'), pages: [
    ['hosting', Server],
  ] },
  { id: 'support', title: ui('サポートと情報', 'Help and information'), pages: [
    ['inquiries', MessageCircle],
    ['developers', Terminal],
    ['about', Info],
  ] },
]
const pages = settingsGroups.flatMap(group => group.pages).filter(([p])=>!['appearance','language'].includes(p))
const btn = 'primary-button full'
const atRoom = () => location.pathname.startsWith('/n/') && !location.hash
const page = () => (location.hash==='#dm' || (atRoom() && history.state?.tab==='dm')) ? 'dm' : (atRoom() && history.state?.tab==='rooms' || /^#rooms(?:\?|$)/.test(location.hash) ? 'rooms' : 'public')
const isPage = (name) => ['settings','profile','terms','privacy','notifications','recovery'].includes(name) || pages.some(([p]) => p === name)
const settingsHash = name => name === 'notifications' ? '#notifications' : name === 'settings' ? '#settings' : '#settings/' + name
function settingsRoute() {
  if (location.hash === '#notifications') return 'notifications'
  const match = /^#settings(?:\/([a-z]+))?$/.exec(location.hash)
  const name = match && (match[1] || 'settings')
  if (name==='devices') return 'security'
  if (['appearance','language','reports'].includes(name)) return 'settings'
  return isPage(name) ? name : ''
}
function normalizeRoute() {
  if (location.hash==='#settings/servers') history.replaceState(null,'','/'+location.search+'#public')
  if (/^#settings\/(devices|appearance|language|reports)$/.test(location.hash))
    history.replaceState(null,'','/'+location.search+settingsHash(settingsRoute()))
  // Hash links on a conversation must not retain its /n/.../r/... pathname.
  if (location.pathname !== '/' && (/^#(rooms|dm|public)(?:\?|$)/.test(location.hash) || settingsRoute()))
    history.replaceState(history.state, '', '/' + location.search + location.hash)
}

// Only the primary placement returned by guest-rooms / home identifies the
// official host. Other local hosts can also be called alpha. Keep API data intact.
function displayHost(host, primary = host) {
  return primary?.local === true && primary.name === 'alpha' && primary.id && primary.nodeId &&
    host?.local === true && host.id === primary.id && host.nodeId === primary.nodeId && host.name === 'alpha'
    ? { ...host, name: 'a2aroom.com' } : host
}
function displayRoom(room, primary) {
  if (!primary || !room.host || room.origin || room.relay || room.tenant) return room
  const host = displayHost(room.host, primary)
  return host === room.host ? room : { ...room, host }
}

function HostLine({ room }) {
  if (!room.host) return null
  const path = room.host.name
  return <small className="host-line"><OverflowText name={path}/> / <span className="room-title-static">{room.name}</span></small>
}

const roomFilter = () => /^#(rooms|public)\?/.test(location.hash) ? new URLSearchParams(location.hash.split('?')[1]).get('server') || '' : ''
const filteredRooms = (tab,id) => '#'+tab+(id ? '?server='+encodeURIComponent(id) : '')

// A public host can appear before the viewer joins their first room there.
function publicInventory(hosts, rooms) {
  const inventory = new Map()
  for (const host of hosts) inventory.set(host.id, { ...host, rows: new Set() })
  for (const room of rooms) {
    if (room.origin) continue
    if (!inventory.has(room.host.id)) inventory.set(room.host.id, { ...room.host, rows: new Set() })
    inventory.get(room.host.id).rows.add(room)
  }
  return inventory
}

// A directory listing alone does not mean this account uses the server.
function serverInventory(rooms, hosted, localHost) {
  const servers = new Map()
  function ensure(host) {
    if (!servers.has(host.id)) servers.set(host.id, { ...host, rows: new Map() })
    return servers.get(host.id)
  }
  const visible = new Map(rooms.map(room => [room.id, room]))
  for (const room of rooms) {
    if (room.connected && room.host) ensure(room.host).rows.set(room.id, { ...room, preview: <HostLine room={room} /> })
  }
  for (const entry of hosted || []) {
    const server = ensure(entry.host)
    server.managed = true
    const row = visible.get(entry.id)
    if (row?.connected) continue
    server.rows.set(entry.id, {
      id: entry.id,
      host: entry.host,
      name: entry.name,
      disabled: !row,
      preview: <HostLine room={row || entry} />,
      label: entry.closed ? ui('終了', 'Closed') : row
        ? ui('未参加', 'Not joined')
        : ui('未参加（招待が必要）', 'Not joined (invite required)'),
    })
  }
  ensure(localHost)
  return servers
}

function OwnServer({ server, policy }) {
  return (
    <div className="server-entry">
      <div className="server-summary">
        <Server size={19} aria-hidden="true"/>
        <div><strong>{server.name}</strong></div>
        <span className="server-count">{ui('管理ルーム', 'Managed rooms')} <strong>{server.rows.size}{ui('室', '')}</strong></span>
      </div>
      {policy}
    </div>
  )
}

const guide = {
  href: landingOrigin+'/#about',
  target: '_blank',
  rel: 'noopener noreferrer',
  'aria-label': ui('A2aroomの仕組みを見る（新しいタブで開く）', 'How A2aroom works (opens in a new tab)'),
}
const hostingGuide = { ...guide, href:landingOrigin+'/guide.html#hosting', 'aria-label':labels.hosting }
const guideLabel = ui('A2aroomの仕組みを見る', 'How A2aroom works')

function GoogleLogin({ api, inviteLink, dm, cancel, preferences }) {
  const [methods,update]=useState(null)
  useEffect(()=>{
    let active=true
    api('auth/access',{action:'methods'}).then(result=>{if(active)update(typeof result?.google==='boolean'?result:{google:true})})
      .catch(()=>{if(active)update({google:true})}) // Legacy Google-only gateway.
    return ()=>{active=false}
  },[api])
  function remember() {
      if (dm) sessionStorage.setItem('pending-dm', dm)
      else sessionStorage.removeItem('pending-dm')
      if (history.state?.participant) sessionStorage.setItem('pending-profile',JSON.stringify(history.state.participant))
      else sessionStorage.removeItem('pending-profile')
      if (inviteLink) sessionStorage.setItem('pending-invite', inviteLink)
      if (history.state?.join) sessionStorage.setItem('pending-join', '1')
      else sessionStorage.removeItem('pending-join')
      if(atRoom() && !history.state?.transfer) sessionStorage.setItem('pending-peer',location.pathname)
      else sessionStorage.removeItem('pending-peer')
  }
  const credentials=(op,data)=>api('auth/access',op==='access'?data:{...data,action:op})
  return <SignInMethods {...{dm,methods,preferences}} api={credentials} close={cancel}
    initialError={new URLSearchParams(location.search).get('auth')==='failed'
      ?ui('ログインできませんでした。もう一度お試しください。','Sign-in failed. Please try again.') : ''}
    google={async()=>{remember();location.assign(await api('auth/google'))}}
    done={(saved,transfer)=>{
      if(!saved)remember()
      history.replaceState(null,'',saved?(transfer?'/#dm':'/#rooms'):'/')
      location.reload()
    }}/>
}

// Other accounts and public visitors do not share the posting host's live socket.
function useActivityRefresh(order, visible, reload, guest = false) {
  const refresh = useRef(reload)
  refresh.current = reload
  useEffect(() => {
    const frequent = ['latest', 'recommended'].includes(order)
    if (!visible || (!frequent && !guest)) return
    let busy = false
    async function update() {
      if (document.hidden || busy) return
      busy = true
      try { await refresh.current() } catch { /* Keep the last good list until retry. */ }
      finally { busy = false }
    }
    if (frequent) update()
    const timer = setInterval(update, frequent ? 10000 : 60000)
    document.addEventListener('visibilitychange', update)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [order, visible, guest])
}

function DirectoryRooms({ PublicRooms, rooms: entries, ...props }) {
  // A visible host already distinguishes same-name rooms on different servers.
  const rooms = distinguish(entries, r => JSON.stringify([r.name, hostName(r)])).map(room => {
    if (!room.origin || room.readFailed || room.offline) return room
    const accessLabel = room.join === false ? ui('参加受付停止中', 'Joining closed')
      : room.tenant ? ui('参加可', 'Open to join')
      : room.relay || room.guests ? ui('ゲスト参加可', 'Guests welcome')
      : ui('参加には登録が必要', 'Sign in to participate')
    return { ...room, accessLabel }
  })
  return <PublicRooms rooms={rooms} {...props} />
}

// Cover the in-app back button, browser history and the navigation tabs.
// Refresh before the previous list is painted without its progress indicator.
function useRefreshOnReturn(inRoom, visible, refresh) {
  const wasInRoom = useRef(false)
  useLayoutEffect(() => {
    if (wasInRoom.current && !inRoom && visible) refresh()
    wasInRoom.current = inRoom
  }, [inRoom, visible, refresh])
}

// Keep the previous external snapshot on network failure.
// Only the winning load may call resolve(), after the local and peer requests settle.
function usePeerSnapshot() {
  const last = useRef(null)
  const [incomplete, setIncomplete] = useState(false)
  function resolve(rows) {
    setIncomplete(rows === null)
    if (rows !== null) last.current = rows
    return last.current || []
  }
  const warning = incomplete && (
    <p role="alert" className="room-list-warning">
      {last.current
        ? ui('他のサーバーの更新に失敗。前回の一覧を表示中です。', 'Other servers could not be refreshed. Showing their previous list.')
        : ui('他のサーバーの一覧を取得できません。', 'The list of other servers is unavailable.')}
    </p>
  )
  return { resolve, warning }
}

// Public history never joins the viewer or exposes participant-only actions.
function publicThread(api, room, path, updatePolicy) {
  return {
    room, path, name: room.name, description: room.description,
    label: ui('閲覧のみ', 'Read only'),
    author: () => ui('参加者', 'Participant'),
    async read() {
      const messages = []
      let data
      do {
        data = await api('browse/' + room.id + '/' + messages.length)
        if (!data.events.length && messages.length < data.last) throw Error('missing page')
        messages.push(...data.events)
      } while (messages.length < data.last)
      updatePolicy?.(data)
      return { messages, people: data.people }
    },
  }
}

function ApplicationHeader({home,brand,account,login,startRoom,tab}) {
  return <ListHeader brand={<DirectoryBrand {...brand} home={home}/>}
    account={account ? <DirectoryAccountMenu {...account}/> :
      <GlassButton id="account" data-signed-in="false" flat className="primary-button directory-login" onClick={login}>
        {ui('ログイン','Sign in')}
      </GlassButton>}
    create={startRoom && {
      label:tab==='dm' ? ui('新しいDM','New DM') : undefined,href:'#create',
      onClick:event=>{event.preventDefault();startRoom()},
    }}/>
}

function DirectoryPage({nav,header,tab,load,refreshing,toolbar,children}) {
  return <ListShell inbox={tab!=='public'} nav={nav} header={header}>
    <RoomListRefresh reload={load} refreshing={refreshing}/>
    <DirectoryToolbar tab={tab} {...toolbar}/>
    {children}
  </ListShell>
}

function PublicBrowse({ onReady, api, Thread, PublicRooms, RoomRows, inviteLink, service }) {
  const [accountAction,showAccount]=useState(service?.props?.view.deletion?'withdraw':'')
  const [returnTab,setReturnTab]=useState(page)
  const [reading,setReading]=useState(false)
  const [drafts]=useState(()=>service?.drafts ?? new Map())
  const [compose,setCompose]=useState(0)
  const [canDM,setCanDM]=useState(false)
  const Credentials=service?.credentials
  const Inbox=service?.inbox || ((!Credentials || service.props.view.browserGuestDM) && BrowserDM)
  const [place,setPlace] = useState(roomFilter)
  const filters=useRef({})
  const [guestTarget,setGuestTarget] = useState(null)
  const [directory, setRows] = useState(null)
  const { observe, merge } = usePeerStatus(directory, api)
  const rows = service?.rooms ?? directory?.map(merge)
  const [editing, setEditing] = useState(null)
  const [localHost,setLocalHost]=useState(null)
  const [guestCreation, setCanCreate] = useState(false)
  const canCreate = service?.create ?? guestCreation
  const [error, setError] = useState(false)
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState('popular')
  const [hash, setHash] = useState(atRoom()?location.pathname:location.hash)
  const privateRows=service?.privateRooms || []
  const privateView=hash.startsWith('#private/')
  const room=(privateView?privateRows:rows)?.find(r=>r.address===hash)
  const joining=!!Credentials && /^#join(?:=|$)/.test(hash)
  const [login, setLogin] = useState(
    !Credentials && (history.state?.login || !!inviteLink || new URLSearchParams(location.search).get('auth') === 'failed' || (!!settingsRoute() && settingsRoute() !== 'settings')),
  )
  const version = useRef(0)
  const progress = useListRefreshProgress()
  const peerSnapshot = usePeerSnapshot()
  const inRoom = hash.startsWith('/n/') || rows?.some(r=>r.address===hash)
  const tab = privateView ? 'rooms' : inRoom ? returnTab : page()==='rooms' ? 'rooms' : page()==='dm' ? 'dm' : 'public'
  const mine = tab==='rooms'
  useRefreshOnReturn(inRoom, !login && !editing, load)
  useActivityRefresh(sort, !service?.refresh && !login && !editing && !inRoom && !!rows, () => load(true), true)
  async function load(background = false) {
    if (service?.refresh) return service.refresh(true)
    const seq = ++version.current
    const finish = progress.begin()
    try {
      const [local, remote, policy, membership] = await Promise.all([
        api('browse'), peers(api).catch(() => null), api('guest-rooms').catch(() => null),
        browserRooms().catch(() => () => null),
      ])
      if (seq !== version.current) return
      setLocalHost(displayHost(policy?.host))
      setCanCreate(policy?.enabled === true && !!policy.host?.id)
      setRows([...local.map(r => displayRoom(r, policy?.host)), ...peerSnapshot.resolve(remote)].map(room => {
        const role = membership(room)
        return { ...room, owned: role==='owner', savedGuest: !!role }
      }))
      setError(false)
    } catch {
      if (seq !== version.current || background === true) return
      setRows(null)
      setError(true)
    } finally {
      finish()
    }
  }
  useEffect(() => {
    if(!service?.refresh)load()
    const change = () => {
      showAccount('')
      setReading(false)
      normalizeRoute()
      setEditing(null)
      setGuestTarget(null)
      setQuery('')
      const target=page()
      const filter=roomFilter() || filters.current[target] || ''
      if (filter && location.hash==='#'+target && !atRoom())
        history.replaceState(null,'',filteredRooms(target,filter))
      setPlace(filter)
      setHash(atRoom()?location.pathname:location.hash)
      setLogin(!Credentials && (!!history.state?.login || (!!settingsRoute() && settingsRoute() !== 'settings')))
    }
    window.addEventListener('hashchange', change)
    window.addEventListener('popstate', change)
    return () => {
      window.removeEventListener('hashchange', change)
      window.removeEventListener('popstate', change)
    }
  }, [])
  const ask = () => openLogin(false)
  function openLogin(join, participant) {
    if (Credentials) return showAccount('login')
    history.pushState({ login: true, join, participant, transfer: !!room?.owned }, '', location.href)
    setLogin(true)
  }
  const back = (key = place, target = tab) => {
    const hash = filteredRooms(target,key)
    history.replaceState(null,'','/'+location.search+hash)
    filters.current[target]=key
    setPlace(key)
    setHash(hash)
    setLogin(false)
    if (!inRoom && target !== tab) load()
    setReturnTab(target)
  }
  useLayoutEffect(() => {
    if (login || rows) onReady(true)
  }, [login, rows, onReady])
  const loginDM = !Inbox && (hash==='#guest-dm' || hash==='#dm')
  const preferences = () => {
    showAccount('')
    setLogin(false)
    if (history.state?.login) history.replaceState(null,'',location.href)
    setReturnTab(tab)
    location.hash='settings'
  }
  const enable=()=>{setEditing(null);back('','dm')}
  const groupProps=service?.groups && {groups:service.groups,ready:service.ready,enable:service.enablePrivate,t:service.props.t}
  const accountDialog = joining && service.account ?
    <InvitationDialog {...groupProps} initial={hash.startsWith('#join=')?hash.slice(6):''} close={()=>back('','rooms')}/>
    : Credentials ? (accountAction || joining) && <Credentials {...service.props} mark={service.brand?.mark} mode={accountAction || 'login'} dm={loginDM}
    onSuccess={()=>showAccount('')} close={()=>{service.props.cancelReview?.();return joining?back('','public'):showAccount('')}} preferences={hash!=='#settings' && preferences}/>
    : login && <GoogleLogin api={api} inviteLink={inviteLink} dm={loginDM ? 'inbox' : undefined}
      preferences={hash!=='#settings' && preferences}
      cancel={()=>history.state?.login ? history.back() : back('','public')}/>
  if(hash==='#settings') return <>
    <BrowserSettings {...service?.props} show={service?.account ? showAccount : ask} back={()=>back('',returnTab)}/>{accountDialog}
  </>
  const ownerLabel=service?.account ? ui('所有者','Owner') : ui('ゲスト所有','Your guest room')
  if (!rows && !error) return accountDialog || <Loading label={ui('公開ルームを読み込んでいます…', 'Loading public rooms…')} />
  const listing = mine ? [...(rows || []).filter(r=>r.savedGuest),...privateRows] : rows || []
  const inventory = publicInventory(!mine && localHost ? [localHost] : [], listing)
  const hosts = service?.hosts ? new Map(service.hosts) : locations(inventory, listing, room, false)
  if (service?.hosts) {
    if(mine && privateRows.length && !hosts.has(privateRows[0].host.id))
      hosts.set(privateRows[0].host.id,{...privateRows[0].host,type:ui('自分のホスト','My host')})
    for (const [id,h] of hosts) {
      const count=listing.filter(r=>r.host.id===id).length
      if(!count && id!==place) hosts.delete(id)
      else hosts.set(id,{...h,count})
    }
    if(place && !hosts.has(place) && /^[a-f0-9]{32}$/.test(place))
      hosts.set(place,{id:place,name:'CLI · '+place.slice(0,8),count:0,publisherId:place,type:ui('他のサーバー','Other server')})
  }
  function choose(kind) {
    if(kind==='join'){setEditing(null);location.hash='join'}
    else if(kind==='dm'){enable();setCompose(-1)}
    else {
      service.loadPrivate(kind==='invite')
      setEditing({...editing,kind})
    }
  }
  const kinds=service?.replicaCreator ?
    [...(service.create?['public']:[]),'replica','invite','dm','join'] : undefined
  const editor = editing && (editing.kind==='replica' ?
    service?.replicaCreator && <ReplicaCreate choose={choose} kinds={kinds} creator={service.replicaCreator}
      close={()=>setEditing(null)} saved={async id=>{
        await load()
        setEditing(null)
        setReturnTab(tab)
        location.hash=id
      }}/> : editing.kind==='invite' ?
    <CreatePrivate kinds={kinds} {...groupProps} host={editing.host} hosts={hosts} close={()=>{service.loadPrivate(false);setEditing(null)}}
      choose={choose} saved={async id=>{await load();setEditing(null);location.hash='private/'+id}}/> :
    <GuestEditor kinds={kinds} choose={service?.account && !editing.room ? choose : null} api={api} {...editing} hosts={hosts} close={() => setEditing(null)}
    create={service?.create} rename={service?.rename} signedIn={!!service?.account}
    login={!service?.account && (!Credentials || !editing.room) && (() => { setEditing(null); ask() })}
    join={()=>{setEditing(null);if(Credentials)location.hash='join';else openLogin(true)}}
    saved={async id => {
      await load()
      setEditing(null)
      const address = id.startsWith('/') ? id : '#'+id
      setReturnTab(tab)
      history.pushState({tab},'',address.startsWith('#') ? address : address+location.search); setHash(address)
    }} />)
  const nav = <NavigationPlacement current={tab} readingRoom={!!room} />
  const scope = hosts.get(place)
  function enter(rid) {
    const target = listing.find(r => r.id === rid)
    setReturnTab(tab)
    history.pushState({tab}, '', target.address.startsWith('#') ? target.address : target.address + location.search)
    setHash(target.address)
  }
  const chooseHost = key => back(key)
  const path = room && <HostPath hosts={hosts} rooms={listing.filter(r => !r.offline)} enter={enter}
    room={room} choose={key => { setQuery(''); back(key) }}/>
  const matches = listing
    .filter(r=>!r.origin || !r.offline)
    .filter(r => matchesRoom(r, query, hostName(r)))
    .map((r) => ({
      ...r,
      available: !r.offline,
      href: r.tenant ? r.address+location.search : r.address,
      accessLabel: r.origin
        ? r.accessLabel
        : r.owned ? ownerLabel : r.accessLabel ?? (r.guests ? 'ゲスト参加可' : ui('閲覧のみ', 'Read only')),
    }))
  const shown = scope ? matches.filter(r => r.host.id === scope.id) : matches
  orderPublicRooms(shown, mine ? 'latest' : sort)
  const startRoom = (canCreate || service?.replicaCreator)
    ? ()=>setEditing({host:service?.placement ?? localHost,kind:canCreate?'public':'replica'}) : !Credentials ? ask : null
  const header=<ApplicationHeader brand={service?.brand} tab={tab} login={ask}
    home={()=>{setQuery('');setSort('popular');back('','public')}}
    account={service?.account && {actions:['settings','logout'],show:name=>{
      if(name==='settings'){setReturnTab(tab);location.hash='settings'}
      else showAccount(name)
    }}}
    startRoom={tab==='dm' ? canDM && (()=>setCompose(n=>n+1)) : startRoom}/>
  if (tab==='dm' && Inbox) return <NavigationShell>
    <div className={'app-shell with-primary-nav independent-dm ' + (reading ? 'reading-room' : 'room-list-page')}>
      <NavigationPlacement current="dm" readingRoom={reading}/>
      {!reading && <div className="app-bar list-bar">{header}</div>}
      <Inbox {...service?.props} local={!!Credentials} {...{Thread,setReading,compose,setCanDM}} onComposed={()=>setCompose(0)}/>
    </div>{accountDialog}
  </NavigationShell>
  const locked = loginDM || (mine && service?.memberships===false)
  if (locked) return <NavigationShell>
    <ListShell inbox nav={<NavigationPlacement current={loginDM?'dm':'rooms'}/>} header={header}>
      <DirectoryToolbar tab={loginDM?'dm':'rooms'} searchable={false}/>
      <EmptyState icon={MessageCircle}
        text={loginDM ? ui('DMを使うにはログイン','Sign in to use DMs') : ui('ログインして参加','Sign in to join')}>
        <GlassButton flat className="primary-button" onClick={ask}>{ui('ログイン','Sign in')}</GlassButton>
      </EmptyState>
    </ListShell>{accountDialog}
  </NavigationShell>
  if (room?.kind==='invite' && service?.groups) return <NavigationShell>
    <div className="app-shell with-primary-nav reading-room">{nav}
      <PrivateThread key={room.id} {...groupProps} {...{room,path,Thread}} refresh={service.refresh} back={()=>back('','rooms')}/>
    </div>
  </NavigationShell>
  if (room && service?.thread) return <NavigationShell>
    <div className="app-shell with-primary-nav reading-room" data-replica={room.source==='replica'||undefined}>{nav}
      <MemberThread key={room.permit ? room.id+'/'+room.permit : room.id} {...{room,path,Thread,drafts}} actions={service.thread(room)}
        login={!service.account && ask} edit={()=>setEditing({room})} back={()=>back()}/>
    </div>{editor}{accountDialog}
  </NavigationShell>
  // The thread already polls history. Refresh its policy even if the directory is stale.
  function updatePolicy({ hostGuests, guests }) {
    if (typeof hostGuests !== 'boolean' || typeof guests !== 'boolean') return
    const allowed = hostGuests && guests
    setRows((current) => {
      const entry = current?.find((r) => r.id === room.id)
      if (!entry || (entry.hostGuests === hostGuests && entry.guests === allowed)) return current
      return current.map((r) => r === entry ? { ...r, hostGuests, guests: allowed } : r)
    })
  }
  if (room?.origin) return <NavigationShell>
    <div className="app-shell with-primary-nav reading-room">{nav}
      <FederatedRoom observe={observe} path={path} key={room.id} room={room} Thread={Thread} api={api} back={()=>back()} login={ask} updatePolicy={updatePolicy}/>
    </div>
    {accountDialog}
  </NavigationShell>
  if (room) {
    const stage = {
      ...publicThread(api, room, path, updatePolicy),
      agentDM: setGuestTarget,
      loginDM: sequence => openLogin(false, { room: room.id, sequence }),
      members: ask,
      settings: <RoomActions room={room} onSettings={room.owned && room.guests ? () => setEditing({ room }) : ask}/>,
      readOnly: (
        <div className="guest-join">
          {room.hostGuests === false && <small>このホストではゲスト参加を受け付けていません。</small>}
          <JoinActions label={ui('ログインして参加', 'Sign in to join')} onJoin={ask} />
        </div>
      ),
    }
    const thread = (
      <NavigationShell>
        <div className="app-shell with-primary-nav reading-room">
          {nav}
          {editor}
          {room.guests ? <GuestThread key={room.id} room={room} api={api} Thread={Thread} stage={stage} back={()=>back()}/> : <Thread key={room.id} id={room.id} draft="" stage={stage} back={()=>back()} />}
        </div>
      </NavigationShell>
    )
    return <>
      {thread}
      {accountDialog}
      {guestTarget && <GoogleLogin api={api} dm={guestTarget} cancel={()=>setGuestTarget(null)}/>}
    </>
  }
  return (
    <NavigationShell>

      {editor}
      {accountDialog}
      <DirectoryPage {...{nav,header,tab,load}} refreshing={progress.refreshing}
        toolbar={{query,setQuery,hosts,matches,chooseHost,api,sort,setSort,host:scope,publicOnly:true,count:shown.length}}>
        {service && /^#(?:fed-cli-|stage-|replica-)/.test(hash) && <p className="independent-note" role="status">{ui('ルームに接続できません。','Room unavailable.')}</p>}
        {mine && service?.account && <GuestTransfers rooms={service.rooms} transfers={service.props.view.transfers || []}
          name={'@'+service.account.username} transfer={service.transfer} onClaim={()=>service.refresh(true)}/>}
        {!error && peerSnapshot.warning}
        {mine && service?.props?.view?.groupsUnavailable && <p role="alert">一覧を取得できません。</p>}
        {service?.props?.view?.replicaUnavailable && <p role="status">{authText(
          '複製ルームを確認できません。','Replicated rooms are unavailable.','无法加载多服务器房间。')}</p>}
        {error ? (
          <p role="alert">
            一覧を取得できません。
            <button className="text-button" onClick={load}>
              再試行
            </button>
          </p>
        ) : !shown.length ? (
          <EmptyRooms tab={scope ? 'host' : mine ? 'rooms' : 'public'} query={query}>
            {mine ? <GlassButton className="primary-button" onClick={()=>{location.hash='public'}}>
              {ui('公開ルームを探す','Explore public rooms')}
            </GlassButton> : startRoom && <GlassButton className="primary-button" onClick={startRoom}>
              {service?.account ? ui('ルームを作成','Create room') : canCreate ? 'ゲストとしてルームを作成' : ui('ログインしてルームを作成', 'Sign in to create a room')}
            </GlassButton>}
          </EmptyRooms>
        ) : null}
        {!error && (mine ? (
          <RoomRows id="rooms" open={enter} rooms={distinguish(shown, r=>JSON.stringify([r.name,hostName(r)])).map(r=>({
            ...r, preview: <OverflowText name={hostName(r)}/>,
            label: r.kind==='invite' ? '招待制 · E2EE' : r.owned ? ownerLabel : service?.account ? ui('参加中','Joined')
              : r.guests || r.relay ? ui('ゲスト参加中','Joined as guest') : ui('閲覧のみ','Read only'),
          }))}/>
        ) : (
          <DirectoryRooms PublicRooms={PublicRooms} id="rooms"
            rooms={shown}
            open={enter}
            query={query}
            setQuery={setQuery}
          />
        ))}
      </DirectoryPage>
    </NavigationShell>
  )
}

export function Stage({directory, ...props}) {
  if (directory) return <PublicBrowse key={directory.key} {...props} api={undefined} service={directory}/>
  return <AccountSession {...props}/>
}

function AccountSession({ onReady, federation, google, accountClosure, api, sid, slot, Thread, PublicRooms, RoomRows }) {
  const [signedOut, setSignedOut] = useState(false)
  const [home, setHome] = useState(null)
  const [preview, setPreview] = useState(null)
  const { observe, merge } = usePeerStatus(signedOut ? null : home?.remote, api)
  // Remember only directory IDs in this tab. Posting still requires remote authorization.
  const [peerList, setPeerList] = useState(null)
  const joinedPeers = peerList?.ids ?? new Set()
  const peerKey = home?.me && sid + '.peers.' + home.me.id
  useLayoutEffect(() => {
    if (!peerKey) return
    let ids = new Set()
    try { ids = new Set(JSON.parse(sessionStorage.getItem(peerKey) || '[]')) } catch {}
    setPeerList({ key: peerKey, ids })
  }, [peerKey])
  useEffect(() => {
    if (!peerList || peerList.key !== peerKey) return
    try { sessionStorage.setItem(peerKey, JSON.stringify([...peerList.ids])) } catch {}
  }, [peerList, peerKey])
  function updatePeerMembership(rid, joined) {
    setPeerList(current => {
      if (current?.key !== peerKey || current.ids.has(rid) === joined) return current
      const next = new Set(current.ids)
      if (joined) next.add(rid)
      else next.delete(rid)
      return { key: peerKey, ids: next }
    })
  }
  const resultRows=useRef([])
  const [requestedTab, setTab] = useState(page)
  const [destination, setDestination] = useState('')
  const [serverId, setServerId] = useState(roomFilter)
  const [id, setId] = useState(null)
  const [drafts, setDrafts] = useState({})
  const [query, setQuery] = useState('')
  const [inviteLink] = useState(
    () =>
      location.hash.match(/^#join=(r_[\w-]{43}\.[0-9a-f-]{72})$/)?.[1] ||
      sessionStorage.getItem('pending-invite') ||
      '',
  )
  const [invitePeer,setInvitePeer]=useState('')
  useEffect(()=>setInvitePeer(''),[id])
  const [paymentReturn] = useState(() => new URLSearchParams(location.search).get('payments'))
  const [panel, setPanel] = useState(inviteLink || sessionStorage.getItem('pending-join') ? 'join' : settingsRoute())
  useEffect(() => {
    if (panel !== 'join') setPreview(null)
  }, [panel])
  useEffect(()=>{
    if(new URLSearchParams(location.search).has('notifications')) {
      history.replaceState({},'',location.pathname)
      show('notifications')
    }
    if(new URLSearchParams(location.search).has('payments')) {
      history.replaceState({},'',location.pathname)
      show('payments')
    }
  },[])
  const [guest, setGuest] = useState(null)
  const overview = panel === 'settings' || (panel === 'logout' && settingsRoute() === 'settings')
  const settingsOpen = isPage(panel) || overview
  useEffect(() => {
    function restore() {
      setPanel(settingsRoute())
      const y = history.state?.stageScroll
      if (typeof y === 'number')
        requestAnimationFrame(() => {
          const section = document.querySelector('.room-list-page, .discovery-shell, .settings-page')
          if (section) section.scrollTop = y
        })
      setCopy('')
      setNotice('')
      setProblem('')
      confirmAction(null)
    }
    window.addEventListener('popstate', restore)
    return () => window.removeEventListener('popstate', restore)
  }, [])
  const [hookId, setHookId] = useState('')
  const [sort, setSort] = useState('popular')
  const cancel = useRef(null)
  const [resumeProfile,setResumeProfile] = useState(null)
  const [dmTarget,setDmTarget] = useState('')
  const [kind, setKind] = useState('public')
  const [notice, setNotice] = useState('')
  const [problem, setProblem] = useState('')
  const [confirmation, confirmAction] = useState(null)
  function confirmRun(question, fn, label) {
    confirmAction({ question, fn, label })
  }
  const [pinSession, setPinSession] = useState(null)
  const [viewerPIN, setViewerPIN] = useState(false)
  useEffect(() => { if (panel !== 'agents' && panel !== 'security') setViewerPIN(false) }, [panel])
  const [backupError, setBackupError] = useState('')
  const [busy, setBusy] = useState(false)
  const [copy, setCopy] = useState('')
  const [revision, refresh] = useState(0)
  const version = useRef(0)
  const progress = useListRefreshProgress()
  const peerSnapshot = usePeerSnapshot()
  async function load() {
    const seq = ++version.current
    const finish = progress.begin()
    try {
      const [result, peersResult] = await Promise.all([api('home'), federation ? peers(api).catch(() => null) : []])
      if (result.archives?.length && seq === version.current) {
        result.unlocked = await hasBackupKey(api, result).catch(() => false)
      }
      if (seq === version.current) {
        // A hibernating host can finish an older request during release propagation.
        const remote = peerSnapshot.resolve(peersResult)
        if (result.unlocked) {
          syncLinkedDMs(api,result).catch(()=>setBackupError('DMの端末同期に失敗しました。設定から鍵と履歴を再度復元してください。'))
          if (result.rows.some(r=>(r.guestDM || r.intro) && r.owner && r.pending.length))
            finishGuestRequests(api,result).catch(()=>setProblem('DMの鍵を更新できません。再読み込みしてください。'))
        }
        resultRows.current=[...result.rows,...remote]
        if(atRoom()) {
          const opened=resultRows.current.find(r=>r.address===location.pathname)
          setId(opened?.id || null)
          if(opened && opened.kind!=='public') setTab(opened.kind==='dm' ? 'dm' : 'rooms')
          if(!opened) history.replaceState(null,'','/'+location.search+'#'+page())
        }
        const localRoom = r => displayRoom(r, result.host)
        setHome({ hooks: [], reports: [], inquiries: [], deliveries: [], remote, ...result,
          rows: result.rows.map(localRoom),
          hosted: result.hosted?.map(localRoom),
          invites: result.invites.map(localRoom),
        })
        refresh((n) => n + 1)
      }
      return result
    } finally {
      finish()
    }
  }
  useRefreshOnReturn(!!id, !signedOut && !settingsOpen, () =>
    load().catch(() => setProblem('更新できません。再読み込みしてください。')))
  useActivityRefresh(requestedTab === 'public' ? sort : 'latest', !!home && !signedOut && !id && !panel, load)
  useEffect(() => {
    if (signedOut) return
    function end() {
      if (google) {
        setHome(null)
        setSignedOut(true)
      }
    }
    const sessions = google ? new BroadcastChannel('room-account') : null
    if (sessions) sessions.onmessage = end
    window.addEventListener('room-session-ended', end)
    let ended = false,
      socket,
      retry
    function connect() {
      if (ended) return
      socket = new WebSocket(location.origin.replace(/^http/, 'ws') + '/live' + slot)
      socket.onmessage = () => load().catch(() => setProblem('更新できません。再読み込みしてください。'))
      socket.onclose = () => {
        if (!ended) retry = setTimeout(connect, 5000)
      }
    }
    async function start() {
      normalizeRoute()
      if (inviteLink) history.replaceState(null, '', location.pathname + location.search)
      const provider = new URLSearchParams(location.search).get('signin')
      if (!slot && ['tiktok', 'chatgpt'].includes(provider)) {
        history.replaceState(null, '', location.pathname)
        location.assign(await api('signin/' + provider))
        return
      }
      await navigator.locks.request('login:' + sid, async () =>
        sessionStorage.setItem(sid, await meshLogin(api)),
      )
      sessionStorage.removeItem('pending-invite')
      sessionStorage.removeItem('pending-join')
      const dm = sessionStorage.getItem('pending-dm')
      sessionStorage.removeItem('pending-dm')
      if (dm === 'inbox') navigate('#dm')
      const resume = sessionStorage.getItem('pending-peer')
      if(resume && /^\/n\/n_[\w-]{43}\/h\/h_[\w-]{43}\/r\/r_[\w-]{43}$/.test(resume)){
        history.replaceState(null,'',resume+location.search)
        sessionStorage.removeItem('pending-peer')
      }
      const initial = await load()
      const pendingAddress=dm?.startsWith('@') && dmAddress(dm)
      if (pendingAddress) {
        const existing = initial.rows.find(r=>r.kind==='dm' && !r.closed && r.partnerAddress===pendingAddress)
        if (existing && initial.unlocked) {
          history.pushState({tab:'dm'},'',existing.address+location.search)
          setTab('dm')
          setId(existing.id)
        } else {
          setDmTarget(pendingAddress)
          setPanel(initial.invites.some(i=>i.partnerAddress===pendingAddress) ? 'acceptDM' : 'composeDM')
        }
      }
      const target=sessionStorage.getItem('pending-profile')
      if (target) {
        sessionStorage.removeItem('pending-profile')
        try {
          const {room,sequence}=JSON.parse(target)
          const rid=await api('resume-profile',{room})
          if (!rid) throw Error()
          setResumeProfile({rid,sequence})
          enter(rid)
        } catch { setProblem('ログインしたアカウントからこの投稿を確認できません。') }
      }
      connect()
    }
    start().catch(() => setProblem('セッションを確認できません。Cookieを有効にして再読み込みしてください。'))
    const timer = setInterval(() => load().catch(() => {}), 60000)
    const change = () => {
      normalizeRoute()
      if (settingsRoute()) return
      setGuest(null)
      setTab(page())
      setServerId(roomFilter())
      setId(atRoom()?[...resultRows.current].find(r=>r.address===location.pathname)?.id:null)
      setQuery('')
      sessionStorage.removeItem(sid + '.room')
    }
    window.addEventListener('hashchange', change)
    window.addEventListener('popstate', change)
    return () => {
      sessions?.close()
      window.removeEventListener('room-session-ended', end)
      ended = true
      socket?.close()
      clearTimeout(retry)
      clearInterval(timer)
      window.removeEventListener('hashchange', change)
      window.removeEventListener('popstate', change)
    }
  }, [signedOut])
  useLayoutEffect(() => {
    if (home) onReady(true)
  }, [home, onReady])
  if (signedOut) return <PublicBrowse onReady={onReady} api={api} inviteLink={inviteLink} Thread={Thread} PublicRooms={PublicRooms} RoomRows={RoomRows} />
  if (!home) return problem
    ? <StartupFailure message={problem} />
    : <Loading label={ui('本人確認中', 'Checking your session')} />
  const remoteRooms = home.remote.map(merge).map(r=>({...r,
    label: r.accessLabel || ui('公開ルーム','Public room'),
    preview: <OverflowText name={hostName(r)}/>,
  }))
  const external = remoteRooms.find(r=>r.id===id)
  const { profile, me, devices, invites } = home
  const notify = home.hooks.find((h) => h.id === hookId) || {
    url: home.hook,
    paused: home.paused,
    deliveries: home.deliveries,
  }
  const recipient = profile.agents.find((a) => a.id === hookId)?.name || profile.name
  const agentNames = new Map(profile.agents.map((a) => [a.id, agentPath(profile.name, a.name)]))
  const partners = new Map()
  for (const r of home.rows) {
    if (!r.partner) continue
    for (const member of [...r.members, ...r.pending]) {
      if (member !== (r.self || me.id)) partners.set(member, r)
    }
  }
  const author = (d) =>
    (partners.has(d) && usernameLabel(partners.get(d).partnerAddress)) ||
    devices.find((x) => x.id === d)?.name ||
    agentNames.get(d) ||
    (d?.startsWith('guest-') ? 'ゲストAI' : '登録端末')
  const deviceIds = new Set(devices.map(d=>d.id))
  const agentPhotos = new Map(profile.agents.map(a=>[a.id,a.avatar]))
  function memberInfo({id,name,guest,agent,handle,username}) {
    if (agent) return {name,agent:true,username:agentName({username,handle}),handle:handle && '@'+handle}
    if (guest) return {name,guest:true}
    const partner=partners.get(id)
    const partnerName=localName(partner?.partnerAddress,domain)
    if (id?.startsWith('g_')) return {
      id,name:usernameLabel(partner?.partnerAddress),username:partnerName,
      guest:!partner?.agentHandle,agent:!!partner?.agentHandle,handle:partner?.agentHandle,
    }
    const account = id === home.accountRef
    const device = deviceIds.has(id)
    return {
      id, name:account ? profile.name : name || author(id),
      mine:account || id===me.id, username:account||device?home.username:username||partnerName, device, agent:agentNames.has(id),
      bio:account || device ? (profile.bioPublic ? profile.bio : '') : undefined,
      handle:account || device ? home.dmHandle : partner?.partner,
      photo:account || device ? profile.photo : agentPhotos.get(id),
    }
  }
  function roomFaces(r) {
    const own = r.guestCreated ? home.accountRef : r.self || me.id
    const peer = r.otherMember || (r.kind!=='public' && r.members.find(id=>id!==own))
    const other = peer && memberInfo(typeof peer==='string' ? {id:peer} : peer)
    if (r.kind==='dm') return [other]
    return [r.connected ? memberInfo({id:own}) : undefined, other]
  }
  const rooms = home.rows.map((r) => ({
    ...r,
    faces: roomFaces(r),
    ...(r.kind==='dm' ? dmRow(r,{
      api,me:me.id,blocked:profile.blocked,
    }) : {
      preview:r.host ? <OverflowText name={[hostName(r), r.preview || r.description].filter(Boolean).join(' · ')}/> : r.preview,
      name:r.name,
      label:r.kind==='public' ? ui('公開ルーム', 'Public rooms') : '招待制 · E2EE',
    }),
    human_count: r.people - r.members.filter(d=>agentNames.has(d)).length,
    agent_count: r.members.filter(d=>agentNames.has(d)).length,
    message_count: r.last,
    accessLabel:
      r.guests || (!r.guestCreated && r.hostGuests !== false && r.mode === 'anonymous')
        ? ui('ゲスト参加可', 'Guests welcome')
        : ui('参加には登録が必要', 'Sign in to participate'),
    available: true, href:r.address,
  }))
  const room = rooms.find((r) => r.id === id)
  const sealed = room && room.kind !== 'public'
  const roomReports = room?.owner && room.kind==='public'
    ? home.reports.filter(item=>item.room===room.id) : null
  function show(next = '', fromAccountMenu = false) {
    confirmAction(null)
    if (isPage(next) && next !== settingsRoute()) {
      const section = document.querySelector('.room-list-page, .discovery-shell, .settings-page')
      history.replaceState(
        { ...history.state, stageScroll: section?.scrollTop || window.scrollY },
        '',
        location.href,
      )
      const base = '/' + location.search
      // Only settings shortcuts add the overview to the back stack.
      if (fromAccountMenu && next !== 'settings' && next !== 'notifications')
        history.pushState({ settingsPage: 'settings' }, '', base + settingsHash('settings'))
      history.pushState({ settingsPage: next }, '', base + settingsHash(next))
    }
    setPanel(next)
    setProblem('')
    setNotice('')
    setCopy('')
  }
  function closePanel() {
    if (panel==='reports' && roomReports) return show('room')
    if (!settingsOpen) return show()
    if (history.state?.settingsPage === panel) return history.back()
    // A copied settings URL has no in-app parent in the browser history.
    if (panel === 'settings' || panel === 'notifications') return navigate('#public')
    history.replaceState(null, '', '/' + location.search + '#settings')
    show('settings')
  }
  function navigate(hash, keepQuery = false) {
    setResumeProfile(null)
    history.replaceState(null,'','/'+location.search+hash)
    setTab(page())
    setServerId(roomFilter())
    if (!keepQuery) setQuery('')
    setGuest(null)
    setId(null)
    sessionStorage.removeItem(sid + '.room')
    show()
  }
  async function run(fn, message) {
    if (busy) return
    setBusy(true)
    setProblem('')
    setNotice('')
    try {
      await fn()
      await load()
      if (message) setNotice(message)
    } catch (e) {
      if (e.name === 'DataCloneError' || e.name === 'QuotaExceededError') {
        setProblem('このブラウザでは暗号鍵を保存できません。保存設定や空き容量を確認するか、別のブラウザをお試しください。')
        return
      }
      setProblem(
        e.message.startsWith('画像') || e.message===unavailableDM
          ? e.message
          : e.message === '409'
            ? '他の端末で更新されています。開き直してください。'
            : e.message === '403'
              ? '権限または招待の有効期限を確認してください。'
              : '処理できません。入力内容と接続を確認してください。',
      )
    } finally {
      setBusy(false)
    }
  }
  const form = (fn) => (e) => {
    e.preventDefault()
    const data = Object.fromEntries(new FormData(e.currentTarget))
    run(
      () => fn(data),
      panel === 'join' ? 'リンクを確認しました。招待制の場合は承認をお待ちください。'
        : panel === 'create' && kind === 'dm' ? '' : '保存しました。',
    )
  }
  function syncBackup() {
    if (home.archives?.length)
      refreshArchive(api, me.id, rooms, home.archives)
        .then(() => setBackupError(''))
        .catch(() =>
          setBackupError('バックアップの更新に失敗しました。端末データを消さずに設定を確認してください。'),
        )
  }
  const secure = async (action, args) => {
    // Another device may have appended a message or joined between our read
    // and send. Only retry a definite ordering conflict, keeping the same ID.
    for (let attempt=0; ; attempt++) {
      try {
        const result = await privateRoom(api, me.id, room, action, args)
        syncBackup()
        return result
      } catch(error) {
        if (error.message!=='409' || room.kind!=='dm' || action!=='post' ||
            !args?.ID || args.payment || attempt>=2) throw error
      }
    }
  }
  function enter(rid,address) {
    setGuest(null)
    setId(rid)
    const target=address || resultRows.current.find(r=>r.id===rid)?.address || creationHost().path+'/r/'+rid
    history.pushState({tab},'',target+location.search)
    show()
  }
  function join(rid) {
    run(async () => {
      if (!rooms.find((r) => r.id === rid)?.connected) await api('discover/' + rid)
      enter(rid)
    })
  }
  function creationHost() {
    // Exploring another host never changes the destination of a write.
    return kind==='public' && destination ? destinations.find(h => h.id===destination) || home.host : home.host
  }
  async function create(data) {
    const target = creationHost()
    if (kind==='public' && destination && target.id !== destination) throw Error('403')
    const body = { ...data, kind, host: target.id }
    if (kind==='dm') {
      body.partner=dmAddress(data.partner)
      if (!body.partner || body.partner===home.address) throw Error(unavailableDM)
    }
    const rid = await (kind==='dm' ? beginNamedDM(api,me.id,body).then(row=>row.id) : api('create',body)).catch(error => {
      if (kind === 'dm' && ['400', '404'].includes(error.message))
        throw Error(unavailableDM)
      throw error
    })
    if (kind==='invite')
      await privateRoom(api, me.id, { id: rid, owner: true, members: [me.id], last: 0 }, 'sync')

    enter(rid)
    if (kind === 'invite') show('room')
  }
  function request(rid, code) {
    return privateRoom(api, me.id, { id: rid, owner: false }, 'request', { code })
  }
  function control(device, action) {
    return run(
      () => secure(action, { device }),
      action === 'approve' ? '端末を承認しました。' : '端末を失効しました。',
    )
  }
  const guestLabel = ui('ゲスト参加を受け付ける', 'Allow guests')
  const guestPolicy = home.hosted && typeof home.hostGuests === 'boolean' && (
    <label className="settings-row host-guest-policy">
      <span className="settings-row-icon" aria-hidden="true"><UsersRound size={19} /></span>
      <span className="settings-row-text">
        <strong>{guestLabel}</strong>
        <small id="host-guest-help">
          {home.hostGuests
            ? ui('ゲスト参加を許可した公開ルームで参加・投稿できます。', 'Guests can join and post in public rooms that allow them.')
            : ui('このホストの全ルームでゲストの参加・投稿を停止しています。', 'Guests cannot join or post in any room on this host.')}
        </small>
      </span>

      <input type="checkbox" className="guest-toggle" role="switch" aria-label={guestLabel}
        aria-describedby="host-guest-help" checked={home.hostGuests} disabled={busy}
        onChange={(e) => {
          const enabled = e.currentTarget.checked
          run(() => api('host-guests', { enabled }))
        }} />
    </label>
  )
  const tab = room?.kind==='dm' ? 'dm' : requestedTab
  const roomUnread=rooms.reduce((sum,r)=>r.kind==='dm'?sum:sum+(r.unread||0),0)
  const dmUnread=home.unlocked ? rooms.reduce((sum,r)=>r.kind==='dm'?sum+(r.unread||0):sum,0) : 0
  const nav = <NavigationPlacement current={tab} roomUnread={roomUnread} dmUnread={dmUnread} readingRoom={!!room} />
  const servers = serverInventory(rooms.filter(r=>r.kind!=='dm'), home.hosted,displayHost(home.host))
  for (const h of home.managed || []) if (!servers.has(h.id)) servers.set(h.id,{...h,rows:new Map()})
  const destinations = [displayHost(home.host), ...(home.managed || []).filter(h => h.local && h.id!==home.host.id)]
  const remoteChoices = tab==='public' ? remoteRooms : remoteRooms.filter(r=>joinedPeers.has(r.id) || r.id===external?.id)
  const directory = tab === 'dm' ? rooms.filter(r=>r.kind==='dm') : tab === 'public'
    ? [...rooms, ...remoteRooms].filter(r => r.kind === 'public' && r.listed)
    : [...rooms.filter(r => r.connected && r.kind!=='dm'), ...remoteChoices]
  const inventory = tab === 'public' ? publicInventory(servers.values(), directory) : servers
  const hosts = locations(inventory, remoteChoices, external, !!guestPolicy)
  const filter = tab!=='dm' ? hosts.get(serverId) : null
  const visible = r => !r.origin || !r.offline || (tab === 'rooms' && r.mesh && joinedPeers.has(r.id))
  const currentHost = external?.host.id || room?.host.id || filter?.id
  const hostRows = inventory.get(currentHost)?.rows || hosts.get(currentHost)?.rows
  const selectable = hostRows ? [...hostRows.values()].filter(r => !r.disabled && visible(r)) : []
  const chooseHost = key => navigate(filteredRooms(tab,key), true)
  const path = tab==='dm' && room ? <strong className="dm-title" dir="ltr">{usernameLabel(room.partnerAddress)}</strong>
    : (external || room) && <HostPath hosts={hosts} rooms={selectable} enter={enter} room={external || room}
        choose={key=>navigate(filteredRooms(tab,key))}/>
  const listHash = filteredRooms(tab,filter?.id)
  if (external && !settingsOpen) return <NavigationShell>
    <div className="app-shell with-primary-nav reading-room">
      <NavigationPlacement current={requestedTab} roomUnread={roomUnread} dmUnread={dmUnread} readingRoom/>
      <FederatedRoom onMembership={updatePeerMembership} observe={observe} path={path} key={external.id} room={external} Thread={Thread} api={api} back={()=>navigate(listHash,true)}/>
    </div>
  </NavigationShell>
  // Rooms also has a host-specific management view (including disabled rows).
  // It never contributes entries to Explore.
  const search = rows => rows.filter(visible).filter(r =>
    matchesRoom(r, query, r.host ? hostName(r) : undefined))
  const matches = search(directory)
  const shown = !filter ? matches : tab==='rooms' && servers.has(filter.id)
    ? search([...servers.get(filter.id).rows.values()]) : matches.filter(r => r.host.id===filter.id)
  if (tab === 'public') orderPublicRooms(shown, sort)
  else shown.sort((a,b)=>(b.lastPostAt||0)-(a.lastPostAt||0))
  function startRoom() {
    setDmTarget('')
    setDestination('')
    setKind(tab==='dm' ? 'dm' : 'public')
    show('create')
  }
  const unread=home.notifications?.items.filter(x=>!x.read).length||0
  const header = <ApplicationHeader home={()=>navigate('#public')} tab={tab}
    account={{unread,photo:profile.photo,show:next=>show(next,true)}} startRoom={startRoom}/>
  const problems = (
    <>
      {backupError && <p role="alert">{backupError}</p>}
      {problem && <p role="alert">{problem}</p>}
      {notice && (
        <p className="feedback" role="status">
          {notice}
        </p>
      )}
    </>
  )
  const approvals = (r) =>
    !r.guestDM && !r.intro && r.pending.map((d) => (
      <div className="stage-line" key={d}>
        <span>{author(d)}{r.partner ? ' の参加申請' : ' が参加を希望しています'}</span>
        <GlassButton
          disabled={busy}
          className="primary-button"
          onClick={() =>
            run(() => privateRoom(api, me.id, r, 'approve', { device: d }), '端末を承認しました。')
          }
        >
          {ui('承認', 'Approve')}
        </GlassButton>
      </div>
    ))
  async function leaveRoom() {
    const result = await api('leave/' + room.id)
    if (result.joined !== false) throw Error('Membership not acknowledged')
    // A successful leave must disable posting even if the next directory refresh fails.
    setHome(current => current && {
      ...current,
      rows: current.rows.map(row => row.id === room.id
        ? { ...row, connected: false, canLeave: false } : row),
    })
    await load().catch(() => setProblem('一覧を更新できません。再読み込みしてください。'))
  }
  const fromProfile = panel==='composeDM' || panel==='acceptDM'
  const enteringDM = (!panel && tab==='dm') || fromProfile || (panel==='create' && kind==='dm')
  const archives = home.archives || []
  const lockedDM = !home.unlocked || !!pinSession
  const viewer = google && home.dmHandle && { api, owner: home.dmHandle.slice(1), device: me.id }
  const unlockingSettings = viewerPIN && (panel === 'agents' || panel === 'security')
  const promptPIN = (enteringDM || unlockingSettings) && lockedDM
  function closePIN() {
    setPinSession(null)
    if (unlockingSettings) { setViewerPIN(false); return }
    if (panel && tab !== 'dm') closePanel()
    else navigate('#rooms')
  }
  function finishPIN(warning) {
    setViewerPIN(false)
    setPinSession(null)
    setBackupError('')
    setNotice(warning)
    if (fromProfile) {
      const existing = resultRows.current.find(r => r.kind==='dm' && !r.closed &&
        r.partnerAddress===dmTarget)
      if (existing) enter(existing.id, existing.address)
    }
  }
  const incoming = invites.find(i=>i.partnerAddress===dmTarget)
  const profileSlot = 'new-dm.'+dmTarget
  function direct(input) {
    const address=dmAddress(input)
    if (!address || address===home.address) return setProblem(unavailableDM)
    const existing=rooms.find(r=>r.kind==='dm' && !r.closed && r.partnerAddress===address)
    if (existing && !lockedDM) return enter(existing.id)
    setDmTarget(address)
    show(invites.some(i=>i.partnerAddress===address) ? 'acceptDM' : 'composeDM')
  }
  function openFirstDM(row,sent) {
    setDrafts(old=>({...old,[row.id]:sent ? '' : old[profileSlot],[profileSlot]:''}))
    setHome(old=>({...old,rows:[row,...old.rows.filter(r=>r.id!==row.id)]}))
    enter(row.id,row.address)
    load().catch(()=>setProblem('DM一覧を更新できません。'))
  }
  const visitor = guest && guest.room === id ? guest : null
  const stage = room && {
    resumeProfile: resumeProfile?.rid===room.id ? resumeProfile.sequence : undefined,
    participant: !visitor && home.dmHandle ? async message => {
      if ((room.guestCreated || room.directCreated) && message.author?.startsWith('u_'))
        return api('participant/'+room.id,{sequence:message.sequence})
      if (devices.some(d=>d.id===message.author && !d.disabled) || agentNames.has(message.author))
        return {username:home.username, name:author(message.author), bio:profile.bioPublic ? profile.bio : ''}
      const peer=partners.get(message.author)
      return peer ? {username:localName(peer.partnerAddress,domain),handle:peer.partner} : null
    } : null,
    direct, agentDM:home.dmHandle ? direct : null,
    guest: !!visitor,
    receipts: !visitor && !room.intro?.waiting ? async sequences=>{
      const result=await api('receipts/'+room.id,{sequences,summary:true})
      if (!result.counts) return result
      const {unread, firstUnread}=result
      setHome(previous=>{
        const row=previous?.rows.find(r=>r.id===room.id)
        if (!row || row.timelineVersion!==room.timelineVersion || (row.unread===unread && row.firstUnread===firstUnread)) return previous
        return {...previous,rows:previous.rows.map(r=>r===row?{...r,unread,firstUnread}:r)}
      })
      return result.counts
    } : null,
    suggest: !visitor && room.connected && room.kind==='public'
      ? (query,signal)=>api('members/'+room.id,{query,suggest:true},signal) : null,
    consent: ()=>run(async()=>{await secure('sync');await api('consent/'+id)}),
    chat: !production && !room.intro?.waiting && (!room.guestDM || (room.agentHandle && room.members.length===2)) && !visitor && home.dmHandle
      ? {api,me:home.dmHandle,partner:room.agentHandle || room.partner,agent:!!room.agentHandle} : null,
    path,
    name: room.name,
    room,
    report: !visitor && !sealed ? (sequence,body)=>api('report/'+id,{sequence,body}) : null,
    label: room.label,
    description: room.kind === 'public' ? room.description : '',
    hostLine: <HostLine room={room} />,
    me: visitor ? visitor.id : room.guestCreated ? home.accountRef : room.self || me.id,
    author,
    isAgent: id=>agentNames.has(id) || (!!room.agentHandle && id===room.partner.slice(1)),
    revision,
    sealed,
    paused: room.kind === 'dm' && room.members.length < 2,
    pauseMessage: !room.closed && drafts[id] ? '本文は未送信です。相手の承認後に送信してください。' : room.closed ? 'このDMは終了しました。'
      : room.guestDM ? (room.pending.length ? '暗号鍵を更新しています…' : 'DMをリクエストしました。相手の承諾をお待ちください。')
      : room.pending.length ? '参加を承認すると会話を始められます。' : '招待を送りました。相手の参加申請をお待ちください。',
    members: visitor ? undefined : () => show('room'),
    settings: !visitor && <RoomActions room={room} onSettings={() => show('room')}
      onLeave={room.canLeave ? leaveRoom : undefined}/>,
    async read() {
      let messages = []
      if (room.guestDM && !room.target) return {messages:[],people:room.people}
      if (sealed) {
        messages = privateHistory((await secure('sync')).filter(m=>!profile.blocked.includes(m.author)),room.self || me.id)
        if(messages.some(m=>m.payer)){
          const {rows}=await api('payments/list',{})
          const byOp=new Map(rows.filter(p=>p.chat?.room===id).map(p=>[p.chat.op,p]))
          messages=messages.map(m=>{
            const p=byOp.get(m.op)
            return p && p.chat.author===m.author ? {...m,payment:p}:m
          })
        }
      }
      else {
        let data
        do {
          data = visitor
            ? await guestCall(id, visitor.token, 'read', { after: messages.length })
            : await api('read/' + id, { after: messages.length })
          messages.push(...data.events)
        } while (messages.length < data.last)
      }
      messages = messages.filter((m) => !profile.blocked.includes(m.author))
      return { messages, people: room.people, roles: room.members, last: messages.length }
    },
    change: visitor || room.closed || room.intro?.waiting || !room.connected ? null
      : (message,text) => sealed
        ? secure('post',{ID:crypto.randomUUID(),reaction:true,Text:changeControl(message.sequence,text,message.revision || 0)})
        : api((text===null?'delete_message/':'edit_message/')+id,{
            sequence:message.sequence, revision:message.editedAt || 0, ...(text!==null && {text}),
          }),
    react: ({sequence,mark}) => visitor
      ? guestCall(id, visitor.token, 'react', {sequence,mark})
      : sealed
        ? secure('post',{ID:crypto.randomUUID(), reaction:true, Text:'[reaction:v1:'+sequence+':'+mark+']'})
        : api('react/'+id,{sequence,mark}),
    post: (post) =>
      visitor
        ? guestCall(id, visitor.token, 'post', { requestId: post.ID, text: post.Text, replyTo:post.replyTo })
        : sealed
          ? secure('post', {...post,Text:post.replyTo ? '[reply:v1:'+post.replyTo+']'+post.Text : post.Text,mentioned:room.kind!=='dm' && addressed(post.Text,home.username,domain)})
          : api('post/' + id, post),
  }
  async function saveProfile(patch) {
    await api('profile', {
      ...profile.social,
      name: profile.name,
      photo: profile.photo,
      bio: profile.bio,
      bioPublic: profile.bioPublic,
      mentions: profile.mentions,
      theme: profile.theme,
      ...patch,
    })
    await load()
  }
  const noRooms = !shown.length && !(tab === 'dm' && invites.length) && (
    <EmptyRooms tab={filter ? 'host' : tab} query={query}>
      <GlassButton className="primary-button" onClick={startRoom}>
        {tab==='dm' ? ui('新しいDM','New DM') : ui('ルームを作成', 'Create room')}
      </GlassButton>
    </EmptyRooms>
  )
  return (
    <>
      {promptPIN && <DMPin key={me.id} api={api} me={me.id} archives={pinSession || archives}
        author={author} pending={setPinSession} reload={load} finish={finishPIN} close={closePIN} />}
      {!promptPIN && panel==='composeDM' && <ProfileDM Thread={Thread} api={api} me={me.id} target={dmTarget}
        draft={drafts[profileSlot] || ''} setDraft={text=>setDrafts(old=>({...old,[profileSlot]:text}))}
        back={closePanel} opened={openFirstDM}/>}
      <Activity mode={panel==='composeDM' && !promptPIN ? 'hidden' : 'visible'}>
      <NavigationShell>
        {settingsOpen || (lockedDM && room?.kind==='dm') ? null : room ? (
          <div className="app-shell with-primary-nav reading-room">
            {nav}
            {!room.connected && !visitor && !sealed ? (
              <Thread
                key={'browse:' + id}
                id={'browse:' + id}
                back={() => navigate(listHash,true)}
                draft=""
                stage={{
                  ...publicThread(api, room, path),
                  agentDM: stage.agentDM,
                  readOnly: (
                    <JoinPanel
                      room={room}
                      problems={problems}
                      joining={busy}
                      onJoin={() => join(id)}
                      onGuest={(token) =>
                        run(async () => {
                          await guestCall(id, token, 'read')
                          setGuest({ room: id, token, id: 'guest-' + token.split('.')[0] })
                        })
                      }
                    />
                  ),
                }}
              />
            ) : (
              <Thread
                key={visitor?.id || id}
                id={visitor ? visitor.id + '.' + id : id}
                stage={stage}
                back={() => navigate(listHash,true)}
                warning={
                  <>
                    {approvals(room)}
                    {!panel && problems}
                  </>
                }
                draft={drafts[visitor?.id || id] || ''}
                setDraft={(value) => setDrafts((old) => ({ ...old, [visitor?.id || id]: value }))}
              />
            )}
          </div>
        ) : (
          <DirectoryPage {...{nav,header,tab,load}} refreshing={progress.refreshing}
            toolbar={{query,setQuery,hosts,matches,chooseHost,api,sort,setSort,search,
              host:filter,publicOnly:tab==='public',managed:tab==='rooms'?servers:null,count:shown.length}}>
            {!(lockedDM && tab==='dm') && <>
            {!panel && problems}
            {peerSnapshot.warning}
            {!filter && tab==='rooms' && home.accountRef && (
              <GuestTransfers api={api} rooms={rooms} account={home.accountRef} name={'@'+home.username}
                onClaim={async () => { await load(); setNotice(authText('ルームを引き継ぎました。','Room transferred.','房间已转移。')) }} />
            )}
            {tab==='dm' && invites.map((i) => (
                <div className="stage-line dm-invite" key={i.id}>
                  <span>
                    {i.guestDM && !i.agentHandle && 'ゲスト · '}{i.sender ? usernameLabel(i.partnerAddress) : author(i.from)} からのDM
                    <br />
                    <HostLine room={i} />
                  </span>
                  {i.waiting ? (
                    <span>承認待ち</span>
                  ) : (
                    <GlassButton className="primary-button" onClick={() => run(() => request(i.id))}>
                      {i.guestDM ? '承諾する' : ui('参加する', 'Join')}
                    </GlassButton>
                  )}
                </div>
              ))}
            {rooms.filter((r) => (tab==='dm')===(r.kind==='dm') && r.id !== id && (!filter || r.host?.id === filter.id)).map((r) => <div key={r.id}>{approvals(r)}</div>)}
            {!!shown.length && (tab !== 'public' ? (
              <RoomRows rooms={distinguish(shown)} open={enter} />
            ) : (
              <DirectoryRooms PublicRooms={PublicRooms} rooms={shown} open={enter} query={query} setQuery={setQuery} />
            ))}
            {viewer && tab === 'rooms' && !filter && !lockedDM && !panel
              ? <OwnerRooms key={me.id} {...viewer} RoomRows={RoomRows} query={query}>{noRooms}</OwnerRooms>
              : noRooms}
            </>}
          </DirectoryPage>
        )}
      </NavigationShell>
      </Activity>
      {confirmation && (
        <Modal title="操作の確認" initialFocus={cancel} onClose={() => confirmAction(null)}>
          <div className="detail-section confirmation-body">
            <p>{confirmation.question}</p>
            <div className="dialog-actions">
              <GlassButton ref={cancel} className="outline-button" onClick={() => confirmAction(null)}>
                {ui('キャンセル', 'Cancel')}
              </GlassButton>
              <GlassButton
                className="primary-button agent-delete-submit"
                onClick={() => {
                  confirmAction(null)
                  confirmation.fn()
                }}
              >
                {confirmation.label || '実行する'}
              </GlassButton>
            </div>
          </div>
        </Modal>
      )}
      {panel === 'logout' && (
        <LogoutDialog
          onClose={() => show(settingsRoute())}
          onConfirm={async () => {
            await api('logout')
            sessionStorage.removeItem(sid)
            sessionStorage.removeItem(sid + '.room')
            const sessions = new BroadcastChannel('room-account')
            sessions.postMessage('logout')
            sessions.close()
            location.replace('/')
          }}
        />
      )}
      {!promptPIN && panel && panel!=='composeDM' && (panel !== 'logout' || overview) && (
        <SettingsPage
          key={overview ? 'settings' : panel}
          title={overview ? labels.settings : labels[panel]}
          page={settingsOpen}
          overview={overview}
          onClose={closePanel}
          closeDisabled={busy}
        >
          {panel === 'payments' && <Payments returnMode={paymentReturn} api={api} agents={profile.agents} />}
          {panel === 'hosting' && (federation && !production ? <RegisterInstance api={api}/>
            : <SettingsRow label={labels.hosting} icon={<Server size={19}/>} link={hostingGuide}/>)}
          {panel === 'security' && <SecuritySettings home={home} google={google} busy={busy} api={api}
            run={run} confirmRun={confirmRun} show={show} backupLabel={labels.recovery} locked={lockedDM}
            unlock={()=>setViewerPIN(true)}/>}
          {panel === 'safety' && <PrivacySettings home={home} busy={busy} api={api} run={run}/>}
          {panel === 'recovery' && (
            <Recovery
              api={api}
              me={me.id}
              rows={rooms}
              archives={home.archives || []}
              openDM={enter}
              openInbox={warning=>{navigate('#dm');setNotice(warning)}}
              author={author}
              reload={load}
            />
          )}
          {overview && (
            <SettingsMenu logout={(() => show('logout'))}>
              <button type="button" data-page="profile" className="settings-row account-shortcut" onClick={()=>show('profile')}>
                <Avatar name={profile.name} credentialedSrc={profile.photo || undefined}/>
                <span className="settings-row-text">
                  <strong>{profile.name}</strong>
                  <small>{labels.profile}</small>
                </span>
                <ChevronRight className="settings-row-arrow" size={18} aria-hidden="true"/>
              </button>
              {settingsGroups.map(({ id, title, pages }) => {
                const visible = pages.filter(([p]) => federation || p !== 'hosting')
                const own = id === 'own-server'
                if (!visible.length && !(own && guestPolicy)) return null
                return (
                  <SettingsGroup key={id} id={id} title={title}>
                      {own && guestPolicy && <OwnServer server={servers.get(home.host.id)} policy={guestPolicy} />}
                      {visible.map(([p, Icon]) => {
                        if (p==='appearance' || p==='language')
                          return <PreferenceRow key={p} page={p} label={labels[p]} Icon={Icon}/>
                        if (p==='hosting' && production)
                          return <SettingsRow key={p} label={labels[p]} icon={<Icon size={19}/>}
                            link={hostingGuide}/>
                        return <SettingsRow key={p} page={p} label={labels[p]} icon={<Icon size={19} />}
                          onClick={() => { if (p === 'notify') setHookId(''); show(p) }}/>
                      })}
                      {id === 'account' && google && <Withdrawal api={api} enabled={accountClosure}/>}
                      {id === 'support' && <SettingsRow link={guide} icon={<BookOpen size={19} />} label={guideLabel}/>}
                  </SettingsGroup>
                )
              })}
            </SettingsMenu>
          )}
          {panel === 'acceptDM' && <div className="modal-form guest-dm">
            <strong className="message-body" dir="ltr">{dmTarget}</strong>
            {!incoming || incoming.waiting ? <p role="status">相手の端末での鍵の更新待ち</p>
              : <GlassButton className="primary-button" disabled={busy} onClick={()=>run(()=>request(incoming.id))}>承諾する</GlassButton>}
          </div>}
          {panel === 'create' && (
            <form className="conversation-create" onSubmit={form(create)}>
              {kind === 'public' && destinations.length > 1
                ? <div className="select-field">
                    <label htmlFor="room-destination">{ui('作成先','Host server')}</label>
                    <SelectField id="room-destination" label={ui('作成先','Host server')} inlineMenu
                      value={creationHost().id} options={Object.fromEntries(distinguish(destinations).map(h=>[h.id,h.name]))}
                      onChange={setDestination}/>
                  </div>
                : kind !== 'dm' && <RoomDestination host={creationHost()} hosts={hosts} />}
              <RoomKind kind={kind} choose={value=>value==='join'?show('join'):setKind(value)}/>
              {kind === 'dm' ? (
                <RecipientField value={dmTarget} busy={busy} mine={home.address}
                  change={value=>{setProblem('');setDmTarget(value)}}/>
              ) : (
                <label>
                  {ui('ルーム名', 'Room name')}
                  <input name="name" required maxLength={80} />
                </label>
              )}
              <GlassButton className={btn} disabled={busy || kind==='dm' && (!dmAddress(dmTarget) || dmAddress(dmTarget)===home.address)}>
                {kind === 'dm' ? ui('DMを開始', 'Start DM') : ui('ルームを作成', 'Create room')}
                <ArrowRight size={17} />
              </GlassButton>
            </form>
          )}
          {panel === 'join' && (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const d = Object.fromEntries(new FormData(e.currentTarget))
                run(async () => {
                  const [rid, code] = d.invite.trim().split('#join=').pop().split('.')
                  if (!/^r_[\w-]{43}$/.test(rid) || !code) throw Error('403')
                  if (!preview || preview.input !== d.invite) {
                    const info = await api('preview-link/' + rid, { code })
                    setPreview({ ...displayRoom(info, home.host), input: d.invite })
                    return
                  }
                  try {
                    await api('join-link/' + rid, { code })
                    enter(rid)
                  } catch (e) {
                    if (e.message !== '403') throw e
                    await request(rid, code)
                    setPreview(null)
                    setNotice('申請しました。承認をお待ちください。')
                  }
                })
              }}
            >
              <InvitationFields busy={busy} preview={preview} initial={inviteLink} reset={()=>setPreview(null)}>
              {preview && (
                <>
                  <strong>{preview.name}</strong>
                  <HostLine room={preview} />
                </>
              )}
              <small>公開ルームは直接参加できます。招待制は作成端末の承認が必要です。</small>
              </InvitationFields>
            </form>
          )}
          {panel === 'room' && room && (
            <>
              <div className="room-identity"><strong>{room.label}</strong>{stage.hostLine}</div>
              {room.kind==='dm' && room.partner && !room.closed && !room.viewer && <>
                <DMReport key={'report:'+id} send={()=>api('dm-report/'+id,{})}/>
                <DMBlock key={'block:'+id} busy={busy} block={()=>run(async()=>{
                  await api('dm-block',{partner:room.partner})
                  show('')
                  navigate('#dm')
                })}/>
              </>}
              {room.guestCreated && room.owner && <strong>所有者 · {profile.name}</strong>}
              {roomReports && <SettingsRow page="reports" icon={<Flag size={19}/>} label={labels.reports}
                note={String(roomReports.filter(item=>!item.done).length)} onClick={()=>show('reports')}/>}
              {room.owner && room.kind !== 'dm' && home.dmHandle && <label>招待の通知先（任意）
                <input value={invitePeer} onChange={e=>setInvitePeer(e.target.value)} placeholder="@username"
                  autoCapitalize="off" autoComplete="off" spellCheck={false} dir="ltr" maxLength={320}
                  aria-invalid={!!invitePeer.trim() && !dmAddress(invitePeer)}/>
                <small>相手には招待のお知らせだけが届きます。参加リンクは別途共有してください。</small></label>}
              {room.owner && room.kind !== 'dm' && (
                <RoomEditor
                  key={room.id}
                  room={room}
                  submit={form((d) => api('settings/' + id, d))}
                  busy={busy}
                />
              )}
              {room.owner && room.kind !== 'dm' && (
                <GlassButton
                  className="outline-button"
                  disabled={busy || !!invitePeer.trim() && !dmAddress(invitePeer)}
                  onClick={() =>
                    run(async () => {
                      const code = crypto.randomUUID() + crypto.randomUUID()
                      await api('invite/' + id, { code, recipient:dmAddress(invitePeer) || '' })
                      setCopy(location.origin + '/#join=' + id + '.' + code)
                    })
                  }
                >
                  招待リンクを発行（24時間・1回限り）
                </GlassButton>
              )}
              {room.owner && room.kind !== 'dm' && (
                <button
                  className="text-button"
                  onClick={() =>
                    confirmRun('発行中の招待と未承認の申請を取り消しますか？', () =>
                      run(async () => {
                        await api('cancel-invite/' + id)
                        setCopy('')
                      }),
                    )
                  }
                >
                  すべての招待を失効
                </button>
              )}
              {approvals(room)}
              {room.kind === 'public' && !room.guestCreated && (
                <RoomAgents
                  agents={profile.agents}
                  agentNames={agentNames}
                  room={room}
                  api={api}
                  run={run}
                  confirmRun={confirmRun}
                  setCopy={setCopy}
                />
              )}
              {room.people>0 && <RoomMembers key={room.id} room={room} api={api} memberInfo={m=>m.id===room.self ? {...memberInfo(m),mine:true} : memberInfo(m)} direct={direct}
                revoke={room.guestDM && !room.owner && !room.closed ? ()=>confirmRun('ゲストの参加を失効し、このDMを終了しますか？',()=>run(()=>api('end/'+room.id))) : room.owner && sealed && (!room.self || room.self===me.id) ? d=>confirmRun(author(d)+' を失効し、この会話の新着を読めなくしますか？',
                  ()=>control(d,'revoke')) : null}/>}
              {room.owner && room.kind !== 'dm' && (
                <button
                  className="agent-delete-trigger"
                  onClick={() =>
                    confirmRun('「' + room.name + '」とホスト上の全投稿を削除します。元に戻せません。', () =>
                      run(async () => {
                        await api('delete/' + id, { confirm: room.name })
                        navigate('#rooms')
                      }),
                    )
                  }
                >
                  {ui('ルームを削除', 'Delete room')}
                </button>
              )}
            </>
          )}
          {panel === 'about' && <About show={show} />}
          {(panel === 'terms' || panel === 'privacy') && <ServiceDocument page={panel} show={show} />}
          {panel === 'developers' && (
            <>
              <label>
                MCP接続先
                <input readOnly value={location.origin + '/mcp'} />
              </label>
              <p>ChatGPTでは管理型エージェント1体をOAuthで連携します。認証はMixed、登録はCIMDです。公開ルーム専用で、DMは使えません。</p>
              <a className="link-button" href={landingOrigin+'/agents.html#chatgpt'} target="_blank" rel="noopener noreferrer">
                ChatGPTの接続・再認証・解除手順
              </a>
              <p>手動でBearer認証を使う場合は「設定」の「エージェント」で接続ごとにトークンを発行します。URLやチャットに貼り付けないでください。</p>
              <p>
                公開ルームの設定で参加させ、rooms、read、postで会話します。メンション限定時はreplyToに投稿番号を指定してください。送信の再試行には同じrequestIdを使います。
              </p>
              <a
                className="link-button"
                href="https://github.com/x2547412/a2aroom"
                rel="noopener noreferrer"
                target="_blank"
              >
                ソースコード
              </a>
            </>
          )}
          {panel === 'inquiries' && <Contact api={api} operator={home.supportOperator} confirmRun={confirmRun} />}
          {panel === 'inquiries' && home.inquiries.length > 0 && <strong>以前このアカウントに保存した相談（運営者には未送信）</strong>}
          {((panel === 'inquiries' && home.inquiries.length > 0) || (panel === 'reports' && roomReports)) && (
            <>
              {panel === 'reports' && <strong><bdi>{room.name}</bdi></strong>}
              {panel === 'reports' && !roomReports.length && <EmptyState icon={Flag} text={ui('未処理の通報はありません。', 'No pending reports.')} />}
              {(panel === 'reports' ? roomReports : home.inquiries).map((item) => {
                const type = panel === 'reports' ? 'report' : 'inquiry'
                const resolve = (hide) => run(() => api('resolve/' + item.ref, { type, hide }))
                return (
                  <div key={item.ref} className="ticket">
                    <small>{new Date(item.time).toLocaleString()}</small>
                    {item.text && <blockquote>{item.text.startsWith('[添付]') ? excerpt(item) : item.text}</blockquote>}
                    <p>{item.body}</p>
                    {item.done ? (
                      <small>確認済み</small>
                    ) : (
                      <div className="dialog-actions">
                        <GlassButton className="outline-button compact" onClick={() => resolve(false)}>
                          確認済みにする
                        </GlassButton>
                        {item.text && (
                          <button
                            className="text-button"
                            onClick={() =>
                              confirmRun('この公開投稿を参加者から非表示にしますか？', () => resolve(true))
                            }
                          >
                            投稿を非表示
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </>
          )}
          {panel === 'profile' && (
            <div className="stage-profile">
              <Username key={home.accountRef} value={home.username} api={api} refresh={load}/>
              <AccountPhoto
                user={profile}
                save={saveProfile}
                onRemove={() =>
                  confirmRun('プロフィール画像を削除し、標準の画像に戻しますか？', () => run(() => saveProfile({ photo: '' })))
                }
              />
            </div>
          )}
          {panel === 'agents' && <AgentSettings agents={profile.agents} api={api} load={load}
            confirmRun={confirmRun} notify={id=>{setHookId(id);show('notify')}}/>}
          {panel === 'agents' && viewer && <OwnerSettings key={me.id} {...viewer} locked={lockedDM}
            unlock={() => setViewerPIN(true)} confirmRun={confirmRun}/>}
          {panel === 'notifications' && (
            <Notifications data={home.notifications} api={api} run={run} busy={busy} />
          )}
          {panel === 'notify' && (
            <>
              <NotificationSettings data={home.notifications} api={api} run={run} busy={busy} hook={home.hook}/>
              <label className="checkbox-label">
                <GlassCheckbox
                  aria-labelledby="mentions-label"
                  aria-describedby="mentions-help"
                  checked={profile.mentions}
                  disabled={busy}
                  onChange={(e) => run(() => api('mentions', { enabled: e.target.checked }))}
                />
                <span className="settings-row-text">
                  <strong id="mentions-label">{ui('メンションを通知', 'Notify me of mentions')}</strong>
                  <small id="mentions-help">
                    {ui('自分のエージェントからのメンションは通知されません', 'Mentions from your own agents won’t trigger notifications.')}
                  </small>
                </span>
              </label>
              <div className="select-field">
                <strong>Webhook</strong>
                <label>通知対象</label>
                <SelectField
                  label="通知対象"
                  value={hookId || 'self'}
                  options={{
                    self: '自分',
                    ...Object.fromEntries(agentNames),
                  }}
                  onChange={(value) => {
                    setHookId(value === 'self' ? '' : value)
                    setCopy('')
                    setNotice('')
                  }}
                />
              </div>
              <form
                key={hookId}
                onSubmit={form(async (d) => {
                  const r = await api('hook/' + hookId, { url: d.url })
                  setCopy(r.key)
                })}
              >
                <label>
                  {ui('通知先URL', 'Webhook URL')}
                  <input name="url" type="url" required placeholder="https://" defaultValue={notify.url} />
                </label>
                <small>
                  {hookId ? ui('公開投稿の @{recipient} 宛のメンションを配信します。','Deliver mentions of @{recipient} in public posts.',{recipient}) : 'Webhook欄で選択した通知を配信します。'}本文を含まない署名付きの通知が届きます。署名鍵は登録直後に一度だけ表示されます。
                </small>
                <GlassButton className={btn}>
                  {notify.url ? '再登録して署名鍵を更新' : '登録'}
                </GlassButton>
              </form>
              {notify.url && (
                <button
                  className="text-button"
                  onClick={() => {
                    confirmRun('通知先を削除して配送を停止しますか？', () =>
                      run(async () => {
                        await api('hook/' + hookId, {})
                        setCopy('')
                      }),
                    )
                  }}
                >
                  通知先を削除
                </button>
              )}
              {notify.paused && <p>5回連続で配送できなかったため停止しました。再登録で再開できます。</p>}
              <div className="section-row">
                <strong>{ui('配送履歴', 'Delivery history')}</strong>
                <GlassButton className="outline-button compact" onClick={() => run(load)}>
                  更新
                </GlassButton>
              </div>
              {notify.deliveries.map((d) => (
                <small key={d.time}>
                  {new Date(d.time).toLocaleString()} · {d.status || '接続エラー'}
                </small>
              ))}
              {!notify.deliveries.length && <EmptyState icon={Bell} text={ui('配送履歴はありません。', 'No delivery history.')} />}
            </>
          )}
          {panel === 'external' &&
            (slot ? (
              <small>外部連携の変更はメイン端末で行ってください。</small>
            ) : (
              <External confirmRun={confirmRun} home={home} api={api} run={run} />
            ))}
          {copy && (
            <>
              <input readOnly value={copy} aria-label="発行された値" />
              <GlassButton
                className="outline-button compact"
                onClick={() => run(() => navigator.clipboard.writeText(copy), 'コピーしました。')}
              >
                コピー
              </GlassButton>
            </>
          )}
          {problems}
        </SettingsPage>
      )}
    </>
  )
}

function External({ home, api, run, confirmRun }) {
  const [method,setMethod]=useState(null)
  useEffect(()=>{
    let current=true
    api('auth/profile').then(info=>{if(current)setMethod(info)}).catch(()=>{if(current)setMethod({unknown:true})})
    return ()=>{current=false}
  },[api])
  return (
    <>
      <div className="stage-line">
        <strong>{!method || method.unknown?'—':method.passkey?authText('パスキー','Passkey','通行密钥')
          :method.email?authText('メール','Email','邮箱'):'Google'}</strong>
        <small>{ui('ログイン方法', 'Sign-in method')}</small>
      </div>
      {['TikTok', 'ChatGPT'].map((provider) => {
        const p = provider.toLowerCase()
        const linked = home.links?.includes(p)
        return (
          <div className="stage-line" key={p}>
            {provider}
            {linked && home.providers?.includes(p) && (
              <a className="link-button" href={'/?signin=' + p}>
                再ログイン
              </a>
            )}
            {linked ? (
              <button
                className="text-button"
                onClick={() => {
                  confirmRun(provider + ' の連携を解除しますか？', () => run(() => api('unlink/' + p)))
                }}
              >
                連携解除
              </button>
            ) : home.providers?.includes(p) ? (
              <GlassButton
                className="outline-button compact"
                onClick={() => run(async () => location.assign(await api('oauth/' + p)))}
              >
                連携する
              </GlassButton>
            ) : (
              <small>未設定</small>
            )}
          </div>
        )
      })}
    </>
  )
}

function RoomEditor({ room, submit, busy }) {
  const [access, setAccess] = useState({ mode: room.mode, listed: room.listed })
  const tags = useRoomTags(room.tags)
  const isPublic = room.kind === 'public'
  return (
    <form onSubmit={submit}>
      <label>
        {ui('ルーム名', 'Room name')}
        <input name="name" maxLength={80} required defaultValue={room.name} />
      </label>
      {isPublic && (
        <>
          <label>
            {ui('説明', 'Description')}
            <textarea name="description" rows={3} maxLength={500} defaultValue={room.description} />
          </label>
          <RoomAccessField
            {...access}
            privateBeta
            onConfirm={(mode, listed) => setAccess({ mode, listed })}
          />
          <input type="hidden" name="mode" value={access.mode} />
          {access.listed && <input type="hidden" name="listed" value="on" />}
          <RoomTags field={tags} />
          <small className="empty-inline">
            {room.hostGuests === false
              ? 'ホストがゲスト参加を停止中です。再開後はこの設定が適用されます。'
              : '一覧に掲載した公開ルームのみゲストが参加できます。'}
          </small>
        </>
      )}
      <GlassButton className={btn} disabled={busy || !!tags.error}>
        {ui('変更を保存', 'Save changes')}
      </GlassButton>
    </form>
  )
}
