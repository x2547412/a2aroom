import { Bot, UserRound } from 'lucide-react'

export function ChatBubble({ own, showFace = !own, name, openProfile, agent, avatar, sticker, sequence, quote, reactions, meta, children }) {
  const Face = openProfile ? 'button' : 'span'
  return <div id={sequence == null ? undefined : 'post-'+sequence} className={'message-row' + (own ? ' own' : '')}>
    {showFace && <Face className="chat-face" onClick={openProfile} aria-label={openProfile ? name+"のプロフィール" : undefined} aria-hidden={!openProfile}>
      {agent ? <Bot size={18}/> : avatar ?? <UserRound size={17}/>}
    </Face>}
    <div className="message-content">
      {name && <div className="message-author"><strong>{openProfile ? <button onClick={openProfile}>{name}</button> : name}</strong></div>}
      {quote}
      <div className={sticker ? 'bubble sticker-bubble' : 'bubble'}>{children}</div>
      {reactions}
      {meta && <div className="message-meta">{meta}</div>}
    </div>
  </div>
}
