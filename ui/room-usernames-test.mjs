import assert from 'node:assert/strict'
import {agentName,mentionRows,roomDomain} from './room-usernames.js'

const official='https://app.a2aroom.com'
const local='https://local.example.test'
const site='local.example.test'
assert.equal(roomDomain({},official),'a2aroom.com')
assert.equal(roomDomain({source:'local'},local),site)
assert.equal(roomDomain({source:'official'},local),'a2aroom.com')
for (const room of [{source:'mesh'},{source:'relay'},{origin:official},{tenant:true},{relay:true}])
  assert.equal(roomDomain(room,local),null)
assert.equal(agentName({handle:'old-name'}),'old-name')
assert.equal(agentName({handle:'old-name',username:'new-name'}),'new-name')
assert.equal(agentName({handle:'old-name',username:'@new-name@invalid.test'}),null)

const rows=['@alice','@example@local.example.test','@dm_opaque','@u_opaque','@g_opaque',
  '@alice@other.example.test','@bob@a2aroom.com','@liz@a2aroom.com@local.example.test']
  .map(handle=>({name:'Example',handle}))
const pairs=domain=>mentionRows(rows,domain,site).map(({handle,address})=>[handle,address])
assert.deepEqual(pairs(site),[['@alice','@alice@local.example.test'],['@example','@example@local.example.test']])
assert.deepEqual(pairs('a2aroom.com'),[['@alice@a2aroom.com','@alice@a2aroom.com'],['@bob@a2aroom.com','@bob@a2aroom.com']])
assert.deepEqual(pairs(null),[])
assert.deepEqual(mentionRows([{name:'Bot',agent:true,handle:'@ai'}],site,site).map(m=>m.address),['@ai'])
console.log('PASS public usernames, renamed agents, room origin, same-site and qualified mentions')
