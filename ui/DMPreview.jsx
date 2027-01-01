import { useEffect, useRef, useState } from 'react'
import { privateRoom } from './private'
import { excerpt, privateHistory } from './ChatResponses'
import { ui } from './language'
import { usernameLabel } from './Username'

// The list never receives plaintext from the server. Resolve only rows
// entering the viewport, using the same device key and lock as the thread.
export function DMPreview({ api, room, me, storage, blocked }) {
  const ref = useRef(null)
  const [text, setText] = useState('')
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting))
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [])
  const denied = room.members.some((id) => blocked?.includes(id))
  const self=room.self || me
  const active = !room.closed && !denied && room.members.includes(self) && room.members.length === 2
  const { id, last, timelineVersion, owner, intro } = room
  useEffect(() => {
    if (!active || !visible) return
    let live = true
    privateRoom(api, me, { id, last, timelineVersion, owner, intro, self }, 'preview', {}, storage).then(
      (log) => {
        if (!live) return
        const latest = privateHistory(log, self).at(-1)
        setText(latest ? (latest.author === self ? ui('自分: ', 'You: ') : '') + excerpt(latest) : '')
      },
      () => {
        if (live) setText(ui('この端末でメッセージを表示できません', 'Message unavailable on this device'))
      },
    )
    return () => {
      live = false
    }
  }, [active, visible, api, me, self, id, last, timelineVersion, owner, intro?.id, storage])
  return (
    <span ref={ref} className="dm-preview" dir="auto">
      {active ? text : ''}
    </span>
  )
}

// The same identity, status, timestamp and decrypted preview for both inboxes.
export function dmRow(room, {api,me,blocked,storage}) {
  const prefix=room.partnerGuest || (room.guestDM && !room.agentHandle) ? ui('DM · ゲスト ','DM · Guest ') : ui('DM · ','DM · ')
  return {
    name:prefix+usernameLabel(room.partnerAddress),
    label:room.closed ? '終了' : room.intro?.waiting ?
      (room.owner ? '承認待ち' : 'メッセージリクエスト') : ui('DM · E2EE','DM · E2EE'),
    preview:<DMPreview key={me+':'+room.id} {...{api,me,blocked,storage,room}}/>,
  }
}
