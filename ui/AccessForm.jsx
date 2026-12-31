import { Modal } from './Modal'
import { GlassButton } from './parity/GlassControls'
import { ui } from './language'

// Provider-specific proof and completion stay with the caller.
export function AccessForm({title,dm,subtitle,submit,busy,close,preferences,error,button,
  buttonId,buttonClass='',cancel,children}) {
  return <Modal title={title || (dm ? ui('DMを使うにはログイン','Sign in to use DMs') : ui('ログイン','Sign in'))}
    subtitle={subtitle || location.host} initialFocus={cancel} closeDisabled={busy} onClose={close}>
    <form className="modal-form stage-form" onSubmit={e=>{e.preventDefault();if(button && !busy)submit(e)}}>
      {children}
      {preferences && <button type="button" className="link-button" disabled={busy} onClick={preferences}>{ui('設定','Settings')}</button>}
      {error && <p role="alert" className="form-error">{error}</p>}
      <div className="dialog-actions">
        <button type="button" ref={cancel} className="outline-button" disabled={busy} onClick={close}>{ui('キャンセル','Cancel')}</button>
        {button && <GlassButton type="submit" id={buttonId} flat className={'primary-button '+buttonClass} disabled={busy}>{button}</GlassButton>}
      </div>
    </form>
  </Modal>
}
