import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'
import { ui } from './language'
import { parseMedia } from './media.js'
import { excerpt } from './ChatResponses'
import './thread-search.css'

// Search only the already rendered conversation. Never index attachment keys,
// encoded file contents or control events, or put a query into the URL.
function searchableText({text, deleted, reaction}) {
  if (deleted || reaction || typeof text !== 'string') return ''
  if (!text.startsWith('[添付]')) return text
  const media = parseMedia(text)
  return media ? [media.caption, ...media.files.map(file => file.name)].join('\n') : excerpt({text})
}

const normalize = text => text.normalize('NFKC').toLowerCase()

function center(pane, row) {
  const top = pane.getBoundingClientRect().top
  const bottom = pane.parentElement.querySelector('.composer-area')?.getBoundingClientRect().top ?? Infinity
  const available = Math.min(pane.clientHeight, bottom - top)
  const bounds = row.getBoundingClientRect()
  pane.scrollTop += bounds.top - top - Math.max(8, (available - bounds.height) / 2)
}

export function ThreadSearch({truncated,messages, scroll, close}) {
  const input = useRef(null)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(null)
  const term = normalize(query.trim())
  const hits = useMemo(() => term
    ? messages.filter(m => normalize(searchableText(m)).includes(term)).map(m => m.sequence)
    : [], [messages, term])
  const found = hits.indexOf(selected)
  const index = found < 0 ? hits.length - 1 : found
  const current = hits[index]

  useLayoutEffect(() => {
    input.current.focus({preventScroll:true})
  }, [])
  useLayoutEffect(() => {
    if (!Number.isSafeInteger(current) && !(typeof current==='string' && /^replica-[\w-]{43}$/.test(current))) return
    const pane = scroll.current
    const row = pane?.querySelector('#post-' + current)
    if (!row) return
    // Keep this hit selected even if another matching post arrives.
    if (selected !== current) setSelected(current)
    row.dataset.searchHit = ''
    center(pane, row)
    return () => { delete row.dataset.searchHit }
  }, [current, scroll, selected])

  function move(delta) {
    if (!hits.length) return
    const next = hits[(index + delta + hits.length) % hits.length]
    setSelected(next)
    if (next === current) {
      const row = scroll.current?.querySelector('[data-search-hit]')
      if (row) center(scroll.current, row)
    }
  }
  function update(text) {
    if (normalize(text.trim()) !== term) setSelected(null)
    setQuery(text)
  }
  function keyDown(e) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Escape') {
      e.preventDefault()
      close()
    } else if (e.target === input.current && ['Enter','ArrowUp','ArrowDown'].includes(e.key)) {
      e.preventDefault()
      move(e.key === 'ArrowUp' || (e.key === 'Enter' && e.shiftKey) ? -1 : 1)
    }
  }
  const label = ui('会話内を検索', 'Search conversation')
  return <div className="thread-search" role="search" aria-label={label} onKeyDown={keyDown}>
    <div className="discover-search">
      <Search size={18} aria-hidden="true"/>
      <input type="search" ref={input} aria-label={label} placeholder={truncated ? ui('直近500件を検索','Search last 500') : ui('メッセージを検索', 'Search messages')}
        autoComplete="off" spellCheck={false} autoCapitalize="off" autoCorrect="off" enterKeyHint="search"
        onChange={e => { if (!e.nativeEvent.isComposing) update(e.currentTarget.value) }}
        onCompositionEnd={e => update(e.currentTarget.value)} />
      <span role="status" aria-atomic="true">{term && (hits.length
        ? ui('{index} / {total}', '{index} of {total}', {index:index+1, total:hits.length})
        : ui('0件', 'No results'))}</span>
    </div>
    <button className="icon-button" type="button" aria-label={ui('前の検索結果','Previous match')}
      disabled={!hits.length} onClick={() => move(-1)}><ChevronUp size={20}/></button>
    <button className="icon-button" type="button" aria-label={ui('次の検索結果','Next match')}
      disabled={!hits.length} onClick={() => move(1)}><ChevronDown size={20}/></button>
    <button className="icon-button" type="button" aria-label={ui('検索を閉じる','Close search')}
      onClick={close}><X size={19}/></button>
  </div>
}
