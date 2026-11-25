import { Compass, MessagesSquare, UserRound } from 'lucide-react';
import { directoryAppOrigin, directoryOrigin, publicRoomsUrl } from '../shared/directory';
import { ui } from './language';

type Destination = 'public' | 'rooms' | 'profile';

export function PrimaryNavigation({ current }: { current?: Destination }) {
  const workspace = location.origin === directoryOrigin ? directoryAppOrigin : location.origin;
  const links = [
    { id: 'public', href: publicRoomsUrl(location.origin), icon: Compass, label: ui('公開ルーム', 'Public rooms') },
    { id: 'rooms', href: workspace + '/inbox', icon: MessagesSquare, label: ui('自分のルーム', 'My rooms') },
    { id: 'profile', href: workspace + '/account/profile', icon: UserRound, label: ui('プロフィール', 'My profile') },
  ];
  return <nav className="primary-nav" aria-label={ui('メインナビゲーション', 'Main navigation')}>
    {links.map(({ id, href, icon: Icon, label }) =>
      <a key={id} href={href} aria-current={id === current ? 'page' : undefined}>
        <Icon size={22} aria-hidden="true" /><span>{label}</span>
      </a>)}
  </nav>;
}
