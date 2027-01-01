// Only disposable profiles and loopback listeners. Build host Web assets first.
import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {randomBytes,randomUUID} from 'node:crypto'
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {fileURLToPath} from 'node:url'
import {startWeb} from './web-host.mjs'
import {openWebAuth} from './web-auth.mjs'
import {openWebDM} from './web-dm.mjs'
import {privateLane} from './dm-lane.mjs'
import {directNetwork} from './dm-network.mjs'
import {beginDM,privateRoom,replenishDM} from '../ui/private.js'
import init from '../ui/mls/room_mls.js'

process.umask(0o077)
globalThis.fetch=async()=>assert.fail('Unexpected network request')
const origin='https://a.example.org',host='a'.repeat(32)
const partner={host:'b'.repeat(32),origin:'https://b.example.org'}
const direct=()=>directNetwork({peers:[partner],directPreview:[partner]},host,origin)
const start=(root,network)=>startWeb({root,cfg:{origin,port:0},h:{host,official:false},direct:network})
const random=()=>randomBytes(32).toString('base64url')
const dbFile=root=>join(root,'web-auth.sqlite')
const count=db=>db.prepare('SELECT count(*) n FROM direct_cipher').get().n

if(process.argv[2]==='--crash'){
  const root=process.cwd()
  assert(basename(root).startsWith('dm-web-crash-') && !existsSync(dbFile(root)))
  await start(root,direct())
  const db=new DatabaseSync(dbFile(root))
  const auth=openWebAuth({root,origin})
  const email='blocker@example.test'
  const {user}=auth.verify({email,device:random(),ip:'127.0.0.1',code:auth.issue({email}).code})
  db.prepare('INSERT INTO direct_blocks VALUES(?,?,?)').run(user.id,partner.host,random())
  // Use the real lane schema, with synthetic committed frames and both
  // expired and unexpired replay markers. No live peer is necessary.
  privateLane({db,host,origin,partner,role:0})
  for(const ttl of [-60000,60000]){
    const group=randomUUID()
    db.prepare('INSERT INTO direct_used VALUES(?,?,?,?)').run(random(),group,random(),Date.now()+ttl)
    for(const seq of [1,2])db.prepare('INSERT INTO direct_cipher VALUES(?,?,?,?,?,?)')
      .run(group,seq,seq-1,randomUUID(),random(),randomBytes(128).toString('base64'))
  }
  assert.equal(count(db),4)
  process.kill(process.pid,'SIGKILL')
}else{
  const root=mkdtempSync(join(tmpdir(),'dm-web-crash-'))
  let db,auth,web
  try{
    const fresh=mkdtempSync(join(root,'fresh-'))
    web=await start(fresh)
    db=new DatabaseSync(dbFile(fresh))
    assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE name GLOB 'direct_*'").all(),[])
    db.close()
    db=null
    web.close()
    web=null
    console.log('PASS disabled Web startup on a new host creates no direct tables')
    const child=spawnSync(process.execPath,[fileURLToPath(import.meta.url),'--crash'],{cwd:root,timeout:10000})
    assert.equal(child.signal,'SIGKILL',child.stderr.toString())
    db=new DatabaseSync(dbFile(root))
    assert.equal(count(db),4)
    // Administrative auth connections may open while the host is live.
    // They must never clear a lane. Seed a real local DM and revoked user.
    auth=openWebAuth({root,origin})
    const dm=openWebDM(db,origin)
    await init({module_or_path:readFileSync(new URL('../ui/official/mls.wasm',import.meta.url))})
    globalThis.location=new URL(origin)
    async function login(email){
      const device=random(),code=auth.issue({email}).code
      const {token,user:account}=auth.verify({email,device,ip:'127.0.0.1',code})
      const user=()=>auth.session({token,device})
      const api=(path,body={})=>dm({account,device,user,packet:{path,body}})
      const home=api('home'),storage={dbName:randomUUID()}
      await replenishDM(api,home.me,home,storage)
      return {email,api,user,storage,...home}
    }
    const a=await login('a@example.test'),b=await login('b@example.test'),c=await login('c@example.test')
    const id=await beginDM(a.api,a.me,{kind:'dm',partner:b.dmHandle},a.storage)
    const room=x=>x.api('home').rows.find(r=>r.id===id)
    const text=randomUUID()
    await privateRoom(a.api,a.me,room(a),'post',{ID:randomUUID(),Text:text},a.storage)
    auth.revoke({email:c.email})
    assert.equal(count(db),4)
    assert.equal(db.prepare('SELECT count(*) n FROM direct_blocks').get().n,1)
    assert.equal(db.prepare('SELECT count(*) n FROM direct_used').get().n,2)
    const snapshot=()=>['accounts','sessions','direct_blocks','direct_used','web_dm_rooms','web_dm_events',
      'web_dm_devices','web_dm_keys','web_dm_contacts'].map(table=>db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all())
    const before=snapshot()
    assert.equal(db.prepare("SELECT state FROM web_dm_devices WHERE leaf=?").get(c.me).state,'retired')
    for(const network of [undefined,undefined,direct()]){
      web=await start(root,network)
      assert.equal(count(db),0)
      assert.deepEqual(snapshot(),before)
      assert.throws(c.user,e=>e.status===401)
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
      web.close()
      web=null
    }
    assert.equal((await privateRoom(b.api,b.me,room(b),'preview',{},b.storage))[0].text,text)
    console.log('PASS SIGKILL, disabled Web restarts and re-enable clear only direct frames, preserving replay markers, blocks, revocation, sessions and local OpenMLS history')
  }finally{
    web?.close()
    db?.close()
    auth?.close()
    rmSync(root,{recursive:true,force:true})
  }
}
