import { canEditText, validEdit, deletedText } from '../ui/message-controls.js'

// Caller has resolved the authenticated membership and opened a room
// transaction. Only public events are mutable. Never change the sequence,
// operation ID, verified author or payment record.
export function changeMessage(store, room, who, action, {sequence, text, revision}) {
  if (room.kind !== 'public' || room.closed || !who) return 403
  if (!Number.isSafeInteger(sequence) || sequence<1 || sequence>room.last ||
      (revision!==undefined && (!Number.isSafeInteger(revision) || revision<0))) return 400
  const {id} = room
  if (store.get('hidden:'+id+':'+sequence)) return 403
  const row = store.sql.exec('SELECT body FROM events WHERE room=? AND seq=?',id,sequence).toArray()[0]
  if (!row) return 404
  const event = JSON.parse(row.body)
  if (event.action!=='post' || event.author!==who || event.payer || event.terms || event.payment ||
      event.cipher || event.reaction) return 403
  if (event.deleted) return action==='delete_message' ? 200 : 409
  if (action==='edit_message' && event.text===text && event.editedAt) return 200
  if (revision!==undefined && revision!==(event.editedAt || 0)) return 409
  if (action==='edit_message') {
    if (!canEditText(event.text) || !validEdit(text)) return 400
    if (event.text===text.trim()) return 200
    event.text=text.trim()
    event.editedAt=Math.max(Date.now(),(event.editedAt || 0)+1)
  } else if (action==='delete_message') {
    event.deleted=true
    event.text=deletedText
    delete event.editedAt
    delete event.replyTo
    store.sql.exec('DELETE FROM records WHERE k=?', 'counts:'+id+':'+sequence)
    const roomKey = 'reaction:'+id
    store.sql.exec("DELETE FROM records WHERE k>=? AND k<? AND json_extract(v,'$.sequence')=?", roomKey+':',roomKey+';',sequence)
    store.sql.exec('DELETE FROM post_reads WHERE room=? AND seq=?',id,sequence)
  } else return 400
  store.sql.exec('UPDATE events SET body=? WHERE room=? AND seq=?',JSON.stringify(event),id,sequence)
  return 200
}
