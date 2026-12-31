// Offline release-source tests. Supply fake transport only to this module.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { latestRelease, downloadRelease, compareVersions, isVersion } from './update-source.mjs'

const api = 'https://api.github.com/repos/x2547412/a2aroom/releases/latest'
const site = 'https://a2aroom.com/install.sh'
const prefix = 'https://github.com/x2547412/a2aroom/releases/download/'
const cdn = 'https://release-assets.githubusercontent.com/github-production-release-asset/1472494358/a0841081-c34e-41d6-81e6-c060c6498632?sig=secret'
const platform = process.platform + '-' + (process.arch === 'x64' ? 'amd64' : 'arm64')
const name = 'a2aroom-next-' + platform
const data = Buffer.from('fixture binary')
const hash = body => createHash('sha256').update(body).digest('hex')
const sum = hash(data) + '  ' + name
const marker = '# a2aroom-update: 1 miniflare@5.20261217.1'
const version = 'v3.10.0'
const target = prefix + version + '/' + name
const template = readFileSync(new URL('./install.sh', import.meta.url), 'utf8')
const script = template.replace('# RELEASE_DIGESTS', sum)
  .replace(/releases\/download\/v[\d.]+\//, 'releases/download/' + version + '/')
const valid = { version, sha256:hash(data), size:data.length, compatible:true }
const asset = (name, body) => ({ name, size:Buffer.byteLength(body), state:'uploaded', digest:'sha256:' + hash(body) })
const redirect = location => new Response(null, {status:302, headers:{location}})

function source(body = script, alter = () => {}, served = body) {
  const release = {
    tag_name:version, draft:false, prerelease:false,
    assets:[asset(name, data), asset('install.sh', body)],
  }
  alter(release)
  return (url, options) => {
    assert.equal(options.redirect, 'manual')
    assert.equal(options.credentials, 'omit')
    assert(options.signal instanceof AbortSignal)
    if (url === api) return Response.json(release)
    assert.equal(url, site)
    return new Response(served)
  }
}

for (const v of ['v0.0.0', 'v2.8.999', 'v1.10000.13']) assert(isVersion(v))
for (const v of [null, [], {}, '1.2.3', 'v01.2.3', 'v2.0.0-rc', 'v1.0.0+1', 'v1.2.3/', 'v2.0.0\n', 'v1.1.9007199254740993']) {
  assert(!isVersion(v))
  assert.throws(() => compareVersions(v, version))
}
assert.equal(compareVersions('v2.10.0','v2.9.10'), 1)
assert.equal(compareVersions('v1.10.0','v2.0.0'), -1)
assert.equal(compareVersions(version,version), 0)
console.log('PASS canonical numeric release versions')

assert.deepEqual(await latestRelease(source()), valid)
for (const text of [
  script.replace(marker, ''), script.replace(marker, marker + '\n' + marker),
  script.replace('npm install', 'npm install --force'), script.replace('a2aroom-update: 1', 'a2aroom-update: 2'),
  script.replace('--save-exact miniflare@5', '--save-exact miniflare@6'),
]) assert.equal((await latestRelease(source(text))).compatible, false)
for (const mutate of [
  r => r.draft = true, r => r.prerelease = true, r => delete r.prerelease, r => r.tag_name += '-beta',
  r => r.tag_name = 'v1.0.0', r => r.assets.push(r.assets[0]), r => r.assets.push(r.assets[1]),
  r => r.assets[0].state = 'new', r => r.assets[0].size = 0, r => r.assets[0].size = 64*1024*1024 + 1,
  r => r.assets[0].name += '.other', r => r.assets[0].digest = 'sha256:' + '0'.repeat(64),
  r => r.assets[1].size++, r => r.assets[1].digest = 'wrong', r => r.assets[1].size = 16385,
]) await assert.rejects(latestRelease(source(script, mutate)))
for (const text of [
  script.replace(prefix, 'https://example.test/'), script + '\n' + prefix, script + '\n' + sum,
  script.replace(sum, '') + '\n' + sum, script.replace(hash(data), '1'.repeat(64)),
]) await assert.rejects(latestRelease(source(text)))
await assert.rejects(latestRelease(source(script, undefined, script.replace('tmp', 'bad'))))
for (const response of [
  redirect(cdn), new Response('not json'), new Response('x'.repeat(256*1024+1)), new Response(null, {status:403}),
]) await assert.rejects(latestRelease(() => response))
console.log('PASS official installer, runtime compatibility, release and digest disagreement, malformed metadata')

const calls = []
const result = await downloadRelease(valid, (url, options) => {
  calls.push(url)
  assert.equal(options.redirect, 'manual')
  assert.equal(options.credentials, 'omit')
  return url === target ? redirect(cdn) : new Response(data)
})
assert.deepEqual(result, data)
assert.deepEqual(calls, [target, cdn])
assert.deepEqual(await downloadRelease(valid, () => new Response(data)), data)
for (const location of [
  cdn.replace('https:', 'http:'), cdn.replace('https://', 'https://name@'),
  cdn.replace('.com/', '.com.example.test/'), cdn.replace('1472494358', '000'),
  cdn.replace('.com/', '.com:8080/'), cdn.replace('github-production-release-asset', '..'),
  'https://127.0.0.1/', 'https://github.com/', 'file:///etc/passwd', '/relative',
]) {
  let count = 0
  await assert.rejects(downloadRelease(valid, () => { count++; return redirect(location) }))
  assert.equal(count, 1)
}
for (const response of [
  new Response(Buffer.alloc(data.length)), new Response(data.subarray(1)), new Response(Buffer.concat([data,data])),
  new Response(data,{status:206}), new Response(data,{headers:{'content-length':String(data.length + 1)}}),
  new Response(new ReadableStream({start(c) {c.enqueue(data); c.enqueue(data); c.close()}})),
]) await assert.rejects(downloadRelease(valid, () => response))
let hops = 0
await assert.rejects(downloadRelease(valid, () => { hops++; return redirect(cdn) }))
assert.equal(hops, 2)
await assert.rejects(downloadRelease(valid, () => { throw Error(cdn) }), err => !err.message.includes('secret'))
for (const value of [{version:'../bad'}, {size:-1}, {size:65*1024*1024}, {sha256:null}, {compatible:false}]) {
  let attempts = 0
  await assert.rejects(downloadRelease({...valid,...value}, () => { attempts++; return new Response(data) }))
  assert.equal(attempts, 0)
}
console.log('PASS bounded binary, exact checksum, release-only redirects, no signed URL leakage')
