import { realmName } from './realm'
const realms = (host, sub, generation) =>
  [1, 2, 3].map((i) => host.env.HOST.getByName(realmName(sub, generation, i)))
// Track generations before any remote issue or replacement. A process crash
// or a partial realm outage must not make a generation unreachable at closure.
const track = (host, generation) => host.put('vault-generation:' + generation, { generation })
async function retireGeneration(host, sub, generation) {
  const results = await Promise.allSettled(
    realms(host, sub, generation).map(async realm => realm.clearShare()),
  )
  if (results.every(result => result.status === 'fulfilled')) {
    host.sql.exec('DELETE FROM records WHERE k=?', 'vault-generation:' + generation)
  }
}
function requireValue(ok, status = 403) {
  if (!ok) throw new Response(null, { status })
}
export async function vault(host, sub, path, device, b, digest) {
  const owner = b.owner || device.id
  requireValue(typeof owner === 'string' && host.get('device:' + owner)?.verified)
  const key = 'archive:' + owner
  const current = host.get(key)
  const authorized = owner === device.id || (digest && current?.digest === digest)
  if (path === 'vault-unlock') {
    requireValue(device.verified && digest && current?.digest === digest && current.generation === b.generation)
    host.put('dm-access:' + device.id, { owner, generation: current.generation })
    return true
  }
  if (path === 'vault-read') {
    requireValue(current, 404)
    return { generation: current.generation, revision: current.revision, blob: current.blob }
  }
  if (path === 'vault-open') {
    const write = b.write === true
    requireValue(write ? authorized : current)
    const generation = write ? crypto.randomUUID() : current.generation
    if (write) track(host, generation)
    const tokens = await Promise.all(
      realms(host, sub, generation).map(async (realm) => {
        try {
          return await realm.issue(write)
        } catch {
          return null
        }
      }),
    )
    if (write && !tokens.every(Boolean)) await retireGeneration(host, sub, generation)
    requireValue(tokens.filter(Boolean).length >= (write ? 3 : 2), 503)
    if (write) {
      const prior = host.get('setup:' + device.id)
      const abandoned = prior && host.get('archive:' + prior.owner)?.generation !== prior.generation
      if (abandoned) track(host, prior.generation)
      host.put('setup:' + device.id, {
        generation,
        owner,
        previous: current?.generation,
        revision: current?.revision,
        until: Date.now() + 300000,
      })
      if (abandoned) await retireGeneration(host, sub, prior.generation)
    }
    return { tokens, generation }
  }
  requireValue(typeof b.blob === 'string' && b.blob.length < 440000 && b.blob.startsWith('eyJ'), 400)
  if (path === 'vault-sync') {
    requireValue(
      authorized && current && current.generation === b.generation && current.digest === digest,
      409,
    )
    requireValue(b.revision === current.revision, 409)
    host.put(key, { ...current, revision: current.revision + 1, blob: b.blob, time: Date.now() })
    if(b.newDM===true) host.notify()
    return current.revision + 1
  }
  requireValue(path === 'vault-save' && digest)
  const setup = host.get('setup:' + device.id)
  requireValue(
    setup &&
      setup.owner === owner &&
      setup.generation === b.generation &&
      setup.until > Date.now() &&
      setup.previous === current?.generation &&
      setup.revision === current?.revision,
    409,
  )
  const stores = realms(host, sub, setup.generation)
  requireValue((await Promise.all(stores.map((s) => s.hasShare()))).every(Boolean), 409)
  requireValue(
    host.get(key)?.generation === setup.previous &&
      host.get(key)?.revision === setup.revision &&
      host.get('setup:' + device.id)?.generation === setup.generation,
    409,
  )
  // Two browsers can both see the initial setup screen. Only the first may create an archive.
  if (b.initial === true) requireValue(!host.all('archive:').length, 409)
  const install = () => {
    if (current) track(host, current.generation)
    host.put(key, { owner, generation: setup.generation, blob: b.blob, digest, numericPin: b.numericPin === true, fourDigitPin: b.fourDigitPin === true, revision: 1, time: Date.now() })
    host.put('dm-access:' + device.id, { owner, generation: setup.generation })
    host.put('setup:' + device.id, null)
  }
  if (!current) install()
  else {
    // Do not let another save update this archive between the generation
    // check and the retirement of its viewer links.
    const status = await host.ctx.blockConcurrencyWhile(async () => {
      const latest=host.get(key)
      if (latest?.generation!==current.generation || latest.revision!==current.revision) return 409
      try {
        await host.env.HOST.getByName('private:dm').retireViewers(host.get('mesh-user')?.id,current.generation)
      } catch { return 503 }
      install()
      return 200
    })
    requireValue(status===200,status)
  }
  if (current) await retireGeneration(host, sub, current.generation)
  host.notify()
  return 1
}
