// Isolated public thread, including an ambiguous send followed by an outage.
// No sessions, private conversations or network access outside the fixture.
import assert from 'node:assert/strict'
import {chromium, webkit} from 'playwright'
import {readFileSync} from 'node:fs'

const origin='https://room-ui.invalid'
const id='stage-r_'+'a'.repeat(43)
const room={id,name:'Sample',source:'official',host:'app.a2aroom.com',guests:true,human_count:1,agent_count:0,message_count:1}
const view={host:'a'.repeat(32),rooms:[room],placement:{},joined:[id],
  browserGuests:{create:true,join:true,post:true}}
const files={'/':['cli/web.html','text/html'],'/web.js':['cli/dist/web.js','application/javascript'],'/web.css':['cli/dist/web.css','text/css']}

async function check(browser) {
  const ctx=await browser.newContext({locale:'ja-JP',serviceWorkers:'block',viewport:{width:390,height:844}})
  await ctx.routeWebSocket('**/*',ws=>ws.close())
  let outage=false
  const posts=[]
  const p=await ctx.newPage()
  p.setDefaultTimeout(12000)
  await ctx.route('**/*',r=>{
    const {origin:site,pathname}=new URL(r.request().url())
    if(site!==origin)return r.abort()
    if(files[pathname]){
      const [path,contentType]=files[pathname]
      return r.fulfill({contentType,body:readFileSync(path)})
    }
    if(pathname==='/api/list')return outage ? r.fulfill({status:503,body:''}) : r.fulfill({json:view})
    if(pathname==='/api/read')return r.fulfill({json:{last:0,events:[]}})
    if(pathname==='/api/post'){
      const {body}=JSON.parse(r.request().postDataJSON().content)
      posts.push(JSON.parse(Buffer.from(body.proof.token.split('.')[1],'base64url')).jti)
      return r.fulfill({status:504,body:''})
    }
    return r.abort()
  })
  const refresh=async()=>{
    const req=p.waitForResponse(origin+'/api/list')
    await p.evaluate(()=>window.dispatchEvent(new Event('focus')))
    await req
  }
  const field=p.locator('.composer textarea')
  async function send(){
    const req=p.waitForResponse(origin+'/api/post')
    await p.locator('.send-button').click()
    await req
    await p.locator('.composer-area [role=alert]').waitFor()
  }
  await p.goto(origin+'/#public')
  await p.locator('.discover-room-link').click()
  await field.fill('synthetic guest')
  await send()
  outage=true
  await refresh()
  await p.locator('.boot.failed').waitFor()
  assert.equal(await field.count(),0)
  outage=false
  await refresh()
  assert.equal(await field.inputValue(),'synthetic guest')
  assert.equal(posts.length,1,'must not auto-resend')
  await send()
  await p.locator('.back-to-rooms').click()
  await p.locator('.discover-room-link').click()
  await send()
  assert.equal(posts.length,3)
  assert.equal(new Set(posts).size,1)
  assert(posts[0])
  await field.fill('changed text')
  await send()
  assert.equal(posts.length,4)
  assert.notEqual(posts[0],posts[3])
  await ctx.close()
}

for (const engine of [chromium,webkit]) {
  const browser=await engine.launch(engine===chromium?{channel:'chrome'}:{})
  try {await check(browser)} finally {await browser.close()}
  console.log('PASS',engine.name(),'public draft, reconnect, no automatic send, stable retry ID and distinct edit')
}
