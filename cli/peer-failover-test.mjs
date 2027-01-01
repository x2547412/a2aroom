// Isolated signed traffic. No production profiles or network requests.
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {publisher} from './publisher.mjs'
import {routing} from './peer-mesh.mjs'
const dir=mkdtempSync(join(tmpdir(),'paths-'))
const save=(path,jwk)=>writeFileSync(path,JSON.stringify(jwk),{mode:0o600})
const key=name=>publisher(join(dir,name),save,'https://example.invalid')
const [client,owner]=await Promise.all(['client','owner'].map(key))
const room={id:'fed-cli-'+owner.host+'-paths',name:'Paths',guests:true}
const db=new DatabaseSync(':memory:')
const node=routing({db,identity:client,call:()=>assert.fail(),log:()=>{}})
let seq=0, traffic=[],resultCode=200
const A={host:'a'.repeat(32)}, B={host:'b'.repeat(32)}
async function publish(rooms=[room],links=[A,B]) {
  const msg={from:owner.host,kind:'catalog',seq:++seq,at:Date.now(),rooms}
  const token=await owner.sign(msg)
  for(const link of links)await node.onData(link,JSON.stringify({token,path:[owner.host,link.host]}))
}
const answer=link=>raw=>{
  const {token,path}=JSON.parse(raw)
  if(path)return true
  traffic.push(link)
  ;(async()=>{
    const msg=await owner.verify(token,client.host)
    const hash=createHash('sha256').update(token).digest('hex')
    const reply=await owner.sign({kind:'result',from:owner.host,id:msg.id,hash,status:resultCode,
      value:resultCode===200?{events:[{text:'ok',sequence:1}],last:1}:null})
    await node.onData(link,JSON.stringify({from:owner.host,token:reply}))
  })()
  return true
}
const read=()=>node.request(room.id,'messages',{after:0})
try {
  node.onUp(A); node.onUp(B)
  A.send=()=>{traffic.push(A);return true}
  B.send=answer(B)
  await publish()
  assert.equal(node.list().length,1)
  assert.equal(node.status().multipleFirstHops,1)
  assert.equal((await read()).value.events[0].text,'ok')
  assert.deepEqual(traffic.splice(0),[A,B])
  await publish()
  assert.equal((await read()).status,200)
  assert.deepEqual(traffic.splice(0),[B])
  resultCode=403
  assert.equal((await read()).status,403)
  assert.deepEqual(traffic.splice(0),[B])
  console.log('PASS silent first relay, automatic read via second hop, cooldown, no retry on owner denial')
  for(const action of ['post','join']){
    A.send=B.send=()=>{traffic.push(action);return false}
    assert.equal((await node.request(room.id,action,{key:'k'.repeat(43),token:'a.b.c'})).status,503)
    assert.deepEqual(traffic.splice(0),[action])
  }
  const started=new Promise(resolve=>{A.send=B.send=function(raw){
    if(!JSON.parse(raw).path)resolve({link:this,token:JSON.parse(raw).token})
    return true
  }})
  const inFlight=read()
  const {link,token}=await started
  await publish([])
  const finish=await inFlight
  assert.equal(finish.status,404)
  const msg=await owner.verify(token,client.host)
  const hash=createHash('sha256').update(token).digest('hex')
  const late=await owner.sign({kind:'result',from:owner.host,id:msg.id,hash,status:200,
    value:{events:[{text:'withdrawn',sequence:1}],last:1}})
  await node.onData(link,JSON.stringify({from:owner.host,token:late}))
  assert.equal(node.list().length,0)
  assert.equal((await read()).status,404)
  assert.equal(node.status().pending,0)
  console.log('PASS exactly one write attempt, withdrawal during outstanding read, no stale response or pending work')
} finally {
  node.stop();db.close();rmSync(dir,{recursive:true,force:true})
}

for(const domainV1 of [false,true])for(const transit of [false,true]) {
  const db=new DatabaseSync(':memory:')
  const routes=routing({db,identity:client,call:()=>[],log:()=>{}})
  const sent=[]
  const direct={host:owner.host,learned:true,transit,send:()=>true}
  const relay={host:A.host,send:()=>true}
  const dest={host:B.host,domainV1,send:raw=>{sent.push(JSON.parse(raw).path);return true}}
  const restricted={host:'c'.repeat(32),learned:true,transit:false,send:()=>assert.fail()}
  try {
    for(const link of [direct,relay,dest,restricted])routes.onUp(link)
    const token=await owner.sign({from:owner.host,kind:'catalog',seq:1,at:Date.now(),rooms:[room]})
    await routes.onData(direct,JSON.stringify({token,path:[owner.host]}))
    assert.equal(routes.list().length,1)
    assert.equal(sent.length,transit?1:0)
    for(let i=0;i<2;i++)await routes.onData(relay,JSON.stringify({token,path:[owner.host,relay.host]}))
    assert.deepEqual(sent,[transit?[owner.host,client.host]:[owner.host,relay.host,client.host]])
  } finally {routes.stop();db.close()}
}
console.log('PASS direct-only contacts never advertised as relays, alternate authorized paths sent once with or without domain queues')

{
  const db=new DatabaseSync(':memory:')
  let sends=0
  const hop={host:A.host,send:()=>{sends++;return false}}
  const other={...hop}
  const identity={...client,sign:async msg=>{
    routes.onDown(hop)
    routes.onUp(other)
    return client.sign(msg)
  }}
  const routes=routing({db,identity,call:()=>assert.fail(),log:()=>{}})
  try{
    routes.onUp(hop)
    const token=await owner.sign({from:owner.host,kind:'catalog',seq:1,at:Date.now(),rooms:[room]})
    await routes.onData(hop,JSON.stringify({token,path:[owner.host,hop.host]}))
    const result=await routes.request(room.id,'post',{key:'k'.repeat(43),token:'a.b.c'})
    assert.equal(result.status,503)
    assert.equal(sends,0)
    console.log('PASS a replacement connection cannot inherit a route while a post is signed')
  } finally {routes.stop();db.close()}
}
