// Exercise the actual Go launcher, not a standalone script or a fake inode.
// Every path, including HOME and the two profiles, belongs to this fixture.
import assert from 'node:assert/strict'
import {copyFileSync,existsSync,mkdirSync,mkdtempDisposableSync,realpathSync,symlinkSync,writeFileSync} from 'node:fs'
import {execFileSync,spawn,spawnSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {createInterface} from 'node:readline'
import {once} from 'node:events'
import {createServer} from 'node:net'

process.umask(0o077)
const binary=resolve(process.env.CLI_BIN)
async function port(){
  const srv=createServer().listen(0,'127.0.0.1')
  await once(srv,'listening')
  const n=srv.address().port
  await new Promise(done=>srv.close(done))
  return n
}
for(const mode of ['replicas','directPreview']){
  using home=mkdtempDisposableSync(join(realpathSync(tmpdir()),'installed-'))
  const base=home.path, bin=join(base,'.local/bin'), runtime=join(base,'.a2aroom-next/runtime')
  const exe=join(bin,'a2aroom-next'),marker=join(bin,'.a2aroom-federation-v1')
  const a=join(base,'one'), b=join(base,'two')
  for(const dir of [bin,runtime,a,b])mkdirSync(dir,{recursive:true})
  symlinkSync(resolve('node_modules'),join(runtime,'node_modules'))
  copyFileSync(binary,exe)
  const env=root=>({cwd:base,env:{PATH:process.env.PATH,HOME:base,TMPDIR:base,A2AROOM_HOME:root}})
  const run=(root,...args)=>JSON.parse(execFileSync(exe,['cli','--json',...args],{...env(root),timeout:20000}))
  const health=root=>run(root,'update','status')
  const host=run(a,'host-id').host
  assert.equal(health(b).status,'installed')
  const mesh=join(base,'mesh.json'),web=join(base,'web.json')
  // Passive pins only. A browser origin is never a connection target.
  const peers=['b','c'].map(x=>({host:x.repeat(32)}))
  const replicas={zone:'a',partners:peers.map(({host})=>({host,zone:host[0]}))}
  const directPreview=[{host:peers[0].host,origin:'https://b.example.org'}]
  for(const enabled of [false,true,false]){
    const cfg={official:false,listen:await port(),peers}
    if(enabled)cfg[mode]=mode==='replicas'?replicas:directPreview
    writeFileSync(mesh,JSON.stringify(cfg))
    writeFileSync(web,JSON.stringify({origin:'https://a.example.org',port:await port(),
      ...(cfg.replicas&&{replicaPreview:true})}))
    const lockedBefore=existsSync(marker)
    const p=spawn(exe,['cli','--json','host','--production','--mesh',mesh,'--web',web],
      {...env(a),stdio:['ignore','pipe','inherit']})
    const end=once(p,'exit')
    const lines=createInterface({input:p.stdout})
    try {
      const [line]=await Promise.race([once(lines,'line',{signal:AbortSignal.timeout(25000)}),
        end.then(()=>{throw Error('Host exited during startup')})])
      const ready=JSON.parse(line)
      assert(ready.ready && ready.host===host && ready.directory===null)
      assert.equal(existsSync(marker),lockedBefore || enabled)
      assert.equal(!!health(b).rollbackBlocked,lockedBefore || enabled)
    } finally {
      p.kill('SIGTERM')
      const [code,signal]=await end
      assert([143,0].includes(code)||signal==='SIGTERM')
      assert(!existsSync(join(a,'host')))
    }
    assert.equal(run(a,'host-id').host,host)
  }
  const response=spawnSync(exe,['cli','update','rollback'],{...env(b),encoding:'utf8',timeout:20000})
  assert(response.status!==0 && /Rollback disabled/.test(response.stderr))
  assert(health(a).rollbackBlocked && health(b).rollbackBlocked)
  console.log('PASS installed CLI '+mode+' only marks on opt-in, refuses downgrade from second home after disable, host ID stable')
}
