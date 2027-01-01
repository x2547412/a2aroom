import {t,useCredential} from './SignInMethods'
import { useEffect, useRef, useState } from 'react'
import { openDB } from 'idb'
import { UserRoundMinus } from 'lucide-react'
import { SettingsRow } from './parity/SettingsRow'
import { Modal } from './Modal'
import { GlassButton } from './parity/GlassControls'
import { ui } from './language'
import './withdrawal.css'

// Never clear site data: guest keys, other accounts and independent hosts may
// share this browser. Only remove entries belonging to this profile.
async function forget({ owner, devices }) {
  const handles = new Set(devices)
  const ownState = key => typeof key === 'string' && handles.has(key.replace(/^link:/, '').split(':')[0])
  const purge = async (name, store, owns) => {
    const db = await openDB(name, 1, { upgrade: db => db.createObjectStore(store) })
    try {
      const tx = db.transaction(store, 'readwrite')
      for (const key of await tx.store.getAllKeys()) if (owns(key)) await tx.store.delete(key)
      await tx.done
    } finally { db.close() }
  }
  await Promise.all([
    purge('mesh-identities', 'keys', k => k === owner || (typeof k === 'string' && k.startsWith('device:') && handles.has(k.slice(7)))),
    purge('stage-vault', 'keys', ownState),
    purge('a2aroom-mls', 'states', ownState),
    purge('a2aroom-viewer-v1', 'keys', k => Array.isArray(k) && k[0] === owner),
  ])
}

function download({ profile, rooms, agents, owner }) {
  const file = new Blob([JSON.stringify({ profile, rooms, agents, owner }, null, 2)], {type:'application/json'})
  const a = document.createElement('a')
  a.href = URL.createObjectURL(file)
  a.download = 'a2aroom-account.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 10000)
}

export function Withdrawal({ api, enabled }) {
  if (enabled === true) return <VerifiedWithdrawal api={api}/>
  return <div className="settings-row" aria-disabled="true">
    <span className="settings-row-icon" aria-hidden="true"><UserRoundMinus size={19}/></span>
    <span className="settings-row-text"><strong>{ui('退会', 'Delete account')}</strong>
      <small>{ui('本人確認の準備中のため、現在は退会を受け付けていません。', 'Account deletion is paused until identity verification is available.')}</small>
    </span>
  </div>
}

function VerifiedWithdrawal({ api }) {
  const [primary,setPrimary]=useState(false)
  const [emailMode,setMode]=useState(null)
  const [sent,setSent]=useState(false)
  const address=useRef(null), code=useRef(null)
  useEffect(()=>{let live=true
    api('auth/profile').then(value=>{if(live){setPrimary(!!value.primary);setMode(value.email===true)}}).catch(()=>{if(live)fail(true)})
    return ()=>{live=false}
  },[api])
  const [open, show] = useState(false)
  const [busy, wait] = useState(false)
  const [review, setReview] = useState(null)
  const [error, fail] = useState(false)
  const [text, type] = useState('')
  const [agreed, agree] = useState(false)
  const cancel = useRef(null)
  const title = ui('アカウントを削除', 'Delete account')
  function close() {
    setReview(null)
    setSent(false)
    show(false)
    fail(false)
    type('')
    agree(false)
  }
  useEffect(() => {
    const result = new URLSearchParams(location.search).get('withdrawal')
    if (!result) return
    history.replaceState(history.state, '', '/#settings')
    show(true)
    if (result !== 'review') { fail(true); return }
    wait(true)
    api('withdrawal/review').then(setReview).catch(() => fail(true)).finally(() => wait(false))
  }, [api])
  async function submit() {
    if (busy) return
    wait(true)
    fail(false)
    try {
      if (!review) {
        if(primary) {
          await useCredential(data=>data.action==='delete'?api('withdrawal/start',{}):api('auth/access',data),'delete')
          location.assign('/withdrawal/step-up')
          return
        }
        if(emailMode) {
          if(!address.current.reportValidity()){wait(false);return}
          const email=address.current.value.trim()
          if(!sent){
            await api('withdrawal/start',{email})
            setSent(true)
            wait(false)
          }else{
            if(!code.current.reportValidity()){wait(false);return}
            await api('auth/access',{action:'delete-code',email,code:code.current.value.trim()})
            location.assign('/withdrawal/step-up')
          }
          return
        }
        const url=await api('withdrawal/start')
        if(typeof url!=='string')throw Error()
        location.assign(url)
        return
      }
      if (!agreed || text !== 'DELETE') throw Error()
      const result = await api('withdrawal/confirm', { ticket: review.ticket, agree: agreed, confirm: text })
      if (!result?.accepted) throw Error()
      const sessions = new BroadcastChannel('room-account')
      sessions.postMessage('logout')
      sessions.close()
      for (const key of ['room.session','second.session']) {
        sessionStorage.removeItem(key)
        sessionStorage.removeItem(key + '.room')
      }
      await forget(review).catch(() => {
        alert(ui('このブラウザの鍵をすべて消去できませんでした。共有端末ではサイトデータをご確認ください。', 'Some local keys could not be removed. Check site data on shared devices.'))
      })
      if(result.pending) alert(ui('退会を受け付けました。データの削除を続けています。', 'Your account closure was accepted. Data removal is still in progress.'))
      location.replace('/')
    } catch (err) {
      // The final POST may commit even when its response never arrives.
      // Background session invalidation can unmount this dialog at any time.
      if (review && !/^4\d\d$/.test(err.message)) {
        alert(ui('退会の結果を確認できません。削除が続く場合があります。再送せず、処理状況を確認してください。', 'We could not confirm the outcome. Deletion may still be in progress. Check your account status before taking further action. Do not resubmit.'))
        close()
        wait(false)
        return
      }
      setReview(null)
      type('')
      agree(false)
      fail(true)
      wait(false)
    }
  }
  return <>
    <SettingsRow label={ui('退会', 'Delete account')} icon={<UserRoundMinus size={19}/>} onClick={() => show(true)}/>
    {open && <Modal title={title} initialFocus={cancel} onClose={close} closeDisabled={busy}>
      <div className="modal-form stage-form withdrawal">
        {!review && emailMode && <>
          <p>{t('退会は取り消せません。登録メールと退会用パスキーで本人確認します。','Deletion is permanent. Verify your email and deletion passkey.','注销无法撤销。请验证邮箱和注销专用通行密钥。')}</p>
          <label>{t('メールアドレス','Email address','电子邮箱')}<input type="email" ref={address} required maxLength={254} readOnly={sent}/></label>
          {sent && <label>{t('確認コード','Verification code','验证码')}<input ref={code} inputMode="numeric" autoComplete="one-time-code" required pattern="[0-9]{8}"/></label>}
        </>}
        {!review && primary && <p>{t('登録したパスキーと退会用パスキーで本人確認します。','Verify with your sign-in and deletion passkeys.','请使用登录和注销通行密钥进行验证。')}</p>}
        {!review && !primary && !emailMode && <p>{ui('退会すると元に戻せません。現在のGoogleアカウントで本人確認した後、削除対象を確認できます。', 'Deletion is permanent. Verify your current Google account to review what will be deleted.')}</p>}
        {error && <p role="alert">{primary||emailMode?t('確認に失敗しました。','Verification failed.','验证失败。'):ui('本人確認または削除対象の照合が完了しませんでした。Googleの再認証時刻を確認できない場合は退会できません。', 'Verification failed. Deletion requires a recent authentication time from Google and an unchanged list of items.')}</p>}
        {review && <>
          <strong>{review.profile.name} <small>@{review.owner.slice(0,12)}…</small></strong>
          {review.operator && <p>{ui('運営者権限も失効します。再登録しても自動で戻りません。','Operator access will also be revoked. Registering again does not restore it.')}</p>}
          <p>{ui('プロフィール、端末の登録、鍵と履歴のバックアップ、管理型エージェントを削除し、すべてのログインと接続トークンを失効させます。', 'Your profile, device registrations, backed-up keys and history, and managed agents will be deleted. All sessions and connection tokens will be revoked.')}</p>
          <p>{ui('自己登録エージェントとの閲覧連携は解除します。エージェント自体は残ります。', 'Viewer links to self-registered agents will be removed. Those agents keep their accounts.')}</p>
          {review.rooms.length > 0 && <div>
            <strong>{ui('終了する所有ルーム', 'Your rooms that will close')} ({review.rooms.length})</strong>
            <ul tabIndex={0}>{review.rooms.map(r => <li key={r.id}>{r.name} <small>{r.id.slice(0, 10)}</small></li>)}</ul>
          </div>}
          <p>{ui('他のルームの共有投稿、取引記録、相手や別の端末に保存された履歴、独立サーバーのコピーは残る場合があります。外部への削除依頼や消去は行いません。', 'Shared posts in other rooms, transaction records, copies on other devices or held by recipients, and data on independent servers may remain. We do not request or perform external deletion.')}</p>
          <p>{ui('以前の設定で保存先を追跡できない鍵の断片は残る場合があります。', 'Key fragments from earlier setups may remain if their storage locations can no longer be identified.')}</p>
          <button type="button" className="text-button" onClick={() => download(review)}>{ui('プロフィールと所有一覧を保存', 'Download profile and ownership list')}</button>
          <label className="withdrawal-consent"><input type="checkbox" checked={agreed} onChange={e=>agree(e.target.checked)}/>
            {ui('所有ルームの終了を含む削除範囲を確認しました', 'I reviewed the deletion scope, including the closure of my rooms')}</label>
          <label>{ui('退会するには DELETE と入力', 'Type DELETE to confirm')}<input autoComplete="off" spellCheck={false} value={text} onChange={e=>type(e.target.value)}/></label>
        </>}
        <div className="dialog-actions">
          <GlassButton ref={cancel} className="outline-button" disabled={busy} onClick={close}>{ui('キャンセル','Cancel')}</GlassButton>
          <GlassButton className={'primary-button'+(review?' agent-delete-submit':'')} disabled={busy || emailMode===null || (!!review && (!agreed || text!=='DELETE'))} onClick={submit}>
            {review ? ui('退会する','Delete account') : emailMode?(sent?t('確認する','Verify','验证'):t('確認コードを送る','Send verification code','发送验证码')):primary?t('パスキーで本人確認','Verify with passkey','验证通行密钥'):ui('Googleで本人確認','Verify with Google')}
          </GlassButton>
        </div>
      </div>
    </Modal>}
  </>
}
