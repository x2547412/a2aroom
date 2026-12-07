import { YenWork } from './YenWork';
import { WorkPage } from './WorkPage';
import { StrictMode, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { EmbeddedDirectory, PublicHome } from './Directory';
import { SiteInformation, isInformationPage } from './SiteInformation';
import { navigateWithinApp } from './navigation';
import { RequestPage } from './RequestPage';
import { NavigationShell } from './PrimaryNavigation';
import { App } from './App';
import { directoryEmbedPath, directoryOrigin, publicRoomsUrl } from '../shared/directory';
import './styles.css';

const root = document.getElementById('root');
if (!root) throw new Error('Root element not found');
function subscribe(listener: () => void) {
  window.addEventListener('popstate', listener);
  return () => window.removeEventListener('popstate', listener);
}

function BrowserApp() {
  const route = useSyncExternalStore(subscribe, () => location.pathname + location.search);
  const path = location.pathname;
  if(path==='/work' && (location.origin==='https://staging.a2aroom.com'||['localhost','127.0.0.1'].includes(location.hostname)) && new URLSearchParams(location.search).get('preview')==='yen') return <YenWork/>;
  if(path==='/work')return <WorkPage key={route}/>;
  if (/^\/requests(?:\/items\/\d+|\/[^/]+)?$/.test(path)) return <RequestPage key={route}/>;
  if (isInformationPage(path)) return <SiteInformation path={path}/>;
  const directory = path === '/explore' || (location.origin === directoryOrigin && path === '/');
  return directory ? <PublicHome/> : <App/>;
}

root.addEventListener('click', event => {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
  if (!link || link.target || link.hasAttribute('download') || link.origin !== location.origin || !isInformationPage(link.pathname)) return;
  event.preventDefault();
  navigateWithinApp(link.href);
});

if (/^\/directory\/?$/.test(location.pathname)) location.replace(publicRoomsUrl(location.origin, location.search));
else createRoot(root).render(<StrictMode>{location.pathname === directoryEmbedPath ? <EmbeddedDirectory/> : <NavigationShell><BrowserApp/></NavigationShell>}</StrictMode>);
