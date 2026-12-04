import type { MouseEvent } from 'react';

export function navigateWithinApp(path: string, replace = false) {
  const target = new URL(path, location.href);
  if (target.origin !== location.origin) {
    if (replace) location.replace(target.href);
    else location.assign(target.href);
    return;
  }
  if (target.href === location.href) return;
  const state = replace ? { ...history.state } : { fromAppPage: true };
  if (target.pathname === '/inbox' && (location.pathname === '/' || location.pathname === '/explore'))
    state.exploreSearch = location.search;
  if (replace) history.replaceState(state, '', target);
  else history.pushState(state, '', target);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

export function followAppLink(event: MouseEvent<HTMLElement>, path: string, after?: () => void) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  event.preventDefault();
  after?.();
  navigateWithinApp(path);
}
