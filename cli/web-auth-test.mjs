// No external DNS, delivery or user data. Generate an ephemeral loopback SMTP
// certificate and use only temporary, synthetic databases. Requires OpenSSL.
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {mkdtempSync, mkdirSync, readFileSync, writeFileSync, chmodSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {execFileSync} from 'node:child_process'
import {createServer} from 'node:net'
import {createSecureContext,TLSSocket} from 'node:tls'
import {DatabaseSync} from 'node:sqlite'
import {setTimeout as delay} from 'node:timers/promises'
import {openWebAuth} from './web-auth.mjs'
import {smtpSender,mailbox} from './web-smtp.mjs'

const root=mkdtempSync(tmpdir()+'/a2aroom-web-test-')
const host='127.0.0.1'
const origin='https://chat.example.test'
const settings={root,origin}
const passwordFile=root+'/secret'
const secret=randomBytes(32).toString('base64url')
const caFile=root+'/cert.pem'
const smtp={host,secure:true,user:'test',from:'auth@example.test',passwordFile,caFile}
const email='local@example.test'
const device=()=>randomBytes(32).toString('base64url')
const primary={email,device:device(),ip:host}
const another={email,device:device(),ip:host}
const logs=[], mail=[], sockets=new Set()
const clock=Date.now
let elapsed=0
Date.now=()=>clock()+elapsed
const advance=seconds=>{elapsed+=seconds*1000}
const status=(code,fn)=>assert.throws(fn,e=>e.status===code)
const rows=sql=>{
  const db=new DatabaseSync(root+'/web-auth.sqlite',{readOnly:true})
  try {return db.prepare(sql).all()} finally {db.close()}
}
const until=async condition=>{
  for (let i=0;i<150;i++) {
    if (condition()) return
    await delay(20)
  }
  throw Error('Isolated mail timeout: '+[mail.length,sockets.size,authCount,mode,logs.length].join(' '))
}
let mode='implicit', context, auth, cli, other, to, plainLeaks=0, authCount=0
function incoming(raw) {
  sockets.add(raw)
  raw.on('close',()=>sockets.delete(raw))
  raw.on('error',()=>raw.destroy())
  function attach(socket,encrypted,greeting) {
    if (encrypted) {
      sockets.delete(raw)
      sockets.add(socket)
      socket.on('close',()=>sockets.delete(socket))
    }
    let tail='', content=null, authenticated=false
    socket.on('error',()=>socket.destroy())
    if(greeting) socket.write('220 localhost test\r\n')
    function data(chunk) {
      tail+=chunk.toString('ascii')
      while(tail.includes('\r\n')) {
        const end=tail.indexOf('\r\n')
        const line=tail.slice(0,end)
        tail=tail.slice(end+2)
        if (!encrypted && !line.startsWith('EHLO ') && line!=='STARTTLS') plainLeaks++
        if (content) {
          if (line!=='.') {content.push(line);continue}
          assert(authenticated)
          assert(content.includes('To: '+to))
          assert(content.some(s=>s.endsWith('on '+origin) || s.includes('on '+origin+':')))
          const code=content.find(s=>/^\d{8}$/.test(s))
          assert(code)
          mail.push({to,code,withdraw:content.includes('Subject: A2aroom account deletion code')})
          content=null
          socket.write(mode==='reject'?'550 '+secret+'\r\n':'250 accepted\r\n')
        } else if (line.startsWith('EHLO ')) {
          socket.write('250-localhost\r\n')
          socket.write(encrypted||mode==='downgrade'?'250 AUTH PLAIN\r\n':'250 STARTTLS\r\n')
        } else if(line==='STARTTLS') {
          assert(!encrypted)
          socket.off('data',data)
          socket.write('220 begin TLS\r\n')
          attach(new TLSSocket(socket,{isServer:true,secureContext:context}),true,false)
          return
        } else if (line.startsWith('AUTH PLAIN ')) {
          assert(encrypted && Buffer.from(line.slice(11),'base64').toString()==='\0test\0'+secret)
          authenticated=true
          authCount++
          socket.write('235 ok\r\n')
        } else if (line==='MAIL FROM:<'+smtp.from+'>') socket.write('250 ok\r\n')
        else if(line.startsWith('RCPT TO:<')) {
          to=line.slice(9,-1)
          socket.write('250 ok\r\n')
        } else if(line==='DATA') {
          content=[]
          socket.write('354 continue\r\n')
        } else if(line==='QUIT') socket.end('221 bye\r\n')
        else socket.destroy()
      }
    }
    socket.on('data',data)
  }
  if(mode==='implicit' || mode==='reject')
    attach(new TLSSocket(raw,{isServer:true,secureContext:context}),true,true)
  else attach(raw,false,true)
}
const server=createServer(incoming)
async function request(person,withdraw=false) {
  const count=mail.length
  const res=auth.request({...person,...(withdraw && {purpose:'withdraw'})})
  assert.deepEqual(res,{ok:true})
  await until(()=>mail.length===count+1 && !rows("SELECT 1 FROM challenges WHERE active=0").length)
  assert(mail.at(-1).withdraw===withdraw && mail.at(-1).to===person.email)
  return mail.at(-1).code
}

const warn=console.error
try {
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',root+'/key.pem',
    '-out',caFile,'-subj','/CN=localhost','-days','1','-addext','subjectAltName=IP:127.0.0.1,DNS:chat.example.test'],{stdio:'ignore'})
  context=createSecureContext({key:readFileSync(root+'/key.pem'),cert:readFileSync(caFile)})
  writeFileSync(passwordFile,secret+'\n',{mode:0o600})
  server.listen(0,host)
  await once(server,'listening')
  smtp.port=server.address().port
  for (const address of ['bad@example.test\r\nCC:other@test.test','a..b@d.e','abc@@invalid','bad@localhost','@bad.t','a@b..t'])
    assert(mailbox(address)===null)
  assert.equal(mailbox('Local+label@EXAMPLE.TEST'),'Local+label@example.test')
  for (const cfg of [{secure:undefined},{password:secret},{host:'http://127.0.0.1'},{port:-1},{from:'x\ny@e.test'}])
    assert.throws(()=>smtpSender({...smtp,...cfg},origin))
  chmodSync(passwordFile,0o644)
  assert.throws(()=>smtpSender(smtp,origin))
  chmodSync(passwordFile,0o600)
  mode='downgrade'
  const plain=smtpSender({...smtp,secure:false},origin)
  await assert.rejects(plain.send(email,'11111111','login'))
  plain.close()
  mode='implicit'
  const untrusted=smtpSender({...smtp,caFile:undefined},origin)
  await assert.rejects(untrusted.send(email,'11111111','login'))
  untrusted.close()
  assert(!authCount && !mail.length && !plainLeaks)
  console.log('PASS private credential permissions, envelope validation, untrusted certificate and TLS downgrade rejected before AUTH')

  cli=openWebAuth(settings)
  other=openWebAuth({...settings,origin:'https://other.example.test'})
  status(503,()=>cli.request(primary))
  status(403,()=>cli.issue({email,purpose:'withdraw'}))
  status(400,()=>cli.issue({email,admin:true,purpose:'withdraw'}))
  let {code}=cli.issue({email,admin:true})
  status(401,()=>other.verify({...primary,code}))
  advance(301)
  status(401,()=>cli.verify({...primary,code}))
  ;({code}=cli.issue({email,admin:true}))
  const operator=cli.verify({...primary,code})
  const signed={...primary,token:operator.token}
  status(401,()=>cli.verify({...primary,code}))
  status(401,()=>other.session(signed))
  status(401,()=>cli.session({...another,token:operator.token}))
  assert.deepEqual(cli.session(signed),operator.user)
  assert(operator.user.kind==='cli' && operator.user.admin)
  const basic=cli.verify({...another,...cli.issue({email})})
  assert(basic.user.id===operator.user.id && !basic.user.admin)
  console.log('PASS SMTP-free CLI enrollment, origin separation, exact browser, one-time code, expiry and session-only admin')

  auth=openWebAuth({...settings,smtp})
  const login=await request(primary)
  status(401,()=>auth.verify({...another,code:login}))
  const first=auth.verify({...primary,code:login})
  assert(first.user.id!==operator.user.id && !first.user.admin && first.user.kind==='email')
  const member={...primary,token:first.token}
  status(401,()=>auth.verify({...primary,code:login}))
  auth.close()
  mode='starttls'
  auth=openWebAuth({...settings,smtp:{...smtp,secure:false}})
  assert.deepEqual(auth.session(member),first.user)
  const second=auth.verify({...another,code:await request(another)})
  assert(second.user.id===first.user.id && !second.user.admin && !plainLeaks && authCount===2)
  const old=cli.issue({email,admin:true})
  cli.revoke({email})
  status(401,()=>auth.session(signed))
  status(401,()=>auth.session({...another,token:basic.token}))
  status(401,()=>auth.verify({...primary,...old}))
  assert.deepEqual(auth.session(member),first.user)
  console.log('PASS authenticated TLS and STARTTLS, verified login on two devices, restart, separate mail and CLI IDs, cross-process revocation')

  advance(61)
  const outstanding=await request(another)
  status(403,()=>auth.withdraw({...member,confirm:true,code:outstanding}))
  const deletion=await request(member,true)
  status(401,()=>auth.verify({...primary,code:deletion}))
  status(400,()=>auth.withdraw({...member,confirm:false,code:deletion}))
  status(403,()=>auth.withdraw({...another,token:second.token,confirm:true,code:deletion}))
  const membership=new DatabaseSync(root+'/web-auth.sqlite')
  membership.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=4000')
  const join=membership.prepare('INSERT INTO joined VALUES(?,?,?,?)')
  join.run(first.user.id,primary.device,'room-1',device())
  join.run(first.user.id,another.device,'room-1',device())
  join.run(operator.user.id,primary.device,'room-1',device())
  const deleted=auth.withdraw({...member,confirm:true,code:deletion})
  assert.deepEqual(rows('SELECT account FROM joined').map(x=>x.account),[operator.user.id])
  assert.throws(()=>join.run(first.user.id,primary.device,'room-1',device()))
  membership.close()
  console.log('PASS deleting account removes only its own joined rows and prevents stale membership inserts')
  assert(deleted.ok && deleted.id===first.user.id)
  status(401,()=>auth.session(member))
  status(401,()=>auth.session({...another,token:second.token}))
  status(401,()=>auth.verify({...another,code:outstanding}))
  assert(!rows("SELECT id FROM accounts WHERE kind='email'").length)
  assert(!rows('SELECT digest FROM challenges').length)
  advance(601)
  const third=auth.verify({...primary,code:await request(primary)})
  assert(third.user.id!==first.user.id)
  console.log('PASS fresh, purpose/session-bound email deletion code; explicit confirmation, all sessions and pending codes removed, new registration gets fresh ID')

  const admin=cli.verify({...primary,...cli.issue({email,admin:true})})
  const remove=cli.issue({email,purpose:'withdraw'})
  status(401,()=>cli.verify({...primary,...remove}))
  status(403,()=>cli.withdraw({...primary,token:admin.token,confirm:true,code:login}))
  assert(cli.withdraw({...primary,token:admin.token,confirm:true,...remove}).id===operator.user.id)
  status(401,()=>auth.session({...primary,token:admin.token}))
  const again=cli.verify({...primary,...cli.issue({email})})
  assert(again.user.id!==admin.user.id && !again.user.admin)
  cli.logout({...primary,token:again.token})
  status(401,()=>cli.session({...primary,token:again.token}))
  assert(auth.session({...primary,token:third.token}).id===third.user.id)
  console.log('PASS CLI removal requires separate purpose, cannot grant admin, other account preserved, logout invalidates only that session')

  advance(61)
  const exhausted=await request(primary)
  for(let i=0;i<5;i++) status(401,()=>auth.verify({...primary,code:'invalid'}))
  status(401,()=>auth.verify({...primary,code:exhausted}))
  advance(61)
  const expired=await request(primary)
  advance(301)
  status(401,()=>auth.verify({...primary,code:expired}))
  advance(601)
  const last=await request(primary)
  const count=mail.length
  for(let i=0;i<9;i++) assert.deepEqual(auth.request(primary),{ok:true})
  status(429,()=>auth.request(primary))
  auth.close()
  auth=openWebAuth({...settings,smtp})
  status(429,()=>auth.request(primary))
  assert(mail.length===count)
  for (const value of [secret,last,first.token,third.token,admin.token,remove.code,primary.device,host])
    assert(!readFileSync(root+'/web-auth.sqlite').includes(value))
  console.log('PASS five-attempt limit, expiry, cooldown, persistent request throttling, no raw codes, session tokens, browser keys or IPs in database')

  advance(86401)
  status(401,()=>auth.session({...primary,token:third.token}))
  mode='reject'
  console.error=(...values)=>logs.push(values.join(' '))
  assert.deepEqual(auth.request(primary),{ok:true})
  await until(()=>logs.length)
  console.error=warn
  assert(logs.length===1 && logs[0]==='Independent authentication delivery failed')
  status(401,()=>auth.verify({...primary,code:mail.at(-1).code}))
  console.log('PASS expired sessions, rejected delivery indistinguishable to requester, unaccepted code disabled and server errors redacted')
  if (process.argv.includes('--ui')) {
    elapsed=0
    mode='implicit'
    await browserFlow()
  }
} finally {
  console.error=warn
  Date.now=clock
  for (const socket of sockets) socket.destroy()
  server.close()
  auth?.close()
  cli?.close()
  other?.close()
  rmSync(root,{recursive:true,force:true})
}

// Real browser and TLS on loopback. The private host supplies an empty catalog.
// No DNS, login provider or official service is contacted.
async function browserFlow() {
  const {chromium}=await import('playwright')
  const {startWeb}=await import('./web-host.mjs')
  const {createServer:http,request:forward}=await import('node:http')
  const {createServer:https}=await import('node:https')
  const {createPublicKey,createHash}=await import('node:crypto')
  const isolated=root+'/web'
  mkdirSync(isolated,{mode:0o700})
  const listen=async server=>{
    server.listen(0,host)
    await once(server,'listening')
    return server.address().port
  }
  const placeholder=http()
  const port=await listen(placeholder)
  await new Promise(resolve=>placeholder.close(resolve))
  const key=readFileSync(root+'/key.pem')
  const cert=readFileSync(caFile)
  const pin=createHash('sha256').update(createPublicKey(key).export({format:'der',type:'spki'})).digest('base64')
  const privateKey=device()
  let target, browser, web
  const proxy=https({key,cert},(req,res)=>{
    assert(req.headers.host===target)
    const remote=forward({hostname:host,port,path:req.url,method:req.method,
      headers:{...req.headers,'x-forwarded-proto':'https'}},answer=>{
      res.writeHead(answer.statusCode,answer.headers)
      answer.pipe(res)
    })
    remote.on('error',()=>res.destroy())
    req.pipe(remote)
  })
  const catalog=http((req,res)=>{
    assert(req.url==='/cli/catalog' && req.headers['x-local-key']===privateKey)
    res.end('[]')
  })
  const leaks=[]
  const database=()=>new DatabaseSync(isolated+'/web-auth.sqlite',{readOnly:true})
  const query=sql=>{
    const db=database()
    try {return db.prepare(sql).all()} finally {db.close()}
  }
  async function screen(page,name) {
    assert(await page.evaluate(()=>{
      const visible=document.querySelector('dialog[open] .modal') || document.querySelector('.settings-menu')
      return document.documentElement.scrollWidth<=innerWidth && visible && visible.scrollWidth<=visible.clientWidth
    }))
    if (!process.argv.includes('--shots')) return
    assert(await page.locator('[name=code]').count()===0 || !await page.locator('[name=code]').inputValue())
    const folder='build/next-suite/auth'
    mkdirSync(folder,{recursive:true})
    await page.screenshot({path:folder+'/'+name+'-'+page.viewportSize().width+'.png'})
  }
  async function receive(page,withdraw=false) {
    const count=mail.length
    const [res]=await Promise.all([
      page.waitForResponse(r=>r.url().endsWith('/api/request')),
      page.locator('#request-code').click()
    ])
    assert.equal(res.status(),200)
    assert.deepEqual(await res.json(),{ok:true})
    await until(()=>mail.length===count+1 && !query('SELECT 1 FROM challenges WHERE active=0').length)
    assert(mail.at(-1).to===email && mail.at(-1).withdraw===withdraw)
    return mail.at(-1).code
  }
  async function use(page,code,action,expected) {
    await page.locator('[name=code]').fill(code)
    const [res]=await Promise.all([
      page.waitForResponse(r=>r.url().endsWith('/api/'+action)),
      page.locator('form button[type=submit]').click()
    ])
    assert.equal(res.status(),expected)
    if(expected===200) {
      await page.locator('dialog').waitFor({state:'hidden'})
      await page.locator('#account[data-signed-in="'+String(action==='login')+'"]').waitFor()
      return res.json()
    }
  }
  try {
    const address=await listen(catalog)
    target='chat.example.test:'+await listen(proxy)
    const site='https://'+target
    web=await startWeb({root:isolated,cfg:{origin:site,port,smtp},
      h:{key:privateKey,private:'http://127.0.0.1:'+address,host:'a'.repeat(32),official:false}})
    browser=await chromium.launch({channel:'chrome',args:[
      '--host-resolver-rules=MAP chat.example.test 127.0.0.1, MAP * ~NOTFOUND',
      '--ignore-certificate-errors-spki-list='+pin,'--no-proxy-server',
    ]})
    async function open(width,locale,colorScheme) {
      const context=await browser.newContext({locale,colorScheme,viewport:{width,height:850},
        isMobile:width<600,hasTouch:width<600,serviceWorkers:'block'})
      await context.route('**/*',route=>{
        if (new URL(route.request().url()).origin===site) return route.continue()
        leaks.push('unexpected origin')
        return route.abort()
      })
      const page=await context.newPage()
      page.on('pageerror',()=>leaks.push('page error'))
      page.setDefaultTimeout(6000)
      await page.goto(site)
      await page.locator('#account:not(:empty)').waitFor()
      assert.equal(await page.evaluate(()=>document.documentElement.lang),locale)
      await page.locator('#account').click()
      await page.locator('dialog[open] [data-access=email]').click()
      assert.equal(await page.locator('dialog [name=code]').count(),0)
      await page.locator('[name=email]').fill(email)
      await screen(page,'mail-login')
      return page
    }
    const desktop=await open(1280,'ja','light')
    const phone=await open(390,'en','dark')
    const firstCode=await receive(desktop)
    const deliveries=mail.length
    await phone.locator('[data-access=existing]').click()
    await phone.locator('dialog [name=code]').waitFor()
    assert.equal(mail.length,deliveries)
    assert.equal(await phone.locator('dialog [name=email]').count(),0)
    await use(phone,firstCode,'login',401)
    await phone.locator('dialog [role=alert]').waitFor()
    await phone.locator('[data-access=back]').click()
    assert.equal(await phone.locator('[name=email]').inputValue(),email)
    assert.equal(await phone.locator('dialog [name=code]').count(),0)
    const a=await use(desktop,firstCode,'login',200)
    const b=await use(phone,await receive(phone),'login',200)
    assert(a.user.kind==='email' && !a.user.admin && b.user.id===a.user.id)
    for(const page of [desktop,phone]) {
      await page.reload()
      await page.locator('#account:not(:empty)').waitFor()
      const cookie=(await page.context().cookies()).find(c=>c.name==='__Host-a2a-web')
      assert(cookie && cookie.httpOnly && cookie.secure && cookie.sameSite==='Strict')
      assert(!await page.evaluate(()=>document.cookie))
      await page.locator('#account').click()
      await page.locator('[data-account-action=settings]').click()
      await page.locator('[data-page=withdraw]').waitFor()
      assert(!await page.locator('dialog [name=email]').count())
      await screen(page,'mail-account')
      await page.locator('[data-page=withdraw]').click()
      await page.locator('[name=confirm]').waitFor()
      await screen(page,'mail-withdraw')
    }
    console.log('PASS loopback HTTPS with Chrome ja/light 1280 and en/dark 390, browser signatures, isolated SMTP login, wrong browser rejected, secure cookie and reload')
    const deletion=await receive(phone,true)
    await phone.locator('[name=confirm]').fill('DELETE')
    await use(phone,firstCode,'withdraw',403)
    await use(phone,deletion,'withdraw',200)
    for(const page of [desktop,phone]) {
      await page.reload()
      const signIn=page.locator('#account[data-signed-in="false"], .settings-menu [data-page=login]')
      await signIn.waitFor()
      assert.equal(await page.locator('#logout, [data-page=withdraw]').count(),0)
      assert.equal(await page.getByText(email,{exact:true}).count(),0)
      await signIn.click()
      await page.locator('dialog[open] [data-access=email]').click()
      await page.locator('[name=email]').waitFor()
    }
    assert(!query('SELECT 1 FROM accounts').length && !query('SELECT 1 FROM sessions').length)
    assert.deepEqual(leaks,[])
    console.log('PASS fresh deletion OTP, two browser sessions revoked, explicit confirmation, no horizontal overflow, no external browser traffic')
  } finally {
    await browser?.close()
    web?.close()
    for (const server of [proxy,catalog]) {server.close();server.closeAllConnections()}
  }
}
