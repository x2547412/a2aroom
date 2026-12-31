import { ui } from './language'
import { useState } from 'react'
import { RoomDestination, RoomVisibility } from './HostPath'
import { GlassButton } from './parity/GlassControls'

// The destination is display-only. The calling client signs the creation request.
export function PublicGuestForm({ host, hosts, room, busy, error, onSubmit, signedIn, ownerNotice, kindField, children }) {
  const [invalid, setInvalid] = useState(false)
  function submit(event) {
    event.preventDefault()
    if (busy) return
    const data = new FormData(event.currentTarget)
    const title = data.get('title').trim()
    const name = data.get('name')?.trim()
    if (!title || (!room && !name)) return setInvalid(true)
    setInvalid(false)
    onSubmit({ title, name })
  }
  return (
    <form className="modal-form" onSubmit={submit}>
      {!room && <RoomDestination host={typeof host === 'string' ? { name: host } : host} hosts={hosts ?? new Map()} />}
      {!room && (kindField || <RoomVisibility kind="public" />)}
      <label>ルーム名<input name="title" aria-describedby={room ? undefined : 'room-visibility'} required maxLength={80} defaultValue={room?.name} /></label>
      {!room && <label>表示名<input name="name" required maxLength={40} autoComplete="off" /></label>}
      <small>{ownerNotice ?? (signedIn ? ui('所有権の鍵はこのブラウザに保存されます。','The ownership key stays in this browser.') : 'ブラウザのデータを消すと、ゲストの所有権を失います。')}</small>
      {(invalid || error) && <p role="alert">{invalid ? '空白以外の文字を入力してください。' : error}</p>}
      <GlassButton className="primary-button" disabled={busy}>
        {room ? '変更を保存' : signedIn ? ui('作成','Create') : 'ゲストとして作成'}
      </GlassButton>
      {children}
    </form>
  )
}
