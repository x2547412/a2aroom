import { useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeft, Search } from 'lucide-react'
import { ui } from './language'
import { ThreadSearch } from './ThreadSearch'

export function RoomHeader({truncated,path, back, actions, summary, loading, messages, scroll}) {
  const [finding, setFinding] = useState(false)
  const trigger = useRef(null)
  const previousScroll = useRef(null)
  useLayoutEffect(() => {
    if (!finding && previousScroll.current !== null) {
      if (scroll.current) scroll.current.scrollTop = previousScroll.current
      previousScroll.current = null
      trigger.current?.focus({preventScroll:true})
    }
  }, [finding, scroll])
  function openSearch() {
    previousScroll.current = scroll.current?.scrollTop ?? 0
    setFinding(true)
  }
  // External directory records can contain the transport URL as a placeholder.
  const description = summary?.description === summary?.origin ? '' : summary?.description
  const tags = summary?.tags || []
  const searching = finding && !loading && !!messages
  return <header className="app-bar room-header" data-finding={searching || undefined}>
    {searching ? <ThreadSearch truncated={truncated} messages={messages} scroll={scroll} close={() => setFinding(false)}/> : <>
      <button type="button" className="back-to-rooms" aria-label={ui('一覧に戻る', 'Back')} disabled={!back} onClick={back}>
        <ChevronLeft size={24}/>
      </button>
      {path}
      <div className="toolbar-actions">
        {!loading && messages?.length > 0 &&
          <button type="button" className="toolbar-button" aria-label={ui('会話内を検索','Search conversation')}
            ref={trigger} onClick={openSearch}><Search size={20}/></button>}
        {!loading && actions}
      </div>
    </>}
    {!loading && (description || tags.length > 0) && (
      <section className="room-summary" aria-label={ui('ルームの概要','Room summary')}>
        {tags.length > 0 && <div>{tags.map(tag=><span key={tag}>#{tag}</span>)}</div>}
        {description && <p>{description}</p>}
      </section>
    )}
  </header>
}
