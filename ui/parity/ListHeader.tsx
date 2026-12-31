import { useMenuAction } from './WorkspaceTheme'
import { type ReactNode, type MouseEventHandler } from 'react'
import { DropdownMenu, IconButton } from '@radix-ui/themes'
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
          <IconButton variant="ghost" color="gray" asChild><a className="toolbar-button" aria-label={create.label || label} {...target} {...create}>
            <SquarePen size={22} />
          </a></IconButton>
        )}
        {account}
      </div>
    </header>
  )
}

export function DirectoryAccountMenu({ photo, show, unread = 0, actions }: { actions?: string[]; unread?: number; photo?: string; show: (name: string) => void }) {
  const menu = useMenuAction()
  return <div className="directory-account-menu">
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger ref={menu.trigger}>
        <button type="button" id="account" data-signed-in="true" className="toolbar-button" aria-label={ui('アカウントメニュー', 'Account menu')}
          aria-description={unread ? ui('通知 未読{count}件',{one:'{count} unread notification',other:'{count} unread notifications'},{count:unread}) : undefined}>
          <Avatar name="" size="small" credentialedSrc={photo || undefined} />
          {unread>0 && <span className="account-unread" aria-hidden="true">{unread>99?'99+':unread}</span>}
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content onCloseAutoFocus={menu.restore} align="end" variant="soft" className="workspace-menu" aria-label={ui('アカウントメニュー','Account menu')}>
        {([
          ['profile', UserRound, ui('プロフィール', 'Profile')],
          ['notifications', Bell, ui('通知', 'Notifications')],
          ['settings', Settings2, ui('設定', 'Settings')],
          ['logout', LogOut, ui('ログアウト', 'Sign out')],
        ] as const).filter(([page])=>!actions || actions.includes(page)).map(([page, Icon, label]) =>
          <DropdownMenu.Item key={page} data-account-action={page} color={page==='logout'?'red':undefined} onSelect={menu.select(() => show(page))}>
            <Icon size={16} />{label}
            {page==='notifications' && unread>0 && <span className="menu-unread">{unread}</span>}
          </DropdownMenu.Item>)}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  </div>
}
