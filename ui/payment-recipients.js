// The first class is a case-sensitive account, the second is a canonical
// self-registered agent handle. Never treat arbitrary g_ guest keys as payees.
export const isAgentPayee = value =>
  typeof value === 'string' && /^@[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && value.length >= 4 && value.length <= 33
export const isAccountPayee = value => typeof value === 'string' && /^@u_[\w-]{43}$/.test(value)
export function paymentMentions(text) {
  const tokens = text.match(/@[\w-]+/g) || []
  // Do not pick the first of several mentions, or a prefix of a malformed address.
  if (tokens.length !== 1 || (!isAccountPayee(tokens[0]) && !isAgentPayee(tokens[0]))) return []
  const [before, after] = text.split(tokens[0])
  if (/[a-zA-Z0-9_@.+-]$/.test(before) || /^\.[a-zA-Z0-9]/.test(after)) return []
  return tokens
}
