import { privateRoom, beginNamedDM } from './private'

// A prepublished key establishes encryption only. Consent remains a
// separate recipient action. Older devices still send a key on acceptance.
export async function finishGuestRequests(api, home) {
  for (const r of home.rows) {
    if (
      (!r.guestDM && !r.intro) ||
      !r.owner ||
      r.closed ||
      !r.pending.length ||
      home.profile?.blocked.includes(r.pending[0])
    )
      continue
    await privateRoom(api, home.me.id, r, 'approve', { device: r.pending[0], automatic: true })
  }
}

// Opening a profile only opens a local draft. Reserve a KeyPackage and
// create the recipient's request when the sender actually submits text.
export function ProfileDM({ Thread, api, me, target, draft, setDraft, back, opened }) {
  const stage = {
    sealed: true,
    path: <strong className="dm-title">{target}</strong>,
    hint: <>承認前に暗号化したメッセージを5通まで送れます。</>,
    async firstDM(post) {
      const body = { kind: 'dm', partner: target }
      const {id,partner} = await beginNamedDM(api, me, body)
      const room = (await api('home')).rows.find((r) => r.id === id)
      if (!room || room.closed || room.partner !== partner || room.partnerAddress !== target) throw Error('403')
      // Legacy recipients first need to supply a key. Keep the unsent
      // text in memory, never send it automatically after acceptance.
      const ready = room.members.length === 2
      if (ready) await privateRoom(api, me, room, 'post', post)
      opened(room, ready)
    },
  }
  return (
    <div className="app-shell reading-room">
      <Thread id={'new-dm.' + target} stage={stage} draft={draft} setDraft={setDraft} back={back} />
    </div>
  )
}
