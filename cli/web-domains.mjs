// Cosmetic labels only. Never derive a destination, identity or permission
// from a label. An ordinary peer-only host makes no new network requests.
import { publicDomain } from '../staging/hostname.js'
import { domainVerifier } from '../staging/public-domain.js'

export function webDomains(cfg, host, verify = domainVerifier()) {
  const name = cfg?.publishDomain === true && new URL(cfg.origin).hostname
  if (name && (publicDomain(name) !== name || cfg.origin !== 'https://' + name)) throw Error('400')
  let binding, pending, retry = 0
  function refresh() {
    if (!name) return null
    const remaining = binding?.until - Date.now()
    const renew = remaining >= 31000 && remaining <= 45000
    if (remaining > 0 && !renew) return binding
    if (pending) return pending
    if (Date.now() < retry) return null
    // Do not delay local room operations or periodic signed advertisements.
    pending = verify(host, name, renew).catch(() => null).then(result => {
      pending = null
      binding = result
      if (!result) retry = Date.now() + 30000
      return result
    })
    return pending
  }
  function local() {
    refresh()
    return binding?.until > Date.now() ? binding : null
  }
  // A foreground listing can miss the renewal window on a quiet server.
  // Only the listing waits for the bounded DNS proof. Message operations and
  // mesh announcements keep the non-blocking path, even during an outage.
  async function forListing() {
    const valid = local()
    if (valid) return valid
    const proof = await pending
    return proof?.until > Date.now() && binding === proof ? proof : null
  }
  // One peer cannot churn through new DNS names on every catalog update.
  const recent = new Map()
  async function peer(id, hostname) {
    const now = Date.now()
    for (const [key, item] of recent) if (item.until <= now) recent.delete(key)
    if (recent.has(id)) {
      if (recent.get(id).name !== hostname) return null
    } else {
      if (recent.size >= 128) return null
      recent.set(id, { name:hostname, until:now+30000 })
    }
    return verify(id, hostname)
  }
  return { local, refresh, forListing, publish:!!name, peer:cfg?.verifyPeerDomains === true ? peer : null }
}

// A short-lived sidecar binds the public name to the exact signed snapshot.
// The original v1 catalog remains unchanged, including its replay clock.
export async function claimName(identity, hash) {
  const binding = identity.domains?.local()
  if (!binding) return
  const claim = await identity.sign({ kind:'domain', from:identity.host, hash, domain:binding.name })
  return { claim, binding }
}

export async function checkName(identity, from, hash, claim) {
  if (!identity.domains?.peer || typeof claim !== 'string' || claim.length > 1024) return
  const body = await identity.verify(claim, from)
  if (body.kind !== 'domain' || body.from !== from || body.hash !== hash ||
      Object.keys(body).sort().join(',') !== 'domain,from,hash,kind' ||
      !publicDomain(body.domain)) return
  const binding = await identity.domains.peer(from, body.domain)
  if (binding?.until > Date.now()) return { claim, binding }
}
