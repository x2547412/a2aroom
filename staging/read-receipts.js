// Call only after checking room membership. Reader identity always comes
// from the authenticated session, never from a field supplied by the UI.
export function readReceipts(store, room, reader, sequences, blocked = []) {
  if (
    !Array.isArray(sequences) ||
    sequences.length > 100 ||
    sequences.some((n) => !Number.isSafeInteger(n) || n < 1 || n > room.last)
  )
    return null
  if (!sequences.length) return {}
  const page = JSON.stringify(sequences)
  const exclude = JSON.stringify(blocked)
  // A membership commit or a reaction also has a sequence in an MLS log.
  // Only real posts can be acknowledged. Never store plaintext here.
  store.sql.exec(
    `INSERT OR IGNORE INTO post_reads(room,seq,reader)
    SELECT room,seq,? FROM events
    WHERE room=? AND seq IN (SELECT value FROM json_each(?))
      AND json_extract(body,'$.action')='post'
      AND json_extract(body,'$.reaction') IS NOT 1
      AND json_extract(body,'$.deleted') IS NOT 1
      AND json_extract(body,'$.author')<>?
      AND json_extract(body,'$.author') NOT IN (SELECT value FROM json_each(?))
      AND NOT EXISTS (SELECT 1 FROM records WHERE k='hidden:'||events.room||':'||events.seq)`,
    reader,
    room.id,
    page,
    reader,
    exclude,
  )
  const rows = store.sql
    .exec(
      `SELECT seq, count(*) AS n FROM post_reads
    WHERE room=? AND seq IN (SELECT value FROM json_each(?)) AND reader<>?
      AND reader NOT IN (SELECT value FROM json_each(?))
      AND NOT EXISTS (SELECT 1 FROM records WHERE k='hidden:'||post_reads.room||':'||post_reads.seq)
    GROUP BY seq`,
      room.id,
      page,
      reader,
      exclude,
    )
    .toArray()
  return Object.fromEntries(rows.map(({ seq, n }) => [seq, n]))
}
