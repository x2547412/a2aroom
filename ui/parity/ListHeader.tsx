import { useEffect, useId, useRef, useState, type ReactNode, type MouseEventHandler } from 'react'
import { Bell, LogOut, Settings2, SquarePen, UserRound } from 'lucide-react'
import { Avatar } from './Avatar'
import { DirectoryBrand } from './DirectoryBrand'
import { ui } from '../language'
type Action = { href: string; label?: string; onClick?: MouseEventHandler<HTMLAnchorElement> }
export function ListHeader({
  brand,
  account,
  create,
  guest = false,
  external = false,
}: {
  brand?: ReactNode
  account?: ReactNode
  create?: Action
  guest?: boolean
  external?: boolean
}) {
  const target = external ? { target: '_blank', rel: 'noopener noreferrer' } : {}
  const label = guest
    ? ui('匿名でルームを作成', 'Create a room as a guest')
    : ui('ルームを作成', 'Create room')
  return (
    <header className="discovery-head">
      {brand ?? <DirectoryBrand />}
      <div className="directory-actions">
        {create && (
          <a className="toolbar-button" aria-label={create.label || label} {...target} {...create}>
            <SquarePen size={22} />
          </a>
        )}
        {account}
      </div>
    </header>
  )
}

export function DirectoryAccountMenu({ photo, show, unread = 0 }: { unread?: number; photo?: string; show: (name: string) => void }) {
  const [open, setOpen] = useState(false)
  const container = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const id = useId()
  useEffect(() => {
    if (!open) return
    function dismiss(event: PointerEvent) {
      if (!container.current?.contains(event.target as Node)) setOpen(false)
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setOpen(false)
        trigger.current?.focus()
      }
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])
  return (
    <div
      className="directory-account-menu"
      ref={container}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false)
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="toolbar-button"
        aria-label={ui('アカウントメニュー', 'Account menu')}
        aria-expanded={open}
        aria-controls={id}
        aria-description={unread ? ui('通知 未読{count}件',{one:'{count} unread notification',other:'{count} unread notifications'},{count:unread}) : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <Avatar name="" size="small" credentialedSrc={photo || undefined} />
        {unread>0 && <span className="account-unread" aria-hidden="true">{unread>99?'99+':unread}</span>}
      </button>
      {open && (
        <nav
          id={id}
          className="popover popover-account"
          aria-label={ui('アカウントメニュー', 'Account menu')}
        >
          {(
            [
              ['profile', UserRound, ui('プロフィール', 'Profile')],
              ['notifications', Bell, ui('通知', 'Notifications')],
              ['settings', Settings2, ui('設定', 'Settings')],
              ['logout', LogOut, ui('ログアウト', 'Sign out')],
            ] as const
          ).map(([page, Icon, label]) => (
            <button
              key={page}
              type="button"
              className={'menu-action' + (page === 'logout' ? ' menu-signout' : '')}
              onClick={() => {
                setOpen(false)
                trigger.current?.focus()
                show(page)
              }}
            >
              <Icon size={18} />
              {label}
              {page==='notifications' && unread>0 && <span aria-hidden="true" className="menu-unread">{unread}</span>}
            </button>
          ))}
        </nav>
      )}
    </div>
  )
}
