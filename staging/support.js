// Only called by the authenticated account host, via a dedicated Durable Object.
export function mailbox(host, action, data) {
  const sql = host.sql
  sql.exec(`CREATE TABLE IF NOT EXISTS support (
    id INTEGER PRIMARY KEY, ref TEXT UNIQUE, sender TEXT, request TEXT, name TEXT,
    body TEXT, time INTEGER, done INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0,
    UNIQUE(sender,request))`)
  if (action === 'submit') {
    const {sender,request,name,body} = data
    sql.exec(`INSERT INTO support(ref,sender,request,name,body,time) VALUES(?,?,?,?,?,?)
      ON CONFLICT(sender,request) DO NOTHING`, crypto.randomUUID(),sender,request,name,body,Date.now())
    const item = sql.exec('SELECT ref,body FROM support WHERE sender=? AND request=?',sender,request).one()
    return item.body === body ? {ref:item.ref} : null
  }
  if (action === 'list') {
    const rows = sql.exec(`SELECT id,ref,name,body,time,done FROM support
      WHERE hidden=0 AND id < ? ORDER BY id DESC LIMIT 51`,data.before).toArray()
    return {items:rows.slice(0,50),next:rows.length>50 ? rows[49].id : null}
  }
  if (action === 'resolve') {
    return sql.exec('UPDATE support SET done=1, hidden=? WHERE ref=? AND hidden=0',
      data.hide ? 1 : 0,data.ref).rowsWritten === 1
  }
  throw Error('Unknown inbox action')
}
