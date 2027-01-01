import assert from 'node:assert/strict'
import {writeFileSync,rmSync,mkdtempSync} from 'node:fs'
import {readConfig} from './peer-mesh.mjs'
import {directory,publicFields} from './web-directory.mjs'
import {productionSite} from './link.mjs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const root=mkdtempSync(join(tmpdir(),'directory-'))
try {
  const config=cfg=>{
    writeFileSync(root+'/mesh',JSON.stringify(cfg))
    return readConfig(root+'/mesh')
  }
  assert.deepEqual(config({official:true,peers:[]}),{official:true,peers:[]})
  for (const bad of [{official:false},{},{official:1},{official:true,listen:8725},{official:true,endpoint:'https://example.invalid'}])
    assert.throws(()=>config({...bad,peers:[]}))
  assert(!config({official:false,peers:[{host:'a'.repeat(32),url:'wss://mesh.example.test/peer-v1'}]}).official)
} finally {rmSync(root,{recursive:true,force:true})}
const a='a'.repeat(32),b='b'.repeat(32)
const local={id:'fed-cli-'+a+'-lounge',name:'Lounge',guests:true}
const mesh={id:'fed-cli-'+b+'-pinned',name:'Pinned',guests:true}
const native={id:'r_'+'A'.repeat(43),name:'Hosted',guests:true}
const id='stage-'+native.id
const read=()=>[local], peers=()=>[mesh]
const opts={production:true,host:a,mesh:true}
let calls=0,down=false,page=null
const before=globalThis.fetch
globalThis.fetch=async(url,req)=>{
  ++calls
  assert.equal(req.redirect,'error')
  assert.equal(req.credentials,'omit')
  const {origin,pathname:path}=new URL(url)
  assert.equal(origin,productionSite)
  assert.deepEqual(Object.keys(req.headers).sort(),['content-type','origin','x-room-ui'])
  assert.equal(req.body,'{}')
  if(down)throw Error('official offline')
  if(path==='/browse')return Response.json([native,{...native,id:'r_'+'C'.repeat(43),kind:'dm'},
    {...native,id:'r_'+'D'.repeat(43),listed:false},{...native,id:'not-a-room'}])
  if(path==='/federation/list')return Response.json([local,mesh].map(r=>({...r,name:'Relay duplicate',relay:true,transportId:r.id})))
  assert.equal(path,'/browse/'+native.id+'/0')
  if(page) return Response.json(page)
  return Response.json({last:1,events:[{sequence:1,text:'あ'.repeat(8192),profile:{email:'hidden@example.test'}}]})
}
try {
  for(const h of [opts,{...opts,official:false},{...opts,official:true,production:false}]){
    const rows=await directory(h,read,peers).catalog()
    assert.deepEqual(rows.map(r=>r.source),['local','mesh'])
  }
  const on=()=>directory({...opts,official:true},read,peers)
  const live=on()
  assert.equal((await live.catalog(mesh.id))[0].source,'mesh')
  assert.equal(calls,0)
  const [first,second]=await Promise.all([live.catalog(),live.catalog()])
  assert.equal(calls,2)
  assert.deepEqual(first,second)
  assert.deepEqual(first.map(r=>r.source),['local','mesh','official'])
  assert.equal(first[1].name,'Pinned')
  assert.equal(first[2].id,id)
  const stats = {human_count:5,agent_count:2,message_count:10,lastPostAt:100}
  const extra = {tags:['topic'],description:'Description'}
  Object.assign(native,stats,extra,{members:['hidden'],privateKey:'forbidden',session:'secret'})
  const listing = await directory({...opts,official:true},()=>[{...local,...stats}],()=>[{...mesh,...stats}]).catalog()
  assert.deepEqual(listing[0],{...first[0],...stats})
  assert.deepEqual(listing[1],first[1])
  assert.deepEqual(listing[2],{...first[2],...stats,...extra})
  Object.assign(native,{human_count:-1, tags:['in\u0000valid'],description:'x'.repeat(501)})
  assert.deepEqual((await on().catalog())[2],{...first[2],lastPostAt:100})
  const result=await live.invoke(first[2],'messages',{after:0})
  assert.deepEqual(result.events,[{sequence:1,text:'あ'.repeat(8192)}])
  const agentProfile={name:'Example',handle:'first-name',username:'Current-Name',private:'ignored'}
  page={last:1,events:[{sequence:1,text:'hello',agentProfile}]}
  const profile=(await live.invoke(first[2],'messages',{after:0})).events[0].agentProfile
  assert.deepEqual(profile,{name:'Example',handle:'first-name',username:'current-name'})
  assert.equal(publicFields({agentProfile}).agentProfile.username,undefined)
  page.events[0].agentProfile.username='other@forged.test'
  assert.equal((await live.invoke(first[2],'messages',{after:0})).events[0].agentProfile,undefined)
  for (const text of ['声'.repeat(8192),'[添付]'+'c'.repeat(77996)]) {
    page={last:100,events:Array.from({length:100},(_,i)=>({sequence:i+1,text}))}
    const many=await live.invoke(first[2],'messages',{after:0})
    assert.equal(many.events.length,100)
    assert.equal(many.events[99].text,text)
  }
  page={...page,oversized:' '.repeat(3*1024*1024)}
  await assert.rejects(live.invoke(first[2],'messages',{after:0}),{status:502})
  page=null
  const reads=await Promise.allSettled(Array.from({length:4},()=>live.invoke(first[2],'messages',{after:0})))
  assert.deepEqual(reads.map(r=>r.reason?.status),[undefined,undefined,undefined,429])
  assert.equal((await live.invoke(first[2],'messages',{after:0})).last,1)
  console.log('PASS 100 Japanese posts, 100 attachment records, maximum decoded bytes, concurrent read quota and recovery')
  down=true
  const isolated=on()
  assert.deepEqual((await isolated.catalog()).map(r=>r.source),['local','mesh'])
  const count=calls
  assert.equal((await isolated.catalog(mesh.id))[0].source,'mesh')
  assert.equal(calls,count)
  console.log('PASS explicit opt-in, no implicit egress, mesh preference, dedup, official unavailable, private rows excluded, long public text')
} finally {globalThis.fetch=before}
