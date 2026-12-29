import { GlassButton, GlassCheckbox } from './GlassControls'
import { useRef, useState } from 'react'
import { Modal } from '../Modal'
import { ui } from '../language'

export function LogoutDialog({
  onClose,
  onConfirm,
}: {
  onClose: () => void
  onConfirm: () => Promise<void>
}) {
  const cancel = useRef<HTMLButtonElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function confirm() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await onConfirm()
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : ui('ログアウトできませんでした。', 'Could not sign out.'),
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      initialFocus={cancel}
      title={ui('ログアウトしますか？', 'Sign out?')}
      closeDisabled={busy}
      onClose={onClose}
    >
      <div className="detail-section">
        <p>このブラウザの未送信の下書きは失われます。端末の暗号鍵は残ります。</p>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <GlassButton
            ref={cancel}
            type="button"
            className="outline-button"
            disabled={busy}
            onClick={onClose}
          >
            {ui('キャンセル', 'Cancel')}
          </GlassButton>
          <GlassButton
            type="button"
            className="primary-button agent-delete-submit"
            disabled={busy}
            onClick={() => void confirm()}
          >
            {busy ? ui('ログアウト中…', 'Signing out…') : ui('ログアウト', 'Sign out')}
          </GlassButton>
        </div>
      </div>
    </Modal>
  )
}
