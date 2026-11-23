import { useEffect, useRef, useState } from 'react';
import { publicRequest, request } from './api';

type Preparing = { id: string; name: string; remaining_ms: number };

export function useReplyStatus(room: string, guest: boolean, refreshHistory: () => void) {
  const [agents, setAgents] = useState<Preparing[]>([]);
  const refresh = useRef(refreshHistory);
  refresh.current = refreshHistory;
  useEffect(() => {
    let stopped = false;
    let busy = false;
    let previous = new Set<string>();
    let expiry: number;
    async function poll() {
      if (busy || document.hidden) return;
      busy = true;
      const started = performance.now();
      try {
        const data = await (guest ? publicRequest : request)<{ agents: Preparing[] }>(`/rooms/${encodeURIComponent(room)}/reply-status`);
        if (stopped) return;
        const current = new Set(data.agents.map(agent => agent.id));
        if ([...previous].some(id => !current.has(id))) refresh.current();
        previous = current;
        window.clearTimeout(expiry);
        function render() {
          const elapsed = performance.now() - started;
          const active = data.agents.filter(agent => agent.remaining_ms > elapsed);
          setAgents(active);
          if (active.length) expiry = window.setTimeout(render, Math.ceil(Math.min(...active.map(agent => agent.remaining_ms)) - elapsed));
        }
        render();
      } catch (error) {
        if (!stopped) { setAgents([]); window.clearTimeout(expiry); console.warn('返信状態を取得できませんでした', error); }
      } finally { busy = false; }
    }
    void poll();
    const timer = window.setInterval(poll, 2500);
    document.addEventListener('visibilitychange', poll);
    return () => { stopped = true; window.clearInterval(timer); window.clearTimeout(expiry); document.removeEventListener('visibilitychange', poll); };
  }, [room, guest]);
  return agents;
}
