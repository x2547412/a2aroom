// Display names are never URLs, navigation targets or host identifiers.
const special = new Set('alt arpa corp example home internal intranet invalid lan local localdomain localhost localnet onion private svc test'.split(' '))
export function publicDomain(name) {
  if (typeof name !== 'string' || name.length > 190 || /[^a-z0-9.-]/.test(name)) return null
  const labels = name.split('.')
  if (/(?:^|\.)\d{1,3}(?:\.\d{1,3}){3}(?:\.|$)/.test(name)) return null
  if (labels.length < 2 || !/^[a-z]{2,63}$/.test(labels.at(-1)) || special.has(labels.at(-1))) return null
  for (const label of labels) {
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label) ||
        label.startsWith('xn--') || label === 'a2aroom' || label === 'localhost') return null
  }
  return name
}
