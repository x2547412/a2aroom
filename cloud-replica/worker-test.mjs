// Actual workerd, persistent DO storage, and two disposable CLI runtimes.
// No external HTTP, relay, old accounts, room imports or production bindings.
import {Miniflare,convertV4MiniflareOptions} from 'miniflare'
import {build} from 'esbuild'
import {WebSocket} from 'ws'
import {once} from 'node:events'
import {execFile,spawn} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtempSync,mkdirSync,symlinkSync,rmSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {createServer} from 'node:net'
import {createInterface} from 'node:readline'
import {setTimeout as sleep} from 'node:timers/promises'
import assert from 'node:assert/strict'

process.umask(0o077)
const runner=promisify(execFile)
const binary=resolve(process.env.CLI_BIN||'./a2aroom-next')
const temp=mkdtempSync(join(tmpdir(),'trial-peer-'))
const nodes=[]
let mf
async function freePort(){
  const s=createServer().listen(0,'127.0.0.1')
  await once(s,'listening')
  const port=s.address().port
  await new Promise(done=>s.close(done))
  return port
}
async function make(zone){
  const home=join(temp,zone),dir=join(home,'.a2aroom-next')
  mkdirSync(join(dir,'runtime'),{recursive:true})
  symlinkSync(resolve('node_modules'),join(dir,'runtime','node_modules'))
  const env={HOME:home,A2AROOM_HOME:dir,PATH:process.env.PATH}
  const cli=async(...args)=>JSON.parse((await runner(binary,['cli','--json',...args],{env,timeout:18000})).stdout)
  const {host}=await cli('host-id')
  const node={zone,host,env,cli,file:join(home,'mesh.json'),port:await freePort()}
  nodes.push(node)
  return node
}
async function launch(n,cloud){
  const other=nodes.find(p=>p!==n)
  const peers=[{host:other.host,...(n.host<other.host && {url:'ws://127.0.0.1:'+other.port+'/peer-v1'})},
    {host:cloud.host,url:cloud.url}]
  const partners=[other,cloud].map(({host,zone})=>({host,zone}))
  writeFileSync(n.file,JSON.stringify({official:false,peers,listen:n.port,replicas:{zone:n.zone,partners}}))
  const child=n.child=spawn(binary,['cli','--json','host','--production','--mesh',n.file],
    {env:n.env,stdio:['ignore','pipe','inherit']})
  n.exit=once(child,'exit')
  const signal=AbortSignal.timeout(20000)
  const [line]=await Promise.race([once(createInterface({input:child.stdout}),'line',{signal}),
    n.exit.then(()=>{throw Error('Early host exit')})])
  const ready=JSON.parse(line)
  assert(ready.ready && ready.host===n.host && ready.directory===null && ready.mesh)
}
async function stop(n){
  if(!n.child)return
  n.child.kill('SIGTERM')
  const [code,signal]=await n.exit
  n.child=null
  assert(code===0||code===143||signal==='SIGTERM')
}
async function until(check){
  for(let i=0;i<60;i++){
    if(await check())return
    await sleep(200)
  }
  throw Error('No convergence')
}
async function connected(n,count){
  await until(async()=>{
    const status=await n.cli('mesh-status')
    assert(status.meshEnabled && !status.officialEnabled)
    return status.connected===count
  })
}
async function hello(url){
  const socket=new WebSocket(url,{handshakeTimeout:4000,perMessageDeflate:false})
  try{
    const [raw]=await once(socket,'message',{signal:AbortSignal.timeout(6000)})
    const info=JSON.parse(raw)
    assert.deepEqual(Object.keys(info).sort(),['challenge','host'])
    assert.match(info.host,/^[0-9a-f]{32}$/)
    return info.host
  } finally {socket.terminate()}
}
async function test(){
  const a=await make('a'),b=await make('b')
  const port=await freePort(),origin='http://127.0.0.1:'+port,url=origin.replace('http:','ws:')+'/peer-v1'
  const start=Date.now()
  const bindings={START_MS:String(start),END_MS:String(start+180000),PEER_ORIGIN:origin,
    POLICY:JSON.stringify({zone:'cloud',partners:nodes.map(({host,zone})=>({host,zone}))})}
  const result=await build({entryPoints:['cloud-replica/worker.mjs'],bundle:true,write:false,
    external:['node:*','cloudflare:*'],format:'esm'})
  async function boot(policy=bindings,namespace='cloud') {
    mf=new Miniflare({
      ...convertV4MiniflareOptions({cf:false,host:'127.0.0.1',port,bindings:policy,
        compatibilityDate:'2026-06-01',compatibilityFlags:['nodejs_compat'],
        modules:[{type:'ESModule',path:'worker.js',contents:result.outputFiles[0].text}],
        durableObjects:{REPLICA:{className:'TrialPeer',useSQLite:true}},
        outboundService:()=>{throw Error('Unexpected outbound connection')},
      }),resourcePersistencePath:join(temp,namespace),
    })
    await mf.ready
  }
  await boot()
  for(const [path,headers] of [['/peer-v1',{}],['/peer-v1?x=1',{Upgrade:'websocket'}],
    ['/api/list',{Upgrade:'websocket'}],['/peer-v1',{Upgrade:'websocket',Origin:'https://example.test'}],
    ['/peer-v1',{Upgrade:'websocket','Sec-WebSocket-Protocol':'anything'}],
    ['/peer-v1',{Upgrade:'websocket',Cookie:'x=1'}]]){
    assert.equal((await mf.dispatchFetch(origin+path,{headers})).status,404)
  }
  const host=await hello(url)
  const cloud={host,zone:'cloud',url}
  const wrong=new WebSocket(url)
  await once(wrong,'message')
  wrong.send(JSON.stringify({host:'f'.repeat(32),challenge:'a'.repeat(43)}))
  await once(wrong,'close',{signal:AbortSignal.timeout(2000)})
  console.log('PASS exact endpoint, no browser/API, no unpinned host')
  await launch(a,cloud);await launch(b,cloud)
  await connected(a,2);await connected(b,2)
  const {room,durable}=await a.cli('replica','create','Disposable workerd test')
  assert.equal(durable,3)
  const read=n=>n.cli('replica','read',room)
  const messages=async n=>(await read(n)).events.map(e=>e.text)
  assert.deepEqual((await read(b)).hosts,[a.host,b.host,cloud.host].sort())
  console.log('PASS CLI + CLI + workerd, official disabled, three durable copies')
  await stop(a);await connected(b,1)
  assert.equal((await b.cli('replica','join',room,'B')).durable,2)
  const post=await b.cli('replica','post',room,'B while A absent')
  assert.equal(post.durable,2)
  await mf.dispose();mf=null
  await connected(b,0)
  await assert.rejects(read(b))
  await assert.rejects(b.cli('--profile','isolated','replica','join',room,'Alone'))
  await stop(b)
  console.log('PASS owner down, join/post via B + workerd, one isolated CLI refused read and join')
  await boot()
  assert.equal(await hello(url),host)
  await launch(a,cloud);await connected(a,1)
  assert.deepEqual(await messages(a),['B while A absent'])
  assert.equal((await a.cli('replica','join',room,'A')).durable,2)
  assert.equal((await a.cli('replica','post',room,'A while B absent')).durable,2)
  console.log('PASS workerd cold restart, same host ID, only cloud had B’s post, A + cloud joined and posted')
  await launch(b,cloud);await connected(b,2)
  assert.deepEqual(await messages(b),await messages(a))
  await mf.dispose();mf=null
  await connected(a,1);await connected(b,1)
  assert.equal((await a.cli('replica','hide',room,post.id)).durable,2)
  assert.equal((await b.cli('--profile','third','replica','join',room,'C')).durable,2)
  const offline=await b.cli('--profile','third','replica','post',room,'C while cloud absent')
  assert.equal(offline.durable,2)
  const remaining=['A while B absent','C while cloud absent']
  assert.deepEqual(await messages(a),remaining)
  console.log('PASS cloud down, direct CLI pair joined, posted, hid and read without cloud')
  await boot()
  await connected(a,2);await connected(b,2)
  // Allow a full inventory cycle, then require the cloud to attest to a
  // hide. A peer must possess the original post to endorse its removal.
  await sleep(11000)
  await stop(b);await connected(a,1)
  assert.deepEqual(await messages(a),remaining)
  assert.equal((await a.cli('replica','hide',room,offline.id)).durable,2)
  await stop(a);await launch(b,cloud);await connected(b,1)
  assert.deepEqual(await messages(b),['A while B absent'])
  await stop(b);await launch(a,cloud);await connected(a,1)
  assert.equal((await a.cli('replica','close',room)).durable,2)
  await stop(a);await launch(b,cloud);await connected(b,1)
  await assert.rejects(read(b))
  assert.deepEqual((await b.cli('replica','list')).rooms,[])
  console.log('PASS reconnect, no stale resurrection, cloud carried closure to returning CLI')
  await stop(b);await mf.dispose();mf=null
  await boot({...bindings,END_MS:String(Date.now()-1)})
  assert.equal((await mf.dispatchFetch(origin+'/peer-v1',{headers:{Upgrade:'websocket'}})).status,404)
  console.log('PASS expired window refuses new sockets')
  await mf.dispose();mf=null
  const windowStart=Date.now()
  await boot({...bindings,START_MS:String(windowStart),END_MS:String(windowStart+901000)})
  assert.equal((await mf.dispatchFetch(origin+'/peer-v1',{headers:{Upgrade:'websocket'}})).status,404)
  await mf.dispose();mf=null
  const now=Date.now()
  // Fresh namespace. Never extend the original trial in-place.
  await boot({...bindings,START_MS:String(now),END_MS:String(now+4500)},'short')
  const opened=[]
  try {
    for(let i=0;i<16;i++){
      const socket=new WebSocket(url)
      opened.push(socket)
      await once(socket,'message',{signal:AbortSignal.timeout(2000)})
    }
    assert.equal((await mf.dispatchFetch(origin+'/peer-v1',{headers:{Upgrade:'websocket'}})).status,429)
    await Promise.all(opened.map(socket=>once(socket,'close',{signal:AbortSignal.timeout(6500)})))
    assert(Date.now()>=now+4400)
    assert.equal((await mf.dispatchFetch(origin+'/peer-v1',{headers:{Upgrade:'websocket'}})).status,404)
  } finally {for(const socket of opened)socket.terminate()}
  console.log('PASS 16 socket cap, oversized window rejected, active sockets close by deadline')
}
try {await test()}finally{
  for(const n of nodes)await stop(n)
  if(mf)await mf.dispose()
  rmSync(temp,{recursive:true,force:true})
}
