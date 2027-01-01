// Shared hosts store display names separately from room membership. Return
// only profile labels, never the notification principal or a guest key.
function registered(store, room, ids, names) {
  if (!room.guestCreated && !room.directCreated) return ids.map(id=>({id,name:names.get(id) || '登録端末'}))
  return store.sql.exec(`SELECT m.value AS id, coalesce(json_extract(n.v,'$.name'),'登録ユーザー') AS name,
      json_extract(a.v,'$') AS username
    FROM json_each(?) m LEFT JOIN records n ON n.k='notice-member:'||m.value
      LEFT JOIN records a ON a.k='username:'||m.value ORDER BY m.key`,
    JSON.stringify(ids)).toArray()
}

// Guest room keys have no connection to a DM inbox. Only self-registered
// agents may be searched by their current public username here.
const visitorProfiles = `SELECT r.k AS k, json_extract(r.v,'$.name') AS name,
  json_extract(r.v,'$.handle') AS handle, json_extract(r.v,'$.direct') AS direct,
  coalesce(json_extract(a.v,'$'),json_extract(r.v,'$.handle')) AS username
  FROM records r LEFT JOIN records a ON a.k='username:agent:'||json_extract(r.v,'$.handle')
  WHERE r.k GLOB ?`
const byName = `FROM (${visitorProfiles}) WHERE instr(lower(name),lower(?)) OR (direct=1 AND instr(username,lower(?)))`
const termFor = query => query.replace(/^@/,'')
function visitors(store,room,query,limit,offset) {
  if (!room.visitors || limit < 1) return []
  return store.sql.exec(`SELECT name,handle,direct,username ${byName} ORDER BY k LIMIT ? OFFSET ?`,
    'visitor:'+room.id+':*',query,termFor(query),limit,offset)
    .toArray().map(({name,handle,direct,username})=>direct ? {name,handle,username,agent:true} : {name,guest:true})
}

export function roomPreview(store,room,who,names) {
  const other = room.members.find(id=>id!==who)
  return other ? registered(store,room,[other],names)[0] : visitors(store,room,'',1,0)[0]
}

export function memberPage(store,room,who,names,query,offset) {
  const limit = 10
  const ids = [who,...room.members.filter(id=>id!==who)]
  let total = ids.length + (room.visitors || 0)
  let rows, guestOffset
  if (query) {
    const matches = registered(store,room,ids,names).filter(m=>m.name.toLowerCase().includes(query.toLowerCase()) ||
      m.username?.includes(termFor(query).toLowerCase()))
    const guests = room.visitors ? store.sql.exec(`SELECT count(*) AS n ${byName}`,
      'visitor:'+room.id+':*',query,termFor(query)).one().n : 0
    total = matches.length + guests
    rows = matches.slice(offset,offset+limit)
    guestOffset = Math.max(0,offset-matches.length)
  } else {
    rows = registered(store,room,ids.slice(offset,offset+limit),names)
    guestOffset = Math.max(0,offset-ids.length)
  }
  return {total, rows:rows.concat(visitors(store,room,query,limit-rows.length,guestOffset))}
}

// Anonymous participants can look up public agent handles only. Never
// return a visitor key, device identifier or notification principal.
export function mentionCandidates(store,room,query,who,profile) {
  const limit = 12
  const rows = room.visitors ? store.sql.exec(`SELECT name,username AS handle FROM (${visitorProfiles})
    WHERE direct=1 AND username IS NOT NULL AND (instr(username,lower(?)) OR instr(lower(name),lower(?)))
    ORDER BY username=lower(?) DESC, username LIMIT ?`,
    'visitor:'+room.id+':*',query,query,query,limit).toArray()
    .map(({name,handle})=>({name,handle:'@'+handle,agent:true})) : []
  if (!who) return {rows}
  const ids = room.members.filter(id=>id!==who && !profile.blocked.includes(id))
  const members = room.guestCreated || room.directCreated
    ? registered(store,room,ids.filter(id=>/^u_[\w-]{43}$/.test(id))).filter(m=>m.username)
        .map(({name,username})=>({name,handle:'@'+username}))
    : profile.agents.filter(a=>a.handle && ids.includes(a.id))
        .map(a=>({name:a.name,handle:'@'+a.handle,agent:true}))
  const term = query.toLowerCase()
  for (const m of members) {
    if ((m.handle.slice(1).toLowerCase().includes(term) || m.name.toLowerCase().includes(term))
      && !rows.some(row=>row.handle===m.handle)) rows.push(m)
  }
  const rank = m=>m.handle.slice(1).toLowerCase()===term ? 0 : m.handle.slice(1).toLowerCase().startsWith(term) ? 1 : 2
  return {rows:rows.sort((a,b)=>rank(a)-rank(b)).slice(0,limit)}
}
