// Two independent Node processes. The default run is strictly loopback.
// The optional SSH mode uses the same signed WS wire through a private
// tunnel to the remote loopback. Do not run against a live host or account.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'

const args=process.argv.slice(2)
const [mode,config,alias,root,bin]=args
const remote=args.length>0
if(remote){
  assert(args.length===5&&mode==='--ssh'&&/^\/[a-zA-Z0-9_/.-]+$/.test(config)&&/^[abc]$/.test(alias))
  assert(root==='trial'&&bin==='./bin/node')
}
const script=fileURLToPath(new URL('./dm-field-side.mjs',import.meta.url))
let step='init'
function side(role){
  const ssh=role==='right'&&remote
  const proc=ssh?spawn('ssh',['-T','-S','none','-F',config,'-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',
    '-o','ForwardAgent=no','-o','ForwardX11=no','-o','ExitOnForwardFailure=yes',
    '-L','127.0.0.1:43121:127.0.0.1:43121',alias,
    'cd trial && exec ./bin/node --no-warnings cli/dm-field-side.mjs right']):
    spawn(process.execPath,['--no-warnings',script,role])
  proc.stderr.resume()
  proc.stdin.on('error',()=>{})
  const exit=once(proc,'close')
  const input=createInterface({input:proc.stdout,terminal:false})[Symbol.asyncIterator]()
  return {
    async call(op,data){
      step=role+'/'+op
      let timer
      try{
        assert.equal(proc.exitCode,null)
        proc.stdin.write(JSON.stringify([op,data])+'\n')
        const next=await Promise.race([input.next(),new Promise((_,reject)=>{
          timer=setTimeout(()=>reject(Error('timeout')),18000)
        })])
        assert(!next.done&&next.value.length<=512)
        const [ok,value]=JSON.parse(next.value)
        if(!ok){
          if(/^\d+$/.test(value))step+=' line '+value
          throw Error('check')
        }
        return value
      }finally{clearTimeout(timer)}
    },
    async close(){
      if(!proc.stdin.destroyed)proc.stdin.end('["stop"]\n')
      const timer=setTimeout(()=>proc.kill('SIGKILL'),6000)
      try{const [status]=await exit;assert.equal(status,0)}
      finally{clearTimeout(timer)}
    },
  }
}
const both=async(a,b,op)=>Promise.all([a.call(op),b.call(op)])
async function exercise(disposition){
  const a=side('left'),b=side('right')
  let passed=false
  try{
    const [left,right]=await both(a,b,'init')
    if(remote)assert(right.os==='linux'&&right.arch==='x64')
    for(const info of [left,right])assert(/^v24\./.test(info.node)&&/^[a-f0-9]{32}$/.test(info.host))
    assert.notEqual(left.host,right.host)
    console.log('PASS',disposition,'separate test identities',left.os,left.arch,left.node,'+',right.os,right.arch,right.node)
    async function connect(disallow){
      await b.call('connect',{pin:left.host,disallow})
      await a.call('connect',{pin:right.host,disallow})
    }
    await connect(true)
    await both(a,b,'refused')
    await a.call('disconnect')
    await b.call('disconnect')
    await connect(false)
    await both(a,b,'up')
    console.log('PASS unilateral operator refusal and locked vault, then mutual static pins on signed WebSockets')
    await b.call('match',await a.call('offer'))
    const [x,y]=await both(a,b,'fingerprint')
    assert(x===y&&/^[a-f0-9]{64}$/.test(x))
    await both(a,b,'not-ready')
    const [first,last]=disposition==='block'?[b,a]:[a,b]
    await first.call('confirm',x)
    await both(a,b,'not-ready')
    await last.call('confirm',y)
    await a.call('ready')
    await b.call('ready')
    console.log('PASS full fingerprint comparison on test control pipes, mismatch, absent and one-sided consent denied before Welcome')
    await b.call('read',await a.call('send'))
    await a.call('read',await b.call('send'))
    const [one,two]=await both(a,b,'inspect')
    assert(one===two&&/^[a-f0-9]{64}$/.test(one))
    console.log('PASS bidirectional OpenMLS, valid Welcome and 2 ciphertexts on both hosts, no plaintext marker in traffic or stores')
    if(disposition==='block'){
      await b.call('block')
      await a.call('end')
      await b.call('blocked-match',await a.call('offer'))
    }else{
      await b.call('revoked')
      await a.call('cannot-send')
    }
    const [r,s]=await both(a,b,'result')
    assert(!r.leak&&!s.leak&&!r.external&&!s.external)
    console.log('PASS',disposition,'denied subsequent use, cipher rows retired, signed incoming packets',r.frames,s.frames)
    passed=true
  }finally{
    const closed=await Promise.allSettled([a.close(),b.close()])
    if(passed)assert(closed.every(c=>c.status==='fulfilled'))
  }
}
try{
  for(const d of ['block','revoke'])await exercise(d)
  console.log('PASS two-process DM field suite',remote?'SSH forwarded':'localhost only')
}catch{
  console.error('FAIL DM field at',step)
  process.exitCode=1
}
