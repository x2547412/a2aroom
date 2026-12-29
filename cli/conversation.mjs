// A human-readable reference travels inside the existing MLS plaintext.
// Ignore references to missing, later or inaccessible messages.
export function conversation(log) {
  const posts = new Map()
  return log.map(message => {
    const match = /^↪ #([1-9]\d*)\n/.exec(message.text)
    const parent = match && posts.get(Number(match[1]))
    const result = parent ? {
      ...message, text:message.text.slice(match[0].length),
      replyTo:parent.sequence, thread:parent.thread ?? parent.sequence,
    } : message
    posts.set(message.sequence,result)
    return result
  })
}
