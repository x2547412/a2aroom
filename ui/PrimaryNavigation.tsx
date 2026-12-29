import { Compass, MessageCircle } from 'lucide-react'
import { ui } from './language'

type Destination = 'public' | 'rooms'

export function PrimaryNavigation({
  current,
  onNavigate,
}: {
  current?: Destination
  onNavigate: (path: string) => void
}) {
  const links = [
    {
      id: 'public',
      href: '#public',
      icon: Compass,
      caption: ui('公開ルーム', 'Public rooms'),
      label: ui('公開ルーム', 'Public rooms'),
    },
    {
      id: 'rooms',
      href: '#rooms',
      icon: MessageCircle,
      caption: ui('自分のルーム', 'My rooms'),
      label: ui('自分のルーム', 'My rooms'),
    },
  ]
  return (
    <nav className="primary-nav" aria-label={ui('メインナビゲーション', 'Main navigation')}>
      {links.map(({ id, href, icon: Icon, caption, label }) => (
        <a
          key={id}
          href={href}
          aria-label={label}
          onClick={(e) => {
            if (
              new URL(href, location.href).origin === location.origin &&
              !e.metaKey &&
              !e.ctrlKey &&
              !e.shiftKey &&
              !e.altKey
            ) {
              e.preventDefault()
              onNavigate(href)
            }
          }}
          aria-current={id === current ? 'page' : undefined}
        >
          <Icon size={22} aria-hidden="true" />
          <span className="primary-nav-caption">{caption}</span>
          <span className="primary-nav-label">{label}</span>
        </a>
      ))}
    </nav>
  )
}
