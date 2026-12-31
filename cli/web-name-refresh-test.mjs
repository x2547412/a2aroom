// Reproduce a first visit after the previous proof expired, without DNS traffic.
import assert from 'node:assert/strict'
import {webDomains} from './web-domains.mjs'
import {directory} from './web-directory.mjs'

const real=Date.now
const host='a'.repeat(32), name='chat.example.com'
const cfg={publishDomain:true,origin:'https://'+name}
const row={id:'fed-cli-'+host+'-lounge',name:'Lounge'}
let t=real(), count=0, finish
Date.now=()=>t
try {
  const resolver=webDomains(cfg,host,async (who,domain)=>{
    assert.equal(who,host)
    assert.equal(domain,name)
    count++
    return new Promise(r=>{finish=r})
  })
  const list=directory({host},()=>[row],()=>[],resolver)
  const success=()=>finish({name,until:t+300000})
  const warm=resolver.refresh()
  success()
  await warm
  for(const elapsed of [282000,300050]) {
    if(elapsed===282000) {
      t+=elapsed
      assert.equal((await list.catalog())[0].domain,name)
      assert.equal(count,1)
      t+=18050
    } else t+=elapsed
    const calls=Array.from({length:5},()=>list.catalog())
    assert.equal((await list.catalog(row.id))[0].id,row.id)
    assert.equal(resolver.local(),null)
    assert.equal(count,elapsed===282000 ? 2 : 3)
    if(elapsed===282000)success()
    else finish(null)
    for (const rows of await Promise.all(calls))
      assert.equal(rows[0].domain,elapsed===282000 ? name : undefined)
  }
  assert.equal((await list.catalog())[0].domain,undefined)
  assert.equal(count,3)
  t+=30001
  const recovery=resolver.forListing()
  success()
  assert.equal((await recovery).name,name)
  t+=260000
  assert.equal((await resolver.forListing()).name,name)
  assert.equal(count,5)
  success()
  await resolver.refresh()
  assert.equal(await webDomains({},host).forListing(),null)
  console.log('PASS missed renewal window, concurrent list coalescing, no stale proof, cooldown, recovery, nonblocking reads')
} finally {Date.now=real}
