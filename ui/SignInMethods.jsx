import {guestStatus,signupWithDM} from './browser-inbox'
import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {base64url} from 'jose'
import {rootFor} from './mesh'
import {locale,ui} from './language'
import {Modal} from './Modal'
import {GlassButton} from './parity/GlassControls'
import {ArrowLeft, ArrowRight, Fingerprint, KeyRound, LoaderCircle, Mail, Settings, UserRoundPlus} from 'lucide-react'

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

export function SignInMethods({methods,api,google,done,close,dm,preferences,mark:Mark,initialError='',localGuest}) {
  const [pending,setPending]=useState('')
  const [error,fail]=useState(initialError)
  const [address,setAddress]=useState('')
  const [guestId,rememberGuest]=useState('')
  const [step,setStep]=useState('methods')
  const panel=useRef(null)
  const transition=useRef(null)
  const busy=!!pending
  const choosing=step==='methods'
  const email=step==='email'
  const passkey=methods?.passkey && capable()
  const signup=methods?.signup && capable()
  const byCode=methods?.email || methods?.cli
  const call=data=>api('access',data)

  // Only the current field exists. Never keep an outgoing code in the DOM.
  function move(next) {
    transition.current={height:panel.current.offsetHeight,back:next==='methods' || !choosing && next==='email'}
    fail('')
    setStep(next)
  }
  useLayoutEffect(()=>{
    const from=transition.current
    if(!from)return
    transition.current=null
    const box=panel.current
    const target=box.querySelector('input, [data-guest-dm=transfer], [data-access=email]')
    target?.focus({preventScroll:true})
    box.closest('.modal').scrollTop=0
    if(!window.matchMedia('(prefers-reduced-motion: reduce)').matches && box.animate){
      const timing={duration:240,easing:'cubic-bezier(.22, 1, .36, 1)'}
      const height=box.animate([{height:from.height+'px'},{height:box.scrollHeight+'px'}],timing)
      box.firstElementChild.animate([
        {opacity:0,transform:'translateX('+(from.back?'-':'')+'22%)'},
        {opacity:1,transform:'translateX(0)'}
      ],timing)
      return ()=>height.cancel()
    }
  },[step])

  async function perform(method,action) {
    if(busy)return
    setPending(method)
    fail('')
    try{await action()}catch(e){fail(accessProblem(e))}
    finally{setPending('')}
  }
  function pass(action,transfer=false) {
    perform(action,async()=>{
      if(action==='signup' && choosing && localGuest!==false){
        const id=await guestStatus(localGuest,api)
        if(id){
          rememberGuest(id)
          move('transfer')
          return
        }
      }
      await useCredential(transfer?signupWithDM(call,guestId,localGuest):call,action)
      await done(action==='signup',transfer)
    })
  }
  function submit(event) {
    event.preventDefault()
    if(busy || choosing || step==='transfer')return
    const data=new FormData(event.currentTarget)
    if(email){
      const value=data.get('email').trim()
      setAddress(value)
      if(!methods.email || event.nativeEvent.submitter?.dataset.access==='existing')return move('code')
      perform('send',async()=>{
        await api('request',{purpose:'login',email:value})
        move('sent')
      })
    }else{
      perform('verify',async()=>{
        await api('login',{email:address,code:data.get('code').trim()})
        await done()
      })
    }
  }
  const signIn=ui('ログイン','Sign in')
  const title=step==='transfer'?t('ゲストのDMを引き継ぐ','Keep your guest DMs','保留访客私信'):choosing?signIn
    :email?t('メールアドレスを入力','Enter your email','输入邮箱地址')
    :t('確認コードを入力','Enter your code','输入验证码')
  const spinner=<LoaderCircle className="signin-spinner" size={18} aria-hidden="true"/>
  const header=<>
    {choosing ? preferences && <button type="button" className="icon-button link-button signin-start"
      aria-label={ui('設定','Settings')} disabled={busy} onClick={preferences}><Settings size={18}/></button>
      : <button type="button" className="icon-button signin-start" data-access="back" disabled={busy}
        aria-label={t('戻る','Back','返回')} onClick={()=>move(email || step==='transfer'?'methods':'email')}><ArrowLeft size={19}/></button>}
    <span className="signin-mark" aria-hidden="true">
      {Mark?<Mark size={44}/>:<img src="/icons/brand-mark.png" alt="" width="44" height="44"/>}
    </span>
  </>
  return <Modal title={title} subtitle={location.host} headerStart={header} onClose={close} closeDisabled={busy}>
    <div className="signin-body" ref={panel}>
      <form key={step} className="signin-step" onSubmit={submit} aria-busy={busy || !methods}
        onKeyDown={e=>{if(e.key==='Enter' && e.nativeEvent.isComposing)e.preventDefault()}}>
        {!methods ? <div className="signin-wait" role="status" aria-label={t('読み込み中','Loading','加载中')}>{spinner}</div>
          :choosing ? <>
            {passkey && <GlassButton flat type="button" data-passkey="login" className="primary-button" disabled={busy}
              onClick={()=>pass('login')}>
              {pending==='login'?spinner:<Fingerprint size={19} aria-hidden="true"/>}
              {t('パスキーでログイン','Sign in with a passkey','使用通行密钥登录')}
            </GlassButton>}
            {methods.google && <GlassButton flat type="button" className="outline-button google-login" disabled={busy}
              onClick={()=>perform('google',google)}>
              {pending==='google'?spinner:<span aria-hidden="true" className="signin-google"/>}
              {ui('Google でログイン','Sign in with Google')}
            </GlassButton>}
            {byCode && <GlassButton flat type="button" data-access="email" disabled={busy}
              className={passkey || methods.google?'outline-button':'primary-button'} onClick={()=>move('email')}>
              <Mail size={18} aria-hidden="true"/>
              {methods.email?t('メールでログイン','Sign in with email','使用邮箱登录')
                :t('確認コードでログイン','Sign in with a code','使用验证码登录')}
            </GlassButton>}
            {!passkey && !methods.google && !byCode && !signup &&
              <p role="status">{t('このブラウザではログインできません。','This browser does not support sign-in here.','此浏览器不支持登录本站。')}</p>}
            {methods.google && !signup && !byCode && <p>{dm?'ログイン後、初めてDMを使うときに4桁のPINを設定します。'
              :ui('初回は Google の名前と画像で登録します。','On first sign-in we create your account using your Google name and photo.')}</p>}
            {signup && <div className="signin-save">
              <button type="button" data-passkey="signup" disabled={busy} aria-describedby="signin-transfer" onClick={()=>pass('signup')}>
                {pending==='signup'?spinner:<UserRoundPlus size={17} aria-hidden="true"/>}
                {t('パスキーでアカウントを保存','Save account with a passkey','使用通行密钥保存账号')}
              </button>
              <small id="signin-transfer">{t('新しいパスキーをもう一度選ぶと、引き継ぐルームを一覧から選べます。',
                'Confirm your new passkey, then choose which guest rooms to transfer in Rooms.',
                '验证新通行密钥后，可在房间列表中选择要转移的房间。')}</small>
            </div>}
          </> : step==='transfer'?<>
            <p>{t('このブラウザのDMを新しいアカウントに移します。引き継いだ後はゲストとして開けません。',
              'Move the DMs in this browser to your new account. Guest access will end.',
              '将本浏览器中的私信转移到新账号。转移后无法再以访客身份打开。')}</p>
            <GlassButton flat type="button" data-guest-dm="transfer" className="primary-button"
              disabled={busy} onClick={()=>pass('signup',true)}>{busy && spinner}{t('引き継いで保存','Transfer and save','转移并保存')}</GlassButton>
            <button type="button" className="signin-existing" disabled={busy}
              onClick={()=>pass('signup')}>{t('DMを移さずに登録','Register without transferring DMs','仅注册，不转移私信')}</button>
          </> : <>
            <p id="signin-hint" role="status">{email
              ?methods.email?t('初回はこのサイトにアカウントが作成されます。別のログイン方法とは連携されません。',
                'Your first sign-in creates a separate account on this site. Other sign-in methods are not linked.',
                '首次登录将创建本站专用账号，不会关联其他登录方式。')
                :t('運営者に確認コードを依頼したときのアドレスを入力してください。',
                  'Use the email address you gave the server operator when you requested a code.',
                  '请填写向服务器运营者申领验证码时使用的邮箱。')
              :<><bdi>{address}</bdi>{step==='sent'
                ?t('メールを送信しました。5分以内に入力してください。','Check your inbox and enter the code within five minutes.','请在五分钟内输入邮件中的验证码。')
                :t('このアドレスの確認コードを入力してください。','Use the code issued for this address.','请输入此邮箱对应的验证码。')}</>}</p>
            {email?<input type="email" name="email" defaultValue={address} autoComplete="email" autoCapitalize="none"
                aria-label={t('メールアドレス','Email address','电子邮箱')} aria-describedby="signin-hint"
                placeholder="name@example.com" enterKeyHint={methods.email?'send':'next'} spellCheck={false}
                required maxLength={254} readOnly={busy} onChange={e=>{setAddress(e.target.value);fail('')}}/>
              :<input name="code" type="password" autoComplete="one-time-code" required maxLength={64} readOnly={busy}
                aria-label={t('確認コード','Verification code','验证码')} aria-describedby="signin-hint"
                placeholder={t('確認コード','Verification code','验证码')} enterKeyHint="go" onChange={()=>fail('')}/>}
            <GlassButton flat type="submit" className="primary-button" disabled={busy} id={email && methods.email?'request-code':undefined}>
              {email?methods.email?t('確認コードを送信','Send verification code','发送验证码'):t('次へ','Continue','下一步'):signIn}
              {busy?spinner:<ArrowRight size={17} aria-hidden="true"/>}
            </GlassButton>
            {email && methods.email && <button type="submit" className="signin-existing" data-access="existing" disabled={busy}>
              {t('確認コードをお持ちの方','I already have a code','已有验证码')}</button>}
          </>}
        {error && <p role="alert" className="form-error">{error}</p>}
      </form>
    </div>
  </Modal>
}
