import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {generateKeyPairSync,sign} from 'node:crypto'
import {webConfig} from './web-host.mjs'
import {replicaWeb} from './replica-web.mjs'
import {replicaBinding} from './web-guest.mjs'
import {replicaStore,signEvent,hash} from './replica-store.mjs'
import {mint} from '../staging/mesh.js'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const db=new DatabaseSync(':memory:')
const hosts=['1','2','3'].map(k=>k.repeat(32)),host=hosts[0]
const origin='https://a.example.test'
const dir=mkdtempSync(join(tmpdir(),'a2a-policy-'))
try{
  const cfg=opt=>{
    const path=join(dir,'web.json')
    writeFileSync(path,JSON.stringify({origin,port:7878,...opt}),{mode:0o600})
    return webConfig(path)
  }
  for(const replicaCreate of [true,null,{},'all','',1])assert.throws(()=>cfg({replicaPreview:true,replicaCreate}))
  assert.throws(()=>cfg({replicaCreate:'members'}))
  assert.equal(cfg({replicaPreview:true,replicaCreate:'admins'}).replicaCreate,'admins')
  db.exec("PRAGMA foreign_keys=ON; CREATE TABLE accounts(id TEXT PRIMARY KEY);INSERT INTO accounts VALUES('one'),('two')")
  const key=generateKeyPairSync('ed25519').publicKey.export({format:'jwk'}).x
  const admin={account:'one',device:'original',session:'first',key,user:()=>({id:'one',admin:true})}
  const another={...admin,account:'two',user:()=>({id:'two',admin:false})}
  let revoked=false,permitted=true,commits=0
  const auth={allowGuest:()=>permitted}
  const params={zone:'a',partners:hosts.slice(1).map((host,i)=>({host,zone:'z'+i}))}
  const store=replicaStore(db,{host},params)
  const replicas={placement:()=>hosts,async owner(token,authorize){
    const e=await store.examine(token,host)
    authorize(e)
    authorize({...e,reserved:true})
    revoked=true
    authorize(e)
    commits++
    return {id:e.id}
  }}
  const make=creation=>replicaWeb({db,auth,host,origin,replicas,creation})
  const api=make('admins')
  const {identity:{id:room},privateKey}=await mint('r')
  const token=await signEvent(privateKey,room,hosts,'open','Isolated')
  const body={action:'open',room,token,binding:sign(null,Buffer.from(replicaBinding(origin,admin.session,key,token)),{key:privateKey,format:'jwk'}).toString('base64url')}
  const request=(params,overrides={})=>api.handle({...params,body:{...body,...overrides}})
  await assert.rejects(make().handle({...admin,body}),/403/)
  assert(!make().canCreate(admin.user()))
  assert(make('members').canCreate(another.user()))
  await assert.rejects(request(another),/403/)
  await assert.rejects(request({...admin,session:'other'}),/403/)
  await assert.rejects(request(admin,{actor:'untrusted'}),/400/)
  await assert.rejects(request(admin,{action:'close'}),/403/)
  permitted=false
  await assert.rejects(request(admin),/429/)
  permitted=true
  await assert.rejects(request({...admin,user:()=>revoked?another.user():admin.user()}),/403/)
  assert.equal(commits,0)
  await assert.rejects(request({...admin,device:'different'}),/409/)
  assert.equal((await request(admin)).id,hash(token))
  assert.equal(commits,1)
  db.exec("DELETE FROM accounts WHERE id='one'")
  assert.equal(db.prepare('SELECT * FROM web_replica_owners').get(),undefined)
  console.log('PASS creation off by default, invalid settings, permission, device, session, rate, revocation before commit and local owner deletion')
}finally{db.close();rmSync(dir,{recursive:true,force:true})}
