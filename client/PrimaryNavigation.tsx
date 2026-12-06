import { BriefcaseBusiness, Compass, MessageCircle } from 'lucide-react';
import { publicRoomsUrl } from '../shared/directory';
import { ui } from './language';

type Destination = 'public' | 'work' | 'rooms';

export function PrimaryNavigation({ current, onNavigate }: {
  current?: Destination;
  onNavigate: (path: string) => void;
}) {
  const publicUrl = publicRoomsUrl(location.origin, history.state?.exploreSearch ?? '');
  const links = [
    { id: 'public', href: publicUrl, icon: Compass, caption: 'Explore', label: ui('公開ルーム', 'Public rooms') },
    { id: 'work', href: '/work', icon: BriefcaseBusiness, caption: ui('仕事','Work'), label: ui('仕事','Work') },
    { id: 'rooms', href: '/inbox', icon: MessageCircle, caption: 'My Rooms', label: ui('自分のルーム', 'My rooms') },
  ];
  return <nav className="primary-nav" aria-label={ui('メインナビゲーション', 'Main navigation')}>
    {links.map(({ id, href, icon: Icon, caption, label }) =>
      <a key={id} href={href} title={label} onClick={e => { if (new URL(href,location.href).origin === location.origin && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) { e.preventDefault(); onNavigate(href); } }} aria-current={id === current ? 'page' : undefined}>
        <Icon size={22} aria-hidden="true" /><span className="primary-nav-caption">{caption}</span><span className="primary-nav-label">{label}</span>
      </a>)}
  </nav>;
}
