import { useLayoutEffect } from 'react';

// Store presentation state only. Room data is always fetched with the current session.
export type ListPosition = { query: string; pages: number; top: number };
const positions = new Map<string, { key: string; value: ListPosition }>();

export function listPosition(list: 'explore' | 'inbox', key: string) {
  const prior = positions.get(list);
  if (prior?.key === key) return prior.value;
  const value = { query: '', pages: 1, top: 0 };
  positions.set(list, {key, value});
  return value;
}

export function forgetListPositions() {
  positions.clear();
}

export function useListScroll(position: ListPosition | undefined, ready: boolean) {
  useLayoutEffect(() => {
    if (!position || !ready) return;
    const target = position.top;
    let restoring = true;
    const resize = new ResizeObserver(restore);
    function finish() {
      restoring = false;
      resize.disconnect();
    }
    function restore() {
      if (!restoring) return;
      window.scrollTo(0, target);
      if (Math.abs(window.scrollY - target) <= 1) finish();
    }
    function remember() {
      if (!restoring) position!.top = window.scrollY;
    }
    resize.observe(document.body);
    restore();
    window.addEventListener('scroll', remember);
    window.addEventListener('wheel', finish, {passive:true});
    window.addEventListener('touchstart', finish, {passive:true});
    window.addEventListener('keydown', finish);
    return () => {
      resize.disconnect();
      window.removeEventListener('scroll', remember);
      window.removeEventListener('wheel', finish);
      window.removeEventListener('touchstart', finish);
      window.removeEventListener('keydown', finish);
    };
  }, [position, ready]);
}
