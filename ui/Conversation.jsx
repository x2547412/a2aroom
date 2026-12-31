import { Send } from 'lucide-react'
import { ui } from './language'

// Each adapter owns its history, session, draft and send policy. Share the
// scroll container and leave the composer directly under the measured panel.
export function ChatPanel({scroll, onScroll, label = '投稿履歴', translate, messagesId, history, children}) {
  return <main className="main-panel">
    <section className="chat-panel" translate={translate}>
      <div className="chat-scroll" tabIndex={-1} ref={scroll} aria-label={label} onScroll={onScroll}>
        <div className="chat-inner" id={messagesId}>{history}</div>
      </div>
      {children}
    </section>
  </main>
}

export function ComposerLine({disabled, busy, children}) {
  return <div className="composer-line">
    {children}
    <button type="submit" aria-label={ui('送信','Send')} className="send-button" aria-busy={busy} disabled={disabled}>
      <Send size={20} strokeWidth={1.9}/>
    </button>
  </div>
}
