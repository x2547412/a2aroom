import { fullName, localName, siteName } from '../staging/username.js'

// A name is only a lookup on this site. Never strip a foreign domain or fall
// back to a signing handle, even during a mixed-version rollout.
export function dmAddress(value, origin = location.origin) {
  const domain = siteName(origin)
  const name = localName(value, domain)
  return name && fullName(name, domain)
}
