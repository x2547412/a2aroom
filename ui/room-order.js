export const roomOrders = {
  popular: '標準',
  recommended: 'おすすめ',
  latest: '新着',
  members: '参加者数順',
  name: '名前順',
}

const people = room => (room.human_count ?? 0) + (room.agent_count ?? 0)
const latest = (a, b) => (b.lastPostAt || 0) - (a.lastPostAt || 0)
  || Number(b.message_count > 0) - Number(a.message_count > 0)

function activity(room, now) {
  const age = Math.max(0, now - room.lastPostAt)
  const freshness = room.lastPostAt ? 40 / (1 + age / 86400000) : 0
  return freshness + Math.min(room.message_count ?? 0, 20) + 2 * Math.min(people(room), 10)
}

// Only sort the filtered view. Stable ties retain the directory's standard order.
export function orderPublicRooms(shown, order, now = Date.now()) {
  if (order === 'name') {
    const byName = new Intl.Collator(undefined, { numeric:true, sensitivity:'base' })
    shown.sort((a,b) => byName.compare(a.name,b.name))
  }
  if (order === 'members') shown.sort((a, b) => people(b) - people(a))
  if (order === 'latest') shown.sort(latest)
  if (order === 'recommended')
    shown.sort((a, b) => activity(b, now) - activity(a, now) || latest(a, b))
  return shown
}

const normalize = text => String(text ?? '').normalize('NFKC').trim().toLowerCase()
export function matchesRoom(room, query, host) {
  const term = normalize(query)
  return !term || [room.id, room.name, room.description, ...(room.tags || []), host, room.host?.id]
    .some(value => normalize(value).includes(term))
}
