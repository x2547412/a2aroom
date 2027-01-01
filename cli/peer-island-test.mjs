// Run after build:ui. Real independent workers, Web APIs, peer sockets and
// TLS on loopback only. The DNS records and public TLS route are test fixtures.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {Resolver} from 'node:dns/promises'
import {once} from 'node:events'
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {request as http} from 'node:http'
import net from 'node:net'
import tls from 'node:tls'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {start} from '../staging/local.mjs'
import {linked,productionSite,request} from './link.mjs'
import {readConfig,startMesh} from './peer-mesh.mjs'
import {publisher} from './publisher.mjs'
import {startWeb} from './web-host.mjs'

process.umask(0o077)
const tmp=mkdtempSync(join(tmpdir(),'peer-island-'))
const loop='127.0.0.1'
const save=(path,data)=>writeFileSync(path,JSON.stringify(data),{mode:0o600})
const connect=net.Socket.prototype.connect, secure=tls.connect, txt=Resolver.prototype.resolveTxt
const faults=[],servers=[],sockets=new Set(),members=[]
let proofs=0,handshakes=0
const fail=()=>{faults.push('outbound');throw Error('Unexpected non-local traffic')}
net.Socket.prototype.connect=function(...args) {
  const [first,second]=Array.isArray(args[0])?args[0]:args
  const o=typeof first==='object'?first:{port:first,host:typeof second==='string'?second:loop}
  if((!o.path||o.port!=null)&&![loop,'localhost','::1'].includes(o.host||o.hostname||loop))fail()
  return connect.apply(this,args)
}
async function listen(server){
  server.listen(0,loop)
  await once(server,'listening')
  return server.address().port
}
async function port(){
  const s=net.createServer(),n=await listen(s)
  await new Promise(done=>s.close(done))
  return n
}
async function until(fn) {
  const end=Date.now()+18000
  do {if(await fn())return;await sleep(200)}while(Date.now()<end)
  throw Error('Mesh did not converge')
}
async function member(name) {
  const root=join(tmp,name)
  mkdirSync(join(root,'device'),{recursive:true})
  const identity=await publisher(join(root,'key'),save,productionSite)
  const n={root,host:identity.host,port:await port(),name}
  members.push(n)
  return n
}
function cli(n,cmd,id,arg,post){
  return linked({cmd,id,arg,post,h:n.h,dir:join(n.root,'device'),root:n.root,save,
    profile:'fixture',connected:[]})
}
async function startHost(n){
  const {root,host}=n
  const identity=await publisher(join(root,'key'),save,productionSite)
  assert.equal(host,identity.host)
  const key=randomUUID()+randomUUID()
  n.worker=await start(join(root,'production-db'),fail,key,{CLI_HOST:host,CLI_CENTRAL:productionSite})
  n.h={host,key,production:true,central:productionSite,official:false,private:(await n.worker.ready).origin}
  const file=join(root,'mesh.json')
  save(file,{...n.cfg,official:false})
  n.mesh=await startMesh({root,identity,h:n.h,config:readConfig(file)})
  n.h.mesh=n.mesh.url
  n.origin='https://'+n.name+'.example.test'
  n.web=await startWeb({root,h:n.h,cfg:{origin:n.origin,port:n.port}})
}
async function stop(n){
  n.web?.close();n.web=null
  await n.mesh?.close();n.mesh=null
  await n.worker?.dispose();n.worker=null
}
function web(n,path='list',body={anonymous:true}) {
  const bytes=Buffer.from(JSON.stringify(body))
  return new Promise((resolve,reject)=>{
    const req=http({host:loop,port:n.port,method:'POST',path:'/api/'+path,headers:{
      'x-room-ui':'1','content-type':'application/json','content-length':bytes.length,
      host:new URL(n.origin).host,origin:n.origin,'x-forwarded-proto':'https'}},res=>{
      const chunks=[]
      res.on('data',v=>chunks.push(v))
      res.on('end',()=>{
        if(res.statusCode!==200)return reject(Error('Web '+res.statusCode))
        resolve(JSON.parse(Buffer.concat(chunks)))
      })
    })
    req.setTimeout(12000,()=>req.destroy(Error('Timeout')))
    req.on('error',reject);req.end(bytes)
  })
}
const status=n=>request(n.h.mesh,{action:'status'},{'x-local-key':n.h.key})
const post=(n,id,Text)=>cli(n,'post',id,undefined,{ID:randomUUID(),Text})
const ws=port=>'ws://'+loop+':'+port+'/peer-v1'
try{
  const A=await member('a'),B=await member('b'),S=await member('seed')
  const seedPort=await port(),peerPort=await port()
  const endpoint='peer.example.org'
  S.cfg={listen:seedPort,peers:[{host:A.host},{host:B.host}],discovery:{introduce:true}}
  const seed={host:S.host,url:ws(seedPort)}
  A.cfg={peers:[seed],discovery:{via:[S.host],publish:null}}
  B.cfg={listen:peerPort,peers:[seed],discovery:{via:[S.host],publish:'wss://'+endpoint+'/peer-v1'}}
  const keyFile=join(tmp,'tls.key'),certFile=join(tmp,'tls.pem')
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-subj','/CN='+endpoint,
    '-days','1','-addext','subjectAltName=DNS:'+endpoint,'-keyout',keyFile,'-out',certFile],{stdio:'ignore'})
  const cert=readFileSync(certFile)
  const proxy=tls.createServer({cert,key:readFileSync(keyFile)},socket=>{
    handshakes++
    const upstream=net.connect(peerPort,loop)
    for(const [x,y] of [[upstream,socket],[socket,upstream]]){
      sockets.add(x)
      x.on('error',()=>x.destroy())
      x.on('close',()=>{sockets.delete(x);y.destroy()})
      x.pipe(y)
    }
  })
  servers.push(proxy)
  const proxyPort=await listen(proxy)
  Resolver.prototype.resolveTxt=async name=>{
    if(name!=='_a2aroom-peer.'+endpoint+'.')return fail()
    proofs++
    return [['a2aroom-peer-v1='+B.host]]
  }
  tls.connect=(o,...rest)=>{
    if(o.host===loop)return secure(o,...rest)
    if(o.host!==endpoint || o.servername!==endpoint || Number(o.port)!==443 ||
        o.rejectUnauthorized!==true || o.path!==undefined && o.path!==null)return fail()
    return secure({...o,host:loop,port:proxyPort,ca:cert},...rest)
  }
  await startHost(S)
  await startHost(B)
  const {id}=await cli(B,'create-public','harbor','Harbor')
  await startHost(A)
  await until(async()=>(await status(A)).discovered===1 && (await status(B)).discovered===1)
  await until(async()=>(await status(A)).multipleFirstHops===1)
  assert.deepEqual((await web(A)).rooms.map(r=>[r.id,r.source]),[[id,'mesh']])
  assert.equal((await status(S)).discovered,0)
  console.log('PASS signed introduction over pinned seed, two first hops, one web listing')
  await stop(S)
  await until(async()=>(await status(A)).connected===1)
  // Outlive all original contact tokens and catalog leases, then discover
  // a room which never existed at the introducer.
  await sleep(37000)
  const extra=await cli(B,'create-public','island','Island')
  await until(async()=>(await web(A)).rooms.some(r=>r.id===extra.id && r.source==='mesh'))
  await cli(A,'discover',extra.id)
  await post(A,extra.id,'offline 1')
  const posted=Date.now()
  assert.deepEqual((await web(A,'read',{room:extra.id,after:0})).events.map(r=>r.text),['offline 1'])
  assert.deepEqual((await cli(B,'read',extra.id)).map(r=>r.text),['offline 1'])
  console.log('PASS seed and official service absent for >35s, fresh discovery, join, post and read')
  await stop(A);await stop(B)
  await startHost(B);await startHost(A)
  await until(async()=>(await status(A)).discovered===1 && (await web(A)).rooms.length===2)
  // Membership and its five-second posting limit survive a cold restart.
  await sleep(Math.max(0,posted+5100-Date.now()))
  await post(A,extra.id,'offline 2')
  assert.deepEqual((await cli(A,'read',extra.id)).map(r=>r.text),['offline 1','offline 2'])
  await stop(B)
  await until(async()=>!(await web(A)).rooms.length)
  assert.equal((await status(A)).connected,0)
  assert(proofs>=2 && handshakes>=2)
  console.log('PASS cold restart without seed, same keys, membership, history, no stale listing after owner loss')
  console.log('Loopback TLS handshakes',handshakes,'synthetic DNS TXT checks',proofs)
}finally{
  for(const n of members)await stop(n)
  for(const socket of sockets)socket.destroy()
  for(const server of servers)server.close()
  net.Socket.prototype.connect=connect
  tls.connect=secure
  Resolver.prototype.resolveTxt=txt
  rmSync(tmp,{recursive:true,force:true})
  assert.deepEqual(faults,[])
}
console.log('PASS zero non-loopback socket attempts and zero worker subrequests')
