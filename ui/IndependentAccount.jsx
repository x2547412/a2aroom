import { SettingsMenu, SettingsGroup } from './SettingsMenu'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Languages, LogIn, Palette, Server, UserRoundMinus, Link, LockKeyhole, Shield } from 'lucide-react'
import { clearAccount, message } from '../cli/web-client.mjs'
import { eraseIndependentDM, lockIndependentDM } from '../cli/web-dm-client.mjs'
import { ui } from './language'
import {AccessForm} from './AccessForm'
import {Address} from './IndependentDM'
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

export function BrowserSettings({ view = {}, show, back, t, api }) {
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
    external:ui('ログインと連携','Sign-in and connections'),
    security:ui('セキュリティ','Security'),
    safety:ui('プライバシー','Privacy'),
  }
  const registered=Array.isArray(view.groups)
  const serial=useRef(0)
  const run=useCallback(async action=>{
    const request=++serial.current
    setBusy(true)
    setProblem('')
    try {
      if(action) await action()
      if(request!==serial.current)return
      const info=await api('dm',{path:'home',body:{}})
      if(request!==serial.current)return
      setHome({blocked:info.blocked,me:info.me,dmHandle:info.dmHandle})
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
    if(registered && (panel==='external' || panel==='safety'))run()
    return ()=>{serial.current++}
  },[panel,registered,run])
  const resolved=view.groups!==undefined
  if(user && panel) return <SettingsPage page title={pages[panel]} onClose={()=>setPanel('')} closeDisabled={busy}>
    {view.groupsUnavailable ? <p role="alert">{t('一覧を取得できません。','Unable to load the list.','无法获取列表。')}</p>
      : !resolved && <p role="status">{t('読み込み中…','Loading…','加载中…')}</p>}
    {panel==='external' && <>
      <strong><bdi>{user.email}</bdi></strong>
      <small>{location.host} · {user.kind==='cli'?'CLI':t('メール','Email','邮箱')}</small>
      {registered && home && <Address {...{home,t}} contact={t('自分のDM ID','Your DM ID','我的私信 ID')}/>}
    </>}
    {panel==='security' && <>
      <h2>{ui('この端末','This device')}</h2>
      <bdi>{location.host}</bdi>
      {resolved && <p>{registered ? t('このブラウザにDMと招待制ルームの鍵が保存されています。ブラウザのデータを消すと復元できません。',
        'DM and invite-only room keys are stored in this browser. Clearing browser data permanently removes them.',
        '私信和邀请制房间的密钥保存在此浏览器。清除浏览器数据后无法恢复。')
        :t('この端末に登録済みのDM鍵はありません。','No DM key is registered on this device.','此设备尚未注册私信密钥。')}</p>}
      <button type="button" className="outline-button" onClick={()=>show('logout')}>{ui('ログアウト','Sign out')}</button>
    </>}
    {panel==='safety' && registered && home && <PrivacySettings busy={busy} run={run}
      home={{me:{id:home.me},devices:[],profile:{blocked:home.blocked}}}
      api={path=>api('dm',{path:'unblock',body:{partner:path.slice('block/'.length)}})}/>}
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
            <SettingsRow page="external" label={pages.external} note={user.email} icon={<Link size={19}/>} onClick={()=>setPanel('external')}/>
            <SettingsRow page="security" label={pages.security} icon={<Shield size={19}/>} onClick={()=>setPanel('security')}/>
            {registered && <SettingsRow page="safety" label={pages.safety} icon={<LockKeyhole size={19}/>} onClick={()=>setPanel('safety')}/>}
          </> : <SettingsRow page="login" label={ui('ログイン', 'Sign in')} icon={<LogIn size={19}/>} onClick={() => show('login')}/>}
          {user?.admin && <SettingsRow page="admin" label={label.admin} note={status} icon={<Server size={19}/>} onClick={operator}/>}
          {user && <SettingsRow page="withdraw" label={label.withdraw} icon={<UserRoundMinus size={19}/>} onClick={() => show('withdraw')}/>}
      </SettingsGroup>
    </SettingsMenu>
  </SettingsPage>
}

export function AccountDialog({ mode, view, t, api, close, reset, preferences, onSuccess, dm }) {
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
    try { await action() } catch (e) { setError(message(e)) }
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
  function submit(event) {
    event.preventDefault()
    perform(async () => {
      if (logout) {
        await api('logout')
        lockIndependentDM(user.id)
      } else if (removing) {
        await api('withdraw', { confirm: true, code: code.current.value.trim() })
        const results = await Promise.allSettled([clearAccount(user.id), eraseIndependentDM(user.id)])
        if (results.some(result => result.status === 'rejected')) {
          window.alert(t('退会しました。端末内のデータはブラウザの設定から削除してください。',
            'Account deleted. Clear this site’s data in your browser settings.', '账号已注销。请在浏览器设置中清除此网站的数据。'))
        }
      } else await api('login', { email: email.current.value.trim(), code: code.current.value.trim() })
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
  return <AccessForm {...{busy,dm,close,submit,error}} button={label} title={user ? label : undefined}
    buttonClass={removing?'agent-delete-submit':''} buttonId={logout?'confirm-logout':undefined} subtitle={user?.email}
    preferences={!user && preferences} cancel={logout || removing ? cancel : undefined}>
      {logout ? <p>{t('この端末からログアウトしますか？', 'Sign out of this device?', '要退出此设备吗？')}</p> : <>
        <p>{removing ? t(
          'このサーバーの登録情報、セッション、参加との紐付けを削除します。作成した公開ルームは残り、管理権限は失われます。所有する招待制ルームは終了します。公開投稿や他のホストの記録、相手が保存したDMは残ります。退会専用の新しいコードが必要です。',
          'This removes your account, sessions and local membership links. Public rooms you created remain, and you lose management access. Private rooms you own will close. Public posts, other hosts’ records and copies of DMs saved by others remain. Use a fresh deletion code.',
          '删除本服务器的注册信息、会话和成员关联。你创建的公开房间将保留，你会失去管理权限。你拥有的邀请制房间将关闭。公开帖子、其他服务器的记录和对方保存的私信仍将保留。请使用新的注销验证码。'
        ) : !mail ? t('運営者から確認コードを受け取り、発行時のメールアドレスと一緒に入力してください。',
          'Ask the server operator for a code and enter it with the email used to issue it.',
          '请向服务器运营者获取验证码，并填写申领时使用的邮箱。') : t(
          '初回の確認でこのサーバー専用のアカウントが作成されます。運営者のCLIコードも使えます。',
          'Your first verification creates an account on this server only. You can also use a CLI code from its operator.',
          '首次验证将创建本服务器专用的账号。也可使用运营者提供的 CLI 验证码。'
        )}</p>
        {!removing && <label>{t('メールアドレス', 'Email address', '电子邮箱')}
          <input name="email" ref={email} type="email" maxLength={254} autoComplete="email" required
            readOnly={busy} onChange={() => setSent(false)} spellCheck={false}/>
        </label>}
        {mail && <button id="request-code" type="button" className="outline-button" disabled={busy} onClick={requestCode}>
          {t('確認コードをメールで受け取る', 'Email me a code', '发送邮箱验证码')}
        </button>}
        {sent && <small role="status">{t('コードの発行から5分以内に入力してください。', 'Enter the code within five minutes of issue.', '请在验证码签发后五分钟内输入。')}</small>}
        <label>{t('確認コード', 'Verification code', '验证码')}
          <input ref={code} name="code" type="password" maxLength={64} autoComplete="one-time-code" required/>
        </label>
        {removing && <label>{t('確認のため DELETE と入力', 'Type DELETE to confirm', '输入 DELETE 以确认')}
          <input name="confirm" pattern="DELETE" autoComplete="off" spellCheck={false} required/>
        </label>}
      </>}
  </AccessForm>
}
