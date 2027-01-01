// Private to one independent web host. No remote sessions, mesh credentials,
// application profiles or official sessions are accepted here. The HTTP layer
// verifies a fresh signature by the browser key before passing its thumbprint.
import {createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual} from 'node:crypto'
import {closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {mailbox, smtpSender} from './web-smtp.mjs'
import {username,randomName} from '../staging/username.js'
import {webAccess,googleConfig} from './web-access.mjs'
import {retireWebDM} from './web-dm.mjs'

const minute = 60000
const lifetime = 5*minute
const proof = s => typeof s === 'string' && /^[A-Za-z0-9_-]{43}$/.test(s)
const action = p => p === 'login' || p === 'withdraw'
const enforce = (ok, status=400) => {
  if (!ok) throw Object.assign(Error(String(status)),{status})
}
const checkedAddress = input => {
  const address = mailbox(input)
  enforce(address)
  return address
}
function privateFile(file, create) {
  const fd = openSync(file, constants.O_NOFOLLOW | constants.O_NONBLOCK |
    (create ? constants.O_CREAT | constants.O_RDWR : constants.O_RDONLY), 0o600)
  try {
    const stat = fstatSync(fd)
    enforce(stat.isFile() && stat.uid === process.getuid() && stat.nlink === 1 && !(stat.mode & 0o077),403)
    if (!create) {
      enforce(stat.size === 32,503)
      return readFileSync(fd)
    }
  } finally { closeSync(fd) }
}

export function openWebAuth({root, origin, smtp,google:settings,passkeys=true,signup=false,browserGuestDM=false}) {
  const google=googleConfig(settings)
  const dir = lstatSync(root)
  enforce(dir.isDirectory() && dir.uid === process.getuid() && !(dir.mode & 0o077),403)
  const url = new URL(origin)
  enforce(url.origin === origin && (url.protocol === 'https:' ||
    (url.protocol === 'http:' && url.hostname === '127.0.0.1')))
  const mail = smtp ? smtpSender(smtp,origin) : null
  const file = join(root,'web-auth.sqlite'), secretFile = join(root,'web-auth.key')
  privateFile(file,true)
  const db = new DatabaseSync(file)
  const run = (sql,...args) => db.prepare(sql).run(...args)
  const one = (sql,...args) => db.prepare(sql).get(...args)
  let secret, closed = false
  const mac = (...data) => createHmac('sha256',secret).update(JSON.stringify([origin,...data])).digest('base64url')
  const ownerKey = (kind,email) => mac('account',kind,email)
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (e) {
      if (db.isTransaction) db.exec('ROLLBACK')
      throw e
    }
  }
  function clean() {
    const now = Date.now()
    run('DELETE FROM login_pending WHERE expires<=?',now)
    for (const table of ['sessions','challenges','limits'])
      run('DELETE FROM '+table+' WHERE expires<=?',now)
  }
  let provider
  try {
    db.exec('PRAGMA busy_timeout=4000; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON')
    transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS accounts(
          id TEXT PRIMARY KEY, owner TEXT UNIQUE NOT NULL, kind TEXT NOT NULL, address TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS web_names(
          account TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
          name TEXT UNIQUE NOT NULL, changes TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS reserved_names(name TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS web_claims(
          account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
          room TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(account,room)
        );
        CREATE TABLE IF NOT EXISTS joined(
          account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, device TEXT NOT NULL,
          room TEXT NOT NULL, guest TEXT UNIQUE NOT NULL, PRIMARY KEY(account,device,room)
        );
        CREATE TABLE IF NOT EXISTS sessions(
          digest TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
          browser TEXT NOT NULL, admin INTEGER NOT NULL, expires INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS by_user ON sessions(user_id);
        CREATE TABLE IF NOT EXISTS challenges(
          owner TEXT NOT NULL, purpose TEXT NOT NULL, binding TEXT NOT NULL, digest TEXT NOT NULL,
          expires INTEGER NOT NULL, failures INTEGER NOT NULL, admin INTEGER NOT NULL,
          active INTEGER NOT NULL, PRIMARY KEY(owner,purpose,binding)
        );
        CREATE TABLE IF NOT EXISTS limits(id TEXT PRIMARY KEY, n INTEGER NOT NULL, expires INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS limits_exp ON limits(expires);
        CREATE INDEX IF NOT EXISTS codes_exp ON challenges(expires);
        CREATE INDEX IF NOT EXISTS sessions_exp ON sessions(expires);`)
      // One key per server, not in the SQLite file. Serialize creation with
      // the same write lock used by concurrent operator and HTTP processes.
      if (!lstatSync(secretFile,{throwIfNoEntry:false})) {
        enforce(!one('SELECT 1 FROM accounts LIMIT 1') && !one('SELECT 1 FROM challenges LIMIT 1'),503)
        writeFileSync(secretFile,randomBytes(32),{mode:0o600,flag:'wx',flush:true})
      }
      secret = privateFile(secretFile,false)
      provider=webAccess({db,one,run,transaction,mac,allowed,session,newSession,origin,google,passkeys,signup,browserGuestDM})
      clean()
    })
  } catch (e) {
    db.close()
    throw e
  }
  const cleanup = setInterval(() => {
    try { transaction(clean) } catch { console.error('Independent authentication cleanup unavailable') }
  },minute).unref()

  function take(label, value, max, window) {
    const id=mac('limit',label,value), now=Date.now()
    const current=one('SELECT n,expires FROM limits WHERE id=?',id)
    if (!current || current.expires <= now) {
      run('INSERT OR REPLACE INTO limits VALUES(?,?,?)',id,1,now+window)
      return true
    }
    if (current.n >= max) return false
    run('UPDATE limits SET n=n+1 WHERE id=?',id)
    return true
  }
  function allowed(ip, device, scope) {
    enforce(proof(device) && typeof ip === 'string' && ip.length > 0 && ip.length <= 128)
    const send=scope === 'send'
    return take(scope,'global',send?120:1200,10*minute) &&
      take(scope+'-ip',ip,send?20:100,10*minute) &&
      take(scope+'-key',device,send?10:50,10*minute)
  }
  // Persistent limits apply even across restarts. Do not trust proxy IP headers.
  function allowGuest(action, device) {
    const limits = {rename:[2,4,60*minute],create:[2,4,60*minute],join:[12,120,minute],post:[30,300,minute],read:[120,900,minute]}
    const [perDevice,total,window] = limits[action]
    return transaction(() => take('public-'+action, device, perDevice, window) &&
      take('public-'+action, 'global', total, window))
  }
  // A guest is a DM-only SQLite principal, not a session. The owner binding is
  // scoped to this origin, server secret and verified non-exportable device key.
  // Never accept the UUID alone as proof and never look it up via an email.
  function browserDM(device,enable=false) {
    enforce(browserGuestDM===true && proof(device),403)
    const owner=mac('browser-dm',device)
    const current=one("SELECT id FROM accounts WHERE kind='browser-dm' AND owner=?",owner)
    if(current || !enable)return {id:current?.id || null}
    return transaction(()=>{
      enforce(take('browser-dm-create',device,2,60*minute) &&
        take('browser-dm-create','global',60,60*minute),429)
      const id=randomUUID()
      run("INSERT INTO accounts VALUES(?,?,'browser-dm','')",id,owner)
      return {id}
    })
  }
  function allowBrowserDM(device,path) {
    // Charge attempts even when a handle does not exist or has opted out.
    // Do not depend solely on a device key, which a visitor can regenerate.
    const isInvite=path==='create'
    const label=isInvite?'browser-dm-invite':'browser-dm-call'
    return transaction(()=>take(label,device,isInvite?5:120,minute) &&
      take(label,'global',isInvite?30:900,minute))
  }
  function challenge(owner, purpose, binding, admin, cli) {
    const code = cli ? 'cli-'+randomBytes(24).toString('base64url') :
      String(randomInt(100000000)).padStart(8,'0')
    const digest=mac('code',owner,purpose,binding,code)
    const expires=Date.now()+lifetime
    run('INSERT OR REPLACE INTO challenges VALUES(?,?,?,?,?,0,?,?)',
      owner,purpose,binding,digest,expires,Number(admin),Number(cli))
    return {code,digest,expires}
  }
  // Failure counts must commit even when authentication fails. Never consume
  // a code outside the transaction creating the session or deleting the user.
  function consume(owner, purpose, binding, code) {
    const match=[owner,purpose,binding]
    const record=one('SELECT * FROM challenges WHERE owner=? AND purpose=? AND binding=?',...match)
    const expected=mac('code',...match,code)
    const equal=timingSafeEqual(Buffer.from(expected),Buffer.from(record?.digest || mac('unused')))
    if (!record?.active || record.expires <= Date.now()) return null
    if (!equal && record.failures < 4)
      run('UPDATE challenges SET failures=failures+1 WHERE owner=? AND purpose=? AND binding=?',...match)
    else run('DELETE FROM challenges WHERE owner=? AND purpose=? AND binding=?',...match)
    return equal ? record : null
  }
  function activeToken(token) {
    return proof(token) && !!one('SELECT 1 FROM sessions WHERE digest=? AND expires>?',mac('session',token),Date.now())
  }
  const sessionID=token=>mac('session',token)
  function session({token,device}) {
    enforce(proof(token) && proof(device),401)
    const user=one(`SELECT a.id,a.kind,a.address AS email,s.admin FROM sessions AS s
      JOIN accounts AS a ON a.id=s.user_id WHERE s.digest=? AND s.browser=? AND s.expires>?`,
      mac('session',token),mac('device',device),Date.now())
    enforce(user && user.kind!=='browser-dm',401)
    return {...user,admin:!!user.admin}
  }
  function accountName(input,desired) {
    return transaction(()=>{
      const {id}=session(input)
      const old=one('SELECT * FROM web_names WHERE account=?',id)
      if(old && desired===undefined)return old.name
      const name=desired===undefined?randomName():username(desired)
      enforce(name,400)
      if(old?.name===name)return name
      const changes=old?JSON.parse(old.changes).filter(t=>Date.now()-t<86400000):[]
      enforce(changes.length<5,429)
      if(old)changes.push(Date.now())
      enforce(run('INSERT OR IGNORE INTO reserved_names VALUES(?)',name).changes,409)
      run('INSERT INTO web_names VALUES(?,?,?) ON CONFLICT(account) DO UPDATE SET name=excluded.name,changes=excluded.changes',
        id,name,JSON.stringify(changes))
      return name
    })
  }
  // Unlinkable local seats, derived only after verifying a current session.
  function seat(input,room) {
    return 'web_'+mac('web-seat',session(input).id,room)
  }
  function logout({token,device}) {
    enforce(proof(token) && proof(device),401)
    run('DELETE FROM sessions WHERE digest=? AND browser=?',mac('session',token),mac('device',device))
    return {ok:true}
  }

  // Operator only. Never expose these two functions as HTTP endpoints.
  // A CLI label equal to a mailbox can never grant access to that mailbox.
  function issue({email,admin=false,purpose='login'}) {
    const owner=ownerKey('cli',checkedAddress(email))
    enforce(action(purpose) && typeof admin === 'boolean' && !(admin && purpose === 'withdraw'))
    return transaction(() => {
      if (purpose === 'withdraw') enforce(one('SELECT id FROM accounts WHERE owner=?',owner),403)
      const {code,expires}=challenge(owner,purpose,'',admin,true)
      return {code,expires}
    })
  }
  function revoke({email,accountId,kind='cli'}) {
    enforce(['cli','email','google','passkey'].includes(kind))
    const owner=['passkey','google'].includes(kind) ? one("SELECT owner FROM accounts WHERE kind=? AND id=?",kind,accountId)?.owner : ownerKey(kind,checkedAddress(email))
    enforce(owner)
    return transaction(() => {
      run('DELETE FROM challenges WHERE owner=?',owner)
      const account=one('SELECT id FROM accounts WHERE owner=?',owner)
      if(account){
        retireWebDM(db,account.id)
        run('DELETE FROM login_credentials WHERE account=?',account.id)
        run("DELETE FROM login_pending WHERE json_extract(value,'$.account')=? OR json_extract(value,'$.owner')=?",account.id,owner)
      }
      run('DELETE FROM sessions WHERE user_id IN (SELECT id FROM accounts WHERE owner=?)',owner)
      return {ok:true}
    })
  }

  function request({email,device,ip,purpose='login',token}) {
    enforce(mail,503)
    enforce(action(purpose))
    const address=checkedAddress(email)
    const owner=ownerKey('email',address)
    const pending=transaction(() => {
      let binding=mac('browser',device)
      if (purpose === 'withdraw') {
        const user=session({token,device})
        enforce(user.kind==='email' && user.email===address,403)
        binding=mac('withdraw',token,device)
      }
      if (!allowed(ip,device,'send')) return false
      // No account lookup on sign-in, and no indication of existing users,
      // mailbox cooldown, or SMTP success in timing or response contents.
      if (!take('send-address',owner,5,10*minute) ||
          !take('send-browser',[owner,device,purpose],1,minute)) return null
      return challenge(owner,purpose,binding,false,false)
    })
    enforce(pending!==false,429)
    if (pending) {
      const {code,digest}=pending
      mail.send(address,code,purpose).then(() => {
        if (!closed) run('UPDATE challenges SET active=1 WHERE digest=? AND expires>?',digest,Date.now())
      }).catch(() => {
        if (closed) return
        // An undelivered challenge always stays disabled. Never log replies,
        // credentials, addresses, one-time codes or raw errors.
        console.error('Independent authentication delivery failed')
      })
    }
    return {ok:true}
  }
  function newSession(owner,kind,address,admin,method,device) {
      enforce(['google','passkey','cli','email'].includes(kind),403)
      let id=one('SELECT id FROM accounts WHERE owner=?',owner)?.id
      if (!id) {
        id=randomUUID()
        run('INSERT INTO accounts VALUES(?,?,?,?)',id,owner,kind,address)
      }
      if(kind==='google' && method==='google')
        run("UPDATE accounts SET address=? WHERE id=? AND owner=? AND kind='google'",address,id,owner)
      // Authority belongs solely to the specifically approved CLI login.
      enforce(!admin || (kind==='cli' && method==='cli'))
      const token=randomBytes(32).toString('base64url')
      const expires=Date.now()+(admin ? 8 : 24)*60*minute
      const browser=mac('device',device)
      run('DELETE FROM sessions WHERE user_id=? AND (browser=? OR expires<=?)',id,browser,Date.now())
      run(`DELETE FROM sessions WHERE user_id=? AND digest IN (
        SELECT digest FROM sessions WHERE user_id=? ORDER BY expires DESC LIMIT -1 OFFSET 15)`,id,id)
      run('INSERT INTO sessions VALUES(?,?,?,?,?)',mac('session',token),id,browser,Number(admin),expires)
      run('INSERT INTO login_issued VALUES(?,?,?)',mac('session',token),method,Date.now())
      return {token,expires,user:{id,kind,email:address,admin}}
  }
  function verify({email,code,device,ip}) {
    const address=checkedAddress(email)
    enforce(typeof code==='string' && code.length<=64,401)
    const kind=code.startsWith('cli-')?'cli':'email'
    const owner=ownerKey(kind,address)
    const result=transaction(() => {
      if (!allowed(ip,device,'verify')) return false
      if (kind==='email' && !mail) return null
      const challenge=consume(owner,'login',kind==='cli'?'':mac('browser',device),code)
      if (!challenge) return null
      return newSession(owner,kind,address,kind==='cli' && !!challenge.admin,kind,device)
    })
    enforce(result!==false,429)
    enforce(result,401)
    return result
  }
  function withdraw({token,device,code,confirm,ip}) {
    enforce(confirm===true && typeof code==='string' && code.length<=64)
    const result=transaction(() => {
      const user=session({token,device})
      if (!allowed(ip,device,'verify')) return false
      const owner=one('SELECT owner FROM accounts WHERE id=?',user.id).owner
      if (user.kind==='email' && !mail) return null
      if(['passkey','google'].includes(user.kind)) {
        if(!provider.googleRemoval({token,device,code,id:user.id,kind:user.kind}))return null
      } else if (!consume(owner,'withdraw',user.kind==='cli'?'':mac('withdraw',token,device),code)) return null
      run("DELETE FROM login_pending WHERE json_extract(value,'$.account')=? OR json_extract(value,'$.owner')=?",user.id,owner)
      run('DELETE FROM challenges WHERE owner=?',owner)
      run('DELETE FROM accounts WHERE id=?',user.id)
      return {ok:true,id:user.id}
    })
    enforce(result!==false,429)
    enforce(result,403)
    return result
  }
  function close() {
    if (closed) return
    closed=true
    clearInterval(cleanup)
    mail?.close()
    secret.fill(0)
    db.close()
  }
  return {accountName,seat,access:provider.access,callbackGoogle:provider.callbackGoogle,request,verify,session,sessionID,activeToken,logout,withdraw,issue,revoke,allowGuest,browserDM,allowBrowserDM,close}
}
