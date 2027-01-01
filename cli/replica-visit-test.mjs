// Local accounts, SQLite and signed browser/host proofs. Only the replica
// inventory, membership and routes are fixtures. No listeners or network I/O.
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {generateKeyPairSync,sign} from 'node:crypto'
import {mint} from '../staging/mesh.js'
import {peerIdentity} from './publisher.mjs'
import {askPass,issuePass,checkPass,stampPass} from './replica-pass.mjs'
import {hash} from './replica-store.mjs'
import {replicaWeb} from './replica-web.mjs'
import {replicaBinding} from './web-guest.mjs'

const keyPair=()=>{
  const {privateKey,publicKey}=generateKeyPairSync('ed25519')
  return {privateKey,key:publicKey.export({format:'jwk'}).x}
}
const actor=keyPair()
const {identity:{id:room}}=await mint('r')
const [a,b,c]=await Promise.all(Array.from({length:3},async()=>peerIdentity((await mint('h')).privateKey)))
const hosts=[a,b,c].map(p=>p.host).sort()
const opening=hash('isolated opening')
const start='https://a.example.com',end='https://b.example.com'
const route={start,end,opening,room,hosts,from:a.host,to:b.host}
const realNow=Date.now
let now=realNow(),moved=false
const membership=(_,key)=>({joined:key===actor.key,removed:false})
const inventory=()=>({room,name:'Isolated',hosts,opening,...(moved && {generation:hash('successor')})})
function site(peer,origin,other,account){
  const db=new DatabaseSync(':memory:')
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE accounts(id TEXT PRIMARY KEY);
    CREATE TABLE sessions(digest TEXT PRIMARY KEY);
    INSERT INTO sessions VALUES('first'),('second')`)
  db.prepare('INSERT INTO accounts VALUES(?)').run(account)
  const replicas={
    partner:id=>id===other.host,
    supportsVisit:()=>true,
    successor:id=>id===room && moved,
    list:()=>[inventory()],membership,
    read:(id,key)=>({...inventory(),...membership(id,key)}),
    stamp:(_,token)=>stampPass(token,peer.signCopy),
  }
  const create=()=>replicaWeb({db,auth:{allowGuest:()=>true},host:peer.host,origin,replicas,sites:[other]})
  let api=create()
  const login={key:keyPair().key,account,device:account+'-device',sid:'first',session:hash(account),user:()=>({id:account})}
  function call(action,fields,override={}){
    return api.handle({...login,...override,body:{action,room,...fields}})
  }
  function signed(action,pair,token,extra={},override={}){
    const {session,key}={...login,...override}
    const bytes=Buffer.from(replicaBinding(origin,session,key,token))
    const binding=sign(null,bytes,pair.privateKey).toString('base64url')
    return call(action,{other:other.host,binding,token,...extra},override)
  }
  const list=async({account,device,sid}=login)=>(await api.list(account,device,sid))[0]
  return {db,login,call,signed,list,replicas,reopen(){api=create()}}
}
const home=site(a,start,{host:b.host,origin:end},'original')
const alt=site(b,end,{host:a.host,origin:start},'visitor')
const otherSession={...alt.login,sid:'second',session:hash('second')}
const otherDevice={...alt.login,device:'other',key:keyPair().key}
const ask=(writer,token)=>alt.signed('askVisit',writer,token)
const finish=permit=>alt.call('endVisit',{permit})
async function request(){
  const writer=keyPair()
  const token=await askPass(writer,route)
  const {code:challenge}=await ask(writer,token)
  const parsed=await checkPass(challenge,{start,end,request:true,live:true})
  const grant=await issuePass(actor,parsed)
  const {code}=await home.signed('grantVisit',actor,grant,{challenge})
  const accept=override=>alt.signed('acceptVisit',writer,code,{},override)
  return {writer,token,accept,permit:hash(code)}
}
try{
  Date.now=()=>now
  home.db.prepare('INSERT INTO web_replica_members VALUES(?,?,?,?)')
    .run(home.login.account,home.login.device,room,actor.key)
  alt.replicas.supportsVisit=()=>false
  assert.equal((await alt.list()).sites,undefined)
  alt.replicas.supportsVisit=()=>true
  assert.equal((await alt.list()).sites.length,1)
  const one=await request()
  await assert.rejects(one.accept(otherSession),/403/)
  await assert.rejects(one.accept(otherDevice),/403/)
  assert.deepEqual(await one.accept(),{until:now+1800000})
  await assert.rejects(one.accept(),/403/)
  for(const foreign of [otherSession,otherDevice]){
    assert.equal((await alt.list(foreign)).joined,false)
    await assert.rejects(alt.call('endVisit',{permit:one.permit},foreign),/403/)
  }
  await assert.rejects(alt.call('endVisit',{}),/400/)
  assert.equal((await alt.list()).permit,one.permit)
  alt.replicas.supportsVisit=()=>false
  assert.equal((await alt.list()).sites.length,1)
  assert.deepEqual(await finish(one.permit),{ok:true})
  assert.equal((await alt.list()).sites,undefined)
  alt.replicas.supportsVisit=()=>true
  console.log('PASS mixed hosts hide unavailable new grants without hiding active passes or end')
  alt.reopen()
  assert.equal((await alt.list()).joined,false)
  await assert.rejects(one.accept(),/403/)
  await assert.rejects(ask(one.writer,one.token),/409/)
  await assert.rejects(ask(one.writer,await askPass(one.writer,route)),/409/)
  console.log('PASS session and device binding, single activation, no replay or writer reuse after end and reopen')

  const two=await request()
  await two.accept()
  await assert.rejects(finish(one.permit),/403/)
  assert.equal((await alt.list()).permit,two.permit)
  alt.db.exec("DELETE FROM sessions WHERE digest='first'")
  assert.equal((await alt.list()).joined,false)
  alt.db.exec("INSERT INTO sessions VALUES('first')")
  await assert.rejects(ask(two.writer,two.token),/409/)
  await assert.rejects(two.accept(),/403/)
  console.log('PASS stale end cannot terminate a replacement pass, session deletion revokes without permitting replay')

  const late=await request()
  now+=300000
  await assert.rejects(late.accept(),/403/)
  const active=await request()
  const {until}=await active.accept()
  now=until-1
  assert.equal((await alt.list()).permit,active.permit)
  now=until
  assert.equal((await alt.list()).joined,false)
  await assert.rejects(finish(active.permit),/403/)
  assert.equal(alt.db.prepare('SELECT COUNT(*) n FROM web_replica_visits').get().n,0)
  assert.equal(alt.db.prepare('SELECT COUNT(*) n FROM web_replica_spent').get().n,0)
  console.log('PASS five-minute request and thirty-minute grant expire at their exact deadlines')

  const last=await request()
  await last.accept()
  const read=alt.replicas.read
  alt.replicas.read=(id,key)=>{
    const snapshot=read(id,key)
    assert.equal(snapshot.joined,true)
    moved=true
    return snapshot
  }
  await assert.rejects(alt.call('read',{}),/403/)
  alt.replicas.read=read
  const row=await alt.list()
  assert(row.generation && !row.joined && !row.visiting && !row.sites && !row.permit)
  assert.equal((await alt.call('read',{})).joined,false)
  await assert.rejects(finish(last.permit),/403/)
  await assert.rejects(last.accept(),/403/)
  const fresh=keyPair()
  await assert.rejects(ask(fresh,await askPass(fresh,route)),/403/)
  assert.equal(alt.db.prepare('SELECT COUNT(*) n FROM web_replica_members').get().n,0)
  assert.equal((await home.list()).joined,true)
  console.log('PASS successor fences in-flight reads, active grants and new requests without altering original membership')
}finally{
  Date.now=realNow
  home.db.close()
  alt.db.close()
}
