import {startWeb,webConfig} from './web-host.mjs'
export {controlWeb} from './web-host.mjs'
import { protectFederation } from './update.mjs'
import { startMesh, readConfig } from './peer-mesh.mjs'
import { publisher } from './publisher.mjs'
import { central, productionSite } from './link.mjs'
import { tunnel } from './tunnel.mjs'
import { DatabaseSync } from 'node:sqlite'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { start } from '../staging/local.mjs'
import { existsSync, lstatSync, unlinkSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export async function hostID(root,save) {
  const file=root+'/production-key.json'
  if (existsSync(file)) return (await publisher(file,save,productionSite)).host
  const guard=new DatabaseSync(root+'/daemon-lock')
  try {
    guard.exec('BEGIN IMMEDIATE')
    return (await publisher(file,save,productionSite)).host
  } finally { guard.close() }
}

export async function host(root, save, output, staging, production, meshFile, webFile) {
  const cfg=webFile && webConfig(webFile)
  if (cfg && !production) throw Error("400")
  const config = meshFile && readConfig(meshFile)
  process.chdir(fileURLToPath(new URL('../', import.meta.url)))
  const guard = new DatabaseSync(root + '/daemon-lock')
  guard.exec('BEGIN IMMEDIATE')
  const key = crypto.randomUUID() + crypto.randomUUID()
  const descriptor = root + '/host'
  // The embedded runtime can exit synchronously on SIGTERM before the
  // asynchronous teardown resumes. Remove only our own local control file
  // while the exclusive daemon lock is still held.
  let published
  function unpublish() {
    if (!published) return
    const current = lstatSync(descriptor, { throwIfNoEntry: false })
    if (current?.isFile() && current.dev === published.dev && current.ino === published.ino)
      unlinkSync(descriptor)
  }
  const child = spawn('./a2aroom-next', ['-ui'], { stdio: ['pipe', 'pipe', 'inherit'] })
  let mf, stopTunnel, mesh, web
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
    const signer = production && await publisher(root+'/production-key.json',save,site,cfg)
    const host = production ? signer.host : staging && JSON.parse(readFileSync(file, 'utf8'))
    // Never publish the catalog or private data from another environment.
    // The local room worker has no network role in peer-only mode.
    const peerOnly=config ? !config.official : !!cfg
    const offline=peerOnly ? () => {throw Error('Peer-only host forbids worker egress')} : undefined
    const hidden=cfg?.hiddenGuestRooms || []
    if(hidden.some(id=>!id.startsWith('fed-cli-'+host+'-')))throw Error('400')
    mf = await start(root + (production ? '/production-db' : '/host-db'), offline, key, site ? { CLI_HOST: host, CLI_CENTRAL: site, CLI_HIDDEN_GUESTS: hidden.join(',') } : {})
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
    // The installation guard and daemon lock are both held. Record the
    // opt-in before any preview tables, checkpoints or replay slots exist.
    if (production) protectFederation(root, !!config?.replicas, {recover:true})
    if (config?.peers.length) {
      mesh = await startMesh({root,identity:signer,h,config,webOrigin:cfg?.origin,directPause:cfg?.directPause})
      h.mesh = mesh.url
    }
    h.official = !peerOnly
    if(cfg) {
      if(mesh?.direct) protectFederation(root, true)
      web=await startWeb({root,h,cfg,domains:signer.domains,direct:mesh?.direct,replicas:mesh?.replicas})
    }
    if (site && h.official !== false) stopTunnel = tunnel(root, h, signer?.authenticate)
    save(descriptor, h)
    published = lstatSync(descriptor)
    process.once('exit', unpublish)
    output({ ready: true, portal: url, ...(site ? { host, directory: h.official === false ? null : site } : {}), ...(mesh ? { mesh:true } : {}), ...(web ? {web:cfg.origin} : {}) })
    // The public host remains live when central and relay close.
    process.on('SIGUSR2', () => child.stdin.write('stop\n'))
    await done
  } finally {
    web?.close()
    stopTunnel?.()
    await mesh?.close()
    process.off('exit', unpublish)
    unpublish()
    if (!child.killed && child.exitCode === null) child.kill()
    await mf?.dispose()
    guard.close()
  }
}
