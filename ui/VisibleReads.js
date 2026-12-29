import { useEffect, useLayoutEffect, useRef, useState } from 'react'

// Poll counts for on-screen posts only. History sync (especially MLS
// catch-up), scrolling past a post, and opening a modal are not reads.
export function useVisibleReads(scroll, composer, messages, acknowledge) {
  const [counts, setCounts] = useState({})
  const send = useRef(acknowledge)
  useLayoutEffect(() => {
    send.current = acknowledge
  }, [acknowledge])
  const enabled = !!acknowledge && !!messages?.length
  useEffect(() => {
    const root = scroll.current
    if (!enabled || !root) return
    const visible = new Set()
    let timer,
      disposed = false,
      observer
    const viewport = window.visualViewport
    function schedule() {
      clearTimeout(timer)
      timer = setTimeout(sync, 220)
    }
    async function sync() {
      if (
        disposed ||
        !send.current ||
        document.visibilityState !== 'visible' ||
        document.querySelector('dialog[open],.post-actions,.mention-list')
      )
        return
      const top = viewport?.offsetTop || 0
      const bottom = top + (viewport?.height || innerHeight)
      const sequences = []
      for (const bubble of visible) {
        const bounds = bubble.getBoundingClientRect()
        if (bounds.bottom > top && bounds.top < bottom && bounds.height)
          sequences.push(Number(bubble.closest('.message-row').id.slice(5)))
      }
      for (let i = 0; i < sequences.length; i += 100) {
        const batch = sequences.slice(i, i + 100)
        try {
          const result = await send.current(batch)
          if (disposed) return
          setCounts((old) => {
            const next = { ...old }
            for (const seq of batch) next[seq] = result[seq] || 0
            return next
          })
        } catch {
          // Retry on the next history refresh without interrupting chat.
          return
        }
      }
    }
    function observe() {
      visible.clear()
      observer?.disconnect()
      if (document.hidden) return
      const inset = Math.max(
        0,
        root.getBoundingClientRect().bottom - (composer.current?.getBoundingClientRect().top ?? Infinity),
      )
      observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting && entry.intersectionRect.height > 0) visible.add(entry.target)
            else visible.delete(entry.target)
          }
          schedule()
        },
        { root, rootMargin: '0px 0px -' + inset + 'px 0px' },
      )
      for (const bubble of root.querySelectorAll('.message-row[id] .bubble')) observer.observe(bubble)
    }
    const resize = new ResizeObserver(observe)
    if (composer.current) resize.observe(composer.current)
    observe()
    document.addEventListener('visibilitychange', observe)
    document.addEventListener('close', schedule, true)
    viewport?.addEventListener('resize', schedule)
    window.addEventListener('online', schedule)
    return () => {
      disposed = true
      clearTimeout(timer)
      observer?.disconnect()
      resize.disconnect()
      document.removeEventListener('visibilitychange', observe)
      document.removeEventListener('close', schedule, true)
      viewport?.removeEventListener('resize', schedule)
      window.removeEventListener('online', schedule)
    }
  }, [scroll, composer, messages, enabled])
  return enabled ? counts : {}
}
