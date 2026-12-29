// Public and private clients share the text restrictions. An edit cannot convert
// a post into an attachment descriptor, an MLS control or a payment card.
export const marks = ['👍','❤️','😄','🎉','🙏']
export function withReaction(message, mark) {
  const reactions = {...message.reactions}
  if (message.myReaction) reactions[message.myReaction] = Math.max(0,(reactions[message.myReaction] || 0)-1)
  if (mark) reactions[mark] = (reactions[mark] || 0)+1
  return {...message, reactions, myReaction:mark}
}
export const canEditText = text => typeof text === 'string' &&
  !/^\[(?:添付\]|スタンプ：|(?:reply|reaction|change):)/.test(text.trimStart())
export function validEdit(text) {
  return canEditText(text) && !!text.trim() && new TextEncoder().encode(text).length <= 8192
}
export const deletedText = 'このメッセージは削除されました。'
export function changeControl(sequence, text = null, revision = undefined) {
  if (!Number.isSafeInteger(sequence) || sequence < 1 ||
      (revision != null && (!Number.isSafeInteger(revision) || revision < 0)) ||
      (text !== null && !validEdit(text))) throw Error('400')
  return '[change:v1:'+sequence+':'+(revision ?? '*')+':'+(text===null?'delete]':'edit]'+text.trim())
}

function applyChange(message, control, match) {
  if (!message || message.deleted || message.payer || message.payment || message.missing ||
      !message.author || message.author !== control.author || control.payer) return 403
  if (match[2] !== '*' && Number(match[2]) !== (message.revision || 0)) return 409
  if (match[3] === 'delete') {
    if (match[4]) return 400
    message.deleted = true
    message.text = deletedText
    delete message.replyTo
    delete message.editedAt
    delete message.reactions
    delete message.myReaction
  } else {
    if (!canEditText(message.text) || !validEdit(match[4])) return 400
    message.text = match[4].trim()
    message.editedAt = control.postedAt || control.sequence
  }
  message.revision = control.sequence
  return 200
}
const changePattern = /^\[change:v1:([1-9]\d*):(\d+|\*):(edit|delete)\]([\s\S]*)$/

// Preflight immediately after sync, inside the same device lock as sealing.
// The receiving clients also validate every change independently below.
export function checkChange(log, me, text) {
  const match = changePattern.exec(text)
  if (!match) throw Error('400')
  const message = foldHistory(log, me).find(m=>m.sequence===Number(match[1]))
  const status = applyChange(message, {author:me}, match)
  if (status !== 200) throw Error(String(status))
}

// Only accept controls from the non-counting, encrypted reaction channel.
// A literal control posted as an ordinary message is never interpreted.
export function foldHistory(log, me) {
  const messages = new Map()
  const choices = new Map()
  for (const m of log) {
    if (m.reaction) {
      const change = changePattern.exec(m.text)
      if (change) {
        applyChange(messages.get(Number(change[1])),m,change)
        continue
      }
      const action = /^\[reaction:v1:(\d+):(.*)\]$/.exec(m.text)
      if (!action || m.payer || (action[2] !== '' && !marks.includes(action[2]))) continue
      const sequence = Number(action[1])
      const message = messages.get(sequence)
      if (!message || message.deleted) continue
      const key = sequence+':'+m.author
      const next = withReaction({...message,myReaction:choices.get(key)},action[2])
      if (m.author !== me) next.myReaction = message.myReaction
      choices.set(key,action[2])
      messages.set(sequence,next)
    } else {
      const match = /^\[reply:v1:(\d+)\]/.exec(m.text)
      // Don't mutate the persisted MLS log when folding edits.
      messages.set(m.sequence,match && Number(match[1]) > 0 && Number(match[1]) < m.sequence
        ? {...m,replyTo:Number(match[1]),text:m.text.slice(match[0].length)} : {...m})
    }
  }
  return [...messages.values()]
}
