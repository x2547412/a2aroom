// Run after npm run build:web && npm run release:host.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'

const temp = mkdtempSync(join(tmpdir(), 'a2aroom-package-'))
const binary = arch => resolve('build/release/a2aroom-next-' + arch)
const run = (...args) => execFileSync(binary(process.platform + '-' + (process.arch === 'x64' ? 'amd64' : process.arch)),
  ['cli', 'export-package', ...args], {env:{HOME:temp, PATH:''}, stdio:'pipe'})
const out = join(temp, 'package')
const files = ['host-core.mjs','app.js','app.css']
try {
  assert.throws(() => run())
  run(out)
  symlinkSync(out, join(temp, 'link'))
  for (const dir of [out,join(temp,'link')]) assert.throws(() => run(dir))
  assert.deepEqual(readdirSync(temp).sort(),['link','package'])
  assert.deepEqual(readdirSync(out).sort(),[...files,'SHA256SUMS'].sort())
  assert.equal(statSync(out).mode & 0o077,0)
  let sums = ''
  for (const name of files) {
    const bytes = readFileSync(join(out,name))
    assert.equal(statSync(join(out,name)).mode & 0o077,0)
    assert(bytes.length && bytes.equals(readFileSync('staging/' + (name === files[0] ? name : 'ui-dist/'+name))))
    if (name !== files[0]) assert(bytes.equals(readFileSync('cli/dist/'+name.replace('app.', 'web.'))))
    for (const os of ['darwin','linux']) for (const arch of ['arm64','amd64']) {
      assert(readFileSync(binary(os+'-'+arch)).includes(bytes), os+' '+arch+' '+name)
    }
    sums += createHash('sha256').update(bytes).digest('hex') + '  ' + name + '\n'
  }
  assert.equal(readFileSync(join(out,'SHA256SUMS'),'utf8'),sums)
  console.log('PASS package export, paths, permissions, checksums and shared bytes in all four binaries')
} finally {
  rmSync(temp,{recursive:true,force:true})
}
