// Genuine OpenMLS group joins, fixture-only identities, no network or server.
// The independent web adapter must reject a roster mismatch before persisting
// or showing any data, even when the transport lists the expected two devices.
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import 'fake-indexeddb/auto'
import {openDB} from 'idb'
import {independentDM,eraseIndependentDM} from './web-dm-client.mjs'
import init,{mls} from '../ui/mls/room_mls.js'

globalThis.fetch=async()=>{throw Error('Network not allowed')}
globalThis.location=new URL('https://dm.example.test')
globalThis.window=Object.assign(new EventTarget(),{isSecureContext:true,crypto,indexedDB})
await init({module_or_path:readFileSync(new URL('../ui/official/mls.wasm',import.meta.url))})
const leaf=()=> 'w_'+randomBytes(32).toString('base64url')
const handle=()=> '@dm_'+randomBytes(18).toString('base64url')
const account=randomUUID(),session=randomUUID(),me=leaf(),initiator=leaf()
const home={enabled:false,me,dmHandle:handle(),address:'@member@dm.example.test',rows:[],blocked:[],blockedAddresses:{},dmStock:{remaining:1,version:randomUUID()}}
let packageInfo,welcome
const api=async(op,{path,body},anonymous,proof)=>{
  assert(op==='dm' && !anonymous && proof===session)
  if(path==='home')return structuredClone(home)
  if(path==='stock'){
    packageInfo=body.keys[0]
    home.enabled=true
    home.dmStock=null
    return true
  }
  assert.equal(path,'read/'+home.rows[0].id)
  assert.equal(body.after,0)
  return {kind:'dm',last:1,members:[initiator,me],events:[
    {action:'approve',author:initiator,device:me,sequence:1,welcome}
  ]}
}
const client=independentDM(api,account,session,()=>assert.fail('Unexpected lock'))
await client.enable()
const row={id:randomUUID(),self:me,owner:false,target:me,kind:'dm',partner:handle(),partnerAddress:'@sender@dm.example.test',members:[initiator,me],
  pending:[],timelineVersion:1,last:0,intro:{id:packageInfo.id,waiting:true}}
home.rows.push(row)
await client.home()

function invite(additional) {
  const operation=(name,state,request)=>JSON.parse(mls(name,packageInfo.id,state,JSON.stringify(request)))
  let [,snapshot]=operation('owner','',{op:'status'})
  if(additional){
    const device=leaf()
    const [{data}]=operation(device,'',{op:'package'})
    ;[,snapshot]=operation('owner',snapshot,{op:'approve',device,data})
  }
  const [added,updated]=operation('owner',snapshot,{op:'approve',device:me,data:packageInfo.package})
  assert.equal(operation('owner',updated,{op:'status'})[0].memberCount,additional?3:2)
  return added.welcome
}
welcome=invite(true)
await assert.rejects(client.open(row),e=>e.message==='403')
const db=await openDB(client.storage.dbName)
assert(!(await db.get('states',me+':'+row.id)))
assert(await db.get('states',me+':'+row.intro.id))
welcome=invite(false)
assert.deepEqual(await client.open(row),[])
assert(await db.get('states',me+':'+row.id))
const valid={owner:{public:'first'},[me]:{public:'second'}}
const verify=(members,memberCount,active=true)=>client.storage.verifyDMGroup(row,{active,members,memberCount})
assert.throws(()=>verify(valid,3),/403/)
assert.throws(()=>verify(valid,undefined),/403/)
assert.throws(()=>verify(valid,2,false),/403/)
assert.throws(()=>verify({owner:valid.owner,[leaf()]:valid[me]},2),/403/)
assert.throws(()=>verify({owner:valid.owner,[me]:valid.owner},2),/403/)
client.stop()
// A tab holding a DB open must produce a cleanup warning instead of leaving
// the account-deletion screen pending indefinitely.
await assert.rejects(eraseIndependentDM(account),e=>e.message==='409')
db.close()
await eraseIndependentDM(account)
assert(!(await indexedDB.databases()).some(d=>d.name===client.storage.dbName))
console.log('PASS independent DM: real three-leaf Welcome rejected, two accepted, stale status rejected and blocked deletion signaled')
