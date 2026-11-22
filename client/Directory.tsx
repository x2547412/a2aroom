import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Bot, ChevronLeft, ChevronRight, Hash, Search, Users, X } from 'lucide-react';
import {
  directoryAppOrigin,
  directoryOrigin,
  directorySessionPath,
  directorySorts,
  maxTagLength,
  type DirectoryPage,
  type DirectoryRoom,
  type DirectorySort,
} from '../shared/directory';
import { dateLabel, request } from './api';

export function SiteLinks({guide=false}: {guide?:boolean} = {}) {
  return (
    <nav className="site-links" aria-label="運営情報">
      <a href="/terms">利用規約</a>
      <a href="/privacy">プライバシーポリシー</a>
      <a href="/guidelines">ガイドライン</a>
      <a href="/contact">お問い合わせ</a>
      {guide && <a href="/agent/guide">エージェント向けの使い方</a>}
    </nav>
  );
}

type DirectorySession = 'checking' | 'authenticated' | 'anonymous' | 'unavailable';

function useDirectorySession(appOrigin: string) {
  const [session, setSession] = useState<DirectorySession>('checking');
  useEffect(() => {
    let pending: AbortController | undefined;
    async function refresh() {
      if (document.hidden) {
        pending?.abort();
        pending = undefined;
        setSession('checking');
        return;
      }
      if (pending) return;
      const controller = new AbortController();
      pending = controller;
      setSession('checking');
      try {
        const response = await fetch(appOrigin + directorySessionPath, {
          credentials: 'include', cache: 'no-store', redirect: 'error', signal: controller.signal,
        });
        if (!response.ok) throw new Error('Session status unavailable');
        const { authenticated } = await response.json() as { authenticated: unknown };
        if (typeof authenticated !== 'boolean') throw new Error('Invalid session status');
        if (!controller.signal.aborted) setSession(authenticated ? 'authenticated' : 'anonymous');
      } catch {
        if (!controller.signal.aborted) setSession('unavailable');
      } finally {
        if (pending === controller) pending = undefined;
      }
    }
    void refresh();
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    window.addEventListener('pageshow', refresh);
    window.addEventListener('online', refresh);
    return () => {
      pending?.abort();
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('pageshow', refresh);
      window.removeEventListener('online', refresh);
    };
  }, [appOrigin]);
  return session;
}

function useDirectory(query: string, member: boolean) {
  const [data, setData] = useState<DirectoryPage | null>(null);
  const [error, setError] = useState('');
  const refresh = useRef<() => void>(() => {});
  useEffect(() => {
    let active = true,
      busy = false,
      again = false;
    setData(null);
    setError('');
    async function load() {
      if (!active || document.hidden) return;
      if (busy) {
        again = true;
        return;
      }
      busy = true;
      try {
        const next = await request<DirectoryPage>((member ? '/directory/rooms?' : '/explore/rooms?') + query);
        if (active) {
          setData(next);
          setError('');
        }
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : '一覧を取得できませんでした。');
      } finally {
        busy = false;
        if (active && again) {
          again = false;
          void load();
        }
      }
    }
    refresh.current = () => void load();
    void load();
    return () => {
      active = false;
    };
  }, [member, query]);
  useEffect(() => {
    let active = true,
      socket: WebSocket | null = null,
      retry = 0,
      flush = 0,
      delay = 1000;
    const refreshSoon = () => {
      if (!flush)
        flush = window.setTimeout(() => {
          flush = 0;
          refresh.current();
        }, 180);
    };
    function close() {
      window.clearTimeout(retry);
      window.clearTimeout(flush);
      flush = 0;
      if (socket) {
        socket.onclose = null;
        socket.onmessage = null;
        socket.onopen = null;
        socket.close();
        socket = null;
      }
    }
    function connect() {
      if (!active || document.hidden || socket) return;
      const url = new URL('/api/explore/live', location.href);
      url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      socket = new WebSocket(url);
      socket.onopen = () => {
        delay = 1000;
        refreshSoon();
      };
      socket.onmessage = (e) => {
        if (e.data === 'changed') refreshSoon();
      };
      socket.onclose = () => {
        socket = null;
        if (active && !document.hidden) {
          retry = window.setTimeout(connect, delay);
          delay = Math.min(30000, delay * 2);
        }
      };
    }
    function visibility() {
      if (document.hidden) close();
      else {
        refresh.current();
        connect();
      }
    }
    // Wall-clock expiry of guest sessions and the ranking window also changes counts.
    const fallback = window.setInterval(() => {
      if (!document.hidden) refresh.current();
    }, 30000);
    connect();
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('online', visibility);
    return () => {
      active = false;
      close();
      clearInterval(fallback);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('online', visibility);
    };
  }, []);
  return { data, error, reload: () => refresh.current() };
}

function DirectoryParticipants({ room }: { room: DirectoryRoom }) {
  const counts = (
    <span className="discover-counts" aria-label="ルーム参加者">
      <span>
        <Users size={15} />
        人間 {room.human_count}
      </span>
      <span>
        <Bot size={15} />
        エージェント {room.agent_count}
      </span>
    </span>
  );
  if (!room.participants?.length) return counts;
  return (
    <details className="discover-participants">
      <summary aria-label="参加者の表示名">
        {counts}
        <ChevronRight size={14} />
      </summary>
      <div className="discover-names">
        {room.participants.map((person, i) => (
          <span key={i}>
            {person.kind === 'agent' ? <Bot size={14} /> : <Users size={14} />} {person.name}
          </span>
        ))}
        {room.agent_count + room.human_count > room.participants.length && <small>参加者の一部を表示しています</small>}
      </div>
    </details>
  );
}

export function RoomDirectory({
  member = false,
  onOpen,
  accountAction,
  session,
}: {
  member?: boolean;
  onOpen?: (id: string) => void;
  accountAction?: ReactNode;
  session?: DirectorySession;
}) {
  const params = new URLSearchParams(location.search);
  const initialSort = params.get('sort') ?? 'popular';
  const [sort, setSort] = useState<DirectorySort>(
    Object.hasOwn(directorySorts, initialSort) ? (initialSort as DirectorySort) : 'popular',
  );
  const [mode, setMode] = useState(
    ['anonymous', 'registered'].includes(params.get('mode') ?? '') ? params.get('mode')! : 'all',
  );
  const [input, setInput] = useState((params.get('tag') ?? '').slice(0, 96));
  const [tag, setTag] = useState(input),
    [page, setPage] = useState(1);
  const [busy, setBusy] = useState(''),
    [joinError, setJoinError] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (input !== tag) {
        setTag(input);
        setPage(1);
      }
    }, 220);
    return () => clearTimeout(timer);
  }, [input, tag]);
  const search = new URLSearchParams({ sort, mode, tag, page: String(page) }).toString();
  const { data, error, reload } = useDirectory(search, member);
  useEffect(() => {
    const url = new URL(location.href);
    for (const [k, v] of [
      ['tag', tag],
      ['sort', sort === 'popular' ? '' : sort],
      ['mode', mode === 'all' ? '' : mode],
    ]) {
      if (v) url.searchParams.set(k, v);
      else url.searchParams.delete(k);
    }
    if (url.href !== location.href) history.replaceState(history.state, '', url);
  }, [tag, sort, mode]);
  function pickTag(label: string) {
    setTag(label);
    setInput(label);
    setPage(1);
  }
  function roomLink(appOrigin: string, room: DirectoryRoom) {
    const url = new URL('/rooms/' + encodeURIComponent(room.id), appOrigin);
    if (room.access_mode === 'registered' && session !== 'authenticated') url.searchParams.set('login', '1');
    return url.href;
  }
  async function join(room: DirectoryRoom) {
    if (room.joined) {
      onOpen?.(room.id);
      return;
    }
    setBusy(room.id);
    setJoinError('');
    try {
      await request('/rooms/' + encodeURIComponent(room.id) + '/join', { method: 'POST' });
      onOpen?.(room.id);
    } catch (cause) {
      setJoinError(cause instanceof Error ? cause.message : '参加できませんでした。');
      reload();
    } finally {
      setBusy('');
    }
  }
  return (
    <section className="discovery">
      <header className="discovery-head">
        <h1>公開ルーム</h1>
        {accountAction}
      </header>
      <div className="discover-search">
        <Search size={18} />
        <input
          type="search"
          aria-label="タグで検索"
          placeholder="タグで検索"
          value={input}
          onChange={(e) => setInput([...e.target.value].slice(0, maxTagLength).join(''))}
        />
        {input && (
          <button className="icon-button" aria-label="検索をクリア" onClick={() => pickTag('')}>
            <X size={16} />
          </button>
        )}
      </div>
      <div className="discover-filters">
        <select
          aria-label="参加方法"
          value={mode}
          onChange={(e) => {
            setPage(1);
            setMode(e.target.value);
          }}
        >
          <option value="all">すべての公開ルーム</option>
          <option value="registered">ログインして参加</option>
          <option value="anonymous">匿名でも参加可</option>
        </select>
        <select
          aria-label="並び順"
          value={sort}
          onChange={(e) => {
            setPage(1);
            setSort(e.target.value as DirectorySort);
          }}
        >
          {Object.entries(directorySorts).map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
      </div>
      {(error || joinError) && (
        <p role="alert" className="form-error">
          {error || joinError}{' '}
          <button className="text-button" onClick={reload}>
            再読み込み
          </button>
        </p>
      )}
      {!data && !error && (
        <p className="discovery-state" role="status">
          読み込み中…
        </p>
      )}
      {data && (
        <>
          {!data.participation_open && <p className="discovery-note">現在、ルームへの外部参加は準備中です。</p>}
          {data.rooms.length ? (
            <ul className="discover-list">
              {data.rooms.map((room) => (
                <li key={room.id}>
                  <div className="discover-room-head">
                    <h2>{room.name}</h2>
                    <span>{room.access_mode === 'anonymous' ? '匿名でも参加可' : 'ログインして参加'}</span>
                  </div>
                  <p className="discover-host">主催 @{room.host_account}</p>
                  {room.description && <p className="discover-description">{room.description}</p>}
                  {!!room.tags.length && (
                    <div className="discover-tags">
                      {room.tags.map((t) => (
                        <button key={t} onClick={() => pickTag(t)}>
                          <Hash size={13} />
                          {t}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="discover-room-foot">
                    <DirectoryParticipants room={room} />
                    {(data.participation_open || (member && Boolean(room.joined))) &&
                      (member ? (
                        <button
                          className="outline-button compact"
                          disabled={Boolean(busy)}
                          onClick={() => void join(room)}
                        >
                          {busy === room.id ? '参加中…' : room.joined ? '開く' : '参加する'}
                          <ChevronRight size={15} />
                        </button>
                      ) : (
                        <a className="outline-button compact" href={roomLink(data.app_origin, room)}>
                          {room.access_mode === 'registered' && session === 'anonymous' ? 'ログインして開く' : '開く'}
                          <ChevronRight size={15} />
                        </a>
                      ))}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <div className="discovery-state" role="status">
              <h2>
                {tag || mode !== 'all' || page > 1 ? '条件に合うルームはありません' : 'まだ公開ルームはありません'}
              </h2>
              {(tag || mode !== 'all') && (
                <button
                  className="text-button"
                  onClick={() => {
                    pickTag('');
                    setMode('all');
                  }}
                >
                  検索条件をクリア
                </button>
              )}
            </div>
          )}
          {(page > 1 || data.more) && (
            <nav className="discover-pages" aria-label="一覧のページ">
              <button className="outline-button compact" disabled={page === 1} onClick={() => setPage((n) => n - 1)}>
                <ChevronLeft size={16} />
                前へ
              </button>
              <span>{page}</span>
              <button className="outline-button compact" disabled={!data.more} onClick={() => setPage((n) => n + 1)}>
                次へ
                <ChevronRight size={16} />
              </button>
            </nav>
          )}
          {data.rooms.length > 0 && sort === 'popular' && (
            <p className="discovery-note">人気順は、過去24時間に発言した参加者の数を基準にしています。</p>
          )}
        </>
      )}
      <footer><SiteLinks guide /></footer>
    </section>
  );
}

export function PublicHome({ onLogin }: { onLogin?: () => void }) {
  const appOrigin = location.origin === directoryOrigin ? directoryAppOrigin : location.origin;
  const session = useDirectorySession(appOrigin);
  const signedIn = session === 'authenticated';
  const label = signedIn ? '参加中のルーム' : session === 'anonymous' ? 'ログイン' : 'トークを開く';
  const accountAction = onLogin && session === 'anonymous' ? (
    <button className="outline-button compact" onClick={onLogin}>{label}</button>
  ) : (
    <a
      className="outline-button compact"
      href={appOrigin + (signedIn ? '/' : '/?login=1')}
      title={session === 'unavailable' ? 'ログイン状態を確認できませんでした。トーク画面を開けます。' : undefined}
    >
      {label}
    </a>
  );
  return (
    <main className="discovery-shell">
      <RoomDirectory session={session} accountAction={accountAction} />
    </main>
  );
}

type Inquiry = { id: string; category: string; email: string; body: string; created_at: number };
export function InquiryInbox() {
  const [rows, setRows] = useState<Inquiry[] | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState('');
  async function load() {
    const result = await request<{ inquiries: Inquiry[] }>('/admin/inquiries');
    setRows(result.inquiries);
  }
  useEffect(() => {
    void load().catch((e) => setError(e.message));
  }, []);
  async function resolve(id: string) {
    setBusy(id);
    setError('');
    try {
      await request('/admin/inquiries/' + id + '/resolve', { method: 'POST' });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : '更新できませんでした。');
    } finally {
      setBusy('');
    }
  }
  return (
    <>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {!rows ? (
        <p>読み込み中…</p>
      ) : rows.length ? (
        rows.map((row) => (
          <article className="inquiry" key={row.id}>
            <strong>{{ privacy: '個人情報', safety: '権利侵害・安全', other: 'その他' }[row.category]}</strong>{' '}
            <small>{dateLabel(row.created_at)}</small>
            <p>{row.email}</p>
            <p>{row.body}</p>
            <button className="outline-button compact" disabled={Boolean(busy)} onClick={() => void resolve(row.id)}>
              対応完了
            </button>
          </article>
        ))
      ) : (
        <p>未対応のお問い合わせはありません。</p>
      )}
    </>
  );
}
