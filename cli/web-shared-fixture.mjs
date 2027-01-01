// Test-only: independently keyed, loopback-only Web and room workers with pinned peer links.
// No A2aroom credentials, local home or external relay are used.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash,randomUUID,X509Certificate} from 'node:crypto'
import {once} from 'node:events'
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {request} from 'node:http'
import {createServer as https} from 'node:https'
import {createServer,Socket} from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {setTimeout as sleep} from 'node:timers/promises'
import {chromium,webkit} from 'playwright'
import {start} from '../staging/local.mjs'
import {linked,productionSite} from './link.mjs'
import {readConfig,startMesh} from './peer-mesh.mjs'
import {publisher} from './publisher.mjs'
import {startWeb,controlWeb,webConfig} from './web-host.mjs'

const loop='127.0.0.1'
const save=(path,data)=>writeFileSync(path,JSON.stringify(data),{mode:0o600})
async function freePort() {
  const server=createServer().listen(0,loop)
  await once(server,'listening')
  const port=server.address().port
  await new Promise(resolve=>server.close(resolve))
  return port
}
export async function eventually(check,timeout=28000) {
  const until=Date.now()+timeout
  do {
    const result=await check()
    if(result)return result
    await sleep(250)
  } while(Date.now()<until)
  throw Error('The isolated host did not converge')
}

// On a CLI-only host, the address step must not request an email.
export async function enterCodeStep(page,email){
  const dialog=page.locator('dialog[open]')
  await dialog.locator('[data-access=email]').click()
  assert.equal(await dialog.locator('#request-code, [name=code]').count(),0)
  const address=dialog.locator('[name=email]')
  await address.fill(email)
  await address.press('Enter')
  await dialog.locator('[name=code]').waitFor()
  assert.equal(await dialog.locator('[name=email]').count(),0)
  return dialog
}

export async function sharedFixture({direct=false,replicas=false,successor=false,creation,directPause,directLinked,visits=false}={}){
  assert(!successor || (replicas && !direct))
  const useWebKit=process.env.WEB_ISLAND_ENGINE==='webkit'
  if(useWebKit && process.env.WEB_DM_SHOTS)
    throw Error('Run WebKit CSP tests separately from captures. Playwright screenshots inject an inline stylesheet.')
  const suffix=(direct || visits)?'example.org':'example.test'
  const home=realpathSync(mkdtempSync(join(tmpdir(),'web-shared-')))
  const previousMask=successor?process.umask(0o077):null
  const faults=[], hosts={}, original=Socket.prototype.connect
  let browser,proxy,closed=false,connections=0
  Socket.prototype.connect=function(...args){
    const options=Array.isArray(args[0])?args[0]:args
    const o=typeof options[0]==='object'?options[0]:
      {host:typeof options[1]==='string'?options[1]:'localhost',port:options[0]}
    if(!o.path || o.port!=null){
      if(![loop,'localhost','::1'].includes(o.host||o.hostname||'localhost')){
        faults.push('non-loopback TCP')
        throw Error('Blocked non-loopback TCP in independent host test')
      }
      connections++
    }
    return original.apply(this,args)
  }
  const identity=root=>publisher(join(root,'production-key.json'),save,productionSite)
  const cli=(name,cmd,id,arg)=> {
    const {h,root}=hosts[name]
    return linked({h,root,cmd,id,arg,profile:'test',connected:[],save,dir:join(root,'device')})
  }
  async function up(name){
    const node=hosts[name],{root,host,slug,title}=node
    assert(!node.worker && !node.guard)
    if(successor){
      // Match host.mjs: the operator must take this same lock after shutdown.
      node.guard=new DatabaseSync(join(root,'daemon-lock'))
      node.guard.exec('BEGIN IMMEDIATE')
    }
    const signer=await identity(root)
    assert.equal(signer.host,host)
    const key=randomUUID()+randomUUID()
    const cfg=webConfig(node.webFile)
    node.worker=await start(join(root,'production-db'),()=>{
      faults.push('worker egress')
      throw Error('No external service is available')
    },key,{CLI_HOST:host,CLI_CENTRAL:productionSite,CLI_HIDDEN_GUESTS:(cfg.hiddenGuestRooms||[]).join(',')})
    const h=node.h={host,key,central:productionSite,official:false,production:true,
      private:(await node.worker.ready).origin}
    if (!node.room) node.room=(await cli(name,'create-public',slug,title)).id
    const config=readConfig(join(root,'peers.json'))
    assert.equal(config.official,false)
    node.mesh=await startMesh({root,identity:signer,h,config,webOrigin:cfg.origin,directPause:cfg.directPause})
    h.mesh=node.mesh.url
    node.web=await startWeb({root,h,cfg,direct:node.mesh.direct,replicas:node.mesh.replicas})
  }
  async function down(name){
    const n=hosts[name]
    n.web?.close()
    n.web=null
    await n.mesh?.close()
    n.mesh=null
    await n.worker?.dispose()
    n.worker=null
    n.guard?.close()
    n.guard=null
  }
  function pinGroup(names,changed=names){
    const nodes=names.map(name=>[name,hosts[name]])
    assert(nodes.every(([,n])=>!n.worker && !n.guard))
    for(const [zone,n] of nodes){
      if(!changed.includes(zone))continue
      const others=nodes.filter(([label])=>label!==zone)
      save(join(n.root,'peers.json'),{official:false,listen:n.listen,
        peers:others.map(([,o])=>({host:o.host,...(n.host<o.host && {url:'ws://'+loop+':'+o.listen+'/peer-v1'})})),
        replicas:{zone:zone.toLowerCase(),partners:others.map(([name,o])=>({host:o.host,zone:name.toLowerCase()}))}})
    }
  }
  function inspect(name,path='/api/list',body={anonymous:true},headers={},onCookies){
    const n=hosts[name],bytes=body===null?null:Buffer.from(JSON.stringify(body))
    return new Promise((resolve,reject)=>{
      const q=request({host:loop,port:n.port,path,method:bytes?'POST':'GET',headers:{
        host:new URL(n.origin).host,'x-forwarded-proto':'https',
        ...(bytes?{origin:n.origin,'x-room-ui':'1','content-type':'application/json','content-length':bytes.length}:{}),
        ...headers
      }},res=>{
        if(onCookies) onCookies(res.headers['set-cookie'] || [])
        const chunks=[]
        res.on('data',c=>chunks.push(c))
        res.on('end',()=>{
          const b=Buffer.concat(chunks)
          resolve({status:res.statusCode,data:b.length&&res.headers['content-type']?.startsWith('application/json')?JSON.parse(b):null})
        })
      })
      q.on('error',reject)
      q.setTimeout(8000,()=>q.destroy(Error('Loopback request timed out')))
      q.end(bytes)
    })
  }
  const connected=()=>eventually(async()=>{
    const names=Object.keys(hosts).filter(key=>!successor || hosts[key].worker)
    assert(names.length>=2)
    for(const key of names){
      const {status,data}=await inspect(key)
      if(status!==200||data?.rooms?.length!==names.length)return false
      const local=hosts[key]
      assert.equal(data.host,local.host)
      for(const name of names)assert.equal(data.rooms.filter(r=>r.id===hosts[name].room).length,1)
      assert(!data.user&&!data.session&&!data.joined&&!data.joinedRooms)
    }
    return true
  })
  async function page(name,width,locale,colorScheme){
    const {origin}=hosts[name]
    const mobile=width<600
    const ctx=await browser.newContext({ignoreHTTPSErrors:useWebKit,viewport:{width,height:width===320?660:844},
      locale,colorScheme,isMobile:mobile,hasTouch:mobile,serviceWorkers:'block',reducedMotion:'reduce'})
    await ctx.route('**/*',route=>{
      if(new URL(route.request().url()).origin===origin)return route.continue()
      faults.push('cross-origin request')
      return route.abort()
    })
    await ctx.routeWebSocket('**/*',ws=>{faults.push('browser WebSocket');return ws.close()})
    const p=await ctx.newPage()
    p.setDefaultTimeout(14000)
    p.on('pageerror',e=>faults.push('uncaught '+e.name))
    await p.addInitScript(()=>{
      window.blockedResources=[]
      document.addEventListener('securitypolicyviolation',e=>window.blockedResources.push(e.effectiveDirective))
    })
    const response=await p.goto(origin+'/#public',{waitUntil:'domcontentloaded'})
    assert.equal(response.status(),200)
    assert.equal(await p.evaluate(()=>isSecureContext),true)
    return p
  }
  function control(name,cmd,options){
    const {root,webFile}=hosts[name]
    return controlWeb(root,webFile,cmd,options)
  }
  async function signIn(p,name,email,admin=false){
    assert.equal(new URL(p.url()).origin,hosts[name].origin)
    await p.locator('#account[data-signed-in="false"]').click()
    const login=await enterCodeStep(p,email)
    const {code}=control(name,'web-code',{email,admin})
    try { await login.locator('[name=code]').fill(code) }
    catch { throw Error('Could not fill the single-use login code') }
    const [response]=await Promise.all([
      p.waitForResponse(hosts[name].origin+'/api/login'),
      login.locator('button[type=submit]').click()
    ])
    assert.equal(response.status(),200,'login must succeed')
    await p.locator('#account[data-signed-in="true"]').waitFor()
    return (await response.json()).user.id
  }
  function assertIsolated(){
    assert(connections>0)
    assert.deepEqual(faults,[])
  }
  async function close(){
    if(closed)return
    closed=true
    try {
      await browser?.close()
      proxy?.close()
      for(const [key,n] of Object.entries(hosts)){
        n.proxy?.close()
        n.proxy?.closeAllConnections()
        await down(key)
      }
    }finally{
      Socket.prototype.connect=original
      if(successor)process.umask(previousMask)
      rmSync(home,{recursive:true,force:true})
    }
  }
  try {
    const keyFile=join(home,'key.pem'),certFile=join(home,'cert.pem')
    const seed=[['A','lounge','Lounge'],['B','harbor','Harbor']]
    if(replicas)seed.push(['C','hill','Hill'])
    if(successor)seed.push(['D','park','Park'])
    const names=seed.map(([name])=>'DNS:'+name.toLowerCase()+'.'+suffix)
    execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-subj','/CN=shared.example.test',
      '-days','1','-addext','subjectAltName='+names.join(','),'-keyout',keyFile,'-out',certFile],{stdio:'ignore'})
    const cert=readFileSync(certFile),key=readFileSync(keyFile)
    const pin=createHash('sha256').update(new X509Certificate(cert).publicKey.export({format:'der',type:'spki'})).digest('base64')
    for(const [name,slug,title] of seed){
      const root=join(home,name)
      mkdirSync(join(root,'device'),{recursive:true,mode:0o700})
      const port=await freePort(),webFile=join(root,'web.json')
      const n=hosts[name]={root,port,slug,title,webFile,host:(await identity(root)).host}
      n.proxy=https({cert,key},(req,res)=>{
        const q=request({hostname:loop,port,path:req.url,method:req.method,
          headers:{...req.headers,'x-forwarded-proto':'https'}},r=>{
          res.writeHead(r.statusCode,r.headers)
          r.pipe(res)
        })
        q.on('error',()=>{res.writeHead(502);res.end()})
        req.pipe(q)
      }).listen(0,loop)
      await once(n.proxy,'listening')
      n.origin='https://'+name.toLowerCase()+'.'+suffix+(direct || visits?'':':'+n.proxy.address().port)
      save(webFile,{origin:n.origin,port,directPause,directLinked,...(replicas && {replicaPreview:true,replicaCreate:creation})})
      if(replicas)n.listen=await freePort()
    }
    const peerPort=await freePort()
    save(join(hosts.B.root,'peers.json'),{official:false,listen:peerPort,peers:[{host:hosts.A.host}]})
    save(join(hosts.A.root,'peers.json'),{official:false,peers:[{host:hosts.B.host,url:'ws://'+loop+':'+peerPort+'/peer-v1'}]})
    if(direct)for(const [me,other] of [[hosts.A,hosts.B],[hosts.B,hosts.A]]){
      const file=join(me.root,'peers.json')
      save(file,{...JSON.parse(readFileSync(file)),directPreview:[{host:other.host,origin:other.origin}]})
    }
    if(replicas){
      // D has a fresh identity and HTTPS endpoint, but no access to A/B/C.
      if(visits)for(const n of Object.values(hosts)){
        const replicaSites=Object.values(hosts).filter(x=>x!==n).map(({host,origin})=>({host,origin}))
        save(n.webFile,{...JSON.parse(readFileSync(n.webFile)),replicaSites})
      }
      pinGroup(['A','B','C'])
      await up('C')
    }
    await up('B')
    await up('A')
    await connected()
    if(useWebKit){
      // Only accept CONNECT to this fixture's own virtual hosts. Resolve to
      // fixed loopback ports. WebKit handles the HTTPS response and cookies.
      const destinations=new Map(Object.values(hosts).map(n=>{
        const url=new URL(n.origin)
        return [url.hostname+':'+(url.port||443),n.proxy.address().port]
      }))
      proxy=(await import('node:http')).createServer((req,res)=>{res.writeHead(403);res.end()})
      proxy.on('connect',(req,source,head)=>{
        const port=destinations.get(req.url)
        if(!port){faults.push('unexpected CONNECT');source.destroy();return}
        const target=new Socket()
        source.on('error',()=>target.destroy())
        target.on('error',()=>source.destroy())
        source.on('close',()=>target.destroy())
        target.on('close',()=>source.destroy())
        target.connect(port,loop,()=>{
          source.write('HTTP/1.1 200 Connection Established\r\n\r\n')
          if(head.length)target.write(head)
          target.pipe(source).pipe(target)
        })
      })
      proxy.listen(0,loop)
      await once(proxy,'listening')
    }
    browser=useWebKit?await webkit.launch({proxy:{server:'http://'+loop+':'+proxy.address().port}}):await chromium.launch({channel:'chrome',args:[
      '--host-resolver-rules='+Object.values(hosts).map(n=>'MAP '+new URL(n.origin).hostname+
        ' 127.0.0.1'+(direct || visits?':'+n.proxy.address().port:'')).join(', ')+', MAP * ~NOTFOUND',
      '--ignore-certificate-errors-spki-list='+pin,'--no-proxy-server','--disable-background-networking','--disable-component-update'
    ]})
    return {hosts,up,down,inspect,connected,page,signIn,control,cli,close,assertIsolated,...(successor && {pinGroup})}
  }catch(e){
    await close()
    throw e
  }
}
