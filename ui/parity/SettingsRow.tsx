import { ArrowUpRight, ChevronRight } from 'lucide-react'
import type { ReactNode } from 'react'
export function SettingsRow({
  page,
  label,
  note,
  icon,
  link,
  onClick,
}: {
  page?: string
  label: string
  note?: string
  icon: ReactNode
} & ({ link: { href: string; target: '_blank'; rel: string; 'aria-label': string }; onClick?: never }
  | { link?: never; onClick: () => void })) {
  const Arrow = link ? ArrowUpRight : ChevronRight
  const content = (
    <>
      <span className="settings-row-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="settings-row-text">
        <strong>{label}</strong>
        {note && <small>{note}</small>}
      </span>
      <Arrow className="settings-row-arrow" size={17} aria-hidden="true" />
    </>
  )
  return link
    ? <a className="settings-row" {...link}>{content}</a>
    : <button data-page={page} className="settings-row" type="button" onClick={onClick}>{content}</button>
}
