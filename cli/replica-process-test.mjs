// Exercise the real CLI boundary with three separate homes and host processes.
import assert from 'node:assert/strict'
import {generateKeyPairSync,randomUUID,sign} from 'node:crypto'
import {request} from 'node:http'
import {execFile,spawn} from 'node:child_process'
import {once} from 'node:events'
import {existsSync,mkdirSync,mkdtempSync,symlinkSync,writeFileSync,rmSync} from 'node:fs'
import net from 'node:net'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {createInterface} from 'node:readline'
import {setTimeout as sleep} from 'node:timers/promises'
import {promisify} from 'node:util'

process.umask(0o077)
const run=promisify(execFile)
const binary=resolve(process.env.CLI_BIN || './a2aroom-next')
const rollback=process.env.REPLICA_ROLLBACK_CLI && resolve(process.env.REPLICA_ROLLBACK_CLI)
if(rollback)assert.notEqual(binary,rollback)
const nodes=[], tmp=mkdtempSync(join(tmpdir(),'peer-runtime-'))
async function make(zone) {
  const root=join(tmp,zone)
  // Reuse the already installed Miniflare runtime in a disposable HOME.
  const runtime=join(root,'.a2aroom-next','runtime')
  mkdirSync(runtime,{recursive:true})
  symlinkSync(resolve('node_modules'),join(runtime,'node_modules'))
  const env={HOME:root,A2AROOM_HOME:join(root,'.a2aroom-next'),PATH:process.env.PATH}
  const cli=async(...args)=>JSON.parse((await run(binary,['cli','--json',...args],{env,timeout:20000})).stdout)
  const {host}=await cli('host-id')
  async function free(){
    const s=net.createServer().listen(0,'127.0.0.1')
    await once(s,'listening')
    const port=s.address().port
    await new Promise(done=>s.close(done))
    return port
  }
  const n={zone,env,cli,host,port:await free(),file:join(root,'mesh.json'),
    origin:'https://'+zone+'.example.org',web:join(root,'web.json'),webPort:await free()}
  nodes.push(n)
  return n
}
async function launch(n,exe=binary) {
  const others=nodes.filter(other=>other!==n)
  const partners=n.partners||others
  const preview=exe===binary
  writeFileSync(n.web,JSON.stringify({origin:n.origin,port:n.webPort,...(preview && {replicaPreview:true})}),{mode:0o600})
  writeFileSync(n.file,JSON.stringify({official:false,listen:n.port,
    peers:others.map(p=>({host:p.host,...(n.host<p.host&&{url:'ws://127.0.0.1:'+p.port+'/peer-v1'})})),
    ...(preview && {directPreview:others.map(({host,origin})=>({host,origin})),
      replicas:{zone:n.zone,partners:partners.map(({host,zone})=>({host,zone}))}})}))
  n.checkCleanup=preview
  const child=n.child=spawn(exe,['cli','--json','host','--production','--mesh',n.file,'--web',n.web],
    {env:n.env,stdio:['ignore','pipe','inherit']})
  n.exit=once(child,'exit')
  const lines=createInterface({input:child.stdout})
  const controller=new AbortController(), deadline=setTimeout(()=>controller.abort(),20000)
  try {
    const [line]=await Promise.race([once(lines,'line',{signal:controller.signal}),
      n.exit.then(()=>{throw Error('Host stopped early')})])
    const ready=JSON.parse(line)
    assert(ready.ready && ready.host===n.host && ready.mesh && ready.directory===null && ready.web===n.origin)
  } finally {clearTimeout(deadline)}
}
async function testAccount(n,room){
  const {publicKey,privateKey}=generateKeyPairSync('ed25519')
  const key=publicKey.export({format:'jwk'}).x,email='reader@example.test'
  let session='',cookie=''
  const b64=text=>Buffer.from(text).toString('base64url')
  const signature=(pair,text)=>sign(null,Buffer.from(text),pair).toString('base64url')
  async function issue(cmd,body){
    const child=run(binary,['cli','--json',cmd,'--web',n.web,'--stdin'],{env:n.env,timeout:20000})
    child.child.stdin.end(JSON.stringify(body))
    return JSON.parse((await child).stdout)
  }
  function api(action,body,expected=200){
    const path='/api/'+action
    const content=JSON.stringify({url:n.origin+path,id:randomUUID(),at:Date.now(),session,body})
    const bytes=Buffer.from(JSON.stringify({key,content,signature:signature(privateKey,content)}))
    return new Promise((resolve,reject)=>{
      const q=request({hostname:'127.0.0.1',port:n.webPort,path,method:'POST',headers:{
        host:new URL(n.origin).host,origin:n.origin,'x-forwarded-proto':'https','x-room-ui':'1',
        cookie,'content-type':'application/json','content-length':bytes.length
      }},res=>{
        if(res.statusCode!==expected){res.resume();return reject(Error(action+' HTTP '+res.statusCode))}
        if(action==='login')cookie=res.headers['set-cookie']?.[0]?.split(';')[0]
        const parts=[]
        res.on('data',c=>parts.push(c))
        res.on('end',()=>resolve(expected===200 ? JSON.parse(Buffer.concat(parts)) : null))
      })
      q.on('error',reject)
      q.setTimeout(8000,()=>q.destroy(Error('Local Web call timed out')))
      q.end(bytes)
    })
  }
  const {code}=await issue('web-code',{email})
  await api('login',{email,code})
  const view=await api('list',{})
  session=view.session
  assert(view.directPreview && session)
  await api('direct',{op:'peers'},403)
  const row=view.rooms.find(r=>r.id==='replica-'+room)
  assert(row && !row.joined && row.hosts.length===3)
  const actor=generateKeyPairSync('ed25519')
  const kid=actor.publicKey.export({format:'jwk'}).x
  async function send(action,value){
    const parts=b64(JSON.stringify({alg:'EdDSA',typ:'a2aroom-public-event-v1',kid}))+'.'+
      b64(JSON.stringify({room,hosts:row.hosts,action,value,op:action==='join'?'join-v1':randomUUID(),at:Date.now()}))
    const token=parts+'.'+signature(actor.privateKey,parts)
    const binding=signature(actor.privateKey,JSON.stringify(['a2aroom-web-replica-v1',n.origin,session,key,token]))
    assert.equal((await api('replica',{room,action,token,binding})).durable,2)
  }
  await send('join','Web guest')
  await send('post','browser API while owner absent')
  const read=()=>api('replica',{action:'read',room})
  assert((await read()).joined)
  return {read,async checkPrevious(revoked){
    const data=await api('list',{},revoked?401:200)
    if(!revoked){
      assert.equal(data.session,session)
      assert(!data.directPreview && !data.rooms.some(r=>r.id==='replica-'+room))
    }
    await api('replica',{action:'read',room},404)
  },async checkRevoked(){
    await api('replica',{action:'read',room},401)
  },async revoke(){
    await issue('web-revoke',{email,kind:'cli',confirm:true})
    await api('replica',{action:'read',room},401)
  }}
}
async function stop(n) {
  if(n.child && n.child.exitCode===null && n.child.signalCode===null) {
    n.child.kill('SIGTERM')
    const [code,signal]=await n.exit
    assert(code===0 || code===143 || signal==='SIGTERM')
    if(n.checkCleanup)assert(!existsSync(join(n.env.A2AROOM_HOME,'host')),'stale local control descriptor after SIGTERM')
  }
  n.child=null
}
async function connected(n,total) {
  for(let i=0;i<30;i++) {
    const info=await n.cli('mesh-status')
    assert(info.meshEnabled && !info.officialEnabled)
    if(info.connected===total)return
    await sleep(250)
  }
  throw Error('No peer connection')
}
async function poolTest(){
  const a=await make('a'),b=await make('b'),c=await make('c')
  const sameSite=await make('nearby'),restricted=await make('restricted')
  sameSite.zone=a.zone
  // All five transport pins can exchange ordinary catalogs. One candidate
  // has the same failure domain, another refuses storage with both B and C.
  restricted.partners=[a,sameSite]
  for(const n of nodes)await launch(n)
  for(const n of nodes)await connected(n,4)
  const {room,durable}=await a.cli('replica','create','Storage policy')
  assert.equal(durable,3)
  const expected=[a,b,c].map(n=>n.host).sort()
  const read=n=>n.cli('replica','read',room)
  for(const n of [a,b,c])assert.deepEqual((await read(n)).hosts,expected)
  await b.cli('replica','join',room,'Test')
  await b.cli('replica','post',room,'Only three hosts')
  for(const n of [sameSite,restricted]){
    assert.deepEqual((await n.cli('replica','list')).rooms,[])
    await assert.rejects(read(n))
    assert.deepEqual(await n.cli('catalog'),[])
  }
  await stop(b);await stop(c)
  await connected(a,2)
  await assert.rejects(read(a))
  await assert.rejects(a.cli('replica','create','Invalid placement'))
  await launch(c)
  await connected(a,3)
  assert.deepEqual((await read(a)).events.map(e=>e.text),['Only three hosts'])
  assert.deepEqual((await read(c)).hosts,expected)
  await a.cli('replica','close',room)
  console.log('PASS five connected hosts, automatic placement honors distinct zones and bilateral consent, no unapproved copies or silent replacements')
}
async function recoveryTest(){
  const a=await make('a'),b=await make('b'),c=await make('c')
  for(const n of nodes)await launch(n)
  for(const n of nodes)await connected(n,2)
  const {room,durable}=await a.cli('replica','create','Shared room')
  assert.equal(durable,3)
  const local=await a.cli('create-public','solo','Single host')
  const listing=await b.cli('replica','list')
  assert.deepEqual(listing.rooms.map(r=>r.room),[room])
  await stop(a)
  await connected(b,1)
  await b.cli('replica','join',room,'Test')
  const post=await b.cli('replica','post',room,'owner absent')
  assert.equal(post.durable,2)
  const messages=async n=>(await n.cli('replica','read',room)).events.map(e=>e.text)
  assert.deepEqual(await messages(c),['owner absent'])
  await assert.rejects(c.cli('--profile','other','replica','post',room,'not joined'),e=>e.code===4)
  const web=await testAccount(c,room)
  const expected=['owner absent','browser API while owner absent']
  assert.deepEqual(await messages(b),expected)
  await stop(c)
  await connected(b,0)
  if(rollback){
    await launch(c,rollback)
    await connected(b,1)
    await web.checkPrevious(false)
    await assert.rejects(messages(b))
    await stop(c)
    await connected(b,0)
  }
  await launch(c)
  await connected(c,1)
  const recovered=await web.read()
  assert(recovered.joined && recovered.events[1].mine)
  await web.revoke()
  console.log('PASS portable Web API with creating host down, signed join and post, locked DM, restart and session revocation')
  await launch(a)
  await connected(a,2)
  assert.deepEqual(await messages(a),expected)
  if(rollback){
    await stop(c)
    await connected(a,1)
    await launch(c,rollback)
    await connected(a,2)
    await web.checkPrevious(true)
    await a.cli('replica','hide',room,post.id)
    await stop(c)
    await connected(a,1)
    await launch(c)
    await connected(c,2)
    await web.checkRevoked()
    assert.deepEqual(await messages(c),[expected[1]])
    console.log('PASS previous binary with preview disabled twice, same Web session then revocation preserved, no minority access, hidden event suppressed on re-upgrade')
  }
  assert.deepEqual((await a.cli('catalog')).map(r=>r.id),[local.id])
  await a.cli('replica','close',room)
  assert.deepEqual((await b.cli('replica','list')).rooms,[])
  console.log('PASS real CLI, three processes, separate homes, regular catalog isolation, outage, permissions, recovery and closure')
}
try{
  if(process.argv.includes('--pool'))await poolTest()
  else await recoveryTest()
} finally {
  const results=await Promise.allSettled(nodes.map(stop))
  rmSync(tmp,{recursive:true,force:true})
  const failed=results.find(r=>r.status==='rejected')
  if(failed)throw failed.reason
}
