// Shared hosts store display names separately from room membership. Return
// only the display name, never the notification principal or a guest key.
function registered(store, room, ids, names) {
  if (!room.guestCreated && !room.directCreated) return ids.map(id=>({id,name:names.get(id) || '登録端末'}))
  return store.sql.exec(`SELECT m.value AS id, coalesce(json_extract(n.v,'$.name'),'登録ユーザー') AS name
    FROM json_each(?) m LEFT JOIN records n ON n.k='notice-member:'||m.value ORDER BY m.key`,
    JSON.stringify(ids)).toArray()
}

function visitors(store,room,query,limit,offset) {
  if (!room.visitors || limit < 1) return []
  return store.sql.exec(`SELECT json_extract(v,'$.name') AS name, json_extract(v,'$.handle') AS handle, json_extract(v,'$.direct') AS direct FROM records
    WHERE k GLOB ? AND instr(lower(json_extract(v,'$.name')),lower(?)) > 0
    ORDER BY k LIMIT ? OFFSET ?`, 'visitor:'+room.id+':*',query,limit,offset)
    .toArray().map(({name,handle,direct})=>direct ? {name,handle,username:store.get('username:agent:'+handle)||handle,agent:true} : {name,guest:true})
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
    const matches = registered(store,room,ids,names).filter(m=>m.name.toLowerCase().includes(query.toLowerCase()))
    const guests = room.visitors ? store.sql.exec(`SELECT count(*) AS n FROM records
      WHERE k GLOB ? AND instr(lower(json_extract(v,'$.name')),lower(?)) > 0`,
      'visitor:'+room.id+':*',query).one().n : 0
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
  const rows = room.visitors ? store.sql.exec(`SELECT json_extract(v,'$.name') AS name,
      coalesce((SELECT json_extract(a.v,'$') FROM records a WHERE a.k='username:agent:'||json_extract(r.v,'$.handle')),json_extract(r.v,'$.handle')) AS handle FROM records r
    WHERE k GLOB ? AND json_extract(v,'$.direct')=1 AND handle IS NOT NULL
      AND (instr(lower(handle),lower(?)) OR instr(lower(name),lower(?)))
    ORDER BY lower(handle)=lower(?) DESC, lower(handle) LIMIT ?`,
    'visitor:'+room.id+':*',query,query,query,limit).toArray()
    .map(({name,handle})=>({name,handle:'@'+handle,agent:true})) : []
  if (!who) return {rows}
  const ids = room.members.filter(id=>id!==who && !profile.blocked.includes(id))
  const members = room.guestCreated || room.directCreated
    ? registered(store,room,ids.filter(id=>/^u_[\w-]{43}$/.test(id))).map(({name,id})=>({name,handle:'@'+(store.get('username:'+id)||id)}))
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
