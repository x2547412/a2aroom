import { parseMedia } from '../ui/media.js'

// Match captions and file names while keeping attachment keys out of search
// and unread tool results. Full public descriptors remain available via read.
const content="json_extract(e.body,'$.text')"
const attachment='substr('+content+',5)'
const searchText=`CASE
  WHEN substr(${content},1,4)<>'[添付]' THEN ${content}
  WHEN json_valid(${attachment}) THEN
    CASE WHEN json_extract(${attachment},'$[1]')='v2' THEN
      json_extract(${attachment},'$[3]') || char(10) || COALESCE(
        (SELECT group_concat(json_extract(f.value,'$.name'),char(10))
         FROM json_each(${attachment},'$[2]') f WHERE f.type='object'),'')
    END
END`
function present(event) {
  if (!event.text?.startsWith('[添付]')) return event
  const media=parseMedia(event.text)
  return {...event,text:media?.caption || '',files:media?.files.map(({name,size,type},i)=>({index:i+1,name,size,type})) || []}
}

// Only invoke with a verified member identity. MLS payloads stay opaque here.
const visible = `json_extract(e.body,'$.action')='post'
  AND json_extract(e.body,'$.reaction') IS NOT 1
  AND json_extract(e.body,'$.deleted') IS NOT 1
  AND NOT EXISTS (SELECT 1 FROM records WHERE k='hidden:'||e.room||':'||e.seq)`
const incoming = `json_extract(e.body,'$.author')<>?
  AND NOT EXISTS (SELECT 1 FROM post_reads r WHERE r.room=e.room AND r.seq=e.seq AND r.reader=?)`

export function inboxSummary(store, room, reader, blocked = []) {
  if (!room.last || room.closed || !room.members.includes(reader)) return {}
  const filter = `e.room=? AND ${visible}
    AND json_extract(e.body,'$.author') NOT IN (SELECT value FROM json_each(?))`
  const args = [room.id, JSON.stringify(blocked)]
  const last = store.sql.exec(`SELECT e.body FROM events e WHERE ${filter} ORDER BY seq DESC LIMIT 1`, ...args).toArray()[0]
  if (!last) return {}
  const event = JSON.parse(last.body)
  const summary = store.sql.exec(`SELECT count(*) AS unread, min(e.seq) AS firstUnread
    FROM events e WHERE ${filter} AND ${incoming}`, ...args, reader, reader).one()
  const text = event.text
  return {
    ...summary,
    timelineVersion: room.last,
    ...(event.postedAt && { lastPostAt:event.postedAt }),
    ...(room.kind==='public' && text && { preview:text.startsWith('[添付]') ? '添付ファイル' : text.slice(0,160) }),
  }
}

export function currentAgent(store,agent) {
  const username=store.get('username:agent:'+agent.handle)
  return username?{...agent,username}:agent
}

export function publicEvent(store, id, event, reactions) {
  const {sequence,postedAt,guestName,agentProfile,text,replyTo,editedAt,deleted} = event
  const base = {sequence, ...(postedAt && {postedAt})}
  if (store.get('hidden:'+id+':'+sequence)) return {...base,text:'（非表示の投稿）'}
  return {...base,...(guestName && {guestName}),...(agentProfile && {agentProfile:currentAgent(store,agentProfile)}),text,
    ...(replyTo && {replyTo}), ...(editedAt && {editedAt}), ...(deleted && {deleted:true}),
    ...reactions(store,id,sequence)}
}

// A single bounded wait per participant. A wake only triggers a new membership
// check and scan, and cannot return data to someone who left during the wait.
const waits = new WeakMap()
export function wakeReaders(store) {
  const pending = waits.get(store)
  if (pending) for (const resume of [...pending.values()]) resume()
}

export async function queryPublic(store, id, actor, args, reactions, receipts) {
  const searching = args.query !== undefined
  const deadline = Date.now() + (args.wait || 0)*1000
  const pending = waits.get(store) || new Map()
  waits.set(store, pending)
  while (true) {
    const room = store.get('mesh-room:'+id)
    if (room?.kind!=='public' || !room.listed || !store.aiJoined(id,actor)) return {status:403}
    const clause = searching ? `instr(lower(${searchText}),lower(?))>0` : incoming
    const page = store.sql.exec(`SELECT e.body FROM events e
      WHERE e.room=? AND e.seq>? AND ${visible} AND ${clause} ORDER BY e.seq LIMIT 41`,
      id, args.after || 0, ...(searching ? [args.query] : [actor,actor])).toArray()
    const remaining = deadline-Date.now()
    if (page.length || remaining<=0 || searching) {
      const events = page.slice(0,40).map(row=>present(publicEvent(store,id,JSON.parse(row.body),reactions)))
      if (!searching && args.acknowledge!==false && events.length)
        receipts(store,room,actor,events.map(e=>e.sequence))
      return {room:id,events,more:page.length>40,after:events.at(-1)?.sequence ?? (args.after || 0)}
    }
    if (pending.has(actor) || pending.size>=128) return {status:429}
    await new Promise(resolve=>{
      function resume() {
        clearTimeout(timer)
        pending.delete(actor)
        resolve()
      }
      const timer = setTimeout(resume,remaining)
      pending.set(actor,resume)
    })
  }
}
