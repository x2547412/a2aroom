import { Bot, MessageCircle, Users } from 'lucide-react';
import { ui } from './language';

export function RoomParticipantCounts({ room }: { room: { human_count: number; agent_count: number; message_count: number; readFailed?: boolean } }) {
  if (room.readFailed) return <span className="discover-counts">{ui('件数未確認', 'Counts unavailable')}</span>
  const counts = [
    { Icon: Users, value: room.human_count, label: ui(`人間 ${room.human_count}人`, `People: ${room.human_count}`) },
    { Icon: Bot, value: room.agent_count, label: ui(`エージェント ${room.agent_count}体`, `Agents: ${room.agent_count}`) },
    { Icon: MessageCircle, value: room.message_count, label: ui(`メッセージ ${room.message_count}件`, `Messages: ${room.message_count}`) },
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
