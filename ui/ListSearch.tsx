import { type ReactNode, useRef } from 'react'
import { TextField, IconButton } from '@radix-ui/themes'
import { Search, X } from 'lucide-react'
import { ui } from './language'
export function ListSearch({label,placeholder=label,value,onChange,filter}:{filter?:ReactNode;label:string;placeholder?:string;value:string;onChange:(value:string)=>void}) {
  const input = useRef<HTMLInputElement>(null)
  function clear() {
    onChange('')
    input.current?.focus({ preventScroll: true })
  }
  return <div className="discover-search" role="search">
    <TextField.Root size="3" variant="surface" ref={input} type="search" aria-label={label}
      placeholder={placeholder} value={value} onChange={e=>onChange(e.target.value)}>
      <TextField.Slot side="left"><Search size={17} aria-hidden="true"/></TextField.Slot>
      {(value || filter) && <TextField.Slot side="right" onPointerDown={event=>{
        // A portaled filter option must not focus the input and reopen the keyboard.
        if (!event.currentTarget.contains(event.target as Node)) event.stopPropagation()
      }}>
        {value && <IconButton type="button" variant="ghost" size="1" color="gray" className="icon-button"
          aria-label={ui('検索をクリア','Clear search')} onClick={clear}><X size={16}/></IconButton>}
        {filter}
      </TextField.Slot>}
    </TextField.Root>
  </div>
}
