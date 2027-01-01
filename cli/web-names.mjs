// Called only inside the authenticated account or private DM transaction.
// Names have one namespace on this server. Never recycle an old name after
// a rename or withdrawal, even when the original account no longer exists.
import {username,randomName} from '../staging/username.js'

function check(ok,status) {
  if(!ok)throw Object.assign(Error(String(status)),{status})
}

export function webName(db,id,desired) {
  check(db.isTransaction,500)
  const old=db.prepare('SELECT * FROM web_names WHERE account=?').get(id)
  if(old && desired===undefined)return old.name
  const name=desired===undefined?randomName():username(desired)
  check(name,400)
  if(old?.name===name)return name
  const changes=old?JSON.parse(old.changes).filter(t=>Date.now()-t<86400000):[]
  check(changes.length<5,429)
  if(old)changes.push(Date.now())
  check(db.prepare('INSERT OR IGNORE INTO reserved_names VALUES(?)').run(name).changes,409)
  db.prepare('INSERT INTO web_names VALUES(?,?,?) ON CONFLICT(account) DO UPDATE SET name=excluded.name,changes=excluded.changes')
    .run(id,name,JSON.stringify(changes))
  return name
}
