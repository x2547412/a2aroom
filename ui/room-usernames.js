import {fullName,localName,siteName,username} from '../staging/username.js'

// Derive the namespace from the room transport, never a user-supplied profile,
// a service brand, or a mesh peer's display name.
export function roomDomain(room,origin) {
  if (room?.origin || room?.relay || room?.tenant) return null
  if (room?.source==='official') return 'a2aroom.com'
  if (room?.source && room.source!=='local') return null
  return siteName(origin)
}

// An unchanged self-registered agent can omit username. Other participants'
// signing, device and room identifiers never identify a public username.
export function agentName(profile) {
  if (!profile) return null
  return username(profile.username===undefined ? profile.handle : profile.username)
}

export function mentionRows(rows,domain,local) {
  if (!domain || !Array.isArray(rows)) return []
  const options=[]
  for(const row of rows) {
    if(typeof row?.name!=='string' || typeof row.handle!=='string' || !row.handle.startsWith('@')) continue
    const name=localName(row.handle,domain)
    if (name) {
      const address=fullName(name,domain)
      options.push({...row,address,handle:domain===local ? '@'+name : address})
    } else if (domain===local && row.agent && /^@[a-z0-9]{1,2}$/.test(row.handle)) {
      // Owner-local managed agents already accepted shorter identifiers.
      options.push({...row,address:row.handle})
    }
  }
  return options
}
