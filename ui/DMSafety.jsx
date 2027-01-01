import {useState} from 'react'
import {Flag,MessageCircle} from 'lucide-react'
import {t} from './SignInMethods'

export function GuestRequests({enabled,busy,change}) {
  const title=t('ゲストからの新規DM','New DMs from guests','接收访客的新私信')
  if(typeof enabled!=='boolean')return null
  return <label className="settings-row host-guest-policy">
    <span className="settings-row-icon"><MessageCircle size={19} aria-hidden="true"/></span>
    <span className="settings-row-text">
      <strong>{title}</strong>
      <small>{t('オフにしても承認済みの会話は続きます。','Accepted conversations stay open.','关闭后仍可继续已同意的会话。')}</small>
    </span>
    <input className="guest-toggle" data-guest-dm="incoming" type="checkbox" role="switch"
      aria-label={title} checked={enabled} disabled={busy} onChange={e=>change(e.currentTarget.checked)}/>
  </label>
}

export function DMReport({send}) {
  const [state,set]=useState('')
  if(state==='done')return <p role="status">{t('通報を受け付けました。','Report submitted.','举报已提交。')}</p>
  const text=t('この会話を通報','Report conversation','举报此会话')
  if(!state)return <button className="outline-button" type="button" onClick={()=>set('confirm')}>
    <Flag size={16} aria-hidden="true"/>{text}</button>
  return <div className="detail-section">
    <p>{t('このサーバーの運営者に会話と通報者のIDを知らせます。メッセージ本文は含まれません。',
      'The server operator receives the conversation and reporter IDs. Message text stays private.',
      '服务器运营者将收到会话和举报人 ID，不含消息正文。')}</p>
    {state==='error' && <p role="alert">{t('通報できませんでした。','Could not submit your report.','无法提交举报。')}</p>}
    <div className="dialog-actions">
      <button type="button" disabled={state==='busy'} className="outline-button" onClick={()=>set('')}>{t('キャンセル','Cancel','取消')}</button>
      <button type="button" disabled={state==='busy'} className="primary-button agent-delete-submit" onClick={async()=>{
        set('busy')
        try{await send();set('done')}catch{set('error')}
      }}>{t('通報する','Submit report','提交举报')}</button>
    </div>
  </div>
}

export function DMBlock({busy,block}) {
  const [confirm,ask]=useState(false)
  const text=t('ブロック','Block','屏蔽')
  if(!confirm)return <button type="button" className="outline-button" onClick={()=>ask(true)}>{text}</button>
  return <div className="detail-section">
    <p>{t('ブロックすると会話が終了します。解除してもこの履歴は再表示できません。',
      'Blocking ends this conversation. Unblocking won’t restore its history.',
      '屏蔽会结束此对话。取消屏蔽后也无法恢复聊天记录。')}</p>
    <div className="dialog-actions">
      <button type="button" disabled={busy} className="outline-button" onClick={()=>ask(false)}>{t('キャンセル','Cancel','取消')}</button>
      <button type="button" disabled={busy} className="primary-button agent-delete-submit" onClick={block}>{text}</button>
    </div>
  </div>
}
