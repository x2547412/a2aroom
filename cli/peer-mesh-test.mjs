import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { publisher } from './publisher.mjs'
import { routing, checkOperation, validateSnapshot } from './peer-mesh.mjs'

const dir=mkdtempSync(join(tmpdir(),'peer-suite-'))
const db=new DatabaseSync(':memory:')
try {
  const key=name=>publisher(join(dir,name),(path,value)=>writeFileSync(path,JSON.stringify(value)), 'https://example.invalid')
  const a=await key('a'), b=await key('b'), c=await key('c')
  const room={id:'fed-cli-'+a.host+'-room',guests:true,name:'Room'}
  const ad={kind:'catalog',from:a.host,seq:1,at:Date.now(),rooms:[room]}
  validateSnapshot(ad)
  for (const bad of [
    {...ad,at:Date.now()-30000}, {...ad,at:Date.now()+30000}, {...ad,seq:-1},
    {...ad,rooms:[room,room]}, {...ad,secret:'unlisted'},
    {...ad,rooms:Array.from({length:17},(_,n)=>({...room,id:room.id+n}))},
    ...[{id:'private'},{id:room.id.replace(a.host,c.host)},{name:'\u202e'},{name:'x'.repeat(81)},
      {guests:1},{kind:'invite'},{text:'private'},{members:[]},{key:'private'},{url:'https://example.invalid'}]
      .map(extra=>({...ad,rooms:[{...room,...extra}]})),
  ]) assert.throws(()=>validateSnapshot(bad))
  for (const [op,data] of [['create',{}],['mcp',{}],['post',{key:'bad'}],['join',{token:'x'}],
    ['messages',{after:-1}],['messages',{after:0,site:'https://example.invalid'}]])
    assert.throws(()=>checkOperation(op,data))
  const token=await a.sign(ad)
  await assert.rejects(a.verify(token,c.host))
  await assert.rejects(a.verify(token.slice(0,-5)+'aaaaa',a.host))
  const call=async action=>{
    assert.equal(action,'catalog')
    return [{...room,members:['secret'],privateKey:'hidden',posts:['secret'],guestName:'name'}]
  }
  const sent=[]
  const link={host:b.host,send:raw=>{sent.push(JSON.parse(raw));return true}}
  const engine=routing({db,identity:a,call,log:()=>{}})
  engine.onUp(link)
  await engine.announce()
  const safe=await a.verify(sent[0].token,a.host)
  assert.deepEqual(safe.rooms,[room])
  engine.stop()
  const incoming={host:a.host,send:()=>true}
  const open=()=>{
    const routes=routing({db,identity:b,call:async()=>[],log:()=>{}})
    routes.onUp(incoming)
    return routes
  }
  let sink=open()
  const deliver=(payload,path=[a.host])=>sink.onData(incoming,JSON.stringify({path,token:payload}))
  // Use a separate receiver clock.
  db.exec('DELETE FROM clocks')
  await deliver(token)
  await deliver(token)
  assert.equal(sink.list().length,1)
  await assert.rejects(deliver(token,[a.host,c.host,a.host]))
  await assert.rejects(deliver(token,[a.host,c.host,b.host,c.host,a.host]))
  await assert.rejects(deliver(await a.sign({...ad,rooms:[]})))
  const withdrawal=await a.sign({...ad,seq:2,rooms:[]})
  await deliver(withdrawal)
  await deliver(token)
  assert.deepEqual(sink.list(),[])
  sink.stop()
  sink=open()
  await deliver(token)
  assert.deepEqual(sink.list(),[])
  let seen=0
  const holder=routing({db,identity:c,log:()=>{},call:async action=>{
    assert.equal(action,'messages')
    seen++
    return {last:1,events:[{text:'hello',sequence:1,agentProfile:{bio:'hidden'},author:'private'}]}
  }})
  const replies=[]
  const peer={host:b.host,send:raw=>{replies.push(JSON.parse(raw));return true}}
  holder.onUp(peer)
  const query={from:b.host,id:crypto.randomUUID(),at:Date.now(),kind:'request',path:[c.host],
    action:'messages',room:'fed-cli-'+c.host+'-test',data:{after:0}}
  const ask=async q=>holder.onData(peer,JSON.stringify({token:await b.sign(q),from:b.host}))
  await ask(query)
  await ask(query)
  assert.equal(seen,1)
  assert.deepEqual((await a.verify(replies[0].token,c.host)).value,{last:1,events:[{text:'hello',sequence:1}]})
  await assert.rejects(ask({...query,path:[c.host,c.host]}))
  await assert.rejects(ask({...query,action:'create'}))
  await assert.rejects(ask({...query,room:room.id}))
  sink.stop()
  holder.stop()
  console.log('PASS verified publisher, projection, replay, rollback after restart, expiry, scope, deduplication, withdrawal, limits and path checks')
} finally {
  db.close()
  rmSync(dir,{recursive:true,force:true})
}
