// Only explicit operator commands contact either source. The official installer
// is a second, independent statement of the GitHub asset digest, never shell input.
import { createHash } from 'node:crypto'

const latest = 'https://api.github.com/repos/x2547412/a2aroom/releases/latest'
const installer = 'https://a2aroom.com/install.sh'
const downloads = 'https://github.com/x2547412/a2aroom/releases/download/'
const runtime = 'miniflare@5.20261217.1'
const limit = 64 * 1024 * 1024
const digest = data => createHash('sha256').update(data).digest('hex')
const validSize = (size, max) => Number.isSafeInteger(size) && size > 0 && size <= max
const validHash = hex => typeof hex === 'string' && /^[a-f0-9]{64}$/.test(hex)

export function isVersion(s) {
  return typeof s === 'string' && /^v(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(s)
}

export function compareVersions(a, b) {
  if (!isVersion(a) || !isVersion(b)) throw Error('Invalid release version')
  const right = b.slice(1).split('.')
  for (const [i, part] of a.slice(1).split('.').entries()) {
    const delta = Number(part) - Number(right[i])
    if (delta) return Math.sign(delta)
  }
  return 0
}

function binaryName() {
  if (!['darwin', 'linux'].includes(process.platform) || !['x64', 'arm64'].includes(process.arch))
    throw Error('Unsupported update platform')
  return 'a2aroom-next-' + process.platform + '-' + (process.arch === 'x64' ? 'amd64' : 'arm64')
}

async function readBytes(request, url, max, binary = false) {
  const options = {
    redirect: 'manual', credentials: 'omit', cache: 'no-store',
    headers: { 'accept-encoding': 'identity' },
    signal: AbortSignal.timeout(binary ? 90000 : 15000),
  }
  try {
    let response = await request(url, options)
    // Only the fixed release download path may redirect, once, to this
    // repository's GitHub asset store. Never forward a cookie or a token.
    if (binary && response.status === 302) {
      await response.body?.cancel()
      const location = response.headers.get('location')
      if (!location || location.length > 8192 ||
          !/^https:\/\/release-assets\.githubusercontent\.com\/github-production-release-asset\/1472494358\/[a-f0-9-]{36}(?:\?[^#\s]*)?$/.test(location))
        throw Error()
      response = await request(location, options)
    }
    const length = response.headers.get('content-length')
    if (response.status !== 200 || !response.body ||
        (length !== null && (!/^\d+$/.test(length) || !validSize(Number(length), max)))) {
      await response.body?.cancel()
      throw Error()
    }
    const pieces = []
    let total = 0
    for await (const chunk of response.body) {
      total += chunk.byteLength
      if (total > max) throw Error()
      pieces.push(chunk)
    }
    if (!total || (length !== null && total !== Number(length))) throw Error()
    return Buffer.concat(pieces, total)
  } catch {
    // Fetch errors and signed CDN locations can include temporary credentials.
    throw Error('Could not retrieve verified update data')
  }
}

function asset(assets, name, max) {
  const found = assets.filter(row => row?.name === name)
  const row = found[0]
  if (found.length !== 1 || row.state !== 'uploaded' || !validSize(row.size, max) ||
      typeof row.digest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(row.digest))
    throw Error('Invalid release asset')
  return { size: row.size, sha256: row.digest.slice(7) }
}

function checkInstaller(bytes, version, binary) {
  const lines = bytes.toString('utf8').split('\n')
  const source = lines.filter(line => line.includes(downloads))
  const name = binaryName()
  const entries = lines.filter(line => line.includes(name))
  const sums = lines.indexOf(`expected=$(awk -v name="$name" '$2==name {print $1}' <<'SUMS'`)
  const end = lines.indexOf('SUMS')
  if (source.length !== 1 ||
      source[0].trim() !== `curl --proto '=https' --proto-redir '=https' -fsSL "${downloads}${version}/$name" -o "$tmp"` ||
      sums < 0 || end <= sums || entries.length !== 1 ||
      entries[0] !== binary.sha256 + '  ' + name ||
      !lines.slice(sums + 1, end).includes(entries[0]))
    throw Error('Official installer and release disagree')

  const markers = lines.filter(line => line.includes('a2aroom-update:'))
  const dependencies = lines.filter(line => line.trimStart().startsWith('npm install'))
  return markers.length === 1 && markers[0] === '# a2aroom-update: 1 ' + runtime &&
    dependencies.length === 1 && dependencies[0] ===
      'npm install --prefix "$runtime" --include=optional --omit=dev --ignore-scripts --no-audit --no-fund --save-exact ' + runtime
}

export async function latestRelease(request = fetch) {
  const name = binaryName()
  const bytes = await readBytes(request, latest, 256 * 1024)
  let release
  try {
    release = JSON.parse(bytes.toString('utf8'))
  } catch {
    throw Error('Invalid release metadata')
  }
  if (!isVersion(release?.tag_name) || release.draft !== false || release.prerelease !== false ||
      !Array.isArray(release.assets)) throw Error('Invalid stable release')
  const version = release.tag_name
  const binary = asset(release.assets, name, limit)
  const script = asset(release.assets, 'install.sh', 16 * 1024)
  const body = await readBytes(request, installer, script.size)
  if (body.length !== script.size || digest(body) !== script.sha256)
    throw Error('Official installer digest mismatch')
  return { version, ...binary, compatible: checkInstaller(body, version, binary) }
}

export async function downloadRelease(release, request = fetch) {
  const { version, sha256, size, compatible } = release
  if (!isVersion(version) || !validHash(sha256) || !validSize(size, limit) || compatible !== true)
    throw Error('Invalid or incompatible update')
  const bytes = await readBytes(request, downloads + version + '/' + binaryName(), size, true)
  if (bytes.length !== size || digest(bytes) !== sha256) throw Error('Release binary digest mismatch')
  return bytes
}
