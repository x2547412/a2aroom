// Portable binary interop with two independent, disposable homes. The caller
// supplies the verified previous executable. Never inspect an operator profile.
import assert from 'node:assert/strict'
import {execFile,spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdirSync,mkdtempSync,symlinkSync,writeFileSync,rmSync} from 'node:fs'
import net from 'node:net'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {createInterface} from 'node:readline'
import {setTimeout as sleep} from 'node:timers/promises'
import {promisify} from 'node:util'
process.umask(0o077)
const old=resolve(process.env.OLD_CLI),next=resolve(process.env.CLI_BIN)
assert.notEqual(old,next)
const tmp=mkdtempSync(join(tmpdir(),'peer-mixed-'))
const exec=promisify(execFile)
const nodes=[]
async function make(name){
  const root=join(tmp,name),home=join(root,'.a2aroom-next'),runtime=join(home,'runtime')
  mkdirSync(runtime,{recursive:true})
  symlinkSync(resolve('node_modules'),join(runtime,'node_modules'))
  const env={HOME:root,A2AROOM_HOME:home,PATH:process.env.PATH,TMPDIR:tmp}
  const n={env,binary:old,file:join(root,'mesh.json')}
  n.cli=async(...args)=>{
    const {stdout}=await exec(n.binary,['cli','--json',...args],{env,timeout:20000})
    return JSON.parse(stdout)
  }
  n.host=(await n.cli('host-id')).host
  nodes.push(n)
  return n
}
async function start(n,bin,config){
  n.binary=bin
  assert.equal((await n.cli('host-id')).host,n.host)
  writeFileSync(n.file,JSON.stringify({official:false,...config}))
  const proc=n.proc=spawn(bin,['cli','--json','host','--production','--mesh',n.file],
    {env:n.env,stdio:['ignore','pipe','ignore']})
  const lines=createInterface({input:proc.stdout})
  n.exit=once(proc,'exit')
  const [first]=await Promise.race([once(lines,'line',{signal:AbortSignal.timeout(20000)}),
    n.exit.then(()=>{throw Error('Premature host exit')})])
  const result=JSON.parse(first)
  assert(result.ready && result.host===n.host && result.directory===null)
}
async function stop(n){
  if(n.proc?.exitCode===null && !n.proc.signalCode){
    n.proc.kill('SIGTERM')
    const [code,signal]=await n.exit
    assert(code===0 || code===143 || signal==='SIGTERM')
  }
  n.proc=null
}
async function waitForRoom(n,id){
  for(let i=0;i<20;i++){
    if((await n.cli('catalog')).some(x=>x.id===id))return
    await sleep(400)
  }
  throw Error('Room did not arrive')
}
try{
  const a=await make('one'),b=await make('two')
  const server=net.createServer().listen(0,'127.0.0.1')
  await once(server,'listening')
  const listen=server.address().port
  await new Promise(done=>server.close(done))
  let room,other,last=0
  const texts=[]
  for(const [left,right] of [[old,old],[next,old],[old,next],[next,next]]){
    await start(a,left,{listen,peers:[{host:b.host}]})
    await start(b,right,{peers:[{host:a.host,url:'ws://127.0.0.1:'+listen+'/peer-v1'}]})
    if(!room){
      room=(await a.cli('create-public','lounge','Lounge')).id
      other=(await b.cli('create-public','harbor','Harbor')).id
    }
    await Promise.all([waitForRoom(b,room),waitForRoom(a,other)])
    if(!texts.length){
      await b.cli('discover',room)
      await a.cli('discover',other)
    }
    const messages=async(n,id)=>(await n.cli('read',id)).map(m=>m.text)
    assert.deepEqual(await messages(b,room),texts)
    assert.deepEqual(await messages(a,other),texts)
    await sleep(Math.max(0,last+5300-Date.now()))
    const text='fixture '+(texts.length+1)
    await b.cli('post',room,text)
    await a.cli('post',other,text)
    last=Date.now()
    texts.push(text)
    assert.deepEqual(await messages(a,room),texts)
    assert.deepEqual(await messages(b,other),texts)
    for(const n of nodes)await stop(n)
    console.log('PASS pinned hosts',left===old?'old':'preview',right===old?'old':'preview',
      'no official directory, same identities, rooms, joins, history and posts both ways')
  }
}finally{
  for(const n of nodes)await stop(n)
  rmSync(tmp,{recursive:true,force:true})
}
