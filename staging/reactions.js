// Called inside the same room transaction as membership and visibility checks.
// Keep selections private. Public histories only receive aggregate counts.
export function visiblePost(store,id,last,sequence) {
  return Number.isSafeInteger(sequence) && sequence > 0 && sequence <= last &&
    !store.get('hidden:'+id+':'+sequence) &&
    !!store.sql.exec("SELECT 1 FROM events WHERE room=? AND seq=? AND json_extract(body,'$.deleted') IS NOT 1",id,sequence).toArray().length
}

export function reactionSummary(store,id,sequence,who) {
  const reactions = store.get('counts:'+id+':'+sequence)
  if (!reactions) return {}
  const myReaction = who && store.get('reaction:'+id+':'+who+':'+sequence)?.mark
  return {reactions, ...(myReaction && {myReaction})}
}

export function react(store,r,who,{sequence,mark,mine}) {
  const prefix = 'reaction:'+r.id+':'+who+':'
  if (mine === true) return Object.fromEntries(store.all(prefix).map(x=>[x.sequence,x.mark]))
  if (r.closed || !visiblePost(store,r.id,r.last,sequence) || !['','👍','❤️','😄','🎉','🙏'].includes(mark)) return null
  const key = prefix+sequence
  const countsKey = 'counts:'+r.id+':'+sequence
  const previous = store.get(key)?.mark || ''
  if (mark === previous) return true
  const counts = store.get(countsKey) || {}
  if (previous && --counts[previous] === 0) delete counts[previous]
  if (mark) {
    counts[mark] = (counts[mark] || 0)+1
    store.put(key,{sequence,mark})
  } else store.sql.exec('DELETE FROM records WHERE k=?',key)
  if (Object.keys(counts).length) store.put(countsKey,counts)
  else store.sql.exec('DELETE FROM records WHERE k=?',countsKey)
  return true
}
