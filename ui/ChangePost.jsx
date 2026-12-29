import { useRef, useState } from 'react'
import { Modal } from './Modal'
import { GlassButton } from './parity/GlassControls'
import { excerpt } from './ChatResponses'
import { validEdit } from './message-controls'
import { ui } from './language'
import './change-post.css'

export function ChangePost({ message, deleting, change, close }) {
  const [draft, setDraft] = useState(() => deleting ? '' : message.text)
  const [discard, setDiscard] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const cancel = useRef(null)
  const changed = draft !== message.text
  const valid = deleting || validEdit(draft)
  function cancelEdit() {
    if (!deleting && changed) setDiscard(true)
    else close()
  }
  async function save(event) {
    event.preventDefault()
    if (busy || !valid || (!deleting && !changed)) return
    setBusy(true)
    setError('')
    try {
      await change(message, deleting ? null : draft.trim())
      close()
    } catch (e) {
      setError(e.message==='409'
        ? ui('このメッセージはすでに変更されています。閉じて内容を確認してください。','The message changed. Close this window and review it.')
        : ui('変更を保存できませんでした。通信状態と投稿の権限を確認してください。','Could not save. Check your connection and posting access.'))
      setBusy(false)
    }
  }
  const Submit = deleting ? 'button' : GlassButton
  if (discard) return <Modal key="discard" title={ui('編集を破棄しますか？','Discard edits?')}
    onClose={()=>setDiscard(false)} initialFocus={cancel}>
    <div className="modal-form stage-form change-post">
      <p>{ui('入力した変更は保存されません。','Your changes will not be saved.')}</p>
      <div className="dialog-actions">
        <button ref={cancel} type="button" className="outline-button" onClick={()=>setDiscard(false)}>{ui('編集を続ける','Keep editing')}</button>
        <button type="button" className="primary-button change-discard" onClick={close}>{ui('破棄する','Discard')}</button>
      </div>
    </div>
  </Modal>
  return <Modal key="change" title={deleting ? ui('メッセージを削除しますか？','Delete message?') : ui('メッセージを編集','Edit message')}
    initialFocus={deleting ? cancel : undefined} onClose={cancelEdit} closeDisabled={busy}>
    <form className="modal-form stage-form change-post" onSubmit={save}>
      {deleting ? <>
        <blockquote className="report-preview"><span>{excerpt(message)}</span></blockquote>
        <p>{ui('会話に削除済みと表示されます。元に戻せません。','The message will be marked as deleted in this conversation. This cannot be undone.')}</p>
        <small>{ui('相手がすでに保存した内容は残ることがあります。','Copies already saved by others may remain.')}</small>
      </> : <label>{ui('本文','Message')}
        <textarea value={draft} rows={4} required readOnly={busy} onChange={e=>{setDraft(e.target.value);setError('')}} />
        {!valid && <small>{ui('通常のテキストを8192バイト以内で入力してください。','Enter plain text up to 8192 bytes.')}</small>}
      </label>}
      {error && <p role="alert">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="outline-button" disabled={busy} ref={cancel} onClick={cancelEdit}>{ui('キャンセル','Cancel')}</button>
        <Submit type="submit" className={'primary-button'+(deleting?' change-discard':'')}
          disabled={busy || !valid || (!deleting && !changed)}>
          {busy ? ui('処理中…','Saving…') : deleting ? ui('削除する','Delete') : ui('保存','Save')}
        </Submit>
      </div>
    </form>
  </Modal>
}
