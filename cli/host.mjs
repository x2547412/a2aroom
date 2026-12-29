import { publisher } from './publisher.mjs'
import { central, productionSite } from './link.mjs'
import { tunnel } from './tunnel.mjs'
import { DatabaseSync } from 'node:sqlite'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { start } from '../staging/local.mjs'
import { existsSync, unlinkSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export async function host(root, save, output, staging, production) {
  process.chdir(fileURLToPath(new URL('../', import.meta.url)))
  const guard = new DatabaseSync(root + '/daemon-lock')
  guard.exec('BEGIN IMMEDIATE')
  const key = crypto.randomUUID() + crypto.randomUUID()
  const child = spawn('./a2aroom-next', ['-ui'], { stdio: ['pipe', 'pipe', 'inherit'] })
  let mf, stopTunnel
  const lines = createInterface({ input: child.stdout })
  const done = once(child, 'exit')
  const stop = () => child.stdin.end('quit\n')
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    const [url] = await Promise.race([
      once(lines, 'line'),
      done.then(() => {
        throw Error('503')
      }),
    ])
    const file = root + '/public-host'
    if (staging && !existsSync(file)) save(file, crypto.randomUUID().replaceAll('-', ''))
    const site = production ? productionSite : staging && central()
    const signer = production && await publisher(root+'/production-key.json',save,site)
    const host = production ? signer.host : staging && JSON.parse(readFileSync(file, 'utf8'))
    // Never publish the catalog or private data from another environment.
    mf = await start(root + (production ? '/production-db' : '/host-db'), undefined, key, site ? { CLI_HOST: host, CLI_CENTRAL: site } : {})
    const h = {
      production: !!production,
      host,
      central: site,
      deviceProof: true,
      portal: new URL(url).origin,
      private: (await mf.ready).origin,
      key,
      pid: process.pid,
    }
    if (site) stopTunnel = tunnel(root, h, signer?.authenticate)
    save(root + '/host', h)
    output({ ready: true, portal: url, ...(site ? { host, directory: site } : {}) })
    // The public host remains live when central and relay close.
    process.on('SIGUSR2', () => child.stdin.write('stop\n'))
    await done
  } finally {
    stopTunnel?.()
    if (existsSync(root + '/host')) unlinkSync(root + '/host')
    if (!child.killed && child.exitCode === null) child.kill()
    await mf?.dispose()
    guard.close()
  }
}
