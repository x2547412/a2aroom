// Offline update-switch tests. Each installation, profile, mock executable,
// digest and release response is generated here, under a temporary HOME.
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  rmSync, symlinkSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'

process.umask(0o077)
const scratch=mkdtempSync(join(realpathSync(tmpdir()),'federation-update-'))
const sha=data=>createHash('sha256').update(data).digest('hex')
const moduleURL=new URL('./update.mjs',import.meta.url).href
const read=path=>readFileSync(path,'utf8')
const original='synthetic host', previous='earlier host'
const asset='a2aroom-next-'+process.platform+'-'+(process.arch==='x64'?'amd64':'arm64')
const unexpected=()=>assert.fail('unexpected network request')
globalThis.fetch=unexpected

async function fresh(){
  const HOME=mkdtempSync(join(scratch,'install-'))
  const dir=join(HOME,'.local/bin')
  const state=join(dir,'.a2aroom-update'), exe=join(dir,'a2aroom-next')
  const barrier=join(dir,'.a2aroom-federation-v1')
  const deps=join(HOME,'.a2aroom-next/runtime/node_modules/miniflare')
  const a=join(HOME,'a'),b=join(HOME,'b')
  for(const path of [state,deps,a,b])mkdirSync(path,{recursive:true})
  writeFileSync(join(deps,'package.json'),JSON.stringify({version:'5.20261217.1'}))
  writeFileSync(exe,original,{mode:0o700})
  const {dev,ino}=lstatSync(exe,{bigint:true})
  const env={HOME,TMPDIR:scratch, A2AROOM_HOME:a,A2AROOM_CLI_EXE:exe,A2AROOM_CLI_FILE_ID:dev+':'+ino}
  Object.assign(process.env,env)
  const {update,guardInstallation,protectFederation}=await import(moduleURL+'?'+ino+'-'+Date.now())
  const current=(await update(a,'status')).current
  const older='v'+(Number(current.slice(1).split('.')[0])-1)+'.0.0'
  const next=current.replace(/\d+$/,n=>String(Number(n)+1))
  const backup=join(state,'previous-'+sha(original))
  writeFileSync(backup,previous,{mode:0o700})
  writeFileSync(backup+'.json',JSON.stringify({from:sha(original),sha256:sha(previous),at:Date.now(),version:older}))
  const unchanged=()=>{
    assert.equal(read(exe),original)
    assert.equal(read(backup),previous)
    assert(existsSync(backup+'.json'))
  }
  // The real preflight runs the fake release in its own empty HOME.
  async function prepare(format,replicaVisitFormat){
    const info={current:next,status:'standalone',federationFormat:format,replicaVisitFormat}
    const binary='#!/usr/bin/env node\n'+
      'if(process.argv[3]==="update")console.log('+JSON.stringify(JSON.stringify(info))+');\n'+
      'else if(process.argv[3]==="host"){console.log(JSON.stringify({ready:true}));setInterval(()=>{},5000)}\n'+
      'else process.exit(1)\n'
    const script=readFileSync(new URL('./install.sh',import.meta.url),'utf8')
      .replace('# RELEASE_DIGESTS',sha(binary)+'  '+asset)
      .replace(/releases\/download\/v[.\d]+\//,'releases/download/'+next+'/')
    const row=(name,data)=>({name,state:'uploaded',size:Buffer.byteLength(data),digest:'sha256:'+sha(data)})
    globalThis.fetch=async url=>{
      if(url==='https://api.github.com/repos/x2547412/a2aroom/releases/latest')
        return Response.json({tag_name:next,draft:false,prerelease:false,assets:[row('install.sh',script),row(asset,binary)]})
      if(url==='https://a2aroom.com/install.sh')return new Response(script)
      if(url==='https://github.com/x2547412/a2aroom/releases/download/'+next+'/'+asset)return new Response(binary)
      unexpected()
    }
    try{return await update(b,'prepare')}finally{globalThis.fetch=unexpected}
  }
  return {a,b,env,exe,barrier,update,guardInstallation,protectFederation,unchanged,prepare,next,older}
}
function create(file,table){
  const db=new DatabaseSync(file)
  try{db.exec('CREATE TABLE '+table+'(id TEXT PRIMARY KEY)')}finally{db.close()}
}
try{
  {
    const x=await fresh()
    create(join(x.a,'web-auth.sqlite'),'web_dm_rooms')
    create(join(x.a,'peer-v1.sqlite'),'peers')
    assert.equal((await x.update(x.a,'status')).rollback,x.older)
    const guard=x.guardInstallation()
    try{
      assert.equal(x.protectFederation(x.a),false)
      await assert.rejects(x.update(x.b,'rollback'),/busy/)
    }finally{guard.close()}
    assert.equal((await x.update(x.a,'rollback')).status,'rolled-back')
    assert.equal(read(x.exe),previous)
    assert(!existsSync(x.barrier))
    console.log('PASS ordinary profile permits offline rollback after the shared installation lock is released')
  }
  {
    const x=await fresh()
    assert.equal((await x.prepare('replica-move-direct-v1')).status,'prepared')
    assert.equal((await x.update(x.b,'status')).prepared,x.next)
    const child=spawnSync(process.execPath,['--no-warnings','--input-type=module','-e',`
      import {guardInstallation,protectFederation} from ${JSON.stringify(moduleURL)}
      process.umask(0o077)
      const lock=guardInstallation()
      if(!lock || !protectFederation(process.env.A2AROOM_HOME,true))process.exit(1)
      process.kill(process.pid,'SIGKILL')
    `],{env:x.env,cwd:x.a,timeout:10000})
    assert.equal(child.signal,'SIGKILL')
    const status=await x.update(x.b,'status')
    assert(status.rollbackBlocked && !status.rollback && !status.prepared)
    await assert.rejects(x.update(x.b,'rollback'),/Rollback disabled/)
    await assert.rejects(x.update(x.b,'apply'),/compatibility/)
    await assert.rejects(x.prepare('unknown-generation'),/compatibility/)
    x.unchanged()
    console.log('PASS killed profile A protects B against rollback and a previously prepared incompatible executable')
    assert.equal(status.replicaVisitFormat,1)
    await assert.rejects(x.prepare(status.federationFormat),/compatibility/)
    await assert.rejects(x.prepare(status.federationFormat,2),/compatibility/)
    x.unchanged()
    assert.equal((await x.prepare(status.federationFormat,status.replicaVisitFormat)).status,'prepared')
    assert.equal((await x.update(x.b,'status')).prepared,x.next)
    assert.equal((await x.update(x.b,'apply')).current,x.next)
    assert(read(x.exe).includes(status.federationFormat))
    assert(existsSync(x.barrier))
    console.log('PASS only a forward candidate advertising the storage contract in isolated preflight can be applied')
  }
  {
    const x=await fresh()
    // A directory created by a concurrent service does not by itself
    // authorize any writer. Directory sync failure must abort the caller.
    mkdirSync(x.barrier)
    const sync=spawnSync(process.execPath,['--no-warnings','--input-type=module','-e',`
      import fs from 'node:fs'
      import {syncBuiltinESMExports} from 'node:module'
      import {guardInstallation,protectFederation} from ${JSON.stringify(moduleURL)}
      const lock=guardInstallation()
      const sync=fs.fsyncSync
      let attempts=0
      fs.fsyncSync=fd=>{
        if(++attempts===2)throw Error('simulated parent sync failure')
        return sync(fd)
      }
      syncBuiltinESMExports()
      try{protectFederation(process.env.A2AROOM_HOME,true); process.exit(1)}
      catch(err){if(err.message!=='simulated parent sync failure')throw err}
      finally{lock.close()}
    `],{env:x.env,cwd:x.a,timeout:10000})
    assert.equal(sync.status,0)
    await assert.rejects(x.update(x.b,'rollback'),/Rollback disabled/)
    x.unchanged()
    console.log('PASS an existing marker is synced by each writer and a simulated parent directory sync failure aborts startup')
  }
  for(const [file,table] of [
    ['replica.guard'],['peer-v1.sqlite.retired-room'],['peer-v1.sqlite.successor-room'],['peer-v1.sqlite.move-hold-room'],
    ['peer-v1.sqlite','replica_guard'],['web-auth.sqlite','direct_used'],['web-auth.sqlite','direct_blocks'],
    ['web-auth.sqlite','web_replica_members'],
  ]){
    const x=await fresh()
    const path=join(x.a,file)
    if(table)create(path,table)
    else writeFileSync(path,'partial')
    const before=sha(readFileSync(path))
    assert.equal((await x.update(x.a,'status')).rollbackBlocked,true)
    await assert.rejects(x.update(x.a,'rollback'),/Rollback disabled/)
    await assert.rejects(x.update(x.b,'rollback'),/Rollback disabled/)
    assert.equal(sha(readFileSync(path)),before)
    x.unchanged()
  }
  console.log('PASS existing guards, partial moves, successor, replay, block and Web membership evidence survive refused downgrade')
  {
    const x=await fresh()
    symlinkSync(x.a,x.barrier)
    assert.throws(()=>x.protectFederation(x.b,true))
    await assert.rejects(x.update(x.b,'rollback'))
    x.unchanged()
    const y=await fresh()
    writeFileSync(join(y.a,'web-auth.sqlite'),'invalid database')
    await assert.rejects(y.update(y.a,'rollback'))
    y.unchanged()
    console.log('PASS invalid marker and unreadable existing schema fail closed without replacing the executable or backup')
  }
  for(const link of [false,true]){
    const x=await fresh()
    if(link)symlinkSync(join(x.a,'missing'),x.barrier)
    else mkdirSync(x.barrier)
    const installer=readFileSync(new URL('./install.sh',import.meta.url),'utf8')
      .replace('# RELEASE_DIGESTS',sha(original)+'  '+asset)
    const child=spawnSync('sh',['-s','--','--local'],{input:installer,encoding:'utf8',cwd:x.a,
      env:{HOME:x.env.HOME,PATH:process.env.PATH},timeout:10000})
    assert.equal(child.status,1)
    assert.match(child.stderr,/Protected federation storage/)
    x.unchanged()
  }
  console.log('PASS installer stops before local copy or download for a protected installation and a dangling marker')
  for(const [file,table,protectedProfile] of [
    ['web-auth.sqlite','web_dm_rooms',false],['peer-v1.sqlite','peers',false],
    ['web-auth.sqlite','direct_used',true],['peer-v1.sqlite','replica_guard',true],
  ]){
    const x=await fresh()
    const path=join(x.a,file)
    const child=spawnSync(process.execPath,['--no-warnings','--input-type=module','-e',`
      import {DatabaseSync} from 'node:sqlite'
      process.umask(0o077)
      const db=new DatabaseSync(process.argv[1])
      db.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA cache_size=4; "+
        "CREATE TABLE "+process.argv[2]+" (id INTEGER PRIMARY KEY, payload BLOB); "+
        "INSERT INTO "+process.argv[2]+" VALUES(1,zeroblob(512)); BEGIN IMMEDIATE; "+
        "DELETE FROM "+process.argv[2]+"; INSERT INTO "+process.argv[2]+
        "(payload) WITH RECURSIVE t(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM t WHERE n<100) SELECT zeroblob(4096) FROM t")
      process.kill(process.pid,'SIGKILL')
    `,path,table],{env:x.env,cwd:x.a,timeout:10000})
    assert.equal(child.signal,'SIGKILL')
    const journal=path+'-journal'
    assert(existsSync(journal))
    const before=sha(readFileSync(journal))
    await assert.rejects(x.update(x.a,'status'))
    assert.equal(sha(readFileSync(journal)),before)
    assert(!existsSync(x.barrier))
    const guard=x.guardInstallation(), daemon=new DatabaseSync(join(x.a,'daemon-lock'))
    try {
      daemon.exec('BEGIN IMMEDIATE')
      assert.equal(x.protectFederation(x.a,false,{recover:true}),protectedProfile)
    } finally {daemon.close();guard.close()}
    const db=new DatabaseSync(path,{readOnly:true})
    try {
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
      assert.equal(db.prepare('SELECT count(*) n FROM '+table+' WHERE length(payload)=512').get().n,1)
      assert.equal(db.prepare('SELECT count(*) n FROM '+table).get().n,1)
    } finally {db.close()}
    assert.equal(existsSync(x.barrier),protectedProfile)
    assert.equal(!!(await x.update(x.a,'status')).rollbackBlocked,protectedProfile)
    x.unchanged()
  }
  console.log('PASS interrupted SQLite writes recover under daemon lock, preserve committed data and protect only preview formats')
} finally {rmSync(scratch,{recursive:true,force:true})}
