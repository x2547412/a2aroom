import { useRef, useSyncExternalStore } from 'react'
import { Theme, SegmentedControl as Segments } from '@radix-ui/themes'

const dark = window.matchMedia('(prefers-color-scheme: dark)')
function read() {
  const choice = document.documentElement.dataset.appearance
  return choice === 'light' || choice === 'dark' ? choice : dark.matches ? 'dark' : 'light'
}
function subscribe(update) {
  const observer = new MutationObserver(update)
  observer.observe(document.documentElement, {attributes:true,attributeFilter:['data-appearance']})
  dark.addEventListener('change', update)
  return () => { observer.disconnect(); dark.removeEventListener('change', update) }
}

export function WorkspaceTheme({children}) {
  const appearance = useSyncExternalStore(subscribe,read)
  return <Theme appearance={appearance} accentColor="indigo" grayColor="slate" radius="medium"
    panelBackground="solid" hasBackground={false}>{children}</Theme>
}

export function SegmentedControl({ label, value, onChange, layout, children }) {
  return <Segments.Root aria-label={label} size="2" value={value}
    className={layout === 'fill' ? 'segment-fill' : undefined}
    onValueChange={next => { if (next && next !== value) onChange(next) }}>
    {children}
  </Segments.Root>
}

export function SegmentedControlItem({value,label}) {
  return <Segments.Item value={value}>{label}</Segments.Item>
}

// Close the portal before opening a native dialog. Its focus return target
// must be the permanent trigger, not a menu item which is about to unmount.
export function useMenuAction() {
  const trigger = useRef(null)
  const pending = useRef(null)
  function select(action) {
    return () => { pending.current = action }
  }
  function restore(event) {
    const action = pending.current
    pending.current = null
    if (!action || !trigger.current?.isConnected) return
    event.preventDefault()
    trigger.current.focus({preventScroll:true})
    action()
  }
  return {trigger, select, restore}
}
