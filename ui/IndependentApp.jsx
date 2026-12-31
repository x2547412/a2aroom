import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Box, LogIn, Mail, MessageCircle, Settings2 } from 'lucide-react'
import { api, message } from '../cli/web-client.mjs'
import { locale as lang, ui } from './language'
import { NavigationPlacement, NavigationShell } from './parity/PrimaryNavigation'
import { NativePickers } from './parity/SelectField'
import { ListShell, DirectoryToolbar } from './RoomLists'
import { ListHeader } from './parity/ListHeader'
import { DirectoryBrand } from './DirectoryBrand'
import { GlassButton } from './parity/GlassControls'
import { Loading, LoadingLogo, StartupFailure } from './Loading'
import { EmptyState } from './EmptyState'
import { AccountDialog, IndependentSettings } from './IndependentAccount'
import { Directory, PublicThread, CreatePublicRoom } from './IndependentRooms'
import IndependentDM from './IndependentDM'
import { WorkspaceTheme } from './parity/WorkspaceTheme'
import './parity/stage.css'
import './parity/workspace.css'
import './independent-web.css'

const t = (ja, en, zh) => lang === 'ja' ? ja : lang === 'zh-Hans' ? zh : en
const login = ui('ログイン', 'Sign in')
const go = route => { location.hash = route }
const routeNow = () => location.hash.slice(1) || 'public'
const accountKey = view => view?.user ? view.user.id + ':' + view.session : view?.browserGuests ? 'browser-guest' : 'anonymous'

// Branding is local presentation only. Never derive a host, login or room URL from it.
const serviceName = document.documentElement.dataset.brandName || location.hostname
function ServiceMark({size}) {
  const [failed, setFailed] = useState(false)
  return document.documentElement.dataset.brandLogo === '/brand.png' && !failed
    ? <img alt="" src="/brand.png" width={size} height={size} onError={() => setFailed(true)}/>
    : <Box size={size} strokeWidth={1.7} aria-hidden="true"/>
}

function App() {
  const [view, setView] = useState(null)
  const [error, setError] = useState('')
  const [route, setRoute] = useState(routeNow)
  const [dialog, setDialog] = useState('')
  const [reading, setReading] = useState(false)
  const [search, setSearch] = useState({ public: '', rooms: '' })
  const [scope, setScope] = useState({ public:'all', rooms:'all' })
  const [order, setOrder] = useState('popular')
  const [back, setBack] = useState('public')
  const generation = useRef(0)
  const pending = useRef(false)
  const active = useRef('anonymous')

  const install = useCallback(next => {
    const key = accountKey(next)
    if (key !== active.current) {
      active.current = key
      setDialog('')
      setReading(false)
      setSearch({ public: '', rooms: '' })
      setScope({ public:'all', rooms:'all' })
      setOrder('popular')
    }
    setView(next)
  }, [])

  // Ignore late list responses from an old session, including a BFCache restore.
  const invalidate = useCallback(() => {
    generation.current++
    pending.current = false
    install(null)
    setError('')
  }, [install])
  const refresh = useCallback(async (force = false) => {
    if (pending.current && !force) return
    const n = ++generation.current
    pending.current = true
    try {
      let next
      try {
        next = await api('list')
      } catch {
        if (n !== generation.current) return
        if (active.current !== 'anonymous') install(null)
        next = await api('list', { anonymous: true }, true)
      }
      if (n !== generation.current) return
      setError('')
      install(next)
    } catch (e) {
      if (n !== generation.current) return
      install(null)
      setError(message(e))
    } finally {
      if (n === generation.current) pending.current = false
    }
  }, [install])
  const reset = useCallback(() => {
    invalidate()
    return refresh(true)
  }, [invalidate, refresh])
  const key = accountKey(view)
  const session = view?.session || ''
  const sessionApi = useCallback(async (op, body, anonymous) => {
    if (key !== active.current) throw Error()
    try {
      const result = await api(op, body, anonymous, session)
      if (key !== active.current) throw Error()
      return result
    } catch (e) {
      if (e.status === 401 && key === active.current && key !== 'anonymous') reset()
      throw e
    }
  }, [key, reset, session])

  useEffect(() => {
    function navigate() {
      setDialog('')
      setReading(false)
      const next = routeNow()
      if (['public', 'rooms', 'dm'].includes(next)) setBack(next)
      setRoute(next)
    }
    const check = () => { if (!document.hidden) refresh() }
    const resume = event => { if (event.persisted) reset() }
    navigate()
    refresh()
    const changes = typeof BroadcastChannel !== 'undefined' && new BroadcastChannel('independent-session-changed')
    if (changes) changes.onmessage = () => reset()
    const timer = setInterval(check, 6000)
    window.addEventListener('hashchange', navigate)
    window.addEventListener('focus', check)
    window.addEventListener('pageshow', resume)
    window.addEventListener('pagehide', invalidate)
    document.addEventListener('visibilitychange', check)
    return () => {
      if (changes) changes.close()
      clearInterval(timer)
      window.removeEventListener('hashchange', navigate)
      window.removeEventListener('focus', check)
      window.removeEventListener('pageshow', resume)
      window.removeEventListener('pagehide', invalidate)
      document.removeEventListener('visibilitychange', check)
    }
  }, [refresh, reset, invalidate])

  if (error) return <StartupFailure message={error}/>
  if (!view) return <Loading/>
  const user = view.user
  const settings = ui('設定', 'Settings')
  const signIn = () => setDialog('login')
  const home = () => {
    setSearch(previous => ({ ...previous, public: '' }))
    setScope(previous => ({ ...previous, public:'all' }))
    setOrder('popular')
    go('public')
  }
  const brand = <DirectoryBrand home={home} name={serviceName} mark={ServiceMark}
    homeLabel={serviceName + ' · ' + t('ホーム', 'Home', '首页')}/>
  const create = !user && view.browserGuests?.create && view.placement ? {
    href: '#create', onClick: event => { event.preventDefault(); setDialog('create') },
  } : undefined
  const header = <ListHeader brand={brand} create={create} guest={!user} account={<>
    {!user && <GlassButton id="account" data-signed-in="false" flat className="primary-button directory-login" onClick={signIn}>{login}</GlassButton>}
    <button type="button" id={user ? 'account' : undefined} data-signed-in={String(!!user)}
      className="toolbar-button" aria-label={settings} onClick={() => go('settings')}><Settings2 size={21}/></button>
  </>}/>
  const room = view.rooms.find(r => r.id === route)
  const props = { t, view, api: sessionApi, refresh, reset, signIn }
  const tab = route === 'rooms' || route === 'dm' ? route : 'public'
  let page
  if (route === 'settings') {
    page = <IndependentSettings key={key} {...props} show={setDialog} back={() => go(back)}/>
  } else if (room) {
    const showHost = () => {
      const target = back === 'rooms' ? 'rooms' : 'public'
      setScope(previous => ({ ...previous, [target]:room.host }))
      setSearch(previous => ({ ...previous, [target]:'' }))
      go(target)
    }
    page = <PublicThread key={key + '/' + room.id} {...props} room={room} tab={back}
      back={() => go(back)} select={go} showHost={showHost}/>
  } else if (!user && (tab === 'dm' || (tab === 'rooms' && !view.browserGuests))) {
    page = <ListShell inbox nav={<NavigationPlacement current={tab}/>} header={header}>
        <DirectoryToolbar tab={tab} searchable={false}/>
        <EmptyState icon={tab === 'dm' ? Mail : MessageCircle} text={tab === 'dm'
          ? t('ログインして、このサーバーのDMを開きます。', 'Sign in to open DMs on this server.', '登录以查看本服务器的私信。')
          : t('ログインすると、参加したルームを確認できます。', 'Sign in to see the rooms you joined.', '登录后可查看已加入的房间。')}>
          <GlassButton flat className="primary-button" onClick={signIn}><LogIn size={17}/>{login}</GlassButton>
        </EmptyState>
      </ListShell>
  } else if (tab === 'dm') {
    page = <div className={'app-shell with-primary-nav independent-dm ' + (reading ? 'reading-room' : 'room-list-page')}>
      <NavigationPlacement current="dm" readingRoom={reading}/>
      {!reading && <div className="app-bar list-bar">{header}</div>}
      <IndependentDM key={key} view={view} lang={lang} t={t} api={sessionApi} onBack={() => go('rooms')} setReading={setReading}/>
    </div>
  } else {
    page = <Directory {...props} tab={tab} header={header} select={go}
      query={search[tab]} setQuery={value => setSearch(previous => ({ ...previous, [tab]: value }))}
      scope={scope[tab]} setScope={value => setScope(previous => ({ ...previous, [tab]:value }))}
      order={order} setOrder={setOrder} missing={route !== tab}/>
  }
  return <NavigationShell>
    {page}
    {dialog === 'create' ? create && <CreatePublicRoom {...props} close={() => setDialog('')}
      saved={async id => {
        await refresh(true)
        if (active.current === key) { setDialog(''); go(id) }
      }}/> : dialog && <AccountDialog key={key + '/' + dialog} {...props} mode={dialog} close={() => setDialog('')}/>}
  </NavigationShell>
}

try {
  const appearance = localStorage.getItem('stage-appearance')
  document.documentElement.dataset.appearance = ['dark', 'light'].includes(appearance) ? appearance : 'auto'
} catch {}
createRoot(document.getElementById('root')).render(<LoadingLogo.Provider value={<ServiceMark size={40}/>}>
  <WorkspaceTheme><NativePickers.Provider value={true}><App/></NativePickers.Provider></WorkspaceTheme>
</LoadingLogo.Provider>)
