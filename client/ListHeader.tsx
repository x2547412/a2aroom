import { useEffect, useId, useRef, useState, type ReactNode, type MouseEventHandler } from 'react';
import { LogIn, LogOut, Search, Settings2, SquarePen, UserRound, X } from 'lucide-react';
import { Avatar } from './Avatar';
import { DirectoryBrand, GitHubRepositoryLink } from './DirectoryBrand';
import { NotificationBell } from './NotificationBell';
import { directoryAvatarPath } from '../shared/directory';
import { followAppLink } from './navigation';
import { ui } from './language';
import { AppGlassPopupPanel, AppGlassPopupTrigger, useAppGlassPopup } from './GlassPopupParts';

export type DirectorySession = 'checking' | 'authenticated' | 'anonymous' | 'unavailable';
type Action = {href:string; onClick?:MouseEventHandler<HTMLAnchorElement>};
export function ListHeader({account, action, create, guest=false, external=false}:{
  account?:ReactNode; action?:ReactNode; create?:Action; guest?:boolean; external?:boolean;
}) {
  const target = external ? {target:'_blank',rel:'noopener noreferrer'} : {};
  const label = guest ? ui('匿名でルームを作成','Create a room as a guest') : ui('ルームを作成','Create room');
  return <header className="discovery-head"><DirectoryBrand/><div className="directory-actions">
    <GitHubRepositoryLink/>
    {account}
    {action}
    {create && <a className="toolbar-button" aria-label={label} title={label} {...target} {...create}><SquarePen size={22}/></a>}
  </div></header>;
}

export function ListSearch({label,placeholder=label,value,onChange}:{label:string;placeholder?:string;value:string;onChange:(value:string)=>void}) {
  return <div className="discover-search" role="search"><Search size={18} aria-hidden="true"/>
    <input type="search" aria-label={label} placeholder={placeholder} value={value} onChange={e=>onChange(e.target.value)}/>
    {value && <button type="button" className="icon-button" aria-label={ui('検索をクリア','Clear search')} onClick={()=>onChange('')}><X size={16}/></button>}
  </div>;
}

type AccountMenuActions = { onLogout: () => void } | {
  session: Exclude<DirectorySession, 'authenticated'>;
  onSettings: () => void;
  onLogin?: () => void;
};

export function DirectoryAccountMenu({ appOrigin, ...actions }: {appOrigin: string} & AccountMenuActions) {
  const authenticated = 'onLogout' in actions;
  const glass = useAppGlassPopup();
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    function dismiss(event: PointerEvent) {
      if (!container.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') { setOpen(false); trigger.current?.focus(); }
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return <>{authenticated && <NotificationBell/>}<div className="directory-account-menu" ref={container}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
    <button ref={trigger} type="button" className="toolbar-button" aria-label={ui('アカウントメニュー', 'Account menu')}
      aria-expanded={open} aria-controls={id} data-glass-host={glass.enabled ? "" : undefined} onClick={() => setOpen(value => !value)}>
      <AppGlassPopupTrigger {...glass}/>
      <Avatar name="" size="small" credentialedSrc={authenticated ? appOrigin + directoryAvatarPath : undefined}/>
    </button>
    {open && <nav id={id} className="popover popover-account app-glass-popup" aria-label={ui('アカウントメニュー', 'Account menu')}
      data-glass-popup={glass.enabled ? "" : undefined} data-glass-skip={glass.enabled ? "" : undefined} data-open="">
      <AppGlassPopupPanel {...glass}/>
      <div className="glass-popup-menu-list" data-glass-list="">
      {authenticated ? <>
        <a data-glass-item="" className="menu-action" href="/account/profile" onClick={e => followAppLink(e, '/account/profile', () => setOpen(false))}><UserRound size={18}/>{ui('プロフィール', 'Profile')}</a>
        <a data-glass-item="" className="menu-action" href="/account" onClick={e => followAppLink(e, '/account', () => setOpen(false))}><Settings2 size={18}/>{ui('設定', 'Settings')}</a>
        <button type="button" data-glass-item="" className="menu-action menu-signout" onClick={() => { setOpen(false); trigger.current?.focus(); actions.onLogout(); }}><LogOut size={18}/>{ui('ログアウト', 'Sign out')}</button>
      </> : <>
        {actions.onLogin && actions.session === 'anonymous' ? <button data-glass-item="" className="menu-action" onClick={() => { setOpen(false); actions.onLogin?.(); }}>
          <LogIn size={18}/>{ui('ログイン', 'Sign in')}
        </button> : <a data-glass-item="" className="menu-action" href={appOrigin + '/?login=1'} onClick={() => setOpen(false)}>
          <LogIn size={18}/>{actions.session === 'unavailable' ? ui('トークを開く', 'Open chats') : ui('ログイン', 'Sign in')}
        </a>}
        <button data-glass-item="" className="menu-action" onClick={() => { setOpen(false); actions.onSettings(); }}><Settings2 size={18}/>{ui('設定', 'Settings')}</button>
      </>}
      </div>
    </nav>}
  </div></>;
}
