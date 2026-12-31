import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, Ban, Copy, LockKeyhole, MailPlus, UserRound } from 'lucide-react'
import { independentDM, localHandle, watchLock } from '../cli/web-dm-client.mjs'
import { Avatar } from './parity/Avatar'
import { GlassButton } from './parity/GlassControls'
import { ChatBubble } from './ChatBubble'
import { DMPreview } from './DMPreview'
import { EmptyRooms, EmptyState } from './EmptyState'
import { ListSearch } from './ListSearch'
import { Loading } from './Loading'
import { Modal } from './Modal'
import { RoomHeader } from './RoomHeader'

function failure(t, error) {
  if (error.message === '429') return t('しばらく待ってから再度お試しください。', 'Please try again later.', '请稍后再试。')
  if (error.message === '404') return t('この相手にはDMを送れません。', 'This contact is unavailable.', '无法给此联系人发送私信。')
  return t('DMを処理できません。接続と端末の鍵を確認してください。', 'Check your connection and this device’s DM key.', '请检查网络连接和本设备的私信密钥。')
}

export default function IndependentDM({ view, api, t, lang, setReading }) {
  const [instance, setInstance] = useState(null)
  const serial = useRef(0)
  const [locked, setLocked] = useState(false)
  const {user,session} = view
  // Remove decrypted contents on suspension. A new client has to authenticate
  // before a restored page can read even the local previews.
  useLayoutEffect(() => {
    let active
    function suspend() {
      active?.stop()
      active = null
      setInstance(null)
    }
    function lock() {
      suspend()
      setLocked(true)
    }
    function resume() {
      if (document.hidden) suspend()
      else if (!active && !locked) {
        active = independentDM(api, user.id, session, lock)
        setInstance({key:++serial.current, client:active})
      }
    }
    resume()
    const unsubscribe = watchLock(user.id, lock)
    window.addEventListener('pagehide', suspend)
    window.addEventListener('pageshow', resume)
    document.addEventListener('visibilitychange', resume)
    return () => {
      active?.stop()
      unsubscribe()
      window.removeEventListener('pagehide', suspend)
      window.removeEventListener('pageshow', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [api,user.id,session,locked])
  if (locked) return <main className="main-panel"><EmptyState icon={LockKeyhole}
    text={t('この端末ではDMを開けません。登録した端末でログインしてください。', 'Sign in on the device registered for DMs.', '请在已注册私信的设备上登录。')}/></main>
  return instance ? <Inbox key={instance.key} client={instance.client} {...{t,lang,setReading}}/> : <Loading/>
}

function Inbox({ client, t, lang, setReading }) {
  const [home, setHome] = useState(null)
  const [id, setId] = useState('')
  const [query, setQuery] = useState('')
  const [modal, setModal] = useState('')
  const [error, setError] = useState('')
  const [offline, setOffline] = useState(false)
  const [busy, setBusy] = useState(false)
  const writing = useRef(false)
  const generation = useRef(0)
  const room = home?.rows.find(row => row.id === id)
  useLayoutEffect(() => {
    setReading(!!room)
    return () => setReading(false)
  }, [room?.id, setReading])
  useEffect(() => {
    let live = true, timer
    async function poll() {
      const n = generation.current
      try {
        if (writing.current) return
        const data = await client.home()
        if (!live || generation.current !== n) return
        setOffline(false)
        setHome(data)
        if (data.enabled && data.dmStock) await client.topUp(data)
      } catch {
        if (live && generation.current === n) {
          setHome(null)
          setOffline(true)
        }
      } finally {
        if (live) timer = setTimeout(poll, 3000)
      }
    }
    poll()
    return () => { live = false; clearTimeout(timer) }
  }, [client])

  function show(value) {
    setModal(value)
    setError('')
  }
  async function run(action) {
    if (writing.current) return
    generation.current++
    writing.current = true
    setBusy(true)
    setError('')
    try {
      await action()
      setHome(await client.home())
      show('')
    } catch (e) {
      setError(failure(t,e))
    } finally {
      writing.current = false
      setBusy(false)
    }
  }
  if (!home) return <main className="main-panel">{offline
    ? <EmptyState icon={LockKeyhole} text={failure(t, {})}/>
    : <Loading/>}</main>
  const alert = error && <p role="alert">{error}</p>
  const compose = t('新しいDM', 'New DM', '新私信')
  const contact = t('自分のDM ID', 'Your DM ID', '我的私信 ID')
  const block = t('ブロック', 'Block', '屏蔽')
  const rows = home.rows.filter(r => r.partner.includes(query.trim()))
  const blockUser = (partner, undo = false) => run(async () => {
    await client.call(undo ? 'unblock' : 'block', {partner})
    setId('')
  })
  if (room) return <Conversation key={id} {...{client,room,t,lang,run,busy,block,alert}}
    back={() => {setId('');show('')}} onBlock={() => blockUser(room.partner)}/>
  return <main className="main-panel"><section className="settings-page inbox" translate="no">
    {home.enabled && <ListSearch label={t('DM IDで検索','Search by DM ID','搜索私信 ID')} value={query} onChange={setQuery}/>}
    <div className="page-heading inbox-heading"><h1>DM</h1>
      {home.enabled && <>
        <button type="button" className="toolbar-button" aria-label={contact} onClick={() => show('contact')}><UserRound size={20}/></button>
        <GlassButton flat className="primary-button" onClick={() => show('compose')}><MailPlus size={17}/>{compose}</GlassButton>
      </>}
    </div>
    {!modal && alert}
    {!home.enabled ? <EmptyState icon={LockKeyhole} text={t(
      'このサーバー内の暗号化DMを、このブラウザだけで使えます。ブラウザのデータを消すと鍵と履歴は復元できません。',
      'Encrypted DMs on this server work in this browser only. Clearing browser data permanently removes your keys and history.',
      '本服务器的加密私信仅限此浏览器使用。清除浏览器数据后，密钥和记录将无法恢复。')}>
      <GlassButton flat className="primary-button" disabled={busy} onClick={() => run(client.enable)}>
        {t('この端末でDMを使う','Enable DMs on this device','在此设备上启用私信')}
      </GlassButton>
    </EmptyState> : rows.length === 0 ? <EmptyRooms tab="dm" query={query}>
      {!query && <button type="button" className="outline-button" onClick={() => show('contact')}>{contact}</button>}
    </EmptyRooms> : <ul className="room-rows">
      {rows.map(r => <li key={r.id}>
        <button className="room-row" type="button" onClick={() => {show('');setId(r.id)}}>
          <Avatar name={r.partner}/>
          <span className="room-row-copy"><strong dir="ltr">{r.partner}</strong>
            <span className="room-row-preview">
              <DMPreview api={client.call} room={r} me={home.me} storage={client.storage}/>
              {r.intro.waiting && <span className="dm-row-status">{r.owner
                ? t('承認待ち','Pending','待确认') : t('リクエスト','Request','请求')}</span>}
            </span>
          </span>
        </button>
      </li>)}
    </ul>}
    {modal === 'contact' && <Modal title={contact} onClose={() => show('')} closeDisabled={busy}>
      <div className="modal-form stage-form">
        <Address {...{home,t,contact}}/>
        {home.blocked.length > 0 && <strong>{t('ブロック中','Blocked contacts','已屏蔽联系人')}</strong>}
        {home.blocked.map(partner => <div className="stage-line" key={partner}>
          <span dir="ltr">{partner}</span>
          <button type="button" className="outline-button" disabled={busy} onClick={() => blockUser(partner,true)}>
            {t('解除','Unblock','取消屏蔽')}</button>
        </div>)}
        {alert}
      </div>
    </Modal>}
    {modal === 'compose' && <Modal title={compose} onClose={() => show('')} closeDisabled={busy}>
      <Write {...{t,busy,alert,run,client}} mine={home.dmHandle} enter={setId}/>
    </Modal>}
  </section></main>
}

function Address({home,t,contact}) {
  const [copied,setCopied] = useState(false)
  const field = useRef(null)
  return <>
    <p>{t('同じサーバーでDMを受け取りたい相手にだけ共有してください。','Share this ID only with people on this server you want to hear from.','请仅与本服务器上允许向您发送私信的联系人分享。')}</p>
    <textarea rows={2} aria-label={contact} ref={field} value={home.dmHandle} dir="ltr" readOnly onClick={e => e.target.select()}/>
    <button type="button" className="outline-button" onClick={async () => {
      try {
        await navigator.clipboard.writeText(home.dmHandle)
        setCopied(true)
      } catch { field.current?.select() }
    }}><Copy size={16}/>{copied ? t('コピーしました','Copied','已复制') : t('IDをコピー','Copy ID','复制 ID')}</button>
  </>
}

function Write({t,busy,alert,run,client,mine,enter,room}) {
  const [address, setAddress] = useState(room?.partner || '')
  const [text, setText] = useState('')
  const op = useRef(null)
  const partner = address.trim()
  const disabled = busy || !text.trim() || !localHandle.test(partner) || partner === mine
  const send = t('送信','Send','发送')
  const message = t('メッセージ','Message','消息')
  function submit(e) {
    e.preventDefault()
    if (disabled) return
    op.current ??= crypto.randomUUID()
    run(async () => {
      const {id} = await client.send({id:room?.id,partner,text,op:op.current})
      op.current = null
      setText('')
      enter?.(id)
    })
  }
  const field = <textarea rows={room ? 1 : 3} aria-label={message} placeholder={message} required
    maxLength={2000} autoCorrect="off" autoComplete="off" readOnly={busy} spellCheck={false} value={text}
    onChange={e => {op.current = null;setText(e.target.value)}}/>
  if (room) return <form className="composer" onSubmit={submit}><div className="composer-line">
    {field}<button className="send-button" type="submit" aria-label={send} disabled={disabled}><ArrowUp size={20}/></button>
  </div></form>
  return <form className="modal-form stage-form" onSubmit={submit}>
    <label>{t('相手のDM ID','Recipient DM ID','对方的私信 ID')}
      <input autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} required dir="ltr"
        value={address} onChange={e => {op.current = null;setAddress(e.target.value)}} placeholder="@dm_…" readOnly={busy}/>
    </label>
    <label>{message}{field}</label>
    <small>{t('同じサーバーの相手に、承認前は5通まで送れます。','You can send up to five messages before approval on this server.','在对方同意之前，可向本服务器上的联系人发送最多五条消息。')}</small>
    {alert}
    <GlassButton flat type="submit" className="primary-button" disabled={disabled}>{send}</GlassButton>
  </form>
}

function Conversation({client,room,t,lang,back,run,busy,block,alert,onBlock}) {
  const [log,setLog] = useState(null)
  const [confirm,setConfirm] = useState(false)
  const follow = useRef(true)
  const scroll = useRef(null)
  const composer = useRef(null)
  const {id,last,owner,timelineVersion,intro:{waiting}} = room
  useEffect(() => {
    let live = true
    client.open(room).then(messages => {
      if (live) setLog(messages)
    }, () => { if (live) setLog(false) })
    return () => { live = false }
  }, [client,id,timelineVersion])
  useLayoutEffect(() => {
    const pane = scroll.current
    const node = composer.current
    if (!node || !pane) return
    function resize() {
      node.parentElement.style.setProperty('--composer-height', node.offsetHeight + 'px')
      if (follow.current) pane.scrollTop = pane.scrollHeight
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(node)
    return () => observer.disconnect()
  }, [log])
  const remaining = 5 - last
  return <>
    <RoomHeader path={<strong className="dm-title" dir="ltr">{room.partner}</strong>} back={busy ? undefined : back}
      messages={log} scroll={scroll} actions={<button type="button" className="toolbar-button" aria-label={block}
        disabled={busy} onClick={() => setConfirm(true)}><Ban size={19}/></button>}/>
    <main className="main-panel"><section className="chat-panel" translate="no">
      <div ref={scroll} className="chat-scroll" tabIndex={-1} aria-label={t('DM履歴','DM history','私信记录')}
        onScroll={({currentTarget:p}) => {follow.current = p.scrollHeight - p.scrollTop - p.clientHeight < 44}}>
        <div className="chat-inner">
          {log === null ? <Loading/> : !log ? <p role="alert">{failure(t,{})}</p> :
            log.map(m => <ChatBubble key={m.sequence} sequence={m.sequence} own={m.author === room.self}
              avatar={<Avatar name={room.partner}/>}
              meta={m.postedAt && <time>{new Date(m.postedAt).toLocaleTimeString(lang,{hour:'2-digit',minute:'2-digit'})}</time>}>
              <span className="message-body" dir="auto">{m.text}</span>
            </ChatBubble>)}
        </div>
      </div>
      <div className="composer-area" ref={composer}>
        {!confirm && alert}
        {waiting && owner && <p className="dm-limit" role="status">{remaining > 0
          ? t('承認前にあと'+remaining+'通送れます','Messages left before approval · '+remaining,'对方同意前还可发送 '+remaining+' 条消息')
          : t('5通送信しました。承認をお待ちください。','Five sent. Waiting for approval.','已发送五条消息，请等待对方同意。')}</p>}
        {log && (waiting && !owner ? <div className="dm-consent">
          <p>{t('承認すると、この相手と続けて会話できます。','Accept to continue this conversation.','接受后即可继续对话。')}</p>
          <GlassButton flat className="primary-button" disabled={busy || log.length === 0}
            onClick={() => run(() => client.accept(id))}>{t('承認する','Accept','接受')}</GlassButton>
        </div> : (!waiting || remaining > 0) && <Write {...{room,client,t,run,busy}}/>)}
      </div>
    </section></main>
    {confirm && <Modal title={block} closeDisabled={busy} onClose={() => setConfirm(false)}>
      <div className="modal-form stage-form">
        <strong dir="ltr" className="message-body">{room.partner}</strong>
        <p>{t('ブロックすると会話が終了します。解除してもこの履歴は再表示できません。',
          'Blocking ends this conversation. Unblocking won’t restore its history.',
          '屏蔽会结束此对话。取消屏蔽后也无法恢复聊天记录。')}</p>
        {alert}
        <button className="primary-button agent-delete-submit" type="button" disabled={busy} onClick={onBlock}>{block}</button>
      </div>
    </Modal>}
  </>
}
