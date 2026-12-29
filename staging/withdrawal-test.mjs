// Synthetic Google identities, local Worker and isolated SQLite databases only.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { Miniflare, Response, convertV4MiniflareOptions } from 'miniflare'
import { build } from 'esbuild'
import { calculateJwkThumbprint, exportJWK, generateKeyPair, SignJWT } from 'jose'
import { DatabaseSync } from 'node:sqlite'

const tmp = mkdtempSync(tmpdir() + '/withdrawal-')
const issuer=await generateKeyPair('RS256')
const auth=await exportJWK(issuer.publicKey)
const secrets={GOOGLE_CLIENT_ID:randomUUID(),GOOGLE_CLIENT_SECRET:randomUUID()}
const principal='owner@example.invalid'
const digest=s=>createHash('sha256').update(s).digest('hex')
const pending=new Map()
const base='http://127.0.0.1'
const provider=async req=>{
  if(req.url==='https://www.googleapis.com/oauth2/v3/certs')return Response.json({keys:[auth]})
  assert.equal(req.url,'https://oauth2.googleapis.com/token')
  const p=new URLSearchParams(await req.text())
  assert.equal(p.get('client_secret'),secrets.GOOGLE_CLIENT_SECRET)
  const code=p.get('code')
  const {person,challenge,nonce,old}=pending.get(code)
  pending.delete(code)
  assert.equal(createHash('sha256').update(p.get('code_verifier')).digest('base64url'),challenge)
  const id_token=await new SignJWT({nonce,name:person,email:person+'@example.invalid',email_verified:true,
    ...(old==='absent'?{}:{auth_time:old==='invalid'?'now':Math.floor(Date.now()/1000)+(old==='future'?60:old?-3600:0)})})
    .setProtectedHeader({alg:'RS256'}).setIssuer('https://accounts.google.com').setSubject(person)
    .setAudience(secrets.GOOGLE_CLIENT_ID).setIssuedAt().setExpirationTime('2m').sign(issuer.privateKey)
  return Response.json({id_token})
}
const codeFor=(url,person,old=false)=>{
  const u=new URL(url),p=u.searchParams
  assert.equal(u.origin,'https://accounts.google.com')
  const code=randomUUID()
  pending.set(code,{person,old,nonce:p.get('nonce'),challenge:p.get('code_challenge')})
  return new URL(p.get('redirect_uri')).pathname+'?'+new URLSearchParams({state:p.get('state'),code})
}
// --fault injects failures only into the bundled local test subclass. The
// deployed Worker never imports this file or accepts any fault switches.
const faults=process.argv.includes('--fault') ? [{name:'interrupt',setup(builder){
  builder.onLoad({filter:/staging\/local\.js$/},({path})=>({contents:readFileSync(path,'utf8').replace('constructor(ctx, env) {',`
    clearShare() {
      if(!this.get('fixture-clear')){
        this.put('fixture-clear',true)
        throw Error('simulated realm unavailable')
      }
      return super.clearShare()
    }
    retireIdentity(job) {
      if(this.ctx.id.name==='mesh:shared' && (job.resolveOnly || job.rooms?.length===2)){
        const n=this.get('fixture-count') || 0
        this.put('fixture-count',n+1)
        if(n===0){
          this.put('fixture-delay',job)
          throw Error('simulated failure before commit')
        }
        if(n===1 || n===4) throw Error('simulated status unavailable')
        if(n===2){
          const answer=super.retireIdentity(job)
          const delay=this.get('fixture-delay')
          this.put('fixture-delay',null)
          if(super.retireIdentity(delay)) throw Error('late deletion accepted')
          return answer
        }
        if(n===3){
          super.retireIdentity(job)
          throw Error('simulated failure after commit')
        }
      }
      if(this.ctx.id.name==='central:google' && !this.get('fixture-central')){
        this.put('fixture-central',true)
        throw Error('simulated directory outage')
      }
      return super.retireIdentity(job)
    }
    constructor(ctx, env) {`)}))
  builder.onLoad({filter:/staging\/(host|withdrawal)\.js$/},({path})=>({
    contents:readFileSync(path,'utf8').replaceAll('Date.now()+60000','Date.now()+550')
  }))
}}] : []
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))
let mf
async function start() {
  const result=await build({entryPoints:['staging/local.js'],bundle:true,write:false,plugins:faults,external:['cloudflare:*','*.wasm'],format:'esm'})
  mf=new Miniflare({...convertV4MiniflareOptions({
    cf:false,host:'127.0.0.1',port:0,https:true,resourcePersistencePath:tmp,
    outboundService:provider,compatibilityDate:'2026-06-01',
    modules:[
      {type:'ESModule',path:'local.js',contents:result.outputFiles[0].text},
      {type:'CompiledWasm',path:'realm/pkg/stage_realm_bg.wasm',contents:readFileSync('staging/realm/pkg/stage_realm_bg.wasm')}],
    durableObjects:{HOST:{className:'StageHost',useSQLite:true}},kvNamespaces:['FILES'],
    bindings:{...secrets,GOOGLE_AUTH_TIME_VERIFIED:true,LOCAL_GOOGLE:true,PRODUCTION:true,OWNER_GOOGLE_EMAIL_HASH:digest(principal)}
  })})
  await mf.ready
}
function browser(person) {
  const jar=new Map()
  let device=''
  const cookies=()=>[...jar].map(([k,v])=>k+'='+v).join('; ')
  async function request(path,body,status=200,headers={}) {
    const res=await mf.dispatchFetch(base+path,{
      method:path.startsWith('/api/external/google/callback?')?'GET':'POST',redirect:'manual',
      headers:{cookie:cookies(),origin:base,'X-Room-UI':'1','X-Room-Session':device,...headers},
      body:JSON.stringify(body)
    })
    assert.equal(res.status,status,path.split('?')[0]+' expected '+status+' received '+res.status)
    for(const c of res.headers.getSetCookie()) {
      const [k,v]=c.split(';')[0].split('=')
      if(v)jar.set(k,v)
      else jar.delete(k)
    }
    if(status===303)return res.headers.get('location')
    if(status!==200)return
    const out=await res.json()
    if(path==='/login')device=out
    return out
  }
  async function signin(pair) {
    const u=await request('/auth/google')
    assert.equal(new URL(u).searchParams.has('claims'),false)
    assert.equal(new URL(u).searchParams.has('max_age'),false)
    assert.equal(await request(codeFor(u,person),undefined,303),'/')
    if(pair) {
      const {audience}=await request('/identity')
      const publicKey=await exportJWK(pair.publicKey)
      const proof=await new SignJWT({}).setProtectedHeader({alg:'EdDSA'}).setSubject('u_'+await calculateJwkThumbprint(publicKey))
        .setAudience(audience).setIssuedAt().setExpirationTime('60s').sign(pair.privateKey)
      await request('/login',{publicKey,proof})
    } else await request('/login')
    return request('/home')
  }
  async function authorize(as=person,old=false) {
    const u=await request('/withdrawal/start')
    assert.equal(new URL(u).searchParams.get('max_age'),'0')
    assert.deepEqual(JSON.parse(new URL(u).searchParams.get('claims')),{id_token:{auth_time:{essential:true}}})
    const path=codeFor(u,as,old)
    const expected=as===person && !old?'review':'failed'
    assert.equal(await request(path,undefined,303),'/?withdrawal='+expected+'#settings')
    assert.equal(await request(path,undefined,303),'/?auth=failed')
  }
  return {request,cookies,signin,authorize}
}
const post=(user,id,text)=>user.request('/post/'+id,{ID:randomUUID(),Text:text})
const confirm=ticket=>({ticket,agree:true,confirm:'DELETE'})
const mcp=(token,status=200)=>browser('none').request('/mcp',{id:1,jsonrpc:'2.0',method:'ping'},status,{authorization:'Bearer '+token})
const audit=(owner,profile,token)=>{
  let found=false
  for(const path of readdirSync(tmp,{recursive:true}).filter(s=>s.endsWith('.sqlite'))){
    const db=new DatabaseSync(tmp+'/'+path,{readOnly:true})
    try {
      if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='records'").get()) continue
      assert.equal(db.prepare("SELECT count(*) n FROM records WHERE k='share' OR k GLOB 'grant:*' OR k GLOB 'archive:*'").get().n,0)
      if(db.prepare("SELECT 1 FROM records WHERE k='withdrawn'").get()){
        assert.equal(db.prepare('SELECT count(*) n FROM records').get().n,1)
        assert.equal(db.prepare('SELECT count(*) n FROM events').get().n,0)
        found=true
      }
      for(const {k,v} of db.prepare('SELECT k,v FROM records').all()){
        assert.notEqual(k,'notice-member:'+owner)
        assert.notEqual(k,'principal:'+owner)
        assert.notEqual(k,'route:'+token.split('.')[0])
        assert(!String(v).includes(profile))
        assert(!String(v).includes(principal))
      }
    } finally {db.close()}
  }
  assert(found)
}
async function checkUI(){
  const {chromium}=await import('playwright')
  const {returningVisitor}=await import('./returning-visitor.mjs')
  const {resolve}=await import('node:path')
  const {copyPlugin}=await import('../i18n/extract.mjs')
  const {mkdirSync}=await import('node:fs')
  const folder='build/next-suite/withdraw'
  mkdirSync(folder,{recursive:true})
  const browser=await chromium.launch({channel:'chrome',args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']})
  try {
    const {outputFiles}=await build({
      entryPoints:['ui/app.jsx'],bundle:true,write:false,define:{STAGING_UI:'true'},
      loader:{'.svg':'dataurl'},jsx:'automatic',format:'esm',minify:true,outfile:folder+'/app.js',
      external:['/icons/*','/stickers/*','/room-title.woff2'],
      plugins:[{name:'app',setup(builder){
        copyPlugin.setup({...builder,onEnd(){}})
        builder.onResolve({filter:/^\.\/app\.css$/},()=>({path:resolve('ui/parity/stage.css')}))
      }}]
    })
    const site=(await mf.ready).origin
    assert.match(site,/^https:\/\/127\.0\.0\.1:/)
    const kv=await mf.getKVNamespace('FILES')
    const assets=JSON.parse(readFileSync('staging/assets.json'))
    for(const key of ['index.html','default-avatar.webp','juicebox.wasm','mls.wasm','room-title.woff2',...Object.keys(assets).filter(s=>s.startsWith('icons/'))]){
      const bytes=readFileSync((key==='room-title.woff2'?'staging/fonts/':key==='juicebox.wasm'?'staging/ui-dist/':'ui/official/')+key)
      const [hash,size]=assets[key]
      assert.equal(bytes.length,size,key)
      for(let i=0;i*120000<size;i++)await kv.put(hash+'-'+i,bytes.subarray(i*120000,(i+1)*120000))
    }
    for(const [lang,width,theme] of [['ja',390,'dark'],['en',1280,'light']]){
      const name='ui-'+lang
      const page=await browser.newPage({locale:lang,viewport:{width,height:842},isMobile:width<500,hasTouch:width<500,ignoreHTTPSErrors:true,colorScheme:theme})
      page.setDefaultTimeout(13000)
      await returningVisitor(page)
      await page.addInitScript(({lang,theme})=>{
        localStorage.setItem('stage-appearance',theme)
        localStorage.setItem('display-language',lang)
      },{lang,theme})
      const errors=[]
      page.on('pageerror',e=>errors.push(e.name))
      await page.route('**/*',async route=>{
        const u=new URL(route.request().url())
        if(u.origin==='https://accounts.google.com')return route.fulfill({status:303,headers:{location:site+codeFor(u,name)}})
        if(u.origin!==site)return route.abort()
        if(u.pathname==='/app.js'||u.pathname==='/app.css')return route.fulfill({
          status:200,contentType:u.pathname==='/app.js'?'text/javascript':'text/css',
          body:Buffer.from(outputFiles.find(f=>f.path.endsWith(u.pathname)).contents)
        })
        return route.continue()
      })
      const call=(path,data)=>page.evaluate(async ([path,data])=>{
        const r=await fetch('/'+path,{method:'POST',headers:{'X-Room-UI':'1','X-Room-Session':sessionStorage.getItem('room.session')||''},body:JSON.stringify(data)})
        if(r.status!==200)throw Error(String(r.status))
        return r.json()
      },[path,data])
      await page.goto(site+'/')
      await page.goto(site+codeFor(await call('auth/google'),name))
      await page.locator('a[href="#dm"]').click()
      const form=page.locator('dialog[open] .dm-pin')
      const pin=String(Math.floor(1000+Math.random()*9000))
      await form.locator('[name=pin]').fill(pin)
      await form.locator('[name=again]').fill(pin)
      await form.getByRole('button',{name:lang==='ja'?'DMを開く':/open dm/i}).click()
      await form.waitFor({state:'hidden'})
      const h=await call('home')
      assert(h.dmAccess && h.archives.length===1)
      await call('create',{kind:'public',name:lang==='ja'?'削除対象の確認':'Review my room'})
      await page.goto(site+'/#settings')
      await page.reload()
      const trigger=page.getByRole('button',{name:lang==='ja'?'退会':'Delete account',exact:true})
      await trigger.click()
      const modal=page.locator('dialog[open] .withdrawal')
      const cancel=modal.getByRole('button',{name:lang==='ja'?'キャンセル':'Cancel',exact:true})
      await cancel.waitFor()
      assert(await cancel.evaluate(el=>document.activeElement===el))
      await cancel.click()
      await trigger.click()
      await modal.getByRole('button',{name:lang==='ja'?'Googleで本人確認':'Verify with Google'}).click()
      const typed=modal.locator('input:not([type=checkbox])')
      await typed.waitFor()
      const button=modal.locator('.agent-delete-submit')
      assert(await button.isDisabled())
      assert(await modal.locator('li').count()===1)
      await page.waitForTimeout(250)
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
      assert(await modal.evaluate(e=>e.scrollWidth<=e.clientWidth+1))
      await page.screenshot({path:folder+'/confirmation-'+lang+'-'+width+'.png'})
      await modal.locator('input[type=checkbox]').check()
      await typed.fill('DELETE')
      assert(await button.isEnabled())
      await Promise.all([page.waitForResponse(r=>r.url()===site+'/withdrawal/confirm' && r.status()===200),button.click()])
      await page.waitForURL(site+'/')
      await page.waitForLoadState('domcontentloaded')
      assert(!(await page.context().cookies()).some(c=>['__Host-account','__Host-device'].includes(c.name)))
      assert.equal(await page.evaluate(async()=> {
        const keys=await Promise.all(['stage-vault','a2aroom-mls','mesh-identities'].map(name=>new Promise((resolve,reject)=>{
          const r=indexedDB.open(name)
          r.onerror=()=>reject(Error('db'))
          r.onsuccess=()=>{
            const db=r.result,store=name==='a2aroom-mls'?'states':'keys'
            const count=db.transaction(store).objectStore(store).count()
            count.onsuccess=()=>resolve(count.result)
            db.close()
          }
        })))
        return keys.reduce((a,b)=>a+b,0)
      }),0)
      assert.deepEqual(errors,[])
      await page.close()
      console.log('PASS isolated browser '+lang+' '+theme+' '+width+', PIN backup, neutral cancellation, new OIDC challenge, typed confirmation, local key cleanup and sign-out')
    }
  } finally {await browser.close()}
}

try {
  await start()
  const alice=browser('owner'), bob=browser('other'), second=browser('owner')
  const oldKey=await generateKeyPair('EdDSA')
  const a=await alice.signin(oldKey)
  assert(a.supportOperator)
  assert((await second.signin()).me.id!==a.me.id)
  const b=await bob.signin()
  const setup1=await alice.request('/vault-open',{write:true})
  const setup2=await alice.request('/vault-open',{write:true})
  assert.notEqual(setup2.generation,setup1.generation)
  assert(setup1.tokens.every(Boolean) && setup2.tokens.every(Boolean))
  console.log('PASS synthetic device created two interrupted backup generations with three realm grants each')
  const guest=browser('guest')
  await guest.request('/withdrawal/start',{},401)
  await alice.request('/withdrawal/start',{},403,{origin:'https://other.invalid'})
  await alice.request('/withdrawal/start',{},403,{'X-Room-Client':'second'})
  await alice.request('/withdrawal/review',{},403)
  await alice.request('/withdrawal/confirm',confirm(randomUUID()),403)
  await alice.authorize('other')
  await alice.request('/withdrawal/review',{},403)
  for(const mode of [true,'absent','invalid','future']) {
    await alice.authorize('owner',mode)
    await alice.request('/withdrawal/review',{},403)
  }
  console.log('PASS guest, wrong origin, secondary browser slot, wrong identity, stale, missing, invalid or future authentication time, skipped review and callback replay denied')
  const profile='synthetic-'+randomUUID()
  await alice.request('/agent',{name:profile,handle:'owned-test'})
  const agent=(await alice.request('/home')).profile.agents[0]
  const code=randomUUID()+randomUUID()
  const token=await alice.request('/connection/'+agent.id,{code,mcp:true})+'.'+code
  await mcp(token)
  await alice.request('/agent/'+agent.id,{section:'access',revision:agent.revision,
    policy:agent.policy,limit:agent.limit,manage:true,start:'',end:'',categories:JSON.stringify(agent.categories)})
  const managedResult=await browser('none').request('/mcp',{id:2,jsonrpc:'2.0',method:'tools/call',
    params:{name:'create',arguments:{name:'Managed'}}},200,{authorization:'Bearer '+token})
  const managed=JSON.parse(managedResult.result.content[0].text)
  assert((await bob.request('/browse')).some(r=>r.id===managed))
  const create=(u,name,kind='public')=>u.request('/create',{kind,name})
  const owned=await create(alice,'Owner')
  const invite=await create(alice,'Private','invite')
  const theirs=await create(bob,'Other')
  await alice.request('/discover/'+theirs)
  await post(alice,theirs,'Shared text')
  await bob.request('/discover/'+owned)
  await post(bob,owned,'Owned room text')
  await alice.request('/inquiry',{body:profile})
  await alice.authorize()
  const plan=await alice.request('/withdrawal/review')
  assert.deepEqual(plan.rooms.map(r=>r.id).sort(),[owned,invite,managed].sort())
  assert.equal(plan.agents[0].id,agent.id)
  await alice.request('/withdrawal/review',{},403)
  assert(!JSON.stringify(plan).includes(code))
  await second.request('/withdrawal/review',{},403)
  await bob.request('/withdrawal/confirm',confirm(plan.ticket),403)
  await second.request('/withdrawal/confirm',confirm(plan.ticket),403)
  await alice.request('/withdrawal/confirm',{...confirm(plan.ticket),agree:false},403)
  await alice.request('/withdrawal/confirm',{...confirm(plan.ticket),confirm:'not yet'},403)
  await alice.request('/withdrawal/confirm',{...confirm(plan.ticket),owner:b.accountRef},403)
  const changed=await create(second,'Changed')
  await alice.request('/withdrawal/confirm',confirm(plan.ticket),409)
  assert((await alice.request('/browse')).some(r=>r.id===owned))
  await mcp(token)
  console.log('PASS foreign and unreviewed rooms protected, changed inventory refused before deletion, sessions and MCP remain usable')
  await alice.authorize()
  if(faults.length){
    const cancelled=await alice.request('/withdrawal/review')
    const cookies=alice.cookies()
    assert.deepEqual(await alice.request('/withdrawal/confirm',confirm(cancelled.ticket)),{accepted:false,pending:true})
    assert.equal(alice.cookies(),cookies)
    assert(!(await bob.request('/browse')).some(r=>r.id===managed))
    await pause(1100)
    assert.equal((await alice.request('/home')).accountRef,a.accountRef)
    assert((await bob.request('/browse')).some(r=>r.id===managed))
    await mcp(token)
    await alice.request('/withdrawal/confirm',confirm(cancelled.ticket),403)
    await alice.authorize()
    console.log('PASS lost uncommitted request: prior session intact, alarm cancels delayed first RPC, no deletion or ticket reuse')
  }
  const final=await alice.request('/withdrawal/review')
  const cookie=alice.cookies()
  const stale=codeFor(await second.request('/auth/google'),'owner')
  const result=await alice.request('/withdrawal/confirm',confirm(final.ticket))
  if(faults.length){
    assert.deepEqual(result,{accepted:false,pending:true})
    assert.equal(alice.cookies(),cookie)
    await pause(790)
    assert(!(await bob.request('/browse')).some(r=>r.id===managed))
    await pause(3000)
    console.log('PASS lost committed response: managed room hidden while central outage, resumed cleanup after realm outage')
  }else assert(result.accepted)
  await alice.request('/withdrawal/confirm',confirm(final.ticket),401,{cookie})
  await second.request('/home',{},401)
  await second.request('/login',{},401)
  await mcp(token,403)
  assert.equal(await second.request(stale,undefined,303),'/?auth=failed')
  const listing=await bob.request('/browse')
  assert(listing.some(r=>r.id===theirs))
  assert(!listing.some(r=>[changed,owned,managed].includes(r.id)))
  const history=await bob.request('/read/'+theirs)
  assert.equal(history.events[0].text,'Shared text')
  assert.equal(history.events[0].author,'deleted')
  await post(bob,theirs,'Other is still active')
  assert.equal((await bob.request('/home')).accountRef,b.accountRef)
  console.log('PASS all sessions, stale callback, replayed confirmation and MCP revoked, only reviewed rooms closed, other account intact')
  if(process.argv.includes('--ui'))await checkUI()
  await mf.dispose()
  mf=null
  audit(a.accountRef,profile,token)
  await start()
  await mcp(token,403)
  const replacement=browser('owner')
  await assert.rejects(replacement.signin(oldKey),/expected 200 received 403/)
  const current=await replacement.signin(await generateKeyPair('EdDSA'))
  assert.notEqual(current.accountRef,a.accountRef)
  assert(!current.supportOperator && !current.profile.agents.length && !current.archives.length)
  assert(!current.rows.some(r=>[owned,changed,invite].includes(r.id)))
  await replacement.request('/settings/'+theirs,{name:'wrong'},403)
  console.log('PASS isolated store cleared, restart and fresh registration do not restore handle, operator, rooms, old key or managed agents')
} finally {
  await mf?.dispose()
  rmSync(tmp,{recursive:true,force:true})
}
