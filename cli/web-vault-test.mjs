// Authorization and concurrency only. web-access-test.mjs exercises the real
// Juicebox realms, authenticated requests and OpenMLS browser recovery.
import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {localVault} from './web-vault.mjs'

const db=new DatabaseSync(':memory:')
const run=(q,...p)=>db.prepare(q).run(...p)
const one=(q,...p)=>db.prepare(q).get(...p)
const hash=x=>createHash('sha256').update(x).digest('base64url')
const origin='https://unit.example.test'
const browser=(id,device)=>hash(JSON.stringify(['dm-browser',origin,id,device]))
const auth={
  sessionID:token=>hash(token),
  session({token,device}){
    const row=one('SELECT id FROM sessions WHERE digest=? AND browser=?',hash(token),device)
    if(!row)throw Object.assign(Error('Denied'),{status:401})
    return row
  },
}
db.exec(`
  PRAGMA foreign_keys=ON;
  CREATE TABLE sessions(digest TEXT PRIMARY KEY,id TEXT,browser TEXT);
  CREATE TABLE web_dm_devices(leaf TEXT PRIMARY KEY,browser TEXT,account TEXT,state TEXT);
  CREATE TABLE web_dm_contacts(account TEXT PRIMARY KEY,origin TEXT);
  CREATE TABLE web_dm_restore(leaf TEXT,browser TEXT,device TEXT);
  CREATE TABLE web_dm_rooms(id TEXT PRIMARY KEY,group_id TEXT,owner TEXT,target TEXT,seq INTEGER,waiting INTEGER,closed INTEGER);
`)
for(const account of ['alice','bob']){
  run('INSERT INTO web_dm_devices VALUES(?,?,?,?)',account,browser(account,'primary'),account,'ready')
  run('INSERT INTO web_dm_contacts VALUES(?,?)',account,origin)
}
const vault=localVault(db,origin,auth)
function session(id,device) {
  const token=randomUUID()
  run('INSERT INTO sessions VALUES(?,?,?)',hash(token),id,device)
  return {token,device}
}
const writer=session('alice','primary'),other=session('alice','primary'),remote=session('alice','secondary'),bob=session('bob','primary')
const call=(user,action,fields={})=>vault.request({...user,body:{action,...fields}})
const denied=(fn,status=403)=>assert.throws(fn,e=>e.status===status)
const status=()=>call(writer,'status')
const {owner}=status()
const code=randomUUID()+randomUUID()
function save(previous,secret) {
  const {generation}=call(writer,'vault-open',{write:true,owner,previous})
  for(let i=1;i<=3;i++)run("INSERT INTO local_share VALUES(?,?,x'01')",generation,i)
  return call(writer,'vault-save',{generation,blob:'a..b.c.d',rooms:[],code:secret,owner,previous})
}
const {generation}=save(null,code)
const proof={owner,previous:generation,code}
assert(status().unlocked)
assert(!call(other,'status').unlocked)
denied(()=>call(other,'vault-open',{...proof,write:true}))
denied(()=>call(other,'vault-unlock',{...proof,code:randomUUID()+randomUUID()}))
denied(()=>call(bob,'vault-unlock',proof),409)
denied(()=>call(remote,'vault-unlock',proof))
run('INSERT INTO web_dm_restore VALUES(?,?,?)','alice',browser('alice',remote.device),randomUUID())
assert(call(remote,'vault-unlock',proof).unlocked)
assert(call(other,'vault-unlock',proof).unlocked)
const row={id:randomUUID(),group:randomUUID(),after:2}
run('INSERT INTO web_dm_rooms VALUES(?,?,?,?,?,?,?)',row.id,row.group,'alice','bob',row.after,1,0)
const sync={...proof,generation,revision:call(writer,'vault-read',proof).revision,blob:'a..b.c.e',rooms:[row]}
denied(()=>call(writer,'vault-sync',sync),409)
run('UPDATE web_dm_rooms SET waiting=0')
denied(()=>call(remote,'vault-sync',sync))
denied(()=>call(writer,'vault-sync',{...sync,code:randomUUID()+randomUUID()}))
denied(()=>call(writer,'vault-sync',{...sync,rooms:[row,row]}),400)
denied(()=>call(writer,'vault-sync',{...sync,rooms:[{...row,after:1}]}),409)
denied(()=>call(writer,'vault-sync',{...sync,rooms:[{...row,group:randomUUID()}]}),409)
denied(()=>call(writer,'vault-sync',{...sync,blob:'a'.repeat(440000)}))
assert.equal(one('SELECT COUNT(*) n FROM local_rooms').n,0)
assert.equal(call(writer,'vault-sync',sync).generation,generation)
assert.equal(one('SELECT COUNT(*) n FROM local_rooms').n,1)
assert.equal(one('SELECT COUNT(*) n FROM local_share').n,3)
assert(call(remote,'status').unlocked)
denied(()=>call(writer,'vault-sync',sync),409)
assert.equal(call(writer,'vault-read',proof).blob,sync.blob)
run('DELETE FROM sessions WHERE digest=?',hash(other.token))
denied(()=>call(other,'vault-unlock',proof),401)
assert.equal(one('SELECT COUNT(*) n FROM local_unlocked').n,2)
const changed=save(generation,randomUUID()+randomUUID())
assert(changed.generation!==generation)
assert(status().unlocked)
assert(!call(remote,'status').unlocked)
denied(()=>call(remote,'vault-unlock',proof),409)
denied(()=>call(remote,'vault-unlock',{...proof,previous:changed.generation}))
denied(()=>call(writer,'vault-sync',sync),409)
assert.equal(one('SELECT COUNT(*) n FROM local_unlocked').n,1)
run("UPDATE web_dm_devices SET state='retired' WHERE leaf='alice'")
assert.equal(one('SELECT COUNT(*) n FROM local_unlocked').n,0)
assert.equal(one('SELECT COUNT(*) n FROM local_vault').n,0)
denied(()=>call(writer,'vault-read',proof))
assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
db.close()
console.log('PASS local vault session, device, owner, generation, fresh revision, consent, PIN rotation and revocation')
