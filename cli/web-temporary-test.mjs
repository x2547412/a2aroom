// Exercise the actual IndexedDB transactions and Web Locks across tabs.
// Synthetic offline origin, two different sign-ins in one browser profile.
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {chromium,webkit} from 'playwright'

const {outputFiles}=await build({entryPoints:['cli/web-client.mjs'],bundle:true,
  platform:'browser',format:'iife',globalName:'temporary',write:false})
const url='https://temporary.example.test/'
for(const engine of [chromium,webkit]){
  const browser=engine===webkit?await webkit.launch():await chromium.launch({channel:'chrome',
    args:['--host-resolver-rules=MAP * ~NOTFOUND','--disable-background-networking']})
  try{
    const context=await browser.newContext({offline:true,serviceWorkers:'block'})
    await context.route('**/*',route=>route.request().url()===url
      ?route.fulfill({status:200,contentType:'text/html',body:'<!DOCTYPE html><title>Local test</title>'}):route.abort())
    const tabs=await Promise.all([context.newPage(),context.newPage()])
    for(const p of tabs){
      await p.goto(url)
      await p.addScriptTag({content:outputFiles[0].text})
      await p.evaluate(()=>{
        window.v=temporary.pausedChat('demo','new')
        window.old=temporary.pausedChat('demo','old')
        window.save=(vault,checkpoint)=>vault.save({checkpoint,expires:Date.now()+180000,pair:{group:'g'}})
      })
    }
    const [a,b]=tabs
    await a.evaluate(()=>save(v,'check1'))
    assert.equal(await b.evaluate(()=>old.pending()),undefined)
    assert.equal(await b.evaluate(()=>old.consume('check1')),undefined)
    await b.evaluate(()=>temporary.pruneTemporary('demo','old',true))
    assert.equal((await a.evaluate(()=>v.pending())).checkpoint,'check1')
    const won=await Promise.all(tabs.map(p=>p.evaluate(async()=>{
      try{
        return await v.transition('check1',async(_,commit)=>{
          await new Promise(resolve=>setTimeout(resolve,100))
          await commit()
          return true
        })
      }catch(e){if(e.message==='403')return false;throw e}
    })))
    assert.equal(won.filter(Boolean).length,1)
    assert.equal(await a.evaluate(()=>v.pending()),undefined)
    console.log('PASS',engine.name(),'stale account session, concurrent tabs, exactly one commit')
    await b.evaluate(()=>save(v,'check2'))
    const test=await a.evaluate(async()=>{
      try{await v.transition('check2',async()=>{throw new TypeError('Offline')})}
      catch(e){if(!e.retryPause)throw e}
      const record=await v.pending()
      const db=await new Promise((ok,fail)=>{
        const request=indexedDB.open('independent-web')
        request.onsuccess=()=>ok(request.result)
        request.onerror=()=>fail(request.error)
      })
      try{
        const first=db.transaction('keys','readwrite')
        const write=first.objectStore('keys')
        for(const key of ['replica-owner:stay','replica-pending:stay','visit:expired','visit-pending:expired','direct-paused:expired'])
          write.add({session:'x',until:Date.now()-500},['another',key])
        write.add({until:Date.now()+60000},['another','visit:current'])
        await new Promise((ok,fail)=>{first.oncomplete=ok;first.onabort=fail})
        await temporary.pruneTemporary()
        await temporary.pruneTemporary('demo','new',true)
        const req=db.transaction('keys').objectStore('keys').getAllKeys()
        const keys=await new Promise((ok,fail)=>{req.onsuccess=()=>ok(req.result);req.onerror=fail})
        return {record:record.checkpoint,keys:keys.map(k=>k[1])}
      }finally{db.close()}
    })
    assert.deepEqual(test,{record:'check2',keys:['replica-owner:stay','replica-pending:stay','visit:current']})
    console.log('PASS',engine.name(),'interrupted request retained, sign-out and expired slots cleared, unrelated state preserved')
  }finally{await browser.close()}
}
