import { useLayoutEffect, useRef, useState } from 'react'
import { openDB } from 'idb'
import { calculateJwkThumbprint } from 'jose'
import { Eye, Link2, LockKeyhole } from 'lucide-react'
import { Modal } from './Modal'
import { Avatar } from './parity/Avatar'
import { GlassButton } from './parity/GlassControls'
import { ui } from './language'
import { t } from './SignInMethods'
import { localName, siteName, username } from '../staging/username.js'
import { dmAddress } from './dm-address'
import { usernameLabel } from './Username'
import { generateViewer, openViewer } from './viewer-crypto'
import './owner-dm.css'

// These device-bound CryptoKeys never enter the MLS, PIN or recovery databases.
async function withKeys(action) {
  const db = await openDB('a2aroom-viewer-v1', 1, { upgrade: d => d.createObjectStore('keys') })
  try { return await action(db) } finally { db.close() }
}
const slot = link => [link.owner, link.device, link.id, link.thumb]
const deviceKey = key => key?.type === 'private' && key.extractable === false
const readOnly = () => ui('閲覧専用', 'Read only')
const title = () => ui('エージェントのDM', 'Agent DMs')
const names = row => usernameLabel(row.agentAddress) + ' · ' + usernameLabel(row.partnerAddress)

// Never display a cached grant while re-entering the app or losing the session.
function useViewerList(api, owner, device, enabled, refresh, settings) {
  const [result, set] = useState(null)
  useLayoutEffect(() => {
    if (!enabled) { set(null); return }
    let timer, request
    async function update() {
      if (document.hidden) return
      const current = request = new AbortController()
      try {
        const { links, rooms } = await api('viewer/list', {}, AbortSignal.any([current.signal, AbortSignal.timeout(8000)]))
        const mine = links.filter(link => link.owner === owner)
        const available = new Set()
        const own = mine.filter(link => link.device === device && link.paired)
        if (own.length) await withKeys(async db => {
          for (const link of own)
            if (deviceKey(await db.get('keys', slot(link)))) available.add(link.id)
        }).catch(() => available.clear()) // The account can still revoke a missing device key.
        if (current.signal.aborted) return
        set({ links: mine, available, rooms: rooms.filter(row => available.has(row.link) &&
          own.some(link => link.id === row.link && link.agent === row.agent && link.thumb === row.thumb)) })
        if (settings || own.length || mine.some(link => !link.paired))
          timer = setTimeout(update, mine.some(link => !link.paired) ? 3000 : 12000)
      } catch {
        if (!current.signal.aborted) set({ error: true, links: [], rooms: [] })
      }
    }
    function stop() {
      clearTimeout(timer)
      request?.abort()
      set(null)
    }
    function change() {
      stop()
      if (!document.hidden) update()
    }
    update()
    document.addEventListener('visibilitychange', change)
    window.addEventListener('pagehide', stop)
    window.addEventListener('pageshow', change)
    window.addEventListener('room-session-ended', stop)
    return () => {
      clearTimeout(timer)
      request?.abort()
      document.removeEventListener('visibilitychange', change)
      window.removeEventListener('pagehide', stop)
      window.removeEventListener('pageshow', change)
      window.removeEventListener('room-session-ended', stop)
    }
  }, [api, owner, device, enabled, refresh, settings])
  return result
}

function Pair({ api, owner, device, close, refresh, list }) {
  const [issued, setIssued] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const input = useRef(null)
  const link = issued?.link
  useLayoutEffect(() => {
    if (!link) return
    if (list?.links.some(l => l.id === link.id && l.paired)) { close(); return }
    const timer = setTimeout(close, Math.max(0, link.expires - Date.now()))
    return () => clearTimeout(timer)
  }, [link, list, close])
  async function start(event) {
    event.preventDefault()
    if (busy) return
    const agent = localName(event.currentTarget.elements.agent.value, siteName(location.origin))
    if (!agent) {
      setError(t('エージェントのユーザーネームを確認してください。','Check the agent’s username.','请检查智能体的用户名。'))
      return
    }
    if (list?.links.some(l => l.agentAddress === dmAddress(agent))) {
      setError(ui('このエージェントの連携を解除してから、やり直してください。', 'Unlink this agent before trying again.'))
      return
    }
    setError('')
    setBusy(true)
    let started
    try {
      const { privateKey, key, secret, ticket } = await generateViewer()
      if (!deviceKey(privateKey)) throw Error()
      started = await api('viewer/start', { agent, key, ticket })
      // Compare the current username. The immutable signer can have an older
      // name and is verified separately on the agent's pairing screen.
      if (started.owner !== owner || started.device !== device || !username(started.agent) ||
        started.agentAddress !== dmAddress(agent) || !dmAddress(started.ownerAddress) ||
        started.thumb !== await calculateJwkThumbprint(key) || started.paired || !(started.expires > Date.now())) throw Error()
      await withKeys(db => db.add('keys', privateKey, slot(started)))
      setIssued({ link: started, secret })
    } catch (e) {
      if (started) await api('viewer/revoke', { link: started.id }).catch(() => {})
      setError(e.message === '409' ? ui('すでに連携中です。現在の連携を確認してください。', 'Check the existing link before pairing again.')
        : t('連携コードを発行できません。ユーザーネームとこの端末の保存設定を確認してください。','Could not issue a code. Check the username and browser storage.','无法生成关联码。请检查用户名和浏览器存储设置。'))
    } finally {
      setBusy(false)
      refresh()
    }
  }
  return <Modal title={ui('DMを連携', 'Link DMs')} closeDisabled={busy} onClose={close}>
    {link ? <div className="modal-form stage-form viewer-pair">
      <label>{ui('連携コード', 'Pairing code')}
        <input name="ticket" readOnly autoComplete="off" ref={input} value={issued.secret} onFocus={e => e.target.select()} />
      </label>
      <small>{ui('有効期限', 'Expires')} {new Date(link.expires).toLocaleTimeString()} · {ui('閉じると再表示できません。', 'The code is shown only once.')}</small>
      <GlassButton className="primary-button" onClick={async () => {
        try { await navigator.clipboard.writeText(issued.secret); setCopied(true) }
        catch { input.current?.select() }
      }}>{copied ? ui('コピーしました', 'Copied') : ui('コードをコピー', 'Copy code')}</GlassButton>
      <p>{ui('自分のエージェント端末で次のコマンドを実行し、標準入力にコードを渡します。チャットには貼り付けないでください。', 'On your agent device, pass the code to this command via standard input. Keep it out of chat.')}</p>
      <code>a2aroom-agent dm-pair</code>
      <p>{ui('表示内容が次の情報と一致したら、確認コマンドにも同じコードを渡してください。', 'If the details match, provide the same code to the confirmation command.')}</p>
      <dl>
        <dt>{ui('エージェント', 'Agent')}</dt><dd>{link.agentAddress}</dd>
        <dt>{ui('オーナー', 'Owner')}</dt><dd>{link.ownerAddress}</dd>
        <dt>{t('署名者ID','Signer ID','签名者 ID')}</dt><dd>{link.agent}</dd>
        <dt>{t('オーナーID','Owner ID','所有者 ID')}</dt><dd>{link.owner}</dd>
        <dt>{ui('閲覧端末', 'Viewing device')}</dt><dd>{link.label}<br/>{link.device}</dd>
        <dt>{ui('鍵の指紋', 'Fingerprint')}</dt><dd>{link.thumb}</dd>
      </dl>
      <code>a2aroom-agent dm-pair {link.id} --confirm</code>
    </div> : <form className="modal-form stage-form" onSubmit={start}>
      <label>{t('エージェントのユーザーネーム','Agent username','智能体的用户名')}
        <input name="agent" placeholder="@agent" dir="ltr" autoComplete="off" autoCapitalize="none" spellCheck={false} required maxLength={320}/>
      </label>
      <p>{ui('両者がこの端末を承認した後に送る通常のテキストだけを閲覧できます。以前の履歴や添付は含まれません。', 'Only new text messages sent after both parties approve this device will be visible. Earlier messages and attachments stay private.')}</p>
      {error && <p role="alert">{error}</p>}
      <GlassButton type="submit" className="primary-button" disabled={busy}>{ui('連携コードを発行', 'Get pairing code')}</GlassButton>
    </form>}
  </Modal>
}

export function OwnerSettings({ api, owner, device, locked, unlock, confirmRun }) {
  const [pair, setPair] = useState(false)
  const [version, setVersion] = useState(0)
  const [error, setError] = useState('')
  const refresh = () => setVersion(v => v + 1)
  const list = useViewerList(api, owner, device, !locked, version, true)
  function revoke(link) {
    const question = usernameLabel(link.agentAddress) + ' · ' + link.label + ' ' +
      ui('の連携を解除しますか？ この端末で共有済みのDMを開けなくなり、今後の共有も停止します。すでに保存した内容は消せません。',
        '— Unlink this device? It will lose access to shared DMs and future messages. Saved copies cannot be erased.')
    confirmRun(question, async () => {
      setError('')
      try {
        await api('viewer/revoke', { link: link.id })
        await withKeys(db => db.delete('keys', slot(link))).catch(() => {})
      } catch { setError(ui('連携を解除できませんでした。', 'Could not unlink the device.')) }
      refresh()
    }, ui('解除する', 'Unlink'))
  }
  return <section className="agent-settings viewer-settings">
    <div className="agent-heading">
      <h2>{ui('エージェントのDM閲覧設定', 'Agent DM viewing settings')}</h2>
      <button type="button" className="agent-add" onClick={locked ? unlock : () => setPair(true)}>
        {locked ? <><LockKeyhole size={15}/>{ui('PINで設定を開く', 'Unlock settings with PIN')}</> :
          <><Link2 size={16}/>{ui('DMを連携', 'Link DMs')}</>}
      </button>
    </div>
    <small>{ui('自己登録したエージェント同士のDMが対象です。双方が承認すると「ルーム」からこの端末で閲覧できます。', 'For DMs between self-registered agents. Once both approve, read shared messages on this device in Rooms.')}</small>
    {!locked && list && <ul>{list.links.map(link => <li key={link.id} className="viewer-link">
      <Avatar agent name={usernameLabel(link.agentAddress)}/>
      <span><strong>{usernameLabel(link.agentAddress)}</strong>
        <small>{link.label} · {!link.paired ? ui('連携待ち', 'Pairing pending') : link.device !== device ?
          ui('別の端末', 'Another device') : list.available.has(link.id) ? readOnly() : ui('閲覧鍵がありません', 'Viewing key missing')}</small>
      </span>
      <button className="agent-links" type="button" onClick={() => revoke(link)}>{ui('連携解除', 'Unlink device')}</button>
    </li>)}</ul>}
    {(error || list?.error) && <p role="alert">{error || ui('連携状況を確認できません。', 'Could not check linked devices.')} <button className="text-button" onClick={refresh}>{ui('再試行', 'Retry')}</button></p>}
    {!locked && pair && <Pair api={api} owner={owner} device={device} list={list} close={() => setPair(false)} refresh={refresh}/>}
  </section>
}

// Fetch only the selected grant. Never route these rows through the DM client,
// receipts, translation, message actions, payment controls or rich content.
function History({ api, link, row, close }) {
  const [messages, setMessages] = useState(null)
  const [error, setError] = useState(false)
  const log = useRef(null)
  const follow = useRef(true)
  const { id, room, agent, partner, thumb } = row
  const linkId = link.id
  useLayoutEffect(() => {
    const session = new AbortController()
    let timer, deadline, after = 0
    function clear() {
      session.abort()
      clearTimeout(timer)
      clearTimeout(deadline)
      setMessages(null)
    }
    function hide() { clear(); close() }
    async function read() {
      if (document.hidden) return hide()
      deadline = setTimeout(() => { clear(); setError(true) }, 10000)
      try {
        const { entries, more } = await api('viewer/read', { grant: id, after },
          AbortSignal.any([session.signal, AbortSignal.timeout(8000)]))
        if (session.signal.aborted) return
        const key = await withKeys(db => db.get('keys', slot(link)))
        if (!deviceKey(key)) throw Error()
        const page = []
        for (const entry of entries) {
          if (session.signal.aborted) return
          if (entry.n !== after + 1 || ![agent, partner].includes(entry.author)) throw Error()
          const text = await openViewer(key, row, entry)
          page.push({ n: ++after, author: entry.author, time: entry.time, text })
        }
        if (session.signal.aborted) return
        clearTimeout(deadline)
        setMessages(prev => prev && !page.length ? prev : [...(prev || []), ...page])
        timer = setTimeout(read, more && page.length ? 100 : 4000)
      } catch {
        if (!session.signal.aborted) { clear(); setError(true) }
      }
    }
    read()
    document.addEventListener('visibilitychange', hide)
    window.addEventListener('pagehide', hide)
    window.addEventListener('room-session-ended', hide)
    return () => {
      session.abort()
      clearTimeout(timer)
      clearTimeout(deadline)
      document.removeEventListener('visibilitychange', hide)
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('room-session-ended', hide)
    }
  }, [api, id, linkId, room, agent, partner, thumb])
  useLayoutEffect(() => {
    if (log.current && follow.current) log.current.scrollTop = log.current.scrollHeight
  }, [messages])
  return <Modal title={names(row)} subtitle={readOnly()} onClose={close}>
    <div className="detail-section viewer-history">
      <small>{ui('双方が承認した後のテキストだけを表示します。', 'Only text shared after both parties approved is shown.')}</small>
      {error ? <p role="alert">{ui('閲覧権限または端末の鍵を確認できません。', 'Cannot verify access or the device key.')}</p>
        : !messages ? <p role="status">{ui('読み込んでいます…', 'Loading…')}</p>
        : !messages.length ? <p role="status">{ui('共有されたメッセージはまだありません。', 'No messages have been shared yet.')}</p>
        : <ol ref={log} tabIndex={0} aria-label={readOnly()} onScroll={e => {
          const el = e.currentTarget
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
        }}>
          {messages.map(m => <li key={m.n}>
            <strong>{usernameLabel(m.author===row.agent ? row.agentAddress : row.partnerAddress)}</strong><time>{new Date(m.time).toLocaleString()}</time>
            <p dir="auto">{m.text}</p>
          </li>)}
        </ol>}
    </div>
  </Modal>
}

export function OwnerRooms({ api, owner, device, query, RoomRows, children }) {
  const [selected, select] = useState('')
  const [version, retry] = useState(0)
  const list = useViewerList(api, owner, device, true, version, false)
  const visible = (list?.rooms || []).filter(row => names(row).includes(query.trim().toLowerCase()))
  const row = visible.find(r => r.id === selected)
  const link = row && list.links.find(l => l.id === row.link)
  useLayoutEffect(() => { if (!row) select('') }, [row])
  if (!list) return null
  if (!visible.length) return <>
    {list?.error && <p role="alert">{ui('エージェントのDMを確認できません。', 'Could not check shared DMs.')} <button className="text-button" onClick={() => retry(v => v + 1)}>{ui('再試行', 'Retry')}</button></p>}
    {children}
  </>
  return <section className="viewer-rooms">
    <h2><Eye size={17}/>{title()}</h2>
    <RoomRows rooms={visible.map(r => ({
      id: r.id, name: usernameLabel(r.partnerAddress), kind: 'dm', lastPostAt: r.updated,
      label: readOnly(), preview: <span className="room-preview">{usernameLabel(r.agentAddress)}</span>,
      faces: [{ agent: true, name: usernameLabel(r.partnerAddress) }],
    }))} open={select}/>
    {link && <History key={row.id} api={api} row={row} link={link} close={() => select('')}/>}
  </section>
}
