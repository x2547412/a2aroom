import { ui } from './language';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { ApiError, request } from './api';
import { Avatar } from './Avatar';
import { GlassLayer, type GlassOptics } from './vendor/liquid-glass/glass-layer';
import { useGlassSurfaces } from './glass-preferences';
import './glass-toast.css';

// The library's toast surface optics, kept on our existing notification instead
// of replacing its delivery, actions, focus handling, or modal-aware portal.
const toastOptics: GlassOptics = {
  bendMode: 'radial', borderColor: '#000', borderAlpha: .08, borderWidth: .3,
  frostMix: .89, frostEdge: 1.15, saturation: 1.5, refraction: 1,
  bendDepth: .7, bendCurve: 12, dispersion: 0, magnify: 0,
  light: 0, cursorLight: false, shadow: 0,
  dark: { tintColor: '#000', borderColor: '#fff', borderAlpha: .79 },
};
const toastSlack = { x: 16, y: 32, fixedWidth: true };

export type IncomingMessage = {
  seq: number; id: string; room_id: string; room_name: string; sender: string; preview: string;
  author_user_id: string; author_agent_id: string | null;
};
type Props = { path?: string; onIncoming: (message: IncomingMessage) => void; onOpen: (message: IncomingMessage) => void };

export function MessageToast({ path = '/inbox', onIncoming, onOpen }: Props) {
  const [message, setMessage] = useState<IncomingMessage | null>(null);
  const receive = useRef(onIncoming);
  useLayoutEffect(() => { receive.current = onIncoming; }, [onIncoming]);
  useEffect(() => {
    let cursor: number | undefined;
    let stopped = false, syncing = false, pending = false;
    let socket: WebSocket | undefined, reconnect: number | undefined;
    let delay = 1000;
    function stop() {
      stopped = true;
      window.clearTimeout(reconnect);
      socket?.close();
    }
    async function sync() {
      if (stopped || document.hidden) return;
      if (syncing) { pending = true; return; }
      syncing = true;
      try {
        do {
          pending = false;
          const query = cursor === undefined ? '' : '?after=' + cursor;
          const { message: latest } = await request<{message: IncomingMessage | null}>(path + '/latest' + query);
          if (stopped) return;
          if (cursor === undefined) cursor = latest?.seq ?? 0;
          else if (latest && latest.seq > cursor && !document.hidden) {
            cursor = latest.seq;
            setMessage(latest);
            receive.current(latest);
          }
        } while (pending && !document.hidden);
      } catch (cause) {
        if (!stopped && cause instanceof ApiError && [401,403,404].includes(cause.status)) {
          stop(); setMessage(null);
        } else if (!stopped) console.warn(ui("新着メッセージを確認できませんでした", "Could not check for new messages"), cause);
      } finally { syncing = false; }
    }
    function connect() {
      if (stopped) return;
      const url = new URL('/api' + path + '/live', location.origin);
      url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      socket = new WebSocket(url);
      socket.onopen = () => { delay = 1000; void sync(); };
      socket.onmessage = event => { if (event.data === 'changed') void sync(); };
      socket.onclose = () => {
        if (!stopped) { reconnect = window.setTimeout(connect, delay); delay = Math.min(delay * 2, 30000); }
      };
    }
    void sync();
    connect();
    const timer = window.setInterval(sync, 30000);
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('online', sync);
    return () => {
      stop(); window.clearInterval(timer);
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('online', sync);
    };
  }, [path]);
  return message && <Banner key={message.id} message={message} dismiss={() => setMessage(null)}
    open={() => { setMessage(null); onOpen(message); }} />;
}

function Banner({ message, dismiss, open }: { message: IncomingMessage; dismiss: () => void; open: () => void }) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const glassEnabled = useGlassSurfaces();
  const paused = hovered || focused;
  const [host, setHost] = useState<Element>(document.body);
  const onDismiss = useRef(dismiss);
  useLayoutEffect(() => { onDismiss.current = dismiss; }, [dismiss]);
  useLayoutEffect(() => {
    // A native modal makes the rest of the page inert. Keep the banner accessible in the active dialog.
    const findHost = () => setHost(Array.from(document.querySelectorAll('dialog[open]')).at(-1) ?? document.body);
    findHost();
    const observer = new MutationObserver(findHost);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (paused) return;
    const timer = window.setTimeout(() => onDismiss.current(), 6500);
    return () => window.clearTimeout(timer);
  }, [paused]);
  return createPortal(<div className="message-toast glass-message-toast" data-glass-host="" data-glass-skip=""
    onPointerEnter={e => { if (e.pointerType === 'mouse') setHovered(true); }}
    onPointerLeave={() => setHovered(false)}
    onFocus={() => setFocused(true)} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false); }}>
    <GlassLayer material="clear" tint={.6} blur={10.25} swell={false} slack={toastSlack} optics={toastOptics} disabled={!glassEnabled} />
    <button type="button" className="toast-open" onClick={open}
      aria-label={ui(`${message.sender}から${message.room_name}に届いたメッセージを開く`, `Open message from ${message.sender} in ${message.room_name}`)}>
      <Avatar name={message.sender} subjectId={message.author_agent_id ?? message.author_user_id} agent={Boolean(message.author_agent_id)} size="small" />
      <span role="status"><strong>{message.sender}<small>{message.room_name}</small></strong><span className="toast-preview">{message.preview}</span></span>
    </button>
    <button type="button" className="icon-button" aria-label={ui("新着通知を閉じる", "Dismiss notification")} onClick={dismiss}><X size={16}/></button>
  </div>, host);
}
