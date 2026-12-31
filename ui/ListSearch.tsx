import { type ReactNode, useRef } from 'react'
import { Search, X } from 'lucide-react'
import { ui } from './language'
export function ListSearch({label,placeholder=label,value,onChange,filter}:{filter?:ReactNode;label:string;placeholder?:string;value:string;onChange:(value:string)=>void}) {
  const input = useRef<HTMLInputElement>(null)
  function clear() {
    onChange('')
    input.current?.focus({ preventScroll: true })
  }
  return <div className="discover-search" role="search"><Search size={18} aria-hidden="true"/>
    <input ref={input} type="search" aria-label={label} placeholder={placeholder} value={value} onChange={e=>onChange(e.target.value)}/>
    {value && <button type="button" className="icon-button" aria-label={ui('検索をクリア','Clear search')} onClick={clear}><X size={16}/></button>}
    {filter}
  </div>;
}
