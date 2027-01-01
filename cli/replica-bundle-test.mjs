// Test the exact JS entry embedded by build-release.sh. Use only disposable
// local identities and a fake launcher inode, without a host or network.
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {existsSync,lstatSync,mkdirSync,mkdtempDisposableSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {mint} from '../staging/mesh.js'
import {peerIdentity} from './publisher.mjs'
import {hash,replicaStore,signEvent} from './replica-store.mjs'
import {replacementPlan} from './replica-replacement.mjs'

process.umask(0o077)
using scratch=mkdtempDisposableSync(join(tmpdir(),'replica-bundle-'))
const home=realpathSync(scratch.path)
const runtime=join(home,'.a2aroom-next/runtime'),bin=join(home,'.local/bin')
const launcher=join(bin,'a2aroom-next'),bundle=join(home,'room.mjs')
const root=join(home,'lab'),work=join(home,'work'),dir=join(root,'production-device-owner')
for(const p of [runtime,bin,root,work,dir])mkdirSync(p,{recursive:true})
const save=(file,data)=>writeFileSync(file,JSON.stringify(data),{mode:0o600,flag:'wx'})
save(launcher,'fake launcher')
const {dev,ino}=lstatSync(launcher,{bigint:true})
const env={HOME:home,PATH:process.env.PATH,TMPDIR:home,A2AROOM_HOME:root,
  A2AROOM_CLI_EXE:launcher,A2AROOM_CLI_FILE_ID:dev+':'+ino}
const options={env,timeout:12000,encoding:'utf8'}
const build=spawnSync(process.execPath,['cli/build-room.mjs',bundle],options)
assert.equal(build.status,0,build.stderr)
const invoke=(...args)=>spawnSync(process.execPath,['--no-warnings',bundle,...args],
  {...options,cwd:home,input:'yes\n'})
const help=invoke('help','--json')
assert.equal(help.status,0)
assert.equal(help.stderr,'')
assert.match(JSON.parse(help.stdout).operator,/^replica-operator /)
assert.match(JSON.parse(help.stdout).approval,/^replica-approval /)
assert.equal(invoke('update','status','--json').status,0)
for(const [command,expected] of [['replica-operator','Operator session stopped'],['replica-approval','Approval failed']]){
  const result=invoke(command,'opening')
  assert.equal(result.status,1)
  assert.equal(result.stdout,'')
  assert.equal(result.stderr.trim().split('\n').length,1)
  assert(result.stderr.startsWith(expected))
  assert.notEqual(invoke('--json',command,'opening').status,0)
}
console.log('PASS bundled help, update status and separate terminal commands, no implicit entry or piped input')

const nodes=await Promise.all(['a','b','c','d'].map(async zone=>{
  const key=(await mint('h')).privateKey
  const identity=await peerIdentity(key)
  return {host:identity.host,zone,key,identity}
}))
nodes.sort((a,b)=>a.host<b.host?-1:1)
const [a,b,,d]=nodes,hosts=nodes.slice(0,3).map(n=>n.host),to=[a.host,b.host,d.host]
const owner=(await mint('r')).privateKey,room=owner.kid
save(join(root,'production-key.json'),a.key)
save(join(dir,'replica-owner-'+room),owner)
const mesh=join(root,'mesh.json'),partners=nodes.slice(1).map(({host,zone})=>({host,zone}))
const replicas={zone:a.zone,partners}
save(mesh,{official:false,listen:0,replicas,peers:partners.map(({host})=>({host}))})
save(join(work,'hosts.json'),to)
const db=new DatabaseSync(join(root,'peer-v1.sqlite'))
try{
  const store=replicaStore(db,a.identity,replicas,join(root,'replica.guard'))
  const token=await signEvent(owner,room,hosts,'open','Disposable')
  const copies=await Promise.all(nodes.slice(0,3).map(n=>n.identity.signCopy(hash(token),Date.now())))
  await store.install({token,copies})
}finally{db.close()}

const installLock=join(runtime,'installation-lock')
const change=['replica-operator','opening','--room',room,'--work',work,'--mesh',mesh]
const opening=join(work,'opening.json'),out=join(work,'intent.json')
const proposal=['replica-approval','intent','--room',room,'--request',opening,'--profile','owner','--out',out]
// Inspect the actual shared installation lock while the prompt is open.
// Do not capture or print the interactive transcript, even on failure.
const terminal=(args,choice)=>{
  const op=args===change
  const profileLock=op?join(root,'daemon-lock'):join(dir,'lock')
  const trial=spawnSync('python3',['-c',String.raw`
import os,pty,re,select,sqlite3,sys,time
expected,choice,installer,profile=sys.argv[1:5]
pid,fd=pty.fork()
if pid==0: os.execv(sys.argv[5],sys.argv[5:])
end=time.monotonic()+8
try:
 data=b''
 while time.monotonic()<end:
  if not select.select([fd],[],[],.1)[0]: continue
  data+=os.read(fd,4096)
  if b'to proceed or press Enter' in data or b'to sign, or press Enter' in data: break
 prompts=re.findall(rb'Type (OPENING|APPROVE) ([\w-]{16}) to ',data)
 assert len(prompts)==1 and prompts[0][0]==expected.encode()
 for path,mode in [(installer,'EXCLUSIVE'),(profile,'IMMEDIATE')]:
  db=sqlite3.connect(path,timeout=0)
  try:
   db.execute('BEGIN '+mode)
   raise AssertionError('unlocked')
  except sqlite3.OperationalError as e: assert 'locked' in str(e)
  finally: db.close()
 os.write(fd,(b' '.join(prompts[0]) if choice=='yes' else b'')+b'\n')
 while time.monotonic()<end:
  done,status=os.waitpid(pid,os.WNOHANG)
  if done:
   pid=0
   sys.exit(os.waitstatus_to_exitcode(status))
  if select.select([fd],[],[],.1)[0]:
   try: os.read(fd,4096)
   except OSError: pass
 raise RuntimeError('terminal timeout')
finally:
 if pid:
  os.kill(pid,9)
  os.waitpid(pid,0)
`,op?'OPENING':'APPROVE',choice,installLock,profileLock,process.execPath,'--no-warnings',bundle,...args],
    {...options,cwd:home})
  assert.ifError(trial.error)
  assert.equal(trial.stderr,'')
  assert.equal(trial.status,choice==='yes'?0:1)
}
// A mismatched launcher or an ongoing switch must fail before a console
// can take a daemon or profile lock. Even valid inputs cannot be piped in.
for(const args of [change,proposal]){
  const stale=spawnSync(process.execPath,['--no-warnings',bundle,...args],
    {...options,cwd:home,env:{...env,A2AROOM_CLI_FILE_ID:'0:0'}})
  assert.notEqual(stale.status,0)
  assert.match(stale.stderr,/executable changed/i)
  assert.notEqual(invoke(...args).status,0)
}
const updater=new DatabaseSync(installLock)
try{
  updater.exec('BEGIN EXCLUSIVE')
  for(const args of [change,proposal]){
    const busy=invoke(...args)
    assert.notEqual(busy.status,0)
    assert.match(busy.stderr,/installation busy/i)
  }
}finally{updater.close()}
for(const path of [opening,out,join(root,'daemon-lock'),join(dir,'lock'),join(bin,'.a2aroom-federation-v1')])
  assert(!existsSync(path))
console.log('PASS stale launcher, active updater and piped commands refused before touching host or profile')
terminal(change,'no')
assert(!existsSync(opening))
terminal(change,'yes')
assert.equal(lstatSync(opening).mode&0o777,0o600)
assert(existsSync(join(bin,'.a2aroom-federation-v1')))
console.log('PASS bundled operator opening confirmed once, decline refused, daemon and installation locks and rollback marker verified')
terminal(proposal,'no')
assert(!existsSync(out))
terminal(proposal,'yes')
assert.equal(lstatSync(out).mode&0o777,0o600)
const intent=JSON.parse(readFileSync(out,'utf8'))
const plan=await replacementPlan(intent)
assert.equal(plan.room,room)
assert.deepEqual(plan.from,hosts)
assert.deepEqual(plan.to,to)
const lock=new DatabaseSync(installLock)
try{lock.exec('BEGIN EXCLUSIVE')}finally{lock.close()}
console.log('PASS bundled local owner consent, profile lock, installation lock, proposal verified and locks released')
