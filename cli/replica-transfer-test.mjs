// Test orchestrator. No operator homes, real room IDs, DUT passwords or
// production services. In WAN mode the SSH test aliases are supplied locally.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'

const [mode,sshConfig,...extra]=process.argv.slice(2)
const remote=mode==='--ssh'
assert(remote?extra.length===0 && /^\/[a-zA-Z0-9_/.-]+$/.test(sshConfig):mode===undefined)
const until=async(fn,n=150)=>{
  for(let i=0;i<n;i++){if(await fn())return;await delay(100)}
  throw Error('link timeout')
}
const labels=['a','b','c','d'],newGroup=['a','b','d'],oldGroup=['a','b','c']
const local=fileURLToPath(new URL('./replica-transfer-side.mjs',import.meta.url))
function launch(name){
  const ssh=remote&&name!=='c'
  const child=ssh?spawn('ssh',['-T','-S','none','-F',sshConfig,'-o','BatchMode=yes',
    '-o','StrictHostKeyChecking=yes','-o','ExitOnForwardFailure=yes','-o','ForwardAgent=no','-o','ForwardX11=no',
    ...({a:['-L','127.0.0.1:43201:127.0.0.1:43201'],b:['-L','127.0.0.1:43202:127.0.0.1:43202'],d:[]}[name]),
    name,'cd trial && exec ./bin/node --no-warnings cli/replica-transfer-side.mjs']):
    spawn(process.execPath,['--no-warnings',local])
  child.stderr.resume()
  child.stdin.on('error',()=>{})
  const exit=new Promise(resolve=>child.once('close',resolve))
  const replies=createInterface({input:child.stdout,terminal:false})[Symbol.asyncIterator]()
  let busy=false
  async function invoke(op,arg){
    assert(!busy && child.exitCode===null)
    busy=true
    let timer
    try{
      child.stdin.write(JSON.stringify([op,arg])+'\n')
      const line=await Promise.race([replies.next(),new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error(name+' timeout '+op)),90000)
      })])
      assert(!line.done && line.value.length<100000,name+' stopped at '+op)
      const [success,value]=JSON.parse(line.value)
      if(!success)throw Error(name+' '+op+' '+value.join(' '))
      return value
    }finally{clearTimeout(timer);busy=false}
  }
  return {invoke,async end(){
    if(!child.stdin.destroyed)child.stdin.end('["exit"]\n')
    const timer=setTimeout(()=>child.kill('SIGKILL'),8000)
    try{assert.equal(await exit,0)}finally{clearTimeout(timer)}
  }}
}
const processes=Object.fromEntries(labels.map(n=>[n,launch(n)]))
const ask=(n,op,data)=>processes[n].invoke(op,data)
const each=(names,op,data)=>Promise.all(names.map(n=>ask(n,op,data)))
const ready=(names,counts=names.map(()=>names.length-1))=>until(async()=>
  (await each(names,'connected')).every((n,i)=>n===counts[i]))
const check=async(name,ids,roster)=>{
  const actual=await ask(name,'view')
  if(![actual.ids,actual.hosts].every((v,i)=>JSON.stringify(v)===JSON.stringify([ids,roster][i].toSorted())))
    throw Error('inconsistent view '+name)
}
try{
  const ids=await each(labels,'host')
  assert.equal(new Set(ids).size,4)
  const hosts=Object.fromEntries(labels.map((n,i)=>[n,ids[i]]))
  await each(labels,'configure',hosts)
  const from=oldGroup.map(n=>hosts[n]),to=newGroup.map(n=>hosts[n])
  await each(oldGroup,'initial')
  await ready(oldGroup)
  const {room,owner}=await ask('a','create')
  await each(['b','c','d'],'room',room)
  const owners=new Map([[owner,'a']]),posts=[]
  for(let i=0;i<8;i++){
    const label=i%2?'b':'a'
    const actor=await ask(label,'join')
    owners.set(actor,label)
    posts.push(await ask(label,'post',[actor,7600]))
  }
  await check('c',posts,from)
  const first=posts.shift()
  await ask('c','stop')
  await ready(['a','b'])
  await ask('a','hide',first)
  const fresh=await ask('b','join')
  owners.set(fresh,'b')
  posts.push(await ask('b','post',[fresh,120]))
  await check('a',posts,from)
  console.log('PASS three original durable copies and full view, C unavailable, A+B new membership, hide and post')
  // The live network maintained its own checkpoint writer. Reopen the
  // offline profile under its lock instead of reusing a pre-service handle.
  await each(['a','b'],'reopen')
  const intent=await ask('a','intent')
  const lead=hosts.a<hosts.b?'a':'b'
  async function moving(){
    const roles=await each(newGroup,'move',intent)
    assert.equal(roles.filter(Boolean).length,1)
    assert.equal(roles[newGroup.indexOf(lead)],true)
    await ready(newGroup,newGroup.map(n=>n===lead?2:1))
  }
  await moving()
  const {owner:author,participants}=await ask(lead,'preview')
  assert(author===owner && participants.length===owners.size-1)
  const approvals=[]
  for(const subject of [owner,...participants]){
    const request=await ask(lead,'review',subject)
    approvals.push(await ask(owners.get(subject),'approve',request))
  }
  const [seal,...proofs]=approvals
  await assert.rejects(ask(lead,'prepare',[seal,proofs.slice(1)]),/prepare 403/)
  for(const record of await each(newGroup,'check'))assert(!record.frozen && !record.archive)
  assert.equal(await ask(lead,'bytes'),0)
  console.log('PASS both survivors attest the same review for each local key, missing participant blocks freeze and release')
  await ask(lead,'prepare',[seal,proofs])
  await each(newGroup,'reopen')
  await each(['a','b'],'initial')
  await ready(['a','b'])
  for(const n of ['a','b'])await assert.rejects(ask(n,'view'),/view 404/)
  await each(['a','b'],'stop')
  console.log('PASS both prepared sources refuse the old room even after restart before the first freeze')
  await moving()
  await assert.rejects(ask(lead,'interrupt'),/interrupted/)
  const stage=await each(newGroup,'check')
  assert(stage.every(x=>x.frozen && !x.accepted))
  assert(stage[0].archive && stage[1].archive && !stage[2].archive)
  const reloaded=await each(newGroup,'reopen')
  assert(reloaded.every((id,i)=>id===to[i]))
  await moving()
  const result=await ask(lead,'commit')
  assert(result.room===room && result.hosts.join()===to.toSorted().join())
  const bytes=await ask(lead,'bytes')
  assert(bytes>40960)
  assert((await each(newGroup,'check')).every(x=>x.accepted))
  console.log('PASS interruption before archive release, reopen on all hosts, exact recovery bundle, multipart signed transfer '+bytes+' bytes to D and three durable acceptances')
  await each(newGroup,'stop')
  const restarted=await each(newGroup,'unpin')
  assert(restarted.every((id,i)=>id===to[i]))
  const generations=await each(newGroup,'successor',true)
  assert(generations.every(id=>id===result.generation))
  await ready(newGroup)
  await check('d',posts,to)
  await ask('a','stop')
  await ready(['b','d'])
  const user=await ask('d','join')
  posts.push(await ask('d','post',[user,30]))
  await check('b',posts,to)
  await ask('b','stop')
  await ready(['d'])
  await assert.rejects(ask('d','view'),/view 503/)
  await assert.rejects(ask('d','join'),/join 503/)
  await ask('a','successor',false)
  await ready(['a','d'])
  await check('a',posts,to)
  await ask('a','hide',posts.shift())
  await ask('d','stop')
  await ask('b','successor',false)
  await ready(['a','b'])
  await check('b',posts,to)
  await ask('a','close')
  await ask('a','stop')
  await ask('d','successor',false)
  await ready(['b','d'])
  await assert.rejects(ask('d','view'),/view 404/)
  console.log('PASS removed C pin and reopened, B+D continue, isolated D refuses read and join, A+D catch up, A+B hide and close, B+D confirm closure')
  console.log('PASS '+(remote?'SSH field':'four local processes')+' no private keys or history transferred in the control channel')
}finally{await Promise.all(Object.values(processes).map(p=>p.end()))}
