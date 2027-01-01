// Offline transport. Hold every slot while teardown attempts a best-effort
// notification, just as the session expiry sweep does.
import assert from 'node:assert/strict'
import {directNetwork} from './dm-network.mjs'

const peer={host:'b'.repeat(32),origin:'https://b.example.org'}
const network=directNetwork({peers:[peer],directPreview:[peer]},'a'.repeat(32),'https://a.example.org')
const frames=[]
const link={host:peer.host,learned:false,directV1:true,send(raw){
  frames.push(JSON.parse(raw).directV1)
  return true
}}
network.up(link)
try{
  const pending=Array.from({length:32},()=>network.request(link,'message',{}))
  const settled=Promise.allSettled(pending)
  const notify=()=>network.request(link,'end',{}).catch(e=>e.message)
  assert.equal(await notify(),'403')
  assert.equal(frames.length,32)
  await network.receive(link,{directV1:[frames[0][0],true,'receipt']})
  assert.equal(await pending[0],'receipt')
  const next=notify()
  assert.equal(frames.length,33)
  await network.receive(link,{directV1:[frames[32][0],true,true]})
  assert.equal(await next,true)
  network.down(link)
  const results=await settled
  assert.equal(results.filter(r=>r.status==='rejected').length,31)
  assert.equal(await notify(),'403')
  console.log('PASS saturated and closed links reject notifications asynchronously, pending and later replies preserved')
}finally{network.stop()}
