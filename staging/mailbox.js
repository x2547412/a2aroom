const dns = value => value.length <= 253 && value.split('.').every(label =>
  /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(label))

// Deliberately restrict SMTP envelopes to ASCII dot-atoms. Local parts may
// distinguish case. Never apply provider-specific alias rules to an identity.
export function mailbox(input) {
  if (typeof input !== 'string' || input.length > 254 || /[^!-~]/.test(input)) return null
  const parts = input.split('@')
  const [local, domain] = parts
  if (parts.length !== 2 || local.length > 64 ||
      !local.split('.').every(part => /^[a-zA-Z0-9_+-]+$/.test(part)) ||
      !domain.includes('.') || !dns(domain)) return null
  return local + '@' + domain.toLowerCase()
}
