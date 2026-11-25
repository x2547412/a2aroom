import { Compass, MessageCircle } from 'lucide-react';
import { directoryAppOrigin, directoryOrigin, publicRoomsUrl } from '../shared/directory';
import { ui } from './language';

type Destination = 'public' | 'rooms';

export function PrimaryNavigation({ current, onNavigate, guest = false }: { current?: Destination; onNavigate?: (path: string) => void; guest?: boolean }) {
  const workspace = location.origin === directoryOrigin ? directoryAppOrigin : location.origin;
  const links = [
    { id: 'public', href: onNavigate ? (guest ? location.pathname : "/account/explore") : publicRoomsUrl(location.origin), icon: Compass, label: ui('公開ルーム', 'Public rooms') },
    { id: 'rooms', href: guest ? location.pathname + '?view=rooms' : workspace + '/inbox', icon: MessageCircle, label: ui('自分のルーム', 'My rooms') },
  ];
  return <nav className="primary-nav" aria-label={ui('メインナビゲーション', 'Main navigation')}>
    {links.map(({ id, href, icon: Icon, label }) =>
      <a key={id} href={href} onClick={e => { if (onNavigate && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) { e.preventDefault(); onNavigate(new URL(href, location.href).pathname + new URL(href, location.href).search); } }} aria-current={id === current ? 'page' : undefined}>
        <Icon size={22} aria-hidden="true" /><span>{label}</span>
      </a>)}
  </nav>;
}
