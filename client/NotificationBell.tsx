import { useEffect, useState } from 'react';
import { Bell } from 'lucide-react';
import { browserSession } from './api';
import { ui } from './language';
import { followAppLink } from './navigation';

export function NotificationBell() {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let socket: WebSocket | undefined, loading = false, pending = false, ready = false;
    async function refresh() {
      if (!ready || document.hidden || controller.signal.aborted) return;
      if (loading) { pending = true; return; }
      loading = true;
      try {
        const res = await fetch('/api/notifications/unread-count', {cache:'no-store', signal:controller.signal});
        if (res.ok) {
          const {total} = await res.json() as {total:number};
          if (!controller.signal.aborted) setCount(total);
        } else if (res.status === 401) setCount(0);
      } catch { /* A later refresh retries transient failures. */ }
      finally { loading = false; if (pending) { pending = false; void refresh(); } }
    }
    function connect() {
      if (!ready || controller.signal.aborted || document.hidden) return;
      if (!socket || socket.readyState === WebSocket.CLOSED) {
        const url = new URL('/api/inbox/live',location.href);
        url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
        socket = new WebSocket(url);
        socket.onopen = refresh;
        socket.onmessage = e => { if (e.data === 'changed') void refresh(); };
      }
      void refresh();
    }
    async function resume() {
      if (!ready) ready = (await browserSession().catch(()=>null))?.authenticated === true;
      connect();
    }
    void resume();
    const timer = window.setInterval(resume, 10000);
    window.addEventListener('focus', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      controller.abort(); socket?.close(); clearInterval(timer);
      window.removeEventListener('focus', resume); document.removeEventListener('visibilitychange', resume);
    };
  }, []);
  const label = count ? ui(`通知（未読${count}件）`, `Notifications (${count} unread)`) : ui('通知','Notifications');
  return <a href="/notifications" className="toolbar-button notification-bell" title={label} aria-label={label}
    onClick={e=>followAppLink(e,'/notifications')}><Bell size={22}/>{count>0 && <span className="notification-count">{count>99?'99+':count}</span>}</a>;
}
