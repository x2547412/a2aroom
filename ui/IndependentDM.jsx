import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Ban, LoaderCircle, LockKeyhole, UserRound, Network } from 'lucide-react'
import { DirectSession } from './IndependentDirectSession'
import { independentDM, watchLock } from '../cli/web-dm-client.mjs'
import { GlassButton } from './parity/GlassControls'
import { privateHistory } from './ChatResponses'
import { changeControl } from './message-controls'
import { dmRow } from './DMPreview'
import { EmptyRooms, EmptyState } from './EmptyState'
import { ui } from './language'
import { DirectoryToolbar, RoomRows } from './RoomLists'
import { Loading } from './Loading'
import { GuestRequests, DMReport } from './DMSafety'
import { t as phrase } from './SignInMethods'
import { IndependentPin } from './IndependentRecovery'
import { guestStatus, enableGuest, officialGuest } from './browser-inbox'
import { Modal } from './Modal'
import { ProfileHandle } from './RoomMembers'
import { RecipientField, usernameLabel } from './Username'
import { dmAddress } from './dm-address'

function failure(t, error) {
  if (error.message === '429') return t('しばらく待ってから再度お試しください。', 'Please try again later.', '请稍后再试。')
  if (error.message === '404') return t('この相手にはDMを送れません。', 'This contact is unavailable.', '无法给此联系人发送私信。')
  return t('DMを処理できません。接続と端末の鍵を確認してください。', 'Check your connection and this device’s DM key.', '请检查网络连接和本设备的私信密钥。')
}

export function BrowserDM({local,api,...props}) {
  const [id,setId]=useState()
  const [attempt,retry]=useState(0)
  const [error,fail]=useState(null)
  useEffect(()=>{
    let live=true
    guestStatus(local,api).then(current=>{if(live)setId(current)},e=>{if(live)fail(e)})
    return ()=>{live=false}
  },[local,api,attempt])
  if(error)return <main className="main-panel">
    <EmptyState icon={LockKeyhole} text={failure(phrase,error)}>
      <button type="button" className="outline-button" onClick={()=>{fail(null);retry(n=>n+1)}}>
        {phrase('再試行','Try again','重试')}
      </button>
    </EmptyState>
  </main>
  if(id===undefined)return <Loading/>
  return <IndependentDM {...props} t={phrase} view={{user:{id},session:id}} guest local={local} api={api}/>
}

export default function IndependentDM({ guest=false,local=true,view, api, t, Thread, compose, setCanDM, setReading, onComposed }) {
  const [instance, setInstance] = useState(null)
  const serial = useRef(0)
  const invitation = useRef(null)
  const pauseInvite = useRef(null)
  const [locked, setLocked] = useState(false)
  const {user,session} = view
  // Remove decrypted contents on suspension. A new client has to authenticate
  // before a restored page can read even the local previews.
  useLayoutEffect(() => {
    let active, unsubscribe, client
    let identity = user.id
    function bind() {
      unsubscribe?.()
      unsubscribe = watchLock(identity, lock)
      return guest && !local ? officialGuest(identity,lock)
        : independentDM(api,identity,guest ? identity : session,lock,guest)
    }
    function forget() {
      const pending=invitation.current
      invitation.current=null
      if(pending){
        clearTimeout(pending.timer)
        pending.client.finish().catch(()=>{})
      }
    }
    function suspend() {
      forget()
      deactivate()
    }
    function deactivate() {
      client?.stop()
      client = null
      active = null
      setInstance(null)
    }
    function lock() {
      suspend()
      setLocked(true)
    }
    function resume() {
      if (document.hidden) {
        // Only an unsigned invitation can survive switching apps to share
        // its code. Re-enter through the vault and recheck the session.
        const pending=pauseInvite.current?.()
        if(pending){
          forget()
          invitation.current={client:pending,timer:setTimeout(forget,Math.max(0,pending.expires-Date.now()))}
        }
        deactivate()
      }
      else if (!active && !locked) {
        // Bind the first identity in this session without remounting the draft.
        client = guest && !identity ? null : bind()
        const current = {
          key: ++serial.current,
          client,
          async activate() {
            if (active !== current || !guest) throw Error('401')
            if (!client) {
              const id = await guestStatus(local,api)
              if (active !== current) throw Error('401')
              const next = id || await enableGuest(local,api)
              if (active !== current) throw Error('401')
              identity = next
              client = bind()
            }
            return client
          },
        }
        active = current
        setInstance(current)
      }
    }
    resume()
    window.addEventListener('pagehide', suspend)
    window.addEventListener('pageshow', resume)
    document.addEventListener('visibilitychange', resume)
    return () => {
      forget()
      client?.stop()
      active = null
      unsubscribe?.()
      window.removeEventListener('pagehide', suspend)
      window.removeEventListener('pageshow', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [api,user.id,session,locked,local,guest])
  if (locked) return <main className="main-panel"><EmptyState icon={LockKeyhole}
    text={t('この端末ではDMを開けません。登録した端末でログインしてください。', 'Sign in on the device registered for DMs.', '请在已注册私信的设备上登录。')}/></main>
  if (!instance)return <Loading/>
  const direct=!guest && local && view.directPreview===true && {api,host:view.host,invitation,pauseInvite,
    account:user.id,session,allowPause:view.directPause===true,allowLinked:view.directLinked===true}
  const inbox=<Inbox key={instance.key} guest={guest} initial={instance.client} activate={instance.activate} {...{direct,t,Thread,request:compose,setCanDM,setReading,onComposed}}/>
  return guest ? inbox : <IndependentPin key={instance.key} {...{api,user,session}} client={instance.client}
    close={()=>{location.hash='rooms'}}>{inbox}</IndependentPin>
}

function Inbox({ guest, initial, activate, direct, t, Thread, request, setCanDM, setReading, onComposed }) {
  const [client, setClient] = useState(initial)
  const [home, setHome] = useState(null)
  const [id, setId] = useState('')
  const [query, setQuery] = useState('')
  const [modal, setModal] = useState(()=>direct && direct.invitation.current?'direct':'')
  const [error, setError] = useState('')
  const [offline, setOffline] = useState(false)
  const [busy, setBusy] = useState(false)
  const writing = useRef(false)
  const generation = useRef(0)
  const opened=useRef(request)
  const available = (guest && !client) || home?.enabled
  const canCompose = !!available && !home?.device
  const canDirect = !!direct && !!available && (!home?.device || direct.allowLinked)
  useLayoutEffect(()=>{
    setCanDM(canCompose)
    return ()=>setCanDM(false)
  },[canCompose,setCanDM])
  useEffect(()=>{
    if(request===-1 && canCompose) {
      show('compose')
      opened.current=0
      onComposed()
      return
    }
    if (opened.current === request) return
    opened.current=request
    if (canCompose && !writing.current) show('compose')
  },[request,canCompose])
  const room = home?.rows.find(row => row.id === id)
  useLayoutEffect(() => {
    setReading(!!room)
    return () => setReading(false)
  }, [room?.id, setReading])
  const drafting = guest && modal === 'compose'
  useEffect(() => {
    // A new inbox has no client and must never register during a poll.
    if (!client || drafting) return
    let live = true, timer
    async function poll() {
      const n = generation.current
      try {
        if (writing.current) return
        let data = await client.home()
        if (guest && live && !data.enabled) data=await client.enable()
        if (!live || generation.current !== n) return
        setOffline(false)
        setHome(data)
        if (data.enabled && data.dmStock) await client.topUp(data)
      } catch {
        if (live && generation.current === n) {
          // This unmount ends a cross-server session. Do not mount a
          // new invitation screen on reconnect before the user asks.
          setModal(previous=>previous==='direct'?'':previous)
          setHome(null)
          setOffline(true)
        }
      } finally {
        if (live) timer = setTimeout(poll, 3000)
      }
    }
    poll()
    return () => { live = false; clearTimeout(timer) }
  }, [client, drafting])

  function show(value) {
    setModal(value)
    setError('')
  }
  async function run(action, nextModal = '') {
    if (writing.current) return
    generation.current++
    writing.current = true
    setBusy(true)
    setError('')
    try {
      // Only a validated send or an explicit request for our username reaches
      // this point without a client. Keep the same operation ID across retries.
      const current = client || await activate()
      if (!client) {
        let data = await current.home()
        if (!data.enabled) data = await current.enable()
        else if (data.dmStock) await current.topUp(data)
        setHome(data)
        setClient(current)
      }
      if (action) {
        await action(current)
        setHome(await current.home())
      }
      show(nextModal)
      return true
    } catch (e) {
      setError(failure(t,e))
    } finally {
      writing.current = false
      setBusy(false)
    }
  }
  if (client && !home) return <main className="main-panel">{offline
    ? <EmptyState icon={LockKeyhole} text={failure(t, {})}/>
    : <Loading/>}</main>
  const alert = error && <p role="alert">{error}</p>
  const compose = t('新しいDM', 'New DM', '新私信')
  const contact = t('自分のユーザーネーム', 'Your username', '我的用户名')
  const block = t('ブロック', 'Block', '屏蔽')
  const openingName = !client && busy && !modal
  const showName = () => client ? show('contact') : run(null, 'contact')
  const rows = (home?.rows || []).filter(r => usernameLabel(r.partnerAddress).toLowerCase().includes(query.trim().toLowerCase()))
  async function blockUser(partner, undo = false) {
    if(await run(()=>client.call(undo ? 'unblock' : 'block', {partner})))setId('')
  }
  if (room) return <Conversation key={id} {...{client,room,t,Thread,run,busy,block,alert}}
    back={() => {setId('');show('')}} onBlock={() => blockUser(room.partner)}/>
  if(canDirect && modal==='direct')return <DirectSession {...direct} {...{t,Thread,setReading}} close={()=>show('')}/>
  return <main className="main-panel"><section className="settings-page inbox" translate="no">
    <DirectoryToolbar tab="dm" query={query} setQuery={setQuery} searchable={available}
      actions={available && <>
        {canDirect && <button type="button" data-direct="open" className="toolbar-button"
          aria-label={t('サーバー間DM','Cross-server DM','跨服务器私信')} disabled={busy} onClick={()=>show('direct')}>
          <Network size={20} aria-hidden="true"/>
        </button>}
        <button type="button" className="toolbar-button" aria-label={contact} disabled={busy} aria-busy={openingName} onClick={showName}>
          {openingName ? <LoaderCircle className="signin-spinner" size={20} aria-hidden="true"/> : <UserRound size={20}/>}
        </button>
      </>}/>
    {!modal && alert}
    {!available ? <EmptyState icon={LockKeyhole} text={t(
      'このブラウザで暗号化DMを有効にします。別の端末への引き継ぎはセキュリティ設定から行えます。',
      'Enable encrypted DMs here. Use Security settings to back up conversations for another browser.',
      '在此浏览器上启用加密私信。可在安全设置中备份会话以在其他设备恢复。')}>
      <GlassButton flat className="primary-button" disabled={busy} onClick={() => run(client.enable)}>
        {t('この端末でDMを使う','Enable DMs on this device','在此设备上启用私信')}
      </GlassButton>
    </EmptyState> : rows.length === 0 ? <EmptyRooms tab="dm" query={query}>
      {!query && guest && <small>{t(
        'ゲストのDMはこのブラウザ限定です。サイトデータを消すと復元できません。',
        'Guest DMs are only available in this browser. Clearing site data removes access.',
        '访客私信仅限此浏览器。清除网站数据后将无法恢复。'
      )}</small>}
      {!query && <button type="button" className="outline-button" disabled={busy} aria-busy={openingName} onClick={showName}>{openingName ? ui('読み込み中', 'Loading') : contact}</button>}
    </EmptyRooms> : <RoomRows open={id => {show(''); setId(id)}} rooms={rows.map(r => ({
      id:r.id,kind:r.kind,lastPostAt:r.lastPostAt,faces:[{name:usernameLabel(r.partnerAddress)}],
      ...dmRow(r,{api:client.call, me:home.device || home.me, storage:client.storage}),
    }))}/>}
    {modal === 'contact' && <Modal title={contact} onClose={() => show('')} closeDisabled={busy}>
      <div className="modal-form stage-form">
        {dmAddress(home.address) ? <ProfileHandle handle={dmAddress(home.address)}/>
          : <p role="alert">{usernameLabel(null)}</p>}
        <GuestRequests enabled={home.guestDMs} busy={busy}
          change={enabled=>run(()=>client.call('guest-dm-policy',{enabled}))}/>
        {home.blocked.length > 0 && <strong>{t('ブロック中','Blocked contacts','已屏蔽联系人')}</strong>}
        {home.blocked.map(partner => <div className="stage-line" key={partner}>
          <span dir="ltr">{usernameLabel(home.blockedAddresses?.[partner])}</span>
          <button type="button" className="outline-button" disabled={busy} onClick={() => blockUser(partner,true)}>
            {t('解除','Unblock','取消屏蔽')}</button>
        </div>)}
        {alert}
      </div>
    </Modal>}
    {modal === 'compose' && <Modal title={compose} onClose={() => show('')} closeDisabled={busy}>
      <Write {...{t,busy,alert,run}} mine={home?.address} enter={setId}/>
    </Modal>}
  </section></main>
}

function Write({t,busy,alert,run,mine,enter}) {
  const [address, setAddress] = useState('')
  const [text, setText] = useState('')
  const op = useRef(null)
  const partner = dmAddress(address)
  const disabled = busy || !text.trim() || !partner || partner === mine
  const send = t('送信','Send','发送')
  const message = t('メッセージ','Message','消息')
  function submit(e) {
    e.preventDefault()
    if (disabled) return
    op.current ??= crypto.randomUUID()
    run(async client => {
      const {id} = await client.send({partner,text,op:op.current})
      op.current = null
      setText('')
      enter?.(id)
    })
  }
  const field = <textarea rows={3} aria-label={message} placeholder={message} required
    maxLength={2000} autoCorrect="off" autoComplete="off" readOnly={busy} spellCheck={false} value={text}
    onChange={e => {op.current = null;setText(e.target.value)}}/>
  return <form className="modal-form stage-form" onSubmit={submit}>
    <RecipientField value={address} change={value => {op.current = null;setAddress(value)}} {...{busy,mine}}/>
    <label>{message}{field}</label>
    {alert}
    <GlassButton flat type="submit" className="primary-button" disabled={disabled} aria-busy={busy}>
      {busy && <LoaderCircle className="signin-spinner" size={18} aria-hidden="true"/>}{send}
    </GlassButton>
  </form>
}

function Conversation({client,room,t,Thread,back,run,busy,block,alert,onBlock}) {
  const [draft,setDraft]=useState('')
  const [confirm,setConfirm]=useState(false)
  const safety=t('通報とブロック','Report and block','举报与屏蔽')
  const {id,partner}=room
  const username=usernameLabel(room.partnerAddress)
  const control=text=>client.send({id,partner,text,reaction:true,op:crypto.randomUUID()})
  const stage={
    room,revision:room.timelineVersion,me:room.self,
    author:member=>member===room.self ? ui('自分','You') : username,
    sealed:true,textOnly:true,requireIntro:true,pushHistory:true,maxLength:2000,
    path:<strong className="dm-title" dir="ltr">{username}</strong>,
    settings:<button type="button" className="toolbar-button" aria-label={safety}
      disabled={busy} onClick={()=>setConfirm(true)}><Ban size={19}/></button>,
    read:async()=>({messages:privateHistory(await client.open(room),room.self),people:2}),
    react:!room.intro.waiting && (({sequence,mark})=>control('[reaction:v1:'+sequence+':'+mark+']')),
    change:!room.intro.waiting && ((message,text)=>control(changeControl(message.sequence,text,message.revision || 0))),
    post:async({Text,ID,replyTo})=>{
      const text=replyTo ? '[reply:v1:'+replyTo+']'+Text : Text
      if(!await run(()=>client.send({id,partner,text,op:ID})))throw Error('send')
    },
    consent:()=>run(()=>client.accept(id)),
  }
  return <>
    <Thread {...{id,draft,setDraft,stage}} back={busy?undefined:back} warning={!confirm && alert}/>
    {confirm && <Modal title={safety} closeDisabled={busy} onClose={() => setConfirm(false)}>
      <div className="modal-form stage-form">
        <strong dir="ltr" className="message-body">{username}</strong>
        <DMReport send={()=>client.call('report/'+id)}/>
        <p>{t('ブロックすると会話が終了します。解除してもこの履歴は再表示できません。',
          'Blocking ends this conversation. Unblocking won’t restore its history.',
          '屏蔽会结束此对话。取消屏蔽后也无法恢复聊天记录。')}</p>
        {alert}
        <button className="primary-button agent-delete-submit" type="button" disabled={busy} onClick={onBlock}>{block}</button>
      </div>
    </Modal>}
  </>
}
