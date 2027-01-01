import {Username} from './Username'
import {IndependentRecovery} from './IndependentRecovery'
import {PasskeySettings,SignInMethods,useCredential,t as translate} from './SignInMethods'
import { SettingsMenu, SettingsGroup } from './SettingsMenu'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Languages, LogIn, Palette, Server, UserRoundMinus, Link, LockKeyhole, Shield } from 'lucide-react'
import { clearAccount, message, pruneTemporary } from '../cli/web-client.mjs'
import { eraseIndependentDM, lockIndependentDM } from '../cli/web-dm-client.mjs'
import { ui } from './language'
import {AccessForm} from './AccessForm'
import {PrivacySettings} from './AccountPreferences'
import { PreferenceRow } from './AccountPreferences'
import { SettingsPage } from './parity/SettingsPage'
import { SettingsRow } from './parity/SettingsRow'


const labels = t => ({
  login: ui('ログイン', 'Sign in'),
  logout: ui('ログアウト', 'Sign out'),
  withdraw: t('このサーバーから退会', 'Delete my account here', '注销此服务器的账号'),
  admin: t('運営情報', 'Operator status', '运营信息'),
})

export function BrowserSettings({ view = {}, show, back, t = translate, api, refresh }) {
  const { user } = view
  const label = user && labels(t)
  const [panel,setPanel]=useState('')
  const [home,setHome]=useState(null)
  const [busy,setBusy]=useState(false)
  const [problem,setProblem]=useState('')
  const [status, setStatus] = useState('')
  async function operator() {
    try {
      const info = await api('admin')
      setStatus([t('接続設定', 'Connection settings', '连接设置'), info.host, ui('公開ルーム', 'Public rooms') + ' ' + info.publicRooms,
        'Mesh ' + (info.mesh ? 'ON' : 'OFF'), 'Relay ' + (info.official ? 'ON' : 'OFF')].join(' · '))
    } catch (e) { setStatus(message(e)) }
  }
  const pages={
    recovery:t('履歴のバックアップ','History backup','历史记录备份'),
    external:ui('ログインと連携','Sign-in and connections'),
    security:ui('セキュリティ','Security'),
    safety:ui('プライバシー','Privacy'),
  }
  const registered=Array.isArray(view.groups) || view.linkedDM===true
  const serial=useRef(0)
  const run=useCallback(async action=>{
    const request=++serial.current
    setBusy(true)
    setProblem('')
    try {
      if(action) await action()
      if(request!==serial.current)return
      const info=await api('dm',{path:'settings',body:{}})
      if(request!==serial.current)return
      setHome({browserIncoming:info.guestDMs,dmBlocked:info.blocked,blockedAddresses:info.blockedAddresses,me:info.me})
    } catch(e){
      if(request===serial.current){setHome(null);setProblem(message(e))}
    } finally {if(request===serial.current)setBusy(false)}
  },[api])
  // On entry from DMs the registration check can finish after the user
  // opens a detail page. Only query home for a confirmed enrolled browser.
  useEffect(()=>{
    setHome(null)
    setProblem('')
    setBusy(false)
    if(registered && panel==='safety')run()
    return ()=>{serial.current++}
  },[panel,registered,run])
  const resolved=view.groups!==undefined
  if(user && panel) return <SettingsPage page title={pages[panel]} onClose={()=>setPanel(panel==='recovery'?'security':'')} closeDisabled={busy}>
    {view.groupsUnavailable ? <p role="alert">{t('一覧を取得できません。','Unable to load the list.','无法获取列表。')}</p>
      : !resolved && <p role="status">{t('読み込み中…','Loading…','加载中…')}</p>}
    {panel==='external' && <>
      <Username key={user.id} value={user.username} api={api} refresh={refresh}/>
      {user.email && <strong><bdi>{user.email}</bdi></strong>}
      <small>{location.host} · {user.kind==='cli'?'CLI':user.kind==='google'?'Google':user.kind==='passkey'?'Passkey':t('メール','Email','邮箱')}</small>
    </>}
    {panel==='recovery' && <IndependentRecovery key={view.session} api={api} user={user} back={()=>setPanel('security')}/>}
    {panel==='security' && <>
      <h2>{ui('この端末','This device')}</h2>
      <bdi>{location.host}</bdi>
      {resolved && <p>{view.linkedDM ? t('追加したDM用の鍵はこのブラウザに保存されています。','This browser stores a linked DM key.','此浏览器保存了关联的私信密钥。') : registered ? t('このブラウザにDMと招待制ルームの鍵が保存されています。データを消す前に履歴を保存してください。',
        'DM and invite-only room keys are stored in this browser. Back up history before clearing the browser.',
        '私信和邀请制房间的密钥保存在此浏览器。清除浏览器数据前请备份历史记录。')
        :t('この端末に登録済みのDM鍵はありません。','No DM key is registered on this device.','此设备尚未注册私信密钥。')}</p>}
      {view.methods?.vault && <SettingsRow page="recovery" label={pages.recovery} icon={<LockKeyhole size={19}/>} onClick={()=>setPanel('recovery')}/>}
      <PasskeySettings api={api} enabled={!!view.methods?.passkey}/>
      <button type="button" className="outline-button" onClick={()=>show('logout')}>{ui('ログアウト','Sign out')}</button>
    </>}
    {panel==='safety' && registered && home && <PrivacySettings busy={busy} run={run}
      home={{...home,me:{id:home.me},devices:[],profile:{blocked:[]}}}
      api={(path,body)=>api('dm',path==='guest-incoming'?{path:'guest-dm-policy',body}:{path:'unblock',body})}/>}
    {problem && <p role="alert">{problem}</p>}
  </SettingsPage>
  return <SettingsPage page overview title={ui('設定', 'Settings')} onClose={back}>
    <SettingsMenu logout={user && (() => show('logout'))}>
      <SettingsGroup id="preferences" title={ui('表示','Display')}>
        <PreferenceRow page="appearance" Icon={Palette} label={ui('外観', 'Appearance')}/>
        <PreferenceRow page="language" Icon={Languages} label={ui('言語', 'Language')}/>
      </SettingsGroup>
      <SettingsGroup id="account" title={location.host}>
          {user ? <>
            <SettingsRow page="external" label={pages.external} note={user.username?'@'+user.username:user.email} icon={<Link size={19}/>} onClick={()=>setPanel('external')}/>
            <SettingsRow page="security" label={pages.security} icon={<Shield size={19}/>} onClick={()=>setPanel('security')}/>
            {registered && <SettingsRow page="safety" label={pages.safety} icon={<LockKeyhole size={19}/>} onClick={()=>setPanel('safety')}/>}
          </> : <SettingsRow page="login" label={ui('ログイン', 'Sign in')} icon={<LogIn size={19}/>} onClick={() => show('login')}/>}
          {user?.admin && <SettingsRow page="admin" label={label.admin} note={status} icon={<Server size={19}/>} onClick={operator}/>}
          {user && <SettingsRow page="withdraw" label={label.withdraw} icon={<UserRoundMinus size={19}/>} onClick={() => show('withdraw')}/>}
      </SettingsGroup>
    </SettingsMenu>
  </SettingsPage>
}

export function AccountDialog({ mode, mark, view, t, api, close, reset, preferences, onSuccess, dm, cancelReview }) {
  const { user } = view
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)
  const cancel = useRef(null)
  const email = useRef(null)
  const code = useRef(null)
  const removing = mode === 'withdraw'
  const logout = mode === 'logout'
  const label = labels(t)[mode]
  const mail = view.smtp && (!removing || user.kind === 'email')
  async function perform(action) {
    if (busy) return
    setError('')
    setBusy(true)
    try { await action() } catch (e) { if(view.deletion)cancelReview?.();setError(message(e)) }
    finally { setBusy(false) }
  }
  function requestCode() {
    if (email.current && !email.current.reportValidity()) return
    perform(async () => {
      await api('request', { purpose: removing ? 'withdraw' : 'login', email: email.current?.value.trim() })
      setSent(true)
      code.current?.focus()
    })
  }
  async function google(purpose) {
    const result=await api('access',{action:'google',purpose})
    if(new URL(result.redirect).origin!=='https://accounts.google.com')throw Error()
    sessionStorage.setItem('independent-return',location.hash)
    location.assign(result.redirect)
  }
  if(!removing && !logout)return <SignInMethods localGuest={!!view.browserGuestDM} mark={mark} methods={view.methods || {email:view.smtp,cli:true}}
    {...{dm,api,close,preferences}} google={()=>google('login')} done={async (saved,transfer)=>{
      if(saved)location.hash=transfer?'dm':'rooms'
      if(typeof BroadcastChannel!=='undefined'){
        const changes=new BroadcastChannel('independent-session-changed')
        changes.postMessage('reset')
        changes.close()
      }
      if(onSuccess)onSuccess()
      else close()
      await reset()
    }}/>
  const primary=user.kind==='passkey'
  const oidc=user.kind==='google'
  const approved=oidc && view.deletion
  function submit(event) {
    event.preventDefault()
    perform(async () => {
      if (logout) {
        await api('logout')
        lockIndependentDM(user.id)
        await pruneTemporary(user.id,view.session,true).catch(()=>{})
      } else if (removing) {
        if(oidc && !approved)return google('withdraw')
        const value=oidc||primary?(await useCredential(data=>api('access',data),'delete')).code:code.current.value.trim()
        await api('withdraw', { confirm: true, code: value })
        const results = await Promise.allSettled([clearAccount(user.id), eraseIndependentDM(user.id)])
        if (results.some(result => result.status === 'rejected')) {
          window.alert(t('退会しました。端末内のデータはブラウザの設定から削除してください。',
            'Account deleted. Clear this site’s data in your browser settings.', '账号已注销。请在浏览器设置中清除此网站的数据。'))
        }
      }
      if (typeof BroadcastChannel !== 'undefined') {
        const changes = new BroadcastChannel('independent-session-changed')
        changes.postMessage('reset')
        changes.close()
      }
      if(onSuccess)onSuccess()
      else close()
      if (logout || removing) location.hash = 'public'
      await reset()
    })
  }
  return <AccessForm {...{busy,dm,close,submit,error}} button={removing && oidc && !approved?ui('Googleで本人確認','Verify with Google'):label} title={user ? label : undefined}
    buttonClass={removing?'agent-delete-submit':''} buttonId={logout?'confirm-logout':undefined} subtitle={user?.email}
    preferences={!user && preferences} cancel={logout || removing ? cancel : undefined}>
      {logout ? <p>{t('この端末からログアウトしますか？', 'Sign out of this device?', '要退出此设备吗？')}</p> : <>
        <p>{t(
          '登録情報と参加の紐付けを削除し、所有する招待制ルームを終了します。公開ルームは残り、管理権限は失われます。公開投稿や他のホスト・相手が保存した履歴は残ります。',
          'Your account and memberships will be deleted. Your private rooms will close. Public rooms remain without your management access. Public posts and other people’s copies remain.',
          '将删除账号和成员关联，关闭你拥有的邀请制房间。公开房间和帖子保留，你将失去管理权限。其他服务器和对方的副本仍会保留。')}</p>
        {view.replicaSites && <p>{t('別のサーバーに許可した一時投稿は、移動先で終了するか、期限が切れるまで最長30分間有効です。',
          'Posting passes issued to other servers stay valid until ended there or expired, up to 30 minutes.',
          '为其他服务器授权的临时发帖权限在备用服务器结束或到期前仍有效，最长30分钟。')}</p>}
        {oidc && <p>{t('Googleでの本人確認と、登録後24時間以上経過したパスキーが必要です。',
          'Verify with Google and a passkey registered at least 24 hours ago.','请使用 Google 以及注册满 24 小时的通行密钥验证身份。')}</p>}
        {mail && <button id="request-code" type="button" className="outline-button" disabled={busy} onClick={requestCode}>
          {t('確認コードをメールで受け取る', 'Email me a code', '发送邮箱验证码')}
        </button>}
        {sent && <small role="status">{t('コードの発行から5分以内に入力してください。', 'Enter the code within five minutes of issue.', '请在验证码签发后五分钟内输入。')}</small>}
        {primary && <p>{t('登録から24時間以上経過したパスキーが必要です。','Your passkey must be at least 24 hours old.','通行密钥需已注册至少24小时。')}</p>}
        {!oidc && !primary && <label>{t('確認コード', 'Verification code', '验证码')}
          <input ref={code} name="code" type="password" maxLength={64} autoComplete="one-time-code" required/>
        </label>}
        {(!oidc || approved) && <label>{t('確認のため DELETE と入力', 'Type DELETE to confirm', '输入 DELETE 以确认')}
          <input name="confirm" pattern="DELETE" autoComplete="off" spellCheck={false} required/>
        </label>}
      </>}
  </AccessForm>
}
