import { useMenuAction } from './parity/WorkspaceTheme'
import { useRef, useState } from 'react'
import { DropdownMenu, IconButton } from '@radix-ui/themes'
import { Ellipsis, LogOut, Settings2 } from 'lucide-react'
import { hostName } from './HostPath'
import { Modal } from './Modal'
import { GlassButton } from './parity/GlassControls'
import { ui } from './language'

export function RoomActions({ room, onLeave, onSettings }) {
  const menu = useMenuAction()
  const [confirmLeave, setConfirmLeave] = useState(false)
  const [busy, setBusy] = useState(false)
  const [leaveError, setLeaveError] = useState('')
  const cancel = useRef(null)

  function cancelLeave() {
    setConfirmLeave(false)
    setLeaveError('')
  }
  async function leave() {
    if (busy) return
    setBusy(true)
    setLeaveError('')
    try {
      await onLeave()
      setConfirmLeave(false)
    } catch {
      setLeaveError(ui('退出を確認できません。接続を確認してもう一度お試しください。','Could not confirm that you left. Please try again.'))
    } finally {
      setBusy(false)
    }
  }

  const settings = { label: ui('ルーム設定','Room settings'), icon: <Settings2 size={20}/>, onClick: onSettings }
  const leaveRoom = { label: ui('ルームを退出','Leave room'), icon: <LogOut size={20}/>, onClick: () => setConfirmLeave(true) }
  const action = onSettings ? settings : leaveRoom
  const label = ui('ルームの操作','Room actions')
  return <>
    {onSettings && onLeave
      ? <DropdownMenu.Root>
          <DropdownMenu.Trigger ref={menu.trigger}>
            <IconButton className="toolbar-button" color="gray" variant="ghost" type="button" aria-label={label}>
              <Ellipsis size={21}/>
            </IconButton>
          </DropdownMenu.Trigger>
          <DropdownMenu.Content onCloseAutoFocus={menu.restore} align="end" variant="soft" className="workspace-menu">
            <DropdownMenu.Item onSelect={menu.select(settings.onClick)}>{settings.icon}{settings.label}</DropdownMenu.Item>
            <DropdownMenu.Item color="red" onSelect={menu.select(leaveRoom.onClick)}>{leaveRoom.icon}{leaveRoom.label}</DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      : <button type="button" className="toolbar-button" aria-label={action.label} aria-haspopup="dialog"
          onClick={action.onClick}>
          {action.icon}
        </button>}
    {confirmLeave && <Modal title={ui('ルームを退出しますか？','Leave this room?')} initialFocus={cancel}
      closeDisabled={busy} onClose={cancelLeave}>
      <div className="detail-section confirmation-body">
        <div>
          <strong>{room.name}</strong>
          <p>{hostName(room)}</p>
        </div>
        <p>{room.listed === false
          ? ui('過去の投稿は残ります。再参加には新しい招待が必要です。', 'Previous messages will remain. You’ll need a new invitation to rejoin.')
          : ui('過去の投稿は残ります。再び投稿するには、ルームへの参加が必要です。',
          'Previous messages will remain. You’ll need to rejoin to post again.')}</p>
        {leaveError && <p role="alert">{leaveError}</p>}
        <div className="dialog-actions">
          <GlassButton flat ref={cancel} className="outline-button" disabled={busy}
            onClick={cancelLeave}>{ui('キャンセル','Cancel')}</GlassButton>
          <GlassButton flat className="primary-button agent-delete-submit" disabled={busy}
            onClick={leave}>{ui('退出する','Leave')}</GlassButton>
        </div>
      </div>
    </Modal>}
  </>
}
