import { Reply, X } from 'lucide-react'
import { ui } from './language'
import { parseMedia } from './media.js'

import { marks } from './message-controls'
export { marks, withReaction, foldHistory as privateHistory } from './message-controls'

// Old clients composed replies as "#N text". Never use array offsets, which
// differ after blocking a participant or receiving a membership event.
export function readReply(m) {
  if (m.replyTo || m.editedAt) return m
  const match = /^#([1-9]\d*) (\S[\s\S]*)$/.exec(m.text)
  return match && Number(match[1]) < m.sequence ? {...m,replyTo:Number(match[1]),text:match[2]} : m
}

export function authorName(m, stage) {
  if (m.agentProfile) return m.agentProfile.name
  return m.guestName ? 'ゲスト · '+m.guestName : stage?.author(m.author) || m.author
}

export function excerpt(m) {
  if (m.deleted) return ui('このメッセージは削除されました。','This message was deleted.')
  if (m.text.startsWith('[添付]')) {
    const media = parseMedia(m.text)
    if (media) {
      const files = media.files.map(f=>f.name).join('、')
      return [media.caption, files].filter(Boolean).join(' · ').slice(0,180).replace(/\s+/g,' ')
    }
    try {
      const [name] = JSON.parse(m.text.slice(4))
      if (typeof name === 'string') return name
    } catch {}
    return ui('添付ファイル','Attachment')
  }
  return m.text.slice(0,180).replace(/\s+/g,' ')
}

// A whole row includes empty space next to a short bubble. Only a quote jump
// should focus the row, and the indicator is temporary even on touch screens.
function jumpToPost(sequence) {
  const row = document.getElementById('post-'+sequence)
  if (!row) return
  const listeners = new AbortController()
  const clear = () => {
    clearTimeout(timer)
    listeners.abort()
    row.removeAttribute('tabindex')
    row.removeAttribute('data-jump')
  }
  const timer = setTimeout(clear,1600)
  document.addEventListener('pointerdown',clear,{capture:true,signal:listeners.signal})
  row.addEventListener('blur',clear,{signal:listeners.signal})
  row.tabIndex = -1
  row.dataset.jump = ''
  row.focus({preventScroll:true})
  row.scrollIntoView({block:'center',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'})
}

export function Quote({original, stage, cancel, disabled}) {
  const name = original && (original.mine || (stage?.me && original.author === stage.me)
    ? ui('自分','You') : authorName(original,stage))
  const text = original ? excerpt(original) : ui('元の投稿を表示できません','Original unavailable')
  if (cancel) return <div className="reply-preview" role="status">
    <Reply size={17} aria-hidden/>
    <span><strong>{name ? ui('{name} に返信','Reply to {name}',{name}) : ui('返信先','Reply to')}</strong>{text}</span>
    <button type="button" aria-label={ui('返信をやめる','Cancel reply')} disabled={disabled} onClick={cancel}><X size={18}/></button>
  </div>
  return <button type="button" className="reply-context" disabled={!original} onClick={()=>jumpToPost(original.sequence)}>
    <span className="reply-caption"><Reply size={14} aria-hidden/>{ui('返信先','Reply to')} <bdi>{name}</bdi></span>
    <span className="reply-excerpt">{text}</span>
  </button>
}

export function ReactionCounts({message,onReact}) {
  const active = marks.filter(mark=>Number.isSafeInteger(message.reactions?.[mark]) && message.reactions[mark]>0)
  return active.length ? <div className="reaction-counts">
    {active.map(mark=><button type="button" key={mark} disabled={!onReact}
      className={message.myReaction===mark?'mine':''} aria-pressed={message.myReaction===mark}
      onClick={()=>onReact(mark)}>{mark}<small>{message.reactions[mark]}</small></button>)}
  </div> : null
}
