import {tenantRows,tenantDirect} from '../staging/tenant-browser.js'
import { OverflowText, ScrollLabel } from './ExploreRoomTitle'
import { hostName, relayExpiry, checkingDomain } from './HostPath'
import { JoinActions } from './parity/Join'
import { GuestThread } from './Guest'
import { useEffect, useState, useRef } from 'react'
import { RoomActions } from './RoomActions'
import { GlassButton } from './parity/GlassControls'
import { ui } from './language'

export function RegisterInstance({ api }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function register(e) {
    e.preventDefault()
    const value = new FormData(e.currentTarget).get('site').trim().replace(/\/$/, '')
    setBusy(true)
    setError('')
    try {
      await api('federation/register', { origin: value })
      location.reload()
    } catch {
      setError(
        ui(
          '掲載できません。他のサーバーの公開URLと設定を確認してください。',
          'Check the other server’s public URL and settings.',
        ),
      )
      setBusy(false)
    }
  }
  return (
    <>
      <p>
        独立版に
        <a className="link-button" href="/federation/key">
          中央の公開鍵
        </a>
        を設定し、公開対象を指定すると自動で掲載されます。変更は15分ごとに同期します。
      </p>
      <details>
        <summary>自動登録できない場合</summary>
        <form onSubmit={register}>
          <label>
            他のサーバーの公開URL
            <input
              name="site"
              type="url"
              required
              maxLength={240}
              placeholder="https://rooms.example.org"
            />
          </label>
          {error && <p role="alert">{error}</p>}
          <GlassButton disabled={busy} className="primary-button">
            {busy ? '確認中…' : '手動で同期'}
          </GlassButton>
        </form>
      </details>
    </>
  )
}

export function HostDescription({ room, compact }) {
  const host = hostName(room)
  return <><span>{ui('ホスト', 'Host')}</span>{' · '}{compact
    ? <strong className="listed-host" aria-label={host}><ScrollLabel name={host}/></strong>
    : <strong><OverflowText name={host}/></strong>}</>
}

export function federationLabel(guests, offline) {
  if (offline) return ui('停止中','Offline')
  return guests ? ui('ゲスト参加可','Guests welcome') : ''
}

function lastSeen(row, prefix = ' · ') {
  return row.offline && row.lastVerified ? prefix + ui('最終確認 ', 'Last seen ') + new Date(row.lastVerified).toLocaleString() : ''
}
export async function peers(api) {
  const rows = await api('federation/list')
  if(typeof STAGING_UI!=='undefined'&&STAGING_UI)rows.push(...await tenantRows())
  const received = Date.now()
  return rows.map((r) => ({
    ...r,
    // A bogus future deadline must not become valid in a retained snapshot.
    ...(r.relay && {domainUntil:relayExpiry(r, received)}),
    available: true,
    kind: 'public',
    listed: true,
    href: r.tenant ? r.address+location.search : r.address,
    accessLabel: federationLabel(r.guests, r.offline) + lastSeen(r),
  }))
}

// Directory health is shared. A direct read failure only concerns this tab
// and this room (the directory id includes the publishing origin).
const failureKey = 'a2aroom.historyFailures.v1'
function restoreFailures() {
  const seen = new Map()
  try {
    const ids = JSON.parse(sessionStorage.getItem(failureKey) || '[]')
    if (Array.isArray(ids)) for (const id of ids) if (typeof id === 'string') seen.set(id,null)
  } catch { /* Memory-only in browsers without session storage. */ }
  return seen
}

// Refresh only the labels of rooms already in this snapshot. Replacing the
// directory or opening a new session must supersede any outstanding response.
function useDomainLabels(rows, api) {
  const [labels, setLabels] = useState(new Map())
  useEffect(() => {
    const sources = rows?.filter(r => r.relay && !r.offline && r.domain && hostName(r) === r.domain)
    if (!sources?.length) {
      setLabels(previous => previous.size ? new Map() : previous)
      return
    }
    let current = new Map(sources.map(row => [row, row]))
    let disposed = false, timer, timeout, controller, nextRequest = 0, retry = true
    function schedule() {
      clearTimeout(timer)
      const now = Date.now()
      let next = Infinity
      for (const row of current.values()) {
        const until = relayExpiry(row, now)
        if (!until) continue
        // Ask once inside the relay's renewal window. If DNS returns only
        // the remaining TTL, ask again when that proof actually expires.
        const early = until - 40000
        next = Math.min(next, early > now + 1000 && early >= nextRequest ? early : until)
      }
      if (Number.isFinite(next)) timer = setTimeout(refresh, Math.max(0, next - now))
    }
    function paint() {
      // Keep expiration independent of the network. During a bounded lookup
      // an expired name must not appear as a verified label.
      const display = new Map()
      for (const [source, row] of current)
        display.set(source, controller && row.domain && !relayExpiry(row, Date.now())
          ? {...row, [checkingDomain]:true} : row)
      setLabels(display)
    }
    async function refresh() {
      if (disposed) return
      clearTimeout(timer)
      const now = Date.now()
      if (document.hidden || controller || now < nextRequest) {
        paint()
        if (!document.hidden && !controller) timer = setTimeout(refresh, nextRequest-now)
        return
      }
      nextRequest = now + 3000
      controller = new AbortController()
      timeout = setTimeout(() => controller.abort(), 3000)
      paint()
      schedule()
      let missed = false
      try {
        const result = await api('federation/list', undefined, controller.signal)
        if (disposed || controller.signal.aborted || !Array.isArray(result)) return
        const fresh = new Map(result.filter(r => r.relay === true).map(r => [r.transportId, r]))
        const updated = new Map()
        for (const source of sources) {
          const r = fresh.get(source.transportId)
          const valid = r && r.id === source.id && r.origin === source.origin &&
            r.host?.id === source.host.id && r.host.nodeId === source.host.nodeId &&
            r.domain && hostName(r) === r.domain
          if (!valid) missed = true
          updated.set(source, {...source, domain:valid ? r.domain : undefined,
            domainUntil:valid ? r.domainUntil : 0,
            host:{...source.host, name:valid ? r.domain : source.origin}})
        }
        current = updated
      } catch {
        // A network error cannot extend an existing proof.
        missed = true
      } finally {
        clearTimeout(timeout)
        controller = null
        if (!disposed) {
          paint()
          schedule()
          if (missed && retry && ![...current.values()].some(r => relayExpiry(r, Date.now()))) {
            retry = false
            timer = setTimeout(refresh, 31000)
          }
        }
      }
    }
    function resume() {
      if (document.hidden) return
      const now = Date.now()
      if ([...current.values()].some(r => r.domainUntil <= now + 45000)) refresh()
      else schedule()
    }
    schedule()
    window.addEventListener('pageshow', resume)
    document.addEventListener('visibilitychange', resume)
    return () => {
      disposed = true
      clearTimeout(timer)
      clearTimeout(timeout)
      controller?.abort()
      window.removeEventListener('pageshow', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [rows, api])
  return labels
}

export function usePeerStatus(rows, api) {
  const labels = useDomainLabels(rows, api)
  const [seen, setSeen] = useState(restoreFailures)
  const latest = useRef(new Map())
  function observe(room, data, started) {
    if (latest.current.get(room.id) > started) return
    latest.current.set(room.id, started)
    if (room.relay) return
    // Persist only the public directory ID, never URLs, diagnostics or posts.
    const failures = restoreFailures()
    if (failures.has(room.id) !== !data) {
      if (data) failures.delete(room.id)
      else failures.set(room.id,null)
      try {
        if (failures.size) sessionStorage.setItem(failureKey,JSON.stringify([...failures.keys()]))
        else sessionStorage.removeItem(failureKey)
      } catch { /* Keep the in-memory badge. */ }
    }
    const counts = data
      ? { count: data.messages.length, people: data.people, at: Date.now() }
      : null
    setSeen(old => new Map(old).set(room.id, counts))
  }
  function merge(row) {
    row = labels.get(row) || row
    if (!row.origin) return row
    const v = seen.get(row.id)
    // Preserve directory visibility on a client-side failure. Reopening retries the read.
    if (v === null && !row.relay && !row.offline) return { ...row, readFailed: true, accessLabel: ui('取得失敗 · 再試行','Read failed · Retry') }
    if (!v || Date.now() - v.at >= 900000) return row
    if (row.message_count === v.count && row.human_count === v.people) return row
    return { ...row, message_count: v.count, people: v.people, human_count: v.people }
  }
  return { observe, merge }
}

// A browser conceals CORS failures behind the same TypeError as DNS and TLS failures.
// Keep diagnostics in the current view only. Never expose response bodies or tickets.
async function fetchHistory(url, options) {
  const started = new Date().toISOString()
  const target = new URL(url)
  let response, blocked = false, policy
  function violation(event) {
    if (event.effectiveDirective === 'connect-src' && event.disposition === 'enforce'
      && target.origin === event.blockedURI.split('/').slice(0, 3).join('/')) {
      blocked = true
      policy = event.originalPolicy
    }
  }
  document.addEventListener('securitypolicyviolation', violation)
  try {
    response = await fetch(url, options)
    if (!response.ok) throw new Error()
    const data = await response.json()
    if (!Number.isSafeInteger(data?.people) || data.people < 0 || !Array.isArray(data.messages)
      || data.messages.some(m => !Number.isSafeInteger(m?.sequence) || typeof m.text !== 'string'))
      throw new RangeError()
    return data
  } catch (err) {
    // CSP violation events are queued separately from the failed request.
    if (err instanceof TypeError) await new Promise(resolve => setTimeout(resolve, 0))
    const historyCode = blocked ? 'CSP · connect-src' : options.signal.aborted ? 'TIMEOUT'
      : response && !response.ok ? 'HTTP ' + response.status
      : err instanceof SyntaxError ? 'JSON' : err instanceof RangeError ? 'DATA'
      : navigator.onLine === false ? 'OFFLINE' : 'NETWORK/CORS'
    // CORS may hide both the response and individual headers. Never infer the
    // allow-origin value from a successful request or log the raw exception.
    const allow = response?.headers.get('Access-Control-Allow-Origin')
    let allowed
    if (allow === '*' || allow === 'null') allowed = allow
    else if (allow) {
      try {
        const parsed = new URL(allow)
        if (['http:','https:'].includes(parsed.protocol) && parsed.origin === allow) allowed = parsed.origin
      } catch { /* Ignore unexpected header values. */ }
    }
    const diagnostic = {
      started, url: target.origin + target.pathname, origin: location.origin,
      status: response?.status, allowed,
      reason: historyCode === 'NETWORK/CORS' ? 'NETWORK/CORS · ' + (err instanceof TypeError ? 'TypeError' : 'Fetch') : historyCode,
    }
    throw Object.assign(new Error(), { historyCode, diagnostic, policy })
  } finally {
    document.removeEventListener('securitypolicyviolation', violation)
  }
}

// A tab can discover a newly registered origin after its document received
// connect-src. Only a new document can apply the updated allowlist.
async function refreshStalePolicy(room, oldPolicy, signal) {
  const source = room.origin + '/federation/'
  const allows = policy => policy?.match(/(?:^|;)\s*connect-src\s+([^;]+)/i)?.[1].split(/\s+/).includes(source)
  const current = () => !signal.aborted && room.address === location.pathname &&
    history.state?.policyRefresh !== room.id
  if (!current() || !oldPolicy || allows(oldPolicy)) return
  const res = await fetch('/', { cache:'no-store', redirect:'error', signal })
  if (!res.ok || !allows(res.headers.get('content-security-policy')) || !current()) return
  history.replaceState({...history.state, policyRefresh:room.id}, '', location.href)
  location.reload()
}

async function readDirect(room, url, options, {signal, initial}) {
  // Share the original ten-second budget between attempts and the policy
  // check, including in browsers without AbortSignal.any.
  const controller = new AbortController()
  const cancel = () => controller.abort()
  const timer = setTimeout(cancel, 10000)
  signal.addEventListener('abort', cancel, {once:true})
  const request = () => fetchHistory(url, {...options, signal:controller.signal})
  try {
    return await request()
  } catch (error) {
    if (signal.aborted) throw error
    if (initial && error.policy)
      await refreshStalePolicy(room, error.policy, controller.signal).catch(() => {})
    // One short retry for a connection reset before an HTTP response. Never
    // retry a write, an explicit rejection, invalid data, or a CSP failure.
    if (!initial || error.historyCode !== 'NETWORK/CORS' || error.diagnostic.status) throw error
    await new Promise(resolve => setTimeout(resolve, 400))
    if (controller.signal.aborted) throw error
    return await request()
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
  }
}

export function FederatedRoom({ path, observe, room, Thread, api, back, login, updatePolicy, onMembership }) {
  const [readable, setReadable] = useState(null)
  const [denyGuests,setDenyGuests] = useState(false)
  const joinDisabled = denyGuests || !readable || !!room.offline || room.join === false
  const [supportsMembership, setSupportsMembership] = useState(false)
  const [membership, setMembership] = useState(null)
  const joined = membership === true
  const sync = supportsMembership && !room.offline
  const [revision, retry] = useState(0)
  const [busy, setBusy] = useState(false)
  const [joinError, setJoinError] = useState('')
  const [draft, setDraft] = useState('')
  async function direct(action, body, readContext) {
    if (room.tenant) return tenantDirect(room,joined,action,body)
    if (room.relay) {
      const messages = []
      let data
      do {
        data = await api('relay/' + room.transportId + '/messages', { after: messages.length })
        if (!data.events.length && messages.length < data.last) throw Error()
        messages.push(...data.events)
      } while (messages.length < data.last)
      return { ...data, messages }
    }
    const options = {
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    }
    if (action !== 'messages') {
      options.signal = AbortSignal.timeout(10000)
      const ticket = await api('federation/proof', { id: room.id, action }, options.signal)
      options.method = 'POST'
      options.headers = { Authorization: 'Bearer ' + ticket, 'Content-Type': 'application/json' }
      options.body = JSON.stringify(body)
    }
    const url = room.origin + '/federation/' + room.remoteId + '/' + action
    if (action === 'messages') return readDirect(room, url, options, readContext)
    const res = await fetch(url, options)
    if (!res.ok) {
      if (action === 'post' && res.status === 403 && sync) retry(n => n + 1)
      throw Error(String(res.status))
    }
    return res.json()
  }
  // A directory ID is only a shortcut. The host decides whether this user can post.
  function applyMembership(value) {
    setMembership(value)
    onMembership?.(room.id, value)
  }
  useEffect(() => {
    if (!sync || busy) return
    let active = true
    let pending = false
    async function check() {
      if (pending || document.hidden) return
      pending = true
      try {
        const result = await direct('membership')
        if (typeof result.joined !== 'boolean') throw Error('Invalid membership')
        if (active) {
          applyMembership(result.joined)
          if (result.joined) setJoinError('')
        }
      } catch {
        // A failed read never removes the room from Rooms or triggers a join.
        if (active) setMembership(previous => previous === true ? true : 'error')
      } finally {
        pending = false
      }
    }
    check()
    document.addEventListener('visibilitychange', check)
    window.addEventListener('online', check)
    return () => {
      active = false
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('online', check)
    }
  }, [sync, busy, revision])

  async function changeMembership(want) {
    if (busy || (want && joinDisabled)) return
    if (login && !room.tenant) return login()
    setBusy(true)
    setJoinError('')
    try {
      const result = await direct(want ? 'join' : 'leave')
      if (result.joined !== want) throw Error('Membership not acknowledged')
      applyMembership(want)
    } catch (error) {
      if (!want) throw error
      setJoinError(ui('参加できません。掲載状況と接続を確認してください。','Could not join this room.'))
    } finally {
      setBusy(false)
    }
  }
  const checking = sync && membership === null
  const checkFailed = sync && membership === 'error'
  const joinStatus = room.offline ? ui('停止中のため参加できません', 'Offline · Cannot join')
      : room.join === false ? ui('参加受付停止中','Joining closed')
      : readable === false ? ui('履歴取得失敗 · 参加できません','History unavailable · Cannot join')
      : !readable ? ui('接続を確認中…', 'Checking connection…') : ''
  const stage = {
    path,
    offline: !!room.offline,
    room,
    checkingMembership: checking,
    denyGuests,
    joinDisabled,
    joinStatus,
    connection(data, started) {
      setReadable(!!data)
      observe(room, data, started)
    },
    name: room.name,
    members: login,
    settings: joined && sync && (
      <RoomActions room={room} onLeave={() => changeMembership(false)}/>
    ),
    label: joined ? '参加中' : '閲覧のみ',
    hostLine: <small className="host-line"><HostDescription room={room} /></small>,
    author: () => ui('参加者', 'Participant'),
    readOnly: joined ? null : (
      <div className="guest-join">
        {room.offline && room.lastVerified && <small>{lastSeen(room, '')}</small>}
        {!room.offline && login && room.hostGuests === false && <small>このホストではゲスト参加を受け付けていません。</small>}
        {checkFailed && readable ? <>
          <small role="alert">{ui('参加状態を確認できませんでした。','Could not verify membership.')}</small>
          <JoinActions onJoin={() => { setMembership(null); retry(n => n + 1) }}
            label={ui('参加状態を再確認','Check membership again')}/>
        </> : <JoinActions disabled={busy || joinDisabled || checking} onJoin={() => changeMembership(true)}
          label={joinStatus || (checking ? ui('参加状態を確認中…','Checking membership…')
            : login && !room.tenant ? ui('ログインして参加', 'Sign in to join') : ui('このルームに参加', 'Join room'))}
        />}
      </div>
    ),
    async read(context) {
      const data = await direct('messages', undefined, context)
      if (context.signal.aborted) return
      const { messages, people } = data
      if (!Number.isSafeInteger(people) || people < 0 || !Array.isArray(messages)) throw Error()
      const history = messages.map(({ sequence, text, guestName, postedAt, replyTo, reactions }) => {
        if (!Number.isSafeInteger(sequence) || typeof text !== 'string') throw Error()
        return { sequence, text, postedAt, reactions, replyTo:Number.isSafeInteger(replyTo) && replyTo>0 && replyTo<sequence ? replyTo : undefined, guestName: typeof guestName === 'string' ? guestName.slice(0, 40) : '' }
      })
      if (!login && !room.tenant && !room.relay && !room.mesh) {
        setSupportsMembership(data.supportsMembership === true)
      }
      if (room.relay) setDenyGuests(data.guests===false || data.hostGuests===false)
      updatePolicy?.(data)
      return { people, messages: history, supportsReplies:room.relay || data.supportsReactions===true, supportsReactions:data.supportsReactions===true }
    },
    anonymousHistory: true,
    react: selection => direct('react',selection),
    async post(post) {
      const n = await direct('post', post)
      if (!Number.isSafeInteger(n) || n < 1) throw Error()
      return {sequence:n}
    },
  }
  if (room.relay || (login && room.guests && !room.offline))
    return <GuestThread room={room} Thread={Thread} stage={stage} api={api} back={back} />
  return <>
    <Thread
      key={String(joined)}
      id={room.id}
      stage={stage}
      draft={draft}
      setDraft={setDraft}
      back={back}
      warning={joinError && <p role="alert">{joinError}</p>}
    />
  </>
}
