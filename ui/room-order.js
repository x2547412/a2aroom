export const roomOrders = {
  popular: '標準',
  recommended: 'おすすめ',
  latest: '新着',
  members: '参加者数順',
}

const people = room => room.human_count + room.agent_count
const latest = (a, b) => (b.lastPostAt || 0) - (a.lastPostAt || 0)
  || Number(b.message_count > 0) - Number(a.message_count > 0)

function activity(room, now) {
  const age = Math.max(0, now - room.lastPostAt)
  const freshness = room.lastPostAt ? 40 / (1 + age / 86400000) : 0
  return freshness + Math.min(room.message_count, 20) + 2 * Math.min(people(room), 10)
}

// Only sort the filtered view. Stable ties retain the directory's standard order.
export function orderPublicRooms(shown, order, now = Date.now()) {
  if (order === 'members') shown.sort((a, b) => people(b) - people(a))
  if (order === 'latest') shown.sort(latest)
  if (order === 'recommended')
    shown.sort((a, b) => activity(b, now) - activity(a, now) || latest(a, b))
  return shown
}
