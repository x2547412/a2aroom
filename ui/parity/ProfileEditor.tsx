import { useRef, useState, type ReactNode } from 'react'
import { Modal } from '../Modal'
import { ui } from '../language'
import { GlassButton } from './GlassControls'

type Props = {
  title: string
  busy: boolean
  dirty: boolean
  onClose: () => void
  children: (cancel: () => void) => ReactNode
}

export function ProfileEditor({ title, busy, dirty, onClose, children }: Props) {
  const [confirm, setConfirm] = useState(false)
  const cancel = useRef<HTMLButtonElement>(null)
  function requestClose() {
    if (busy) return
    if (dirty) setConfirm(true)
    else onClose()
  }
  return <>
    <Modal title={title} onClose={requestClose} closeDisabled={busy}>
      {children(requestClose)}
    </Modal>
    {confirm && <Modal title={ui('変更を破棄しますか？', 'Discard changes?')}
      initialFocus={cancel} onClose={()=>setConfirm(false)}>
      <div className="detail-section confirmation-body">
        <p>{ui('「{title}」の未保存の変更が失われます。','Unsaved changes to {title} will be lost.',{title})}</p>
        <div className="dialog-actions">
          <GlassButton ref={cancel} flat className="outline-button" onClick={()=>setConfirm(false)}>{ui('キャンセル','Cancel')}</GlassButton>
          <GlassButton flat className="primary-button agent-delete-submit" onClick={onClose}>{ui('破棄','Discard')}</GlassButton>
        </div>
      </div>
    </Modal>}
  </>
}
