// Standalone, in-memory framing tests. No peer sockets, host state or keys.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mock} from 'node:test'
import {hash} from './replica-store.mjs'

// Load the promise timer binding *after* enabling the deterministic clock.
mock.timers.enable({apis:['setTimeout']})
const {moveChannel}=await import('./replica-transfer-wire.mjs')
const tick=async(ms=18)=>{mock.timers.tick(ms);await new Promise(setImmediate)}
const block=40960,limit=12*1024*1024,scope=hash('test-move'),json=JSON.stringify
const id=randomUUID(),other=randomUUID()
const frame=parts=>json({moveV1:parts})
const ack=(id,op,index=0)=>[scope,'ack',id,op,index]
function chunks(id,op,bytes){
  const sum=hash(bytes)
  return Array.from({length:Math.ceil(bytes.length/block)},(_,index)=>
    [scope,'chunk',id,op,index,bytes.length,sum,bytes.subarray(index*block,(index+1)*block).toString('base64url')])
}
const body=(id,op,value)=>chunks(id,op,Buffer.from(json(value)))
const [simple]=body(id,'snapshot',null)
function connection({caller=false,allowed=()=>true,handle=()=>null}={}){
  const link={replicasV1:true,learned:false,alive:true,closed:0,sent:[],calls:[],
    send(raw){this.sent.push(JSON.parse(raw).moveV1);return true},
    close(){this.closed++}}
  const handler=caller?null:(op,value)=>{link.calls.push(op);return handle(op,value)}
  const channel=moveChannel({link,scope,allowed,handler,live:()=>link.alive})
  return Object.assign(link,channel,{feed:parts=>channel.receive(frame(parts))})
}
function refused(parts,options={},before=[]){
  const link=connection(options)
  for(const part of before)link.feed(part)
  assert.equal(link.closed,0)
  const count=link.sent.length
  if(Array.isArray(parts))link.feed(parts)
  else link.receive(parts)
  assert.equal(link.closed,1)
  link.feed(simple)
  assert.equal(link.closed,1)
  assert.equal(link.sent.length,count)
  assert.deepEqual(link.calls,[])
}

try{
  const text='a'.repeat(block-2)+'猫'
  const caller=connection({caller:true})
  const server=connection({handle(op,value){
    if(op==='prepare')throw Error('private handler details')
    assert.equal(value,text)
    return 'b'.repeat(block-9) // [true,"..."] fits one exact final block.
  }})
  const result=caller.request('attest',text)
  await assert.rejects(caller.request('snapshot',null),/403/)
  await assert.rejects(server.request('snapshot',null),/503/)
  await tick()
  const rid=caller.sent[0][2]
  for(const piece of body(rid,'attest',text)){
    assert.deepEqual(caller.sent,[piece])
    server.feed(caller.sent.shift())
    assert.deepEqual(server.sent,[ack(rid,'attest',piece[4])])
    caller.feed(server.sent.shift())
    await tick()
  }
  await tick()
  assert.equal(server.sent[0][5],block)
  caller.feed(server.sent.shift())
  assert.equal(await result,'b'.repeat(block-9))
  server.feed(caller.sent.shift())
  const denied=assert.rejects(caller.request('prepare',null),/^Error: 409$/)
  await tick()
  server.feed(caller.sent.shift())
  caller.feed(server.sent.shift())
  await tick(0)
  await tick()
  assert.equal(Buffer.from(server.sent[0][7],'base64url').toString(),'[false,null]')
  caller.feed(server.sent.shift())
  server.feed(caller.sent.shift())
  await denied
  assert.deepEqual(server.calls,['attest','prepare'])
  await tick(60001)
  assert.equal(server.closed+caller.closed,0)
  server.feed(body(rid,'attest',text)[0])
  assert.equal(server.closed,1)
  caller.stop()
  console.log('PASS ordered split UTF-8, exact block reply, stop-and-wait, role checks, failure redaction and completed ID replay')

  for(const bad of ['','{}','[1]',json({moveV1:simple,extra:true}),' '.repeat(56001),[...simple,0],ack(id,'snapshot')])refused(bad)
  for(const [i,v] of [[0,'wrong'],[1,'other'],[2,'bad-id'],[3,'delete'],[4,-1],[4,.5],[4,1],
    [5,0],[5,3],[5,5],[5,129],[6,hash('wrong')],[6,'short'],[7,simple[7]+'=']])refused(simple.with(i,v))
  for(const raw of [Buffer.from([255]),Buffer.from('bad'),Buffer.from(' null'),Buffer.from('{"x":1,"x":2}')])
    refused(chunks(id,'snapshot',raw)[0])
  refused(simple,{allowed:()=>false})
  refused(simple,{caller:true})
  for(const bad of [{learned:true},{replicasV1:false},{alive:false}]){
    const server=Object.assign(connection(),bad),client=Object.assign(connection({caller:true}),bad)
    server.feed(simple)
    assert.equal(server.closed,1)
    await assert.rejects(client.request('snapshot',null),/503/)
    assert.equal(client.sent.length,0)
    client.stop()
  }
  const [first,last]=body(id,'stage',text)
  refused(last)
  for(const bad of [first,simple,last.with(0,'foreign'),last.with(2,other),last.with(3,'attest'),
    last.with(5,last[5]+1),last.with(6,hash('different')),last.with(7,Buffer.from('xyz').toString('base64url'))])
    refused(bad,{},[first])
  const pausing=connection()
  pausing.feed(simple)
  pausing.feed(simple)
  await tick(0)
  assert.equal(pausing.closed,1)
  assert.deepEqual(pausing.calls,[])
  console.log('PASS untrusted links, malformed frames, unauthorized methods, partial replay, interleaving, altered bytes and noncanonical JSON')

  for(const bad of ['early','duplicate','index','id','op','reply','invalid','scope','oversize']){
    const c=connection({caller:true})
    const pending=assert.rejects(c.request('accept',text),/503/)
    await tick()
    const job=c.sent[0][2]
    const a=ack(job,'accept')
    const reply=body(job,'accept',[true,null])[0]
    if(bad==='early')c.feed(reply)
    if(bad==='duplicate'){c.feed(a);c.feed(a)}
    if(bad==='index')c.feed(a.with(4,1))
    if(bad==='id')c.feed(a.with(2,id))
    if(bad==='op')c.feed(a.with(3,'stage'))
    if(bad==='scope')c.feed(a.with(0,'wrong'))
    if(bad==='reply'){c.feed(a);c.feed(ack(job,'accept',1))}
    if(bad==='invalid'||bad==='oversize'){
      c.feed(a)
      await tick()
      c.feed(ack(job,'accept',1))
      c.feed(body(job,'accept',bad==='invalid'?[1,null]:[true,'a'.repeat(128)])[0])
    }
    assert.equal(c.closed,1,bad)
    await pending
    await tick()
    // No ACK may be sent for a malformed or oversized final reply.
    assert.equal(c.sent.length,bad==='invalid'||bad==='oversize'?2:1,bad)
  }
  // A pin, active binding or send path can disappear during the pacing delay.
  for(const change of [{alive:false},{learned:true},{replicasV1:false},{send:()=>false}]){
    const c=connection({caller:true})
    const lost=assert.rejects(c.request('snapshot',null),/503/)
    Object.assign(c,change)
    await tick()
    await lost
    assert.equal(c.closed,1)
    assert.equal(c.sent.length,0)
  }
  const pending=connection({caller:true})
  const stopped=assert.rejects(pending.request('snapshot',null),/503/)
  pending.stop()
  await stopped
  await tick()
  assert.equal(pending.sent.length,0)
  const slow=connection(),late=connection({caller:true})
  slow.feed(first)
  const expired=assert.rejects(late.request('snapshot',null),/503/)
  await tick(59999)
  assert.equal(slow.closed+late.closed,0)
  await tick(1)
  await expired
  assert.equal(slow.closed,1)
  assert.equal(late.closed,1)
  slow.feed(last)
  assert.equal(slow.calls.length,0)
  console.log('PASS early replies, ACK order and binding, invalid reply shapes, stop and timeout cleanup')

  const limited=connection({caller:true})
  for(const [op,max] of Object.entries({snapshot:128,attest:limit,prepare:1048576,freeze:4096,stage:limit,accept:1048576}))
    await assert.rejects(limited.request(op,'a'.repeat(max-1)),/413/)
  assert.equal(limited.sent.length,0)
  limited.stop()
  const largeReply=connection({handle:()=> 'x'.repeat(120)}) // [true,"..."] is 129 bytes.
  largeReply.feed(body(id,'accept',null)[0])
  await tick(0)
  assert.equal(largeReply.closed,1)
  assert.deepEqual(largeReply.sent,[ack(id,'accept')])
  const many=connection()
  for(let i=0;i<20;i++){
    const key=randomUUID()
    many.feed(simple.with(2,key))
    await tick(0)
    await tick()
    many.feed(ack(key,'snapshot'))
    assert.equal(many.closed,0)
  }
  many.feed(simple)
  assert.equal(many.closed,1)
  assert.equal(many.calls.length,20)
  const volume=connection()
  const maxParts=body(id,'stage','a'.repeat(limit-2))
  let bytes=0
  for(let i=0;i<4;i++){
    const key=randomUUID()
    for(const part of maxParts){
      const raw=frame(part.with(2,key))
      bytes+=Buffer.byteLength(raw)
      volume.receive(raw)
      assert.equal(volume.closed,Number(bytes>64*1024*1024))
      if(volume.closed)break
    }
    if(volume.closed)break
    await tick(0)
    await tick()
    const raw=frame(ack(key,'stage'))
    bytes+=Buffer.byteLength(raw)
    volume.receive(raw)
  }
  assert.equal(volume.closed,1)
  assert.equal(volume.calls.length,3)
  console.log('PASS operation byte caps, 20-ID limit and cumulative 64 MiB inbound ceiling')
}finally{mock.timers.reset()}
