// Disposable child of dm-field-test. Its stdin/stdout are a private control
// pipe. Never run this side interactively, log that pipe, or supply real data.
import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {createInterface} from 'node:readline'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import net from 'node:net'
import {DatabaseSync} from 'node:sqlite'
import {setTimeout as sleep} from 'node:timers/promises'
import {peerIdentity} from './publisher.mjs'
import {startWire} from './peer-wire.mjs'
import {mint} from '../staging/mesh.js'
import {openWebAuth} from './web-auth.mjs'
import {openWebDM} from './web-dm.mjs'
import {localVault} from './web-vault.mjs'
import {directClient} from './dm-client.mjs'
import {directNetwork} from './dm-network.mjs'
import {openDirect} from './dm-web.mjs'
import {replenishDM} from '../ui/private.js'
import init from '../ui/mls/room_mls.js'

process.umask(0o077)
const [role,...extra]=process.argv.slice(2)
assert(!process.stdin.isTTY&&!process.stdout.isTTY&&!extra.length&&['left','right'].includes(role))
const listener=role==='right'
const port=43121,loop='127.0.0.1'
const origin='https://'+role+'.example.org'
const remote='https://'+(listener?'left':'right')+'.example.org'
const digest=s=>createHash('sha256').update(s).digest('hex')
const marker='test-DM-'+role+'-'+randomUUID()
const identity=await peerIdentity((await mint('h')).privateKey),host=identity.host
const root=mkdtempSync(join(tmpdir(),'a2a-dm-field-'))
let auth,db,web,wire,network,client,peer,link,account,token,device,code,group
let frameCount=0,leak=false,external=0,negotiated=0
const socketConnect=net.Socket.prototype.connect
net.Socket.prototype.connect=function(...args){
  const target=Array.isArray(args[0])?args[0][0]:args[0]
  if(listener||target?.host!==loop||Number(target.port)!==port){external++;throw Error('outbound')}
  return socketConnect.apply(this,args)
}
globalThis.fetch=async()=>{external++;throw Error('outbound')}
globalThis.location=new URL(origin)
const email=role+'@example.test'
function clean(value){
  const text=typeof value==='string'?value:JSON.stringify(value)
  if(['test-DM-','@example.test',token,device,account.id,'snapshot'].some(s=>text.includes(s)))leak=true
  assert(!leak)
}
const call=body=>web.handle({token,device,body})
const api=async(path,body)=>{
  assert.equal(path,'direct')
  clean(body)
  const result=await call(structuredClone(body))
  clean(result)
  return structuredClone(result)
}
const count=()=>db.prepare('SELECT count(*) AS n FROM direct_cipher').get().n
const post=()=>client.send(randomUUID(),marker)
async function until(condition){
  for(let i=0;i<200;i++){if(condition())return;await sleep(25)}
  throw Error('timeout')
}
async function setup(){
  auth=openWebAuth({root,origin})
  db=new DatabaseSync(join(root,'web-auth.sqlite'))
  db.exec('PRAGMA foreign_keys=ON')
  device=randomBytes(32).toString('base64url')
  const login=auth.verify({email,device,ip:loop,code:auth.issue({email}).code})
  token=login.token
  account=login.user
  const user=()=>auth.session({token,device})
  const dm=openWebDM(db,origin)
  const rpc=(path,body={})=>dm({account,device,user,packet:{path,body}})
  const home=rpc('home')
  await replenishDM(rpc,home.me,home,{dbName:'field-'+randomUUID()})
  const vault=localVault(db,origin,auth)
  const request=body=>vault.request({token,device,body})
  return ()=>{
    // Synthetic local realm records. The actual PIN ceremony is covered by
    // the separate browser suite, and no recovery service is contacted.
    const {owner,generation:previous}=request({action:'status'})
    const {generation}=request({action:'vault-open',owner,previous,write:true})
    for(let i=1;i<=3;i++)db.prepare("INSERT INTO local_share VALUES(?,?,x'01')").run(generation,i)
    assert(request({action:'vault-save',owner,previous,generation,code:randomUUID()+randomUUID(),
      blob:'a..b.c.d',rooms:[]}).unlocked)
  }
}
let unlock
async function connect({pin,disallow}){
  assert(!wire&&typeof disallow==='boolean'&&/^[a-f0-9]{32}$/.test(pin)&&pin!==host)
  peer={host:pin,origin:remote}
  const peers=[{host:pin,...(!listener&&{url:'ws://'+loop+':'+port+'/peer-v1'})}]
  network=directNetwork({peers,directPreview:[peer]},host,origin)
  web=openDirect({db,auth,origin,host,network})
  wire=await startWire({identity,peers,listen:listener?port:undefined,
    direct:listener&&disallow?undefined:network,
    onUp(l){
      assert(!l.learned&&l.host===pin)
      link=l
      network.up(l)
      negotiated++
    },
    onDown(l){network.down(l);if(l===link)link=undefined},
    onData(l,raw){
      clean(raw)
      frameCount++
      return network.receive(l,JSON.parse(raw))
    },
  })
}
async function disconnect(){
  await wire?.close()
  network?.stop()
  web?.close()
  web=network=wire=link=client=undefined
}
async function run(cmd,arg){
  switch(cmd){
    case 'init':
      await init({module_or_path:readFileSync(new URL('../ui/official/mls.wasm',import.meta.url))})
      unlock=await setup()
      return {host,arch:process.arch,os:process.platform,node:process.version}
    case 'connect':await connect(arg);break
    case 'refused':
      await until(()=>link)
      assert(!link.directV1)
      assert.equal(network.list().length,0)
      assert.throws(()=>network.partner(peer.host),/403/)
      assert.equal(frameCount,0)
      break
    case 'disconnect':await disconnect();break
    case 'up':
      await until(()=>link)
      assert(link.directV1)
      assert.deepEqual(network.list(),[peer])
      await assert.rejects(call({op:'peers'}),/403/)
      unlock()
      assert.deepEqual(await call({op:'peers'}),[peer])
      break
    case 'offer':
      client=await directClient(api,host,peer)
      return (await client.poll()).ticket
    case 'match':
      client=await directClient(api,host,peer,arg)
      break
    case 'fingerprint':
      group=client.room.id
      code=(await client.poll()).code
      assert(/^(?:[A-F0-9]{8} ){7}[A-F0-9]{8}$/.test(code))
      await assert.rejects(client.confirm('mismatch'),/403/)
      // Compare fingerprints through the independent, private control
      // pipes. Never substitute a value received from the peer wire.
      return digest(code)
    case 'not-ready':
      assert.equal(count(),0)
      assert.throws(post,/403/)
      await assert.rejects(call({op:'read',group,after:0}),/403/)
      await assert.rejects(call({op:'cipher',group,after:0,id:randomUUID(),data:'premature'}),/403/)
      assert.equal(count(),0)
      break
    case 'confirm':
      assert.equal(digest(code),arg)
      await client.confirm(code)
      break
    case 'ready':
      assert((await client.poll()).ready)
      assert.equal(count(),1)
      break
    case 'send':
      await post()
      return digest(marker)
    case 'read':{
      const row=(await client.read()).at(-1)
      assert(row?.text?.startsWith('test-DM-'))
      assert.notEqual(row.text,marker)
      assert.equal(digest(row.text),arg)
      break
    }
    case 'inspect':{
      const rows=db.prepare('SELECT * FROM direct_cipher ORDER BY seq').all()
      assert.equal(rows.length,3)
      assert.deepEqual(rows.map(r=>r.direction),[0,0,1])
      clean(rows)
      for(const r of rows)clean(Buffer.from(r.data,'base64').toString('utf8'))
      assert(!readFileSync(join(root,'web-auth.sqlite')).includes(Buffer.from('test-DM-')))
      return digest(JSON.stringify(rows.map(r=>[r.direction,r.seq,r.digest])))
    }
    case 'block':
      await client.finish(true)
      assert.equal(db.prepare('SELECT count(*) n FROM direct_blocks').get().n,1)
      break
    case 'revoked':
      auth.revoke({email})
      await assert.rejects(client.read())
      break
    case 'blocked-match':
      await assert.rejects(directClient(api,host,peer,arg),/403/)
      break
    case 'end':
      await until(()=>count()===0)
      await assert.rejects(async()=>client.read(),/403/)
      break
    case 'cannot-send':
      await assert.rejects(post,/403/)
      break
    case 'result':
      await until(()=>count()===0)
      assert(!leak&&external===0&&negotiated===2&&frameCount>=6)
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
      return {frames:frameCount,external,leak}
    default:throw Error('invalid')
  }
  return true
}
const input=createInterface({input:process.stdin,terminal:false})
const expiry=setTimeout(()=>input.close(),90000)
try{
  for await(const line of input){
    if(line.length>1024)throw Error('invalid')
    const [cmd,arg]=JSON.parse(line)
    if(cmd==='stop')break
    const value=await run(cmd,arg)
    process.stdout.write(JSON.stringify([true,value])+'\n')
  }
}catch(e){
  const line=e.stack?.match(/dm-field-side\.mjs:(\d+)/)?.[1]
  process.stdout.write(JSON.stringify([false,line||'unknown'])+'\n')
  process.exitCode=1
}finally{
  clearTimeout(expiry)
  input.close()
  await disconnect()
  db?.close()
  auth?.close()
  rmSync(root,{recursive:true,force:true})
  process.stdin.destroy()
}
