// Offline executable integration test after npm run verify && npm run release:host.
// Build a disposable successor with a different version. Only its test parent
// preloads a synthetic release server. No transport override ships in the CLI.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const asset = 'a2aroom-next-' + process.platform + '-' + (process.arch === 'x64' ? 'amd64' : 'arm64')
const sha = b => createHash('sha256').update(b).digest('hex')
const file = name => readFileSync(name, 'utf8')
function mock(directory) {
  const script = readFileSync(join(directory, 'install.sh'))
  const version = script.toString().match(/releases\/download\/(v[.0-9]+)\//)[1]
  const payload = readFileSync(join(directory, asset))
  const row = (name, bytes) => ({name, state:'uploaded', size:bytes.length, digest:'sha256:' + sha(bytes)})
  globalThis.fetch = async (url, options) => {
    assert.equal(options.redirect, 'manual')
    if (url === 'https://api.github.com/repos/x2547412/a2aroom/releases/latest')
      return Response.json({tag_name:version, draft:false, prerelease:false,
        assets:[row(asset, payload), row('install.sh', script)]})
    if (url === 'https://a2aroom.com/install.sh') return new Response(script)
    assert.equal(url, 'https://github.com/x2547412/a2aroom/releases/download/' + version + '/' + asset)
    return new Response(payload)
  }
}

function fixture(dir, version, next) {
  const src = join(dir, 'src')
  mkdirSync(src)
  for (const f of readdirSync('.').filter(x=>/\.go$/.test(x)).concat(['go.mod','go.sum','package.json','ui','i18n','cli','staging'])) {
    cpSync(f, join(src, f), {recursive:true, filter:p=>!/(?:^|\/)\.(?:env|dev.vars|wrangler|git)/.test(p)})
  }
  symlinkSync(resolve('node_modules'), join(src,'node_modules'))
  for (const f of ['cli/update.mjs','cli/install.sh']) {
    const path = join(src, f)
    assert(file(path).includes(version))
    writeFileSync(path, file(path).replaceAll(version,next))
  }
  const out = join(src,'build/release')
  execFileSync('sh', ['cli/build-release.sh'], {cwd:src,timeout:240000,
    env:{...process.env,RELEASE_DIR:out,GOPROXY:'off'},stdio:'pipe'})
  return out
}

async function exercise(dir) {
  const HOME = join(dir, 'home')
  const root = join(dir, 'room-state')
  const exe = join(HOME,'.local/bin/a2aroom-next')
  const state = join(HOME,'.local/bin/.a2aroom-update')
  mkdirSync(join(HOME,'.local/bin'), {recursive:true})
  mkdirSync(join(HOME,'.a2aroom-next/runtime'), {recursive:true})
  symlinkSync(resolve('node_modules'), join(HOME,'.a2aroom-next/runtime/node_modules'))
  copyFileSync(join('build/release',asset), exe)
  const env = {HOME, PATH:process.env.PATH, A2AROOM_HOME:root, TMPDIR:dir}
  const cli = (args, fail=false, extra={}) => {
    const p = spawnSync(exe,['cli','--json',...args], {env:{...env,...extra},timeout:60000,encoding:'utf8'})
    assert.ifError(p.error)
    assert.equal(p.status===0, !fail, args.join(' ') + ' ' + (p.stdout || p.stderr).slice(0,160))
    return JSON.parse(p.stdout)
  }
  const action = (name, fail=false) => cli(['update',name],fail)
  const version = action('status').current
  const next = version.replace(/\d+$/,n=>String(+n+1))
  const before = sha(readFileSync(exe))
  const out = fixture(dir, version, next)
  const after = sha(readFileSync(join(out,asset)))
  const net = {NODE_OPTIONS:'--import='+import.meta.url,UPDATE_TEST_FEED:out}
  const host = async () => {
    const child = spawn(exe,['cli','host','--json'],{env,stdio:['ignore','pipe','ignore']})
    const closed = once(child,'close')
    const timer=setTimeout(()=>child.kill('SIGTERM'),60000)
    const message=await Promise.race([once(child.stdout,'data'),closed])
    assert.equal(JSON.parse(String(message[0])).ready, true)
    return async()=>{ child.kill('SIGTERM'); await closed; clearTimeout(timer) }
  }
  const fingerprint = () => sha(readFileSync(join(root,'production-key.json')))
  const id = cli(['host-id']).host
  const key = fingerprint()
  assert.equal(cli(['update','check'],false,net).status,'available')
  assert.equal(existsSync(state),false)
  action('apply', true)
  action('rollback',true)
  cli(['update','apply','more'],true)
  cli(['update','check','--web','bad'],true)
  let stop = await host()
  try {
    cli(['rooms'])
    const {device} = cli(['--profile','reader','login'])
    const {id:dm}=cli(['dm',device])
    cli(['--profile','reader','accept',dm])
    cli(['approve',dm,device])
    cli(['post',dm,'synthetic-check'])
    const verifyDM = () => assert.equal(cli(['--profile','reader','read',dm]).at(-1).text,'synthetic-check')
    const writer = new DatabaseSync(join(state,'writer-lock'))
    writer.exec('BEGIN IMMEDIATE')
    try {cli(['update','prepare'],true,net)} finally {writer.close()}
    assert.equal(cli(['update','prepare'],false,net).status, 'prepared')
    assert.equal(action('status').prepared,next)
    assert.match(action('apply',true).error,/busy/)
    assert.match(cli(['update','apply'],true,{A2AROOM_HOME:join(dir,'alternate')}).error,/busy/)
    verifyDM()
    console.log('PASS real staged host, active service and other data root guarded, concurrent writer rejected')
    await stop(); stop=null
    const legacy = new DatabaseSync(join(root,'daemon-lock'))
    legacy.exec('BEGIN IMMEDIATE')
    try {assert.match(action('apply',true).error,/busy/)} finally {legacy.close()}
    const stage=join(state,'prepared')
    const meta=file(stage+'.json')
    writeFileSync(stage+'.json', JSON.stringify({...JSON.parse(meta),at:0}))
    action('apply',true)
    writeFileSync(stage+'.json',meta)
    writeFileSync(stage,'truncated')
    action('status',true)
    action('apply',true)
    rmSync(stage)
    symlinkSync(exe,stage)
    action('apply',true)
    rmSync(stage)
    assert.equal(sha(readFileSync(exe)),before)
    assert.equal(fingerprint(),key)
    console.log('PASS stale stage, corrupt payload, symbolic link and old host lock leave executable unchanged')
    const nextBinary=join(out,asset), script=join(out,'install.sh')
    const good=readFileSync(nextBinary), original=file(script)
    const broken=Buffer.from('not an executable')
    writeFileSync(nextBinary,broken)
    writeFileSync(script,original.replace(after,sha(broken)))
    assert.match(cli(['update','prepare'],true,net).error,/isolation/)
    assert.equal(sha(readFileSync(exe)),before)
    writeFileSync(nextBinary,good)
    writeFileSync(script,original)
    assert.equal(cli(['update','prepare'],false,net).status,'prepared')
    const older={...net,UPDATE_TEST_FEED:resolve('build/release')}
    assert.equal(cli(['update','prepare'],false,older).status,'current')
    assert.equal(action('status').prepared,null)
    action('apply',true)
    assert.equal(cli(['update','prepare'],false,net).status,'prepared')
    assert.equal(action('apply').current,next)
    assert.equal(sha(readFileSync(exe)),after)
    assert.equal(action('status').rollback,version)
    assert.equal(cli(['update','prepare'],false,net).status,'current')
    assert.equal(cli(['update','prepare'],false,older).status,'ahead')
    assert.equal(sha(readFileSync(exe)),after)
    stop=await host()
    verifyDM()
    assert.match(action('rollback',true).error,/busy/)
    await stop();stop=null
    const prev=join(state,'previous-'+after)
    writeFileSync(prev,'damaged backup')
    action('rollback',true)
    assert.equal(sha(readFileSync(exe)),after)
    copyFileSync(join('build/release',asset),prev)
    assert.equal(action('rollback').current,version)
    action('rollback',true)
    assert.equal(sha(readFileSync(exe)),before)
    assert.equal(cli(['host-id']).host,id)
    assert.equal(fingerprint(),key)
    stop=await host()
    verifyDM()
    console.log('PASS invalid executable refused, real update and offline rollback, no downgrade, ID/key and encrypted DM preserved')
  } finally { if (stop) await stop() }
}

if (import.meta.main) {
  process.umask(0o077)
  const temp=mkdtempSync(join(realpathSync('build'),'self-test-'))
  try {await exercise(temp)} finally {rmSync(temp,{recursive:true,force:true})}
} else if (process.env.UPDATE_TEST_FEED) mock(process.env.UPDATE_TEST_FEED)
