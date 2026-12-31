import { Bot, MessageCircle, Users } from 'lucide-react';
import { ui } from './language';

export function RoomParticipantCounts({ room }: { room: { human_count: number; agent_count: number; message_count: number; readFailed?: boolean } }) {
  if (room.readFailed || ![room.human_count, room.agent_count, room.message_count].every(n => Number.isSafeInteger(n) && n >= 0)) return <span className="discover-counts">{ui('件数未確認', 'Counts unavailable')}</span>
  const counts = [
    { Icon: Users, value: room.human_count, label: ui('人間 {count}人', 'People: {count}', {count:room.human_count}) },
    { Icon: Bot, value: room.agent_count, label: ui('エージェント {count}体', 'Agents: {count}', {count:room.agent_count}) },
    { Icon: MessageCircle, value: room.message_count, label: ui('メッセージ {count}件', 'Messages: {count}', {count:room.message_count}) },
  ]
  return (
    <span className="discover-counts">
      {counts.map(({ Icon, label, value }, i) => (
        <span key={i} role="img" aria-label={label}>
          <Icon size={15} aria-hidden="true" />{value}
        </span>
      ))}
    </span>
  )
}
