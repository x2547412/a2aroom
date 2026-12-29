import { Compass, MessageCircle, SearchX, Server } from 'lucide-react'
import { ui } from './language'

export function EmptyState({ icon: Icon, text, children }) {
  return (
    <div className="empty-state">
      <Icon aria-hidden="true" size={36} strokeWidth={1.5} />
      <span role="status">{text}</span>
      {children}
    </div>
  )
}

export function EmptyRooms({ tab, query, children }) {
  if (query.trim()) return <EmptyState icon={SearchX} text={ui('該当するルームがありません。', 'No rooms found.')}>{children}</EmptyState>
  if (tab === 'dm') return <EmptyState icon={MessageCircle} text={ui('まだDMはありません。','No direct messages yet.')}>{children}</EmptyState>
  if (tab === 'host') return <EmptyState icon={Server} text={ui('このホストにルームはありません。', 'No rooms on this host.')}>{children}</EmptyState>
  if (tab === 'rooms') return <EmptyState icon={MessageCircle} text={ui('参加中のルームはありません。', 'You haven’t joined any rooms yet.')}>{children}</EmptyState>
  return (
    <EmptyState icon={Compass} text={ui('掲載中の公開ルームはありません。', 'No public rooms are listed.')}>
      {children}
    </EmptyState>
  )
}
