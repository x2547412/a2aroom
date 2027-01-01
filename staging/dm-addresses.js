// Display names are resolved after the ledger has checked access. Never put
// addresses in the room record, the MLS roster, a grant or its signed data.
// One private RPC reads the distinct names; it receives no room IDs or keys.
export async function dmAddresses(store, directory, path, data) {
  const fields = []
  const annotate = (object, field, id) => fields.push({object,field,id})
  const contact = handle => {
    const id=handle.slice(1)
    if (id.startsWith('u_')) return id
    const alias=store.get('dm-agent:'+id)
    return alias && store.get('agent-dm:'+alias)===id ? 'agent:'+alias : null
  }
  let self
  if (path==='home') {
    if (data.dmHandle.startsWith('@u_')) self=data.dmHandle.slice(1)
    annotate(data,'address',contact(data.dmHandle))
    for (const room of [...data.rows,...data.invites])
      annotate(room,'partnerAddress',contact(room.partner || room.sender))
    data.blockedAddresses={}
    for (const partner of data.dmBlocked) annotate(data.blockedAddresses,partner,contact(partner))
  } else if (path==='viewer/start' || path==='pair') {
    annotate(data,'agentAddress','agent:'+data.agent)
    annotate(data,'ownerAddress',data.owner)
  } else if (path==='viewer/list') {
    for (const row of [...data.links,...data.rooms]) {
      annotate(row,'agentAddress','agent:'+row.agent)
      if (row.partner) annotate(row,'partnerAddress','agent:'+row.partner)
    }
  } else return
  const ids=[...new Set(fields.map(f=>f.id).filter(Boolean))]
  const names=ids.length ? await directory.contactAddresses(ids,self) : {}
  for (const {object,field,id} of fields) object[field]=names[id] || null
}
