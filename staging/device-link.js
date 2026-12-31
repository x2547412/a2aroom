// Two people remain in the DM. A linked session is a distinct MLS leaf,
// but its existing inbox side owns consent, limits, blocking and receipts.
export function side(room, device) {
  return room.links?.[device] || device
}
export function linkDevice(store, room, device, action, b, blocked) {
  const check = (ok, status = 403) => {
    if (!ok) throw new Response(null, { status })
  }
  const source = device.restore
  const self = side(room, source)
  check(
    source &&
      room.kind === 'dm' &&
      room.members.length === 2 &&
      !room.closed &&
      room.members.includes(self) &&
      !room.members.some((d) => blocked.includes(d)),
  )
  check(!room.members.includes(device.id))
  const sponsor = source === room.owner ? 'owner' : source
  const { id } = room
  if (action === 'link-log') {
    const { data } = store.route('read/' + id, { id: self }, { after: b.after })
    return {
      data: { ...data, sponsor, self, linked: !!room.links?.[device.id], group: room.intro?.id || id },
    }
  }
  check(action === 'link' && typeof b.ID === 'string' && /^[a-f0-9-]{36}$/.test(b.ID), 400)
  const previous=store.sql.exec('SELECT body FROM events WHERE room=? AND op=?',id,b.ID).toArray()[0]
  const result=externalJoin(room,device.id,self,sponsor,b,previous && JSON.parse(previous.body),check)
  if(!result.event)return result
  const {event}=result
  store.sql.exec('INSERT INTO events VALUES(?,?,?,?)', id, room.last, b.ID, JSON.stringify(event))
  store.put('mesh-room:' + id, room)
  return {change:true,data:room.last}
}

// Both transports persist the same event atomically in their own room store.
// The receiving OpenMLS client authenticates the sponsor and commit.
export function externalJoin(room,deviceID,self,sponsor,b,prior,check) {
  const action="link"
  check(typeof b.ID==='string' && /^[a-f0-9-]{36}$/.test(b.ID),400)
  if (prior) {
    const e = prior
    check(
      e.action === action && e.device === deviceID && e.commit === b.commit && e.signature === b.signature,
      409,
    )
    return { data: e.sequence }
  }
  check(!room.links?.[deviceID] && b.after === room.last, 409)
  check(Object.keys(room.links || {}).length < 32, 429)
  check(
    typeof b.commit === 'string' &&
      b.commit.length < 120000 &&
      atob(b.commit).startsWith('\x00\x01\x00\x01') &&
      typeof b.signature === 'string' &&
      b.signature.length === 88 &&
      atob(b.signature).length === 64,
    400,
  )
  const event = {
    sequence: ++room.last,
    action,
    author: self,
    device: deviceID,
    sponsor,
    op: b.ID,
    commit: b.commit,
    signature: b.signature,
  }
  room.links = { ...room.links, [deviceID]: self }
  return {event,data:room.last}
}
