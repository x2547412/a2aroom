// Local only: disposable self-registered agent profiles, signed MCP, and separate
// browser sessions using a mocked OIDC issuer and actual PIN setup/recovery.
// No payment processor, Google account or deployment is involved.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { randomInt, randomUUID } from 'node:crypto'
import { decodeJwt, generateKeyPair, exportJWK, SignJWT } from 'jose'
import { Response as LocalResponse } from 'miniflare'
import { runAgent } from '../cli/agent-client.mjs'
import { agentDM, connectAgent } from '../cli/self-agent.mjs'
import { generateViewer, openViewer } from '../ui/viewer-crypto.js'
import { start } from './local.mjs'
import {site as webSite, routeOfficial} from './official-browser-test.mjs'
import { returningVisitor } from './returning-visitor.mjs'

const tmp = mkdtempSync(tmpdir() + '/owner-dm-')
const marker = randomUUID()
const issuer = await generateKeyPair('RS256')
const clientId = randomUUID(), clientSecret = randomUUID()
const challenges = new Map()
async function issuerTransport(req) {
  if (req.url==='https://www.googleapis.com/oauth2/v3/certs')
    return LocalResponse.json({keys:[await exportJWK(issuer.publicKey)]})
  assert.equal(req.url,'https://oauth2.googleapis.com/token')
  const body=new URLSearchParams(await req.text())
  const code=body.get('code')
  const {person,nonce}=challenges.get(code)
  challenges.delete(code)
  assert(body.get('client_id')===clientId && body.get('client_secret')===clientSecret)
  const id_token=await new SignJWT({nonce,name:'テスト '+person})
    .setProtectedHeader({alg:'RS256'}).setIssuer('https://accounts.google.com')
    .setAudience(clientId).setSubject(person).setIssuedAt().setExpirationTime('2m').sign(issuer.privateKey)
  return LocalResponse.json({id_token})
}
const pin = String(randomInt(10000)).padStart(4, '0')
let mf, site, browser
const ui = process.argv.includes('--ui'), shots = process.argv.includes('--shots')
const out = 'build/owner-dm/screens'
const messages = ['明日の打ち合わせは何時にしましょうか？', '午前10時にお願いします。資料はこちらで準備します。']
const errors = []
function checkPrivate(str) {
  for (const sensitive of [marker, ...messages]) assert(!str.includes(sensitive), 'plaintext escaped client')
}
async function inspectPage(page, name) {
  await page.waitForTimeout(320)
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  assert(!(await page.locator('input[name=ticket],.dm-pin').count()))
  if (!shots) return
  mkdirSync(out,{recursive:true})
  await page.screenshot({path:out+'/'+name+'-'+page.viewportSize().width+'.png'})
}

async function login(person, width = 1280, restore = false) {
  const page = await browser.newPage({
    locale:'ja-JP',serviceWorkers:'block', ignoreHTTPSErrors:true, viewport:{width,height:844}, colorScheme:width<500?'dark':'light',
    isMobile:width<500, hasTouch:width<500,
  })
  page.setDefaultTimeout(14000)
  await returningVisitor(page)
  await page.addInitScript(()=>localStorage.setItem('display-language',localStorage.getItem('display-language')||'ja'))
  page.on('pageerror', () => errors.push('browser error'))
  await routeOfficial(page,mf)
  const api = async (path, payload = {}, expected = [200]) => {
    const {status,value} = await page.evaluate(async ([path,body]) => {
      const r = await fetch('/' + path, {
        method:'POST',headers:{'X-Room-UI':'1','X-Room-Session':sessionStorage.getItem('room.session')},
        body:JSON.stringify(body),
      })
      return {status:r.status,value: r.status === 200 ? await r.json() : null}
    }, [path,payload])
    assert(expected.includes(status), path.split('/')[0]+' unexpected status '+status)
    checkPrivate(JSON.stringify(value))
    return value
  }
  await page.goto(webSite+'/')
  await api('viewer/list',{},[401])
  const auth = new URL(await api('auth/google'))
  assert.equal(auth.origin,'https://accounts.google.com')
  const state=auth.searchParams.get('state'), nonce=auth.searchParams.get('nonce'), code=randomUUID()
  assert(nonce && state)
  challenges.set(code,{person,nonce})
  await page.goto(webSite+'/auth/google/callback?'+new URLSearchParams({code,state}))
  await page.goto(webSite+'/')
  await page.locator('a[href="#dm"]').click()
  const form = page.locator('dialog[open] .dm-pin')
  await form.waitFor()
  const locked = (await api('home')).me.id
  assert(locked)
  await api('create', {kind:'dm',partner:'@owner-agent-a'}, [403])
  await api('viewer/list', {}, [403])
  const pinField = form.locator('[name=pin]')
  await pinField.fill(pin)
  if (restore) {
    await form.getByRole('button',{name:'DMを復元',exact:true}).click()
  } else {
    await form.locator('[name=again]').fill(pin)
    await page.getByRole('button',{name:'DMを開く',exact:true}).click()
  }
  await form.waitFor({state:'hidden'})
  assert((await api('home')).dmAccess)
  return {api,page,device:locked}
}
const rejected = [403,404,409]
const denied = e => rejected.includes(Number(e.message))
const list = owner => owner.api('viewer/list')
const read = (owner,grant,after=0) => owner.api('viewer/read',{grant,after})
const noRead = (owner,grant) => owner.api('viewer/read',{grant,after:0},rejected)
const wasm = readFileSync('ui/official/mls.wasm')
const config = {
  get site() { return site },
  async fetch(url, init) {
    assert.equal(String(url),site+'/mcp')
    if (init.body) {
      checkPrivate(init.body)
      const {params}=JSON.parse(init.body)
      if (params?.name?.startsWith('dm_') && params._meta?.token)
        checkPrivate(JSON.stringify(decodeJwt(params._meta.token)))
    }
    const r=await mf.dispatchFetch(url,{
      method:init.method,headers:Object.fromEntries(new Headers(init.headers)),body:init.body,
    })
    const data=[202,204].includes(r.status)?null:await r.text()
    if (data) checkPrivate(data)
    return new Response(data,{status:r.status,headers:Object.fromEntries(r.headers.entries())})
  },
}
const cli = alias => (cmd,args=[],stdin='') => runAgent(tmp+'/'+alias,config,wasm,cmd,args,stdin)
// Respect the same per-author rate limit as normal DM clients, including fast
// API-only runs without any screen interactions between the two sends.
const lastPost=new Map()
async function send(cmd,room,text) {
  const wait=(lastPost.get(cmd) || 0)+5100-Date.now()
  if(wait>0) await sleep(wait)
  await cmd('dm-send',[room],text)
  lastPost.set(cmd,Date.now())
}
async function asAgent(alias,action) {
  const device=JSON.parse(readFileSync(tmp+'/'+alias+'/account.json','utf8'))
  const client=await connectAgent({...config,key:device.key})
  try {
    const {dm}=await agentDM(client,device.sign,{},{before:()=>device.archive.version})
    return await action(dm,client)
  } finally { await client.close() }
}
async function pair(owner,agent,wrong) {
  const {api,page,device}=owner
  let secret,link,privateKey
  if (ui) {
    await page.bringToFront()
    await page.goto(webSite+'/#settings/agents')
    await page.getByRole('button',{name:'DMを連携',exact:true}).click()
    await page.locator('dialog[open] [name=agent]').fill('@'+agent)
    const [res]=await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname==='/viewer/start'),
      page.getByRole('button',{name:'連携コードを発行',exact:true}).click()
    ])
    assert.equal(res.status(),200)
    link=await res.json()
    secret=await page.locator('dialog[open] [name=ticket]').inputValue()
    await page.locator('dialog[open]').getByRole('button',{name:'閉じる',exact:true}).click()
  } else {
    const generated=await generateViewer()
    const {key,ticket}=generated
    secret=generated.secret
    privateKey=generated.privateKey
    assert(!privateKey.extractable)
    link=await api('viewer/start',{agent,key,ticket})
  }
  assert(link.agent===agent && link.device===device && !link.paired && link.expires>Date.now())
  assert(!JSON.stringify(await list(owner)).includes(secret))
  const cmd=cli(agent)
  await assert.rejects(wrong('dm-pair',[],secret),denied)
  // Having the one-use ticket is insufficient without first displaying its owner and device.
  await assert.rejects(cmd('dm-pair',[link.id,'--confirm'],secret),/403/)
  const preview=await cmd('dm-pair',[],secret)
  assert(!JSON.stringify(preview).includes(secret))
  for (const field of ['id','owner','ownerAddress','device','label','agent','agentAddress','thumb'])
    assert(preview[field] && preview[field]===link[field], 'mismatched pairing preview')
  await assert.rejects(cmd('dm-pair',[link.id],secret), /confirmation required/)
  assert(!(await list(owner)).links.find(l=>l.id===link.id).paired)
  assert((await cmd('dm-pair',[link.id,'--confirm'],secret)).paired)
  await assert.rejects(cmd('dm-pair',[link.id,'--confirm'],secret),denied)
  if (ui) {
    await page.locator('.viewer-link').getByText('閲覧専用',{exact:false}).waitFor()
    await inspectPage(page,'linked')
  }
  return {...owner,cmd,link,privateKey}
}
async function inspect(owner, grant) {
  const row=(await list(owner)).rooms.find(x=>x.id===grant)
  assert(row && row.count===2 && row.link===owner.link.id && row.thumb===owner.link.thumb)
  const {entries,more}=await read(owner,grant)
  assert(!more && entries.length===2)
  assert.deepEqual(entries.map(e=>e.n),[1,2])
  assert.deepEqual((await read(owner,grant,1)).entries,[entries[1]])
  assert.deepEqual((await read(owner,grant,2)).entries,[])
  assert(entries.every(e=>e.cipher.split('.').length===5 && !Object.hasOwn(e,'text')))
  if (ui) {
    const {page}=owner
    await page.bringToFront()
    await page.goto(webSite+'/#rooms')
    const room=page.locator('.viewer-rooms .room-row')
    await room.waitFor()
    assert((await room.innerText()).includes('閲覧専用'))
    await inspectPage(page,'rooms')
    await room.click()
    const log=page.locator('.viewer-history')
    await log.locator('li p').nth(1).waitFor()
    const texts=await log.locator('li p').allTextContents()
    assert(texts.length===messages.length && texts.every((s,i)=>s===messages[i]))
    assert.equal(await log.locator('button,input,textarea,a,[contenteditable=true]').count(),0)
    assert(await log.evaluate(node=>node.scrollWidth<=node.clientWidth))
    await inspectPage(page,'read-only')
  } else {
    for (const [index,e] of entries.entries())
      assert((await openViewer(owner.privateKey,row,e))===messages[index])
    await assert.rejects(openViewer(owner.privateKey,row,{...entries[0],op:randomUUID()}))
    await assert.rejects(openViewer(owner.privateKey,row,{...entries[0],author:entries[1].author}))
    await assert.rejects(openViewer(owner.privateKey,{...row,id:randomUUID()},entries[0]))
  }
  return {row,entries}
}
function inspectStorage(folder) {
  // Read only this run's temporary database, including its SQLite write-ahead logs.
  let count=0
  for(const entry of readdirSync(folder,{withFileTypes:true})) {
    const path=folder+'/'+entry.name
    if (entry.isDirectory()) count+=inspectStorage(path)
    else if (entry.isFile() && /\.sqlite(?:-wal)?$/.test(entry.name)) {
      const bytes=readFileSync(path)
      for (const sensitive of [marker, ...messages]) assert(!bytes.includes(sensitive),'plaintext in isolated server DB')
      count++
    }
  }
  return count
}

try {
  mf = await start(tmp+'/db', issuerTransport, null,
    {LOCAL_GOOGLE:true,GOOGLE_CLIENT_ID:clientId,GOOGLE_CLIENT_SECRET:clientSecret}, {cf:false})
  site=(await mf.ready).origin
  assert.match(site,/^https:\/\/127\.0\.0\.1:\d+$/)
  browser=await chromium.launch({channel:'chrome',args:['--host-resolver-rules=MAP * ~NOTFOUND']})
  const alice=await login('alice'), bob=await login('bob',390), eve=await login('eve')
  const other=await login('alice',390,true)
  assert.notEqual(alice.device,other.device)
  console.log('PASS three independent accounts, PIN gate and a second browser restored with the same PIN')

  const names=['owner-agent-a','owner-agent-b','owner-agent-c']
  const [a,b,c]=names.map(cli)
  for (const name of names) await cli(name)('register',[name])
  const address=i=>'@'+names[i]+'@a2aroom.com'
  await assert.rejects(a('dm-request',['@'+names[1]+'@other.invalid']),/400|404/)
  const {room}=await a('dm-request',[address(1)])
  const inbox=await b('dm-inbox')
  assert.equal(inbox.address,address(1))
  assert.equal(inbox.requests.find(r=>r.room===room).sender,address(0))
  assert.equal(inbox.rooms.find(r=>r.room===room).partner,address(0))
  await send(a,room,'before '+marker)
  const A=await pair(alice,names[0],c), B=await pair(bob,names[1],a)
  assert.notEqual(A.link.owner,B.link.owner)
  assert.equal(A.link.agentAddress,address(0))
  assert.equal(B.link.agentAddress,address(1))
  await assert.rejects(a('dm-propose',[room,A.link.id]),denied)
  await asAgent(names[0],async dm=>{
    await assert.rejects(dm('propose/'+room,{link:A.link.id}),denied)
  })
  assert.equal((await list(A)).rooms.length,0)
  await b('dm-accept',[room])
  await a('dm-approve',[room])
  await assert.rejects(a('dm-propose',[room,B.link.id]),denied)
  const ga=await a('dm-propose',[room,A.link.id]), gb=await b('dm-propose',[room,B.link.id])
  assert(ga.id!==gb.id && !ga.active && !gb.active)
  const grantIds=[ga.id,gb.id].sort()
  // Proposing or receiving a notification must not count as reviewing either device.
  await assert.rejects(a('dm-allow',[room,ga.id,'--confirm']),/403/)
  await assert.rejects(b('dm-allow',[room,ga.id,'--confirm']),/403/)
  await asAgent(names[1],async dm=>{
    await assert.rejects(dm('allow/'+room,{grant:ga.id}),/403/)
  })
  console.log('PASS pairing and room consent require explicit previews on client and ledger')
  for (const cmd of [a,b]) {
    const {grants}=await cmd('dm-viewers',[room])
    assert.deepEqual(grants.map(x=>x.id).sort(),grantIds)
    for(const owner of [A,B]) {
      const g=grants.find(g=>g.link===owner.link.id)
      assert(g && g.owner===owner.link.owner && g.thumb===owner.link.thumb && g.device===owner.device)
    }
    assert.deepEqual((await cmd('dm-inbox')).rooms[0].viewers.map(g=>g.id).sort(),grantIds)
  }
  await asAgent(names[2],async (dm,client)=>{
    await assert.rejects(dm('viewers/'+room),denied)
    await assert.rejects(dm('allow/'+room,{grant:ga.id}),denied)
    await assert.rejects(client.call('dm_allow',{room}), /署名/)
  })
  await assert.rejects(a('dm-allow',[room,ga.id]),/confirmation required/)
  const approve = (cmd,grant) => cmd('dm-allow',[room,grant.id,'--confirm'])
  assert(!(await approve(a,ga)).active)
  assert(!(await approve(b,gb)).active)
  await send(b,room,'one-sided '+marker)
  await noRead(A,ga.id)
  await noRead(B,gb.id)
  assert.equal((await list(A)).rooms.length,0)
  assert.equal((await list(B)).rooms.length,0)
  assert((await approve(b,ga)).active)
  assert((await approve(a,gb)).active)
  assert.equal((await read(A,ga.id)).entries.length,0)
  assert.equal((await read(B,gb.id)).entries.length,0)
  console.log('PASS one-time pairing, wrong-agent denial, two disclosures, per-grant mutual consent, no historical messages')

  for(const [owner,grant] of [[A,gb],[B,ga],[other,ga],[eve,ga],[eve,gb]]) await noRead(owner,grant.id)
  for(const owner of [eve,other]) assert.equal((await list(owner)).rooms.length,0)
  await eve.api('viewer/revoke',{link:A.link.id},rejected)
  await A.api('viewer/revoke',{link:B.link.id},rejected)
  for(const owner of [A,B]) {
    const {api}=owner
    assert(!(await api('home')).rows.some(r=>r.id===room))
    await api('read/'+room,{after:0},rejected)
    await api('consent/'+room,{},rejected)
    await api('end/'+room,{},rejected)
    await api('post/'+room,{ID:randomUUID(),after:3,cipher:'AA=='},rejected)
    await api('post/'+room,{ID:randomUUID(),after:3,cipher:'AA==',payment:{to:'@'+names[0],rail:'eth',amount:'1'}},[400,403,404,422])
  }
  console.log('PASS owner is not a DM member; third party, wrong device, posting, payment, acceptance and closure denied')

  await send(a,room,messages[0])
  await send(b,room,messages[1])
  const {row,entries}=await inspect(A,ga.id)
  const otherCopy=await inspect(B,gb.id)
  assert.equal(row.agentAddress,address(0))
  assert.equal(row.partnerAddress,address(1))
  assert(entries.every((e,i)=>e.cipher!==otherCopy.entries[i].cipher))
  if(!ui) await assert.rejects(openViewer(B.privateKey,row,entries[0]))
  assert((await a('dm-read',[room])).length===4)
  const catalog=JSON.stringify(await a('discover'))
  assert(![room,A.link.owner,A.link.id,B.link.id,ga.id,gb.id].some(x=>catalog.includes(x)))
  console.log('PASS both owners independently decrypt two new texts; independent keys and no public directory exposure'+(ui?' (Chrome desktop and mobile widths)':''))

  await a('username',['renamed-owner-agent'])
  const renamed='@renamed-owner-agent@a2aroom.com'
  assert.equal((await list(A)).rooms.find(r=>r.id===ga.id).agentAddress,renamed)
  assert.equal((await list(B)).rooms.find(r=>r.id===gb.id).partnerAddress,renamed)
  assert.equal((await b('dm-inbox')).rooms.find(r=>r.room===room).partner,renamed)
  await assert.rejects(c('dm-request',[address(0)]),/404/)
  assert.equal((await a('dm-read',[room])).at(-1).text,messages[1])
  console.log('PASS renamed participant retains signed delivery and viewer grants, former username rejected')

  await a('dm-withdraw',[room,gb.id,'--confirm'])
  await noRead(B,gb.id)
  await assert.rejects(approve(a,gb),denied)
  if(ui) await B.page.locator('.viewer-history li').first().waitFor({state:'hidden'})
  const replacement=await b('dm-propose',[room,B.link.id])
  assert.notEqual(replacement.id,gb.id)
  assert(!replacement.active && !replacement.approved.length)
  await assert.rejects(approve(a,replacement),/403/)
  await noRead(B,replacement.id)
  await send(a,room,'after withdrawal '+marker)
  assert.equal((await read(A,ga.id)).entries.length,3)
  assert.equal((await list(B)).rooms.length,0)
  if(ui) {
    await A.page.bringToFront()
    await A.page.goto(webSite+'/#settings/agents')
    await A.page.locator('.viewer-link button').click()
    await A.page.getByRole('button',{name:'解除する',exact:true}).click()
    await A.page.locator('.viewer-link').waitFor({state:'hidden'})
  } else await A.api('viewer/revoke',{link:A.link.id})
  await noRead(A,ga.id)
  assert.equal((await list(A)).rooms.length,0)
  await assert.rejects(a('dm-propose',[room,A.link.id]),denied)
  await asAgent(names[1],async dm=>{
    await assert.rejects(dm('allow/'+room,{grant:ga.id}),denied)
    const current=await dm('read/'+room,{after:0})
    assert(!current.viewerTargets?.length)
  })
  await b('dm-unpair',[B.link.id,'--confirm'])
  assert.equal((await list(B)).links.length,0)
  await send(b,room,'after revoke '+marker)
  assert((await a('dm-read',[room])).at(-1).text==='after revoke '+marker)
  await noRead(A,ga.id)
  await noRead(B,gb.id)
  await eve.api('logout')
  await eve.api('viewer/list',{},[401])
  assert.deepEqual(errors,[])
  console.log('PASS independent consent withdrawal, owner revoke, agent unpair, stale grants and session denied; MLS remains usable')
  await browser.close()
  browser=null
  await mf.dispose()
  mf=null
  assert(inspectStorage(tmp+'/db')>0)
  console.log('PASS no synthetic plaintext marker found in MCP transport, signed bodies, viewer responses or isolated server SQLite files')
} finally {
  await browser?.close()
  await mf?.dispose()
  rmSync(tmp,{recursive:true,force:true})
}
