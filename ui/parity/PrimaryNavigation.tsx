import { getGlassEngine } from './vendor/liquid-glass/engine';
import { createContext, useContext, useLayoutEffect, useRef, useState, type Dispatch, type PointerEvent, type ReactNode, type SetStateAction } from 'react';
import { GlassLens } from './vendor/liquid-glass/glass-lens';
const navigateWithinApp = (href: string) => { location.hash = href; };
import { Compass, MessageCircle, Mail } from 'lucide-react';

import { ui } from '../language';

type Destination = 'public' | 'rooms' | 'dm';

type Unreads = {roomUnread?:number; dmUnread?:number};
type NavState = Unreads & { current?: Destination; readingRoom: boolean; visible: boolean; publicUrl: string };
const SetNavigation = createContext<Dispatch<SetStateAction<NavState | null>> | null>(null);

// Each page declares the same visibility and selection as its former inline nav.
export function NavigationPlacement({ current, roomUnread=0, dmUnread=0, readingRoom = false }: Unreads & { current?: Destination; readingRoom?: boolean }) {
  const setNavigation = useContext(SetNavigation);
  const publicUrl = '#public';
  useLayoutEffect(() => {
    setNavigation?.({ current, roomUnread, dmUnread, readingRoom, publicUrl, visible: true });
    return () => setNavigation?.(previous => previous && { ...previous, visible: false });
  }, [setNavigation, current, roomUnread, dmUnread, readingRoom, publicUrl]);
  return null;
}

export function NavigationShell({ children }: { children: ReactNode }) {
  const [navigation, setNavigation] = useState<NavState | null>(null);
  return <SetNavigation.Provider value={setNavigation}>
    {navigation && <PrimaryNavigation {...navigation}/>}
    {children}
  </SetNavigation.Provider>;
}

function PrimaryNavigation({ current, publicUrl, visible, readingRoom, roomUnread=0, dmUnread=0 }: NavState) {
  const count = {public:0,rooms:roomUnread,dm:dmUnread}
  const links = [
    { id: 'public', href: publicUrl, icon: Compass, caption: ui('Explore','Explore'), label: ui('公開ルーム', 'Public rooms') },
    { id: 'rooms', href: '#rooms', icon: MessageCircle, caption: ui('Rooms','Rooms'), label: ui('ルーム', 'Rooms') },
    { id: 'dm', href: '#dm', icon: Mail, caption: ui('DM','DM'), label: ui('DM','DM') },
  ] as const;
  const [desktop,setDesktop] = useState(()=>matchMedia('(min-width:800px)').matches);
  useLayoutEffect(()=>{
    const media = matchMedia('(min-width:800px)');
    const update = ()=>setDesktop(media.matches);
    media.addEventListener('change',update);
    return ()=>media.removeEventListener('change',update);
  },[]);
  const [fallback, setFallback] = useState(false);
  useLayoutEffect(() => { setFallback(!getGlassEngine()); }, []);
  const drag = useRef<{pointer:number; start:number; moved:boolean} | null>(null);
  const suppressClick = useRef(false);
  // While a drag settles, the original finger-following pill owns the selection.
  const [dragTarget, setDragTarget] = useState<Destination | null>(null);
  useLayoutEffect(() => {
    if (dragTarget === current) setDragTarget(null);
  }, [current, dragTarget]);

  function track(event:PointerEvent<HTMLElement>) {
    const gesture=drag.current;
    if (!gesture || event.pointerId!==gesture.pointer) return;
    const nav=event.currentTarget;
    if (!gesture.moved && Math.abs(event.clientX-gesture.start)<5) return;
    gesture.moved=true;
    nav.setPointerCapture(event.pointerId);
    const first=nav.querySelector('a')!.getBoundingClientRect();
    const position=Math.max(0, Math.min(links.length-1, (event.clientX-first.left)/first.width-.5));
    nav.style.setProperty('--drag-position', String(position*100)+'%');
    nav.dataset.dragging='true';
    return Math.round(position);
  }
  function reset(nav:HTMLElement) {
    drag.current=null; delete nav.dataset.dragging; nav.style.removeProperty('--drag-position');
  }
  return <nav onPointerDown={e=>{
    suppressClick.current=false;
    // GlassLens handles the pointer when WebGL is available. Keep CSS as a fallback.
    if(e.currentTarget.dataset.glassPointer!==String(e.pointerId) && e.button===0 && e.isPrimary && matchMedia('(max-width:799px)').matches)
      drag.current={pointer:e.pointerId,start:e.clientX,moved:false};
  }} onPointerMove={track} onPointerCancel={e=>reset(e.currentTarget)}
    onPointerUp={e=>{
      const index=track(e);
      reset(e.currentTarget);
      if(index===undefined) return;
      suppressClick.current=true;
      if(links[index].id!==current) {
        setDragTarget(links[index].id);
        navigateWithinApp(links[index].href);
      }
    }} onClickCapture={e=>{if(suppressClick.current){suppressClick.current=false;e.preventDefault();e.stopPropagation();}}}
    className="primary-nav" data-has-host="" data-css-lens={(!desktop && fallback) || undefined} data-glass-host="" inert={!visible} data-inactive={!visible || undefined} data-reading-room={readingRoom || undefined} aria-label={ui('メインナビゲーション', 'Main navigation')}>
    {!desktop && <GlassLens value={current ?? null} disabled={dragTarget !== null} dragMedia="(max-width:799px)"/>}
    {links.map(({ id, href, icon: Icon, caption, label }) =>
      <a key={id} data-glass-option="" href={href} aria-label={label} aria-description={count[id]?ui('未読{count}件','{count} unread',{count:count[id]}):undefined} onClick={e => { if (new URL(href,location.href).origin === location.origin && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) { e.preventDefault(); setDragTarget(null); navigateWithinApp(href); } }} aria-current={id === current ? 'page' : undefined}>
        {!desktop && id === current && <span data-glass-highlight="" aria-hidden="true" />}
        <span className="nav-glyph" aria-hidden="true"><Icon size={22} />
          {count[id]>0 && <span className="nav-unread">{count[id]>99?'99+':count[id]}</span>}</span><span className="primary-nav-caption">{caption}</span><span className="primary-nav-label">{label}</span>
      </a>)}
  </nav>;
}
