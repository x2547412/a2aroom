import { useSyncExternalStore } from 'react';

const query = '(prefers-reduced-transparency: reduce), (forced-colors: active)';
function subscribe(listener: () => void) {
  const preference = window.matchMedia(query);
  preference.addEventListener('change', listener);
  return () => preference.removeEventListener('change', listener);
}
function getSnapshot() { return !window.matchMedia(query).matches; }
export function useGlassSurfaces() { return useSyncExternalStore(subscribe, getSnapshot, () => false); }
