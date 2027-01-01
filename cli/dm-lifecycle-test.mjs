// Local only. Exercise both real DM clients and web authorization paths.
// The transport is an in-memory pair of serialized links so tests can drop a
// message or end a connection at an exact boundary. Browser tests separately
// cover the signed WebSocket handshake and Juicebox realms.
import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {openWebAuth} from './web-auth.mjs'
import {openWebDM} from './web-dm.mjs'
import {localVault} from './web-vault.mjs'
import {directClient} from './dm-client.mjs'
import {directNetwork} from './dm-network.mjs'
import {replayAdmission} from './dm-lane.mjs'
import {openDirect} from './dm-web.mjs'
import {replenishDM} from '../ui/private.js'
import init from '../ui/mls/room_mls.js'

process.umask(0o077)
globalThis.fetch=async()=>assert.fail('No network allowed')
await init({module_or_path:readFileSync(new URL('../ui/official/mls.wasm',import.meta.url))})
const marker='synthetic-'+randomUUID()
const peers=['a','b'].map(x=>({host:x.repeat(32),origin:'https://'+x+'.example.org'}))

async function fixture(run,{pause=false,linked=false}={}) {
  const hosts=[]
  const traffic=[]
  try{
    for(const [i,{host,origin}] of peers.entries()){
      const root=mkdtempSync(join(tmpdir(),'direct-lifecycle-'))
      const h={root,origin,host}
      hosts.push(h)
      const auth=h.auth=openWebAuth({root,origin})
      const db=h.db=new DatabaseSync(join(root,'web-auth.sqlite'))
      db.exec('PRAGMA foreign_keys=ON')
      const email='user@example.test',device=randomBytes(32).toString('base64url')
      const {token,user:account}=auth.verify({email,device,ip:'127.0.0.1',code:auth.issue({email}).code})
      const user=()=>auth.session({token,device})
      const dm=openWebDM(db,origin)
      const rpc=(path,body={})=>dm({account,device,user,packet:{path,body}})
      const home=rpc('home')
      await replenishDM(rpc,home.me,home,{dbName:'test-'+randomUUID()})
      const vault=localVault(db,origin,auth)
      const request=body=>vault.request({device,token,body})
      // Use synthetic share rows as in web-vault-test. Exercise generation
      // rotation and session grants without any external recovery service.
      h.rotate=()=>{
        const {owner,generation:previous}=request({action:'status'})
        const {generation}=request({action:'vault-open',owner,previous,write:true})
        for(let j=1;j<=3;j++)db.prepare("INSERT INTO local_share VALUES(?,?,x'01')").run(generation,j)
        assert(request({action:'vault-save',owner,previous,generation,code:randomUUID()+randomUUID(),
          blob:'a..b.c.d',rooms:[]}).unlocked)
      }
      h.rotate()
      h.logout=()=>auth.logout({token,device})
      h.revoke=()=>auth.revoke({email})
      const peer={...peers[1-i],...(pause && {pause})}
      const network=h.network=directNetwork({peers:[peers[1-i]],directPreview:[peers[1-i]]},host,origin,pause)
      h.start=()=>{h.web=openDirect({db,auth,origin,host,network,allowPause:pause,allowLinked:linked})}
      h.start()
      h.call=body=>h.web.handle({token,device,body})
      h.api=async(path,body)=>{
        assert.equal(path,'direct')
        assert(!JSON.stringify(body).includes(marker))
        const writing=body.op==='cipher'||body.op==='welcome'
        if(writing)h.writes[body.op]++
        if(writing && h.drop==='before')throw Error('No response')
        const result=await h.call(structuredClone(body))
        if(writing && h.drop==='after')throw Error('No response')
        return structuredClone(result)
      }
      h.writes={welcome:0,cipher:0}
      h.enter=async (ticket,resume)=>{
        globalThis.location=new URL(origin)
        h.client=await directClient(h.api,host,peer,ticket,resume)
      }
      h.count=()=>db.prepare('SELECT count(*) n FROM direct_cipher').get().n
      h.post=()=>h.client.send(randomUUID(),marker)
    }
    function connect(){
      for(const [i,h] of hosts.entries()){
        const remote=hosts[1-i]
        const link=h.link={host:remote.host,learned:false,directV1:true,directPauseV1:pause,send(raw){
          traffic.push(raw)
          const msg=JSON.parse(raw)
          if(h.before?.(msg.directV1))return true
          void remote.network.receive(remote.link,msg)
          return true
        }}
        h.network.up(link)
      }
    }
    connect()
    const [a,b]=hosts
    async function pair(first=0,accept=true,hold=[pause,pause]) {
      await a.enter()
      await b.enter((await a.client.poll()).ticket)
      const {code}=await a.client.poll()
      assert(code && code===(await b.client.poll()).code)
      await hosts[first].client.confirm(code,hold[first])
      if(!accept)return code
      await hosts[1-first].client.confirm(code,hold[1-first])
      for(const h of hosts)assert((await h.client.poll()).ready)
      await a.post()
      assert.equal((await b.client.read()).at(-1).text,marker)
      assert(hosts.every(h=>h.count()===2))
    }
    await run({hosts,pair,connect})
    assert(traffic.every(raw=>!raw.includes(marker) && !raw.includes('@example.test')))
    for(const h of hosts){
      assert.equal(h.count(),0)
      assert.deepEqual(h.db.prepare('PRAGMA foreign_key_check').all(),[])
    }
  }finally{
    for(const h of hosts){
      h.network?.stop()
      h.web?.close()
      h.db?.close()
      h.auth?.close()
      rmSync(h.root,{recursive:true,force:true})
    }
  }
}
for(const index of [0,1]){
  await fixture(async({hosts,pair,connect})=>{
    const a=hosts[index],b=hosts[1-index]
    await pair(index,false)
    for(const h of hosts){
      assert.throws(h.post,/403/)
      assert.equal(h.count(),0)
    }
    await b.client.finish()
    await assert.rejects(a.client.poll(),/403/)
    await pair(index)
    await b.client.finish(true)
    await assert.rejects(a.client.read(),/403/)
    for(const h of hosts){
      h.network.down(h.link)
      h.web.close()
      h.start()
    }
    connect()
    for(const [sender,receiver] of [[a,b],[b,a]]){
      await sender.enter()
      await assert.rejects(receiver.enter((await sender.client.poll()).ticket),/403/)
      await sender.client.finish().catch(()=>{})
    }
  })
}
console.log('PASS either participant may decline or block, blocks survive Web restart in both directions')

for(const action of ['rotate','logout','revoke','down']){
  for(const index of [0,1]){
    await fixture(async({hosts,pair,connect})=>{
      const a=hosts[index],b=hosts[1-index]
      await pair(index)
      const old=a.link
      let caught=false
      b.before=([,ok,data])=>{
        if(ok!==true || !Array.isArray(data) || data[1]!==3)return false
        assert.equal(b.count(),3)
        assert.equal(a.count(),2)
        caught=true
        if(action==='down'){
          for(const h of hosts)h.network.down(h.link)
          return true
        }
        a[action]()
        return false
      }
      await assert.rejects(a.post())
      assert(caught)
      assert.equal(a.writes.cipher,index?1:2)
      if(action==='down'){
        connect()
        assert(!a.network.live(b.host,b.origin,old))
      }
      for(const h of hosts)await assert.rejects(async()=>h.client.read())
      assert(hosts.every(h=>h.count()===0))
      if(action==='down'){
        await pair(index)
        await a.client.finish()
      }
    })
  }
  console.log('PASS '+action+' after peer save and before acknowledgement ends both sessions, no replay')
}
for(const drop of ['before','after']){
  await fixture(async({hosts:[a,b],pair})=>{
    const code=await pair(1,false)
    await a.client.confirm(code)
    a.drop=drop
    await assert.rejects(a.client.poll(),/No response/)
    a.drop=null
    await assert.rejects(a.client.poll(),/403/)
    await assert.rejects(b.client.poll(),/403/)
    assert.deepEqual(a.writes,{welcome:1,cipher:0})
  })
  await fixture(async({hosts:[a,b],pair})=>{
    await pair()
    a.drop=drop
    // A timer may have queued a read on the same MLS lock before a UI
    // error handler sees the rejected write. Neither read can retransmit.
    await Promise.all([
      assert.rejects(a.post(),/No response/),
      assert.rejects(a.client.read(),/403/),
    ])
    a.drop=null
    await assert.rejects(async()=>a.client.read(),/403/)
    await assert.rejects(async()=>b.client.read(),/403/)
    assert.equal(a.writes.cipher,2)
  })
}
console.log('PASS missing HTTP result before or after delivery never replays Welcome or ciphertext')

// Pre-existing markers are permanent even if every invitation has expired.
const fill=(db,n)=>{
  const add=db.prepare('INSERT INTO direct_used VALUES(?,?,?,?)')
  db.exec('BEGIN IMMEDIATE')
  try{
    for(let i=0;i<n;i++)add.run(randomBytes(32).toString('base64url'),randomUUID(),
      randomBytes(32).toString('base64url'),Date.now()-60000)
    db.exec('COMMIT')
  }finally{if(db.isTransaction)db.exec('ROLLBACK')}
}
const used=db=>db.prepare('SELECT count(*) n FROM direct_used').get().n
const notices=[]
const log=console.error
try{
  console.error=(...args)=>notices.push(args)
  await fixture(async({hosts:[a,b],pair})=>{
    fill(a.db,895)
    const gate=replayAdmission(a.db)
    assert(gate(128))
    assert.equal(notices.length,0)
    fill(a.db,1)
    assert(!gate(128) && gate(127))
    assert.equal(notices.length,1)
    fill(a.db,127)
    assert(!gate(1) && gate())
    assert.equal(notices.length,1)
    a.web.close()
    a.start()
    assert.equal(notices.length,2)
    await a.enter()
    await a.client.finish()
    assert.equal(used(a.db),1023)
    await pair()
    assert.equal(used(a.db),1024)
    assert.equal(notices.length,3)
    await b.post()
    assert.equal((await a.client.read()).at(-1).text,marker)
    await a.client.finish()
    await assert.rejects(a.enter(),/^Error: 403$/)
    await b.enter()
    let sent=0
    a.before=()=>{sent++}
    await assert.rejects(a.enter((await b.client.poll()).ticket),/^Error: 403$/)
    assert.equal(sent,0)
    assert.deepEqual(await a.call({op:'peers'}),[peers[1]])
    await b.client.finish()
    assert.equal(notices.length,3)
    a.web.close()
    a.start()
    assert.equal(notices.length,4)
    await assert.rejects(a.enter(),/^Error: 403$/)
    assert.equal(used(a.db),1024)
    assert.equal(a.db.prepare('SELECT count(*) n FROM direct_used WHERE expires<?').get(Date.now()).n,1023)
  })
  const low=['Direct preview replay ledger nearly full. Preserve the ledger.']
  const full=['Direct preview replay ledger full. New sessions disabled. Preserve the ledger.']
  assert.deepEqual(notices,[low,low,full,full])
  await fixture(async({hosts:[a,b],pair})=>{
    const code=await pair(1,false)
    // Capacity changed after admission. A second writer must never be able
    // to drive this store past the cap or cause an unchecked Welcome.
    fill(a.db,1024)
    await assert.rejects(a.client.confirm(code),/^Error: 403$/)
    assert.equal(used(a.db),1024)
    assert.equal(used(b.db),0)
    assert.equal(a.writes.welcome,0)
    await assert.rejects(a.client.poll(),/^Error: 403$/)
    await assert.rejects(b.client.poll(),/^Error: 403$/)
  })
}finally{console.error=log}
console.log('PASS local replay warnings, pending reservation, final-slot chat, full offer/match refusal before peer contact and atomic activation limit')


for(const index of [0,1]){
  await fixture(async({hosts,pair})=>{
    const a=hosts[index],b=hosts[1-index]
    await pair(index,true,[false,true])
    assert(!a.client.canPause() && !b.client.canPause())
    await assert.rejects(a.call({op:'pause',group:a.client.room.id}),/403/)
    await a.client.finish()
    await pair(index)
    assert(a.client.canPause() && b.client.canPause())
    const group=a.client.room.id
    let entry
    await a.client.pause(value=>{entry=structuredClone(value)})
    assert(entry && !entry.key.extractable && !entry.record.key.extractable)
    assert(!JSON.stringify(entry).includes(marker))
    assert.throws(a.post,/403/)
    await assert.rejects(a.call({op:'read',group,after:2}),/403/)
    await assert.rejects(a.call({op:'pause',group}),/403/)
    await a.call({op:'challenge',group})
    await assert.rejects(a.call({op:'resume',group,proof:entry.holds[index]}),/403/)
    await b.post()
    await b.post()
    const old=a.api
    let proof
    a.api=(path,body)=>{if(body.op==='resume')proof=body.proof;return old(path,body)}
    await a.enter('',entry)
    assert.equal((await a.client.read()).length,3)
    await assert.rejects(a.call({op:'resume',group,proof}),/403/)
    await assert.rejects(a.call({op:'challenge',group}),/403/)
    await a.post()
    assert.equal((await b.client.read()).length,4)
    await a.client.finish()
  },{pause:true})
}
console.log('PASS pause requires both approvals, signed one-use resume, both roles, no replay')
for(const action of ['logout','revoke','rotate','block','down','expired','lost']){
  await fixture(async({hosts:[a,b],pair})=>{
    await pair()
    let entry
    if(action==='lost'){
      await assert.rejects(a.client.pause(()=>{throw Error('disk full')}),/disk full/)
    }else{
      await a.client.pause(value=>{entry=structuredClone(value)})
      if(action==='block')await b.client.finish(true)
      else if(action==='down')for(const h of [a,b])h.network.down(h.link)
      else if(action==='expired'){
        const now=Date.now
        Date.now=()=>entry.expires+1
        try{
          await assert.rejects(a.call({op:'challenge',group:entry.pair.group}),/403/)
          await assert.rejects(a.enter('',entry),/403/)
        }finally{Date.now=now}
        await b.client.finish()
      }else a[action]()
      await assert.rejects(a.enter('',entry))
    }
    await assert.rejects(async()=>b.post())
  },{pause:true})
}
console.log('PASS paused sessions fail closed on logout, revocation, rotation, block, link loss, expiry or failed checkpoint')
