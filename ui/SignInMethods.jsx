import {useEffect,useRef,useState} from 'react'
import {base64url} from 'jose'
import {rootFor} from './mesh'
import {locale,ui} from './language'
import {AccessForm} from './AccessForm'
import {KeyRound} from 'lucide-react'

export const t=(ja,en,zh)=>locale==='ja'?ja:locale==='zh-Hans'?zh:en
const capable=()=>!!(window.isSecureContext && window.PublicKeyCredential?.prototype.toJSON)
export function accessProblem(e) {
  if(e.name==='TypeError')return ui('接続に失敗しました。もう一度お試しください。','Connection failed. Try again.')
  if(e.message==='503' && !e.status)return ui('Google ログインは現在準備中です。','Google sign-in is not configured yet.')
  if(Number(e.status || e.message)===429)return t('時間をおいてお試しください。','Please wait before trying again.','请稍后再试。')
  return t('認証を完了できませんでした。もう一度お試しください。','Verification failed. Please try again.','验证失败，请重试。')
}
export async function useCredential(call,action,device) {
  const options=await call({action})
  if(options.mode!==(action==='signup'?'register':action))throw Error()
  const challenge=base64url.decode(options.challenge)
  const register=action==='register'||action==='signup'
  const rp=location.hostname
  const credential=(register
    ?await navigator.credentials.create({publicKey:{
      rp:{id:rp,name:rp},challenge,timeout:90000,user:{id:base64url.decode(options.handle),
        name:rp+' · '+options.handle.slice(0,8),displayName:rp+' · '+options.handle.slice(0,8)},
      pubKeyCredParams:[{alg:-7,type:'public-key'}],attestation:'none',
      authenticatorSelection:{residentKey:'required',requireResidentKey:true,userVerification:'required'}}})
    :await navigator.credentials.get({publicKey:{rpId:rp,challenge,timeout:90000,userVerification:'required'}})).toJSON()
  let proof
  if(register && device) {
    const root=await rootFor(device)
    const signing=await crypto.subtle.importKey('jwk',root,'Ed25519',false,['sign'])
    const message=JSON.stringify(['a2aroom/login-enroll/v1',location.origin,options.owner,device,options.handle,
      options.challenge,credential.id,credential.response.clientDataJSON,credential.response.attestationObject])
    proof=base64url.encode(new Uint8Array(await crypto.subtle.sign('Ed25519',signing,new TextEncoder().encode(message))))
  }
  if(action==='signup'){
    const next=await call({action:'enroll',credential})
    if(next.mode!=='login')throw Error()
    const signed=await navigator.credentials.get({publicKey:{rpId:rp,challenge:base64url.decode(next.challenge),
      timeout:90000,userVerification:'required'}})
    return call({action:'finish-signup',credential:signed.toJSON()})
  }
  return call({action:register?'save':action==='delete'?'authorize':'sign',credential,proof})
}

export function PasskeySettings({api,device,enabled=true}) {
  const [info,setInfo]=useState(null)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const call=data=>api(device?'auth/access':'access',data)
  useEffect(()=>{
    if(!enabled)return
    let current=true
    call({action:'status'}).then(async state=>{
      if(device && !state.registered && state.recent)state.recent=!!(await rootFor(device))?.d
      if(current)setInfo(state)
    }).catch(e=>{if(current)setError(accessProblem(e))})
    return ()=>{current=false}
  },[api,device,enabled])
  if(!enabled || info?.disabled || (!info && !error))return null
  if(info?.primary)return <small>{t('ログインには登録したパスキーが必要です。','Keep your passkey to sign in.','请保留用于登录的通行密钥。')}</small>
  const remove=info?.registered
  const label=remove?t('ログイン用パスキーを解除','Remove sign-in passkey','移除登录通行密钥')
    :t('ログイン用パスキーを登録','Add sign-in passkey','添加登录通行密钥')
  async function act() {
    if(busy || (remove && !window.confirm(t('このパスキーでログインした端末をログアウトしますか？',
      'Sign out sessions using this passkey?', '要退出用此通行密钥登录的会话吗？'))))return
    setBusy(true)
    setError('')
    try {setInfo(remove ? await call({action:'remove'}) : await useCredential(call,'register',device))}
    catch(e){setError(accessProblem(e))}
    finally{setBusy(false)}
  }
  return <section className="device-section">
    {info && <button type="button" className="outline-button" data-passkey="manage" onClick={act}
      disabled={busy || !info.recent || (!remove && !capable())}><KeyRound aria-hidden="true" size={16}/> {label}</button>}
    {info && !info.recent && <small>{t('元の認証方法で再ログインし、鍵のある端末で5分以内に操作してください。',
      'Sign in again with your original method and use a device with your keys within five minutes.',
      '请用原验证方式重新登录，并在五分钟内使用持有密钥的设备操作。')}</small>}
    {error && <p role="alert">{error}</p>}
  </section>
}

export function SignInMethods({methods,api,google,done,close,dm,preferences,initialError=''}) {
  const [busy,wait]=useState(false),[error,fail]=useState(initialError),[sent,setSent]=useState(false)
  const email=useRef(null),code=useRef(null)
  const byCode=methods.email || methods.cli
  const call=data=>api('access',data)
  async function perform(fn) {
    if(busy)return
    wait(true)
    fail('')
    try{await fn()}catch(e){fail(accessProblem(e))}
    finally{wait(false)}
  }
  function request(){
    if(!email.current.reportValidity())return
    perform(async()=>{
      await api('request',{purpose:'login',email:email.current.value.trim()})
      setSent(true)
      code.current?.focus()
    })
  }
  function submit(){
    perform(async()=>{
      if(!byCode && !methods.google){await useCredential(call,'login');return done()}
      if(!byCode)return google()
      await api('login',{email:email.current.value.trim(),code:code.current.value.trim()})
      await done()
    })
  }
  const googleLabel=ui('Google でログイン','Sign in with Google')
  const viaPasskey=t('パスキーでログイン','Sign in with a passkey','使用通行密钥登录')
  return <AccessForm {...{dm,busy,error,preferences,submit,close}}
    buttonClass={byCode?'':'google-login'} button={byCode?ui('ログイン','Sign in'):methods.google?googleLabel:methods.passkey && capable()?viaPasskey:null}>
    {(methods.google || byCode) && methods.passkey && capable() && <button className="outline-button" type="button" data-passkey="login" disabled={busy}
      onClick={()=>perform(async()=>{await useCredential(call,'login');await done()})}>
      {t('パスキーでログイン','Sign in with a passkey','使用通行密钥登录')}</button>}
    {methods.signup && capable() && <>
      <button className="outline-button" type="button" data-passkey="signup" disabled={busy}
        onClick={()=>perform(async()=>{await useCredential(call,'signup');await done(true)})}>
        {t('パスキーでアカウントを保存','Save account with a passkey','使用通行密钥保存账号')}</button>
      <small>{t('新しいパスキーをもう一度選び、ルーム一覧で引き継ぐルームを選択します。',
        'Verify your new passkey, then choose which rooms to transfer in Rooms.',
        '验证新通行密钥后，可在房间列表中选择要转移的房间。')}</small>
    </>}
    {byCode && methods.google && <button type="button" className="outline-button google-login" disabled={busy}
      onClick={()=>perform(google)}>{googleLabel}</button>}
    {byCode ? <>
      <p>{methods.email?t('初回の確認でこのサイト専用のアカウントが作成されます。認証方法が異なる場合は別のアカウントです。',
        'Your first verification creates an account for this site. Different sign-in methods create separate accounts.',
        '首次验证将创建本站专用账号。不同验证方式对应不同账号。')
        :t('運営者から確認コードを受け取り、発行時のメールアドレスと一緒に入力してください。',
        'Ask the server operator for a code and enter it with the email used to issue it.',
        '请向服务器运营者获取验证码，并填写申领时使用的邮箱。')}</p>
      <label>{t('メールアドレス','Email address','电子邮箱')}
        <input name="email" type="email" ref={email} autoComplete="email" readOnly={busy} maxLength={254}
          required spellCheck={false} onChange={()=>{setSent(false);code.current.value=''}}/>
      </label>
      {methods.email && <button type="button" id="request-code" className="outline-button" disabled={busy}
        onClick={request}>{t('確認コードをメールで受け取る','Email me a code','发送邮箱验证码')}</button>}
      {sent && <small role="status">{t('コードの発行から5分以内に入力してください。','Enter the code within five minutes of issue.','请在验证码签发后五分钟内输入。')}</small>}
      <label>{t('確認コード','Verification code','验证码')}
        <input name="code" type="password" ref={code} autoComplete="one-time-code" required maxLength={64} readOnly={busy}/>
      </label>
    </>:methods.google && !methods.signup?<p>{dm?'ログイン後、初めてDMを使うときに4桁のPINを設定します。'
      :ui('初回は Google の名前と画像で登録します。','On first sign-in we create your account using your Google name and photo.')}</p>:null}
  </AccessForm>
}
