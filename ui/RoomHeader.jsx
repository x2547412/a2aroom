import { useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeft, Search } from 'lucide-react'
import { ui } from './language'
import { ThreadSearch } from './ThreadSearch'

export function RoomHeader({path, back, actions, summary, loading, messages, scroll}) {
  const [finding, setFinding] = useState(false)
  const trigger = useRef(null)
  const restoreFocus = useRef(false)
  useLayoutEffect(() => {
    if (!finding && restoreFocus.current) {
      restoreFocus.current = false
      trigger.current?.focus({preventScroll:true})
    }
  }, [finding])
  function close() {
    restoreFocus.current = true
    setFinding(false)
  }
  // External directory records can contain the transport URL as a placeholder.
  const description = summary?.description === summary?.origin ? '' : summary?.description
  const tags = summary?.tags || []
  const searching = finding && !loading && !!messages
  return <header className="app-bar room-header" data-finding={searching || undefined}>
    {searching ? <ThreadSearch messages={messages} scroll={scroll} close={close}/> : <>
      <button type="button" className="back-to-rooms" aria-label={ui('一覧に戻る', 'Back')} disabled={!back} onClick={back}>
        <ChevronLeft size={24}/>
      </button>
      {path}
      <div className="toolbar-actions">
        {!loading && messages?.length > 0 &&
          <button type="button" className="toolbar-button" aria-label={ui('会話内を検索','Search conversation')}
            ref={trigger} onClick={() => setFinding(true)}><Search size={20}/></button>}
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
