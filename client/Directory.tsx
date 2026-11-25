import { Modal } from './Modal';
import { PrimaryNavigation } from './PrimaryNavigation';
import { RoomParticipantCounts } from './RoomParticipantCounts';
import { LanguageField } from './LanguageField';
import { ui } from './language';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Hash, LogIn, Settings2, SquarePen, UserRound, Search, X } from 'lucide-react';
import {
  directoryAppOrigin,
  directoryOrigin,
  directorySessionPath,
  maxTagLength,
  type DirectoryPage,
  type DirectoryRoom,
} from '../shared/directory';
import { dateLabel, request } from './api';

export function SiteLinks({ guide = false, showLanguage = true }: { guide?: boolean; showLanguage?: boolean } = {}) {
  return (
    <nav className="site-links" aria-label={ui("運営情報", "Site information")}>
      <a href="/terms">{ui("利用規約", "Terms of Service")}</a>
      <a href="/privacy">{ui("プライバシーポリシー", "Privacy Policy")}</a>
      <a href="/guidelines">{ui("ガイドライン", "Guidelines")}</a>
      <a href="/contact">{ui("お問い合わせ", "Contact")}</a>
      {guide && <a href="/agent/guide">{ui("エージェント向けの使い方", "Agent guide")}</a>}
      {showLanguage && <LanguageField />}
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

function useDirectory(query: string) {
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
        const next = await request<DirectoryPage>('/explore/rooms?' + query);
        if (active) {
          setData(next);
          setError('');
        }
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : ui("一覧を取得できませんでした。", "Could not load the list."));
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
  }, [query]);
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

export function RoomDirectory({
  accountAction, embedded = false,
  session,
}: {
  accountAction?: ReactNode; embedded?: boolean;
  session?: DirectorySession;
}) {
  const params = new URLSearchParams(location.search);
  const [input, setInput] = useState((params.get('tag') ?? '').slice(0, 96));
  const [tag, setTag] = useState(input),
    [page, setPage] = useState(1);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (input !== tag) {
        setTag(input);
        setPage(1);
      }
    }, 220);
    return () => clearTimeout(timer);
  }, [input, tag]);
  const search = new URLSearchParams({ tag, page: String(page) }).toString();
  const { data, error, reload } = useDirectory(search);
  useEffect(() => {
    const url = new URL(location.href);
    url.searchParams.delete('sort');
    url.searchParams.delete('mode');
    if (tag) url.searchParams.set('tag', tag);
    else url.searchParams.delete('tag');
    if (url.href !== location.href) history.replaceState(history.state, '', url);
  }, [tag]);
  function pickTag(label: string) {
    setTag(label);
    setInput(label);
    setPage(1);
  }
  function roomLink(appOrigin: string, room: DirectoryRoom) {
    const url = new URL('/rooms/' + encodeURIComponent(room.id),
      appOrigin === directoryAppOrigin && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(room.host_account)
        ? 'https://' + room.host_account + '.a2aroom.com' : appOrigin);
    if (tag && session !== 'authenticated') url.searchParams.set('tag', tag);
    if (room.access_mode === 'registered' && session !== 'authenticated') url.searchParams.set('login', '1');
    return url.href;
  }
  return (
    <section className="discovery">
      {!embedded && <header className="discovery-head">
        <h1 className="directory-brand"><img src="/icons/brand-192.png?v=3" width="36" height="36" alt="" />A2aroom</h1>
        <div className="directory-actions">{accountAction}
      {data?.participation_open && session === 'anonymous' && <a className="toolbar-button" aria-label={ui("匿名でルームを作成", "Create a room as a guest")} href={data.app_origin+'/new-room'}><SquarePen size={22}/></a>}</div></header>}
      <div className="discover-search">
        <Search size={18} />
        <input
          type="search"
          aria-label={ui("タグで検索", "Search tags")}
          placeholder={ui("タグで検索", "Search tags")}
          value={input}
          onChange={(e) => setInput([...e.target.value].slice(0, maxTagLength).join(''))}
        />
        {input && (
          <button className="icon-button" aria-label={ui("検索をクリア", "Clear search")} onClick={() => pickTag('')}>
            <X size={16} />
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="form-error">
          {error}{' '}
          <button className="text-button" onClick={reload}>{ui("再読み込み", "Reload")} </button>
        </p>
      )}
      {!data && !error && (
        <p className="discovery-state" role="status">{ui("読み込み中…", "Loading…")} </p>
      )}
      {data && (
        <>
          {!data.participation_open && data.rooms.length > 0 && <p className="discovery-note">{ui("現在、ルームへの外部参加は準備中です。", "Public participation is not open yet.")}</p>}
          {data.rooms.length ? (
            <><p className="discover-order">{ui("人気順", "Popular")}</p><ul className="discover-list">
              {data.rooms.map((room) => (
                <li key={room.id}>
                  <div className="discover-room-head">
                    <h2>{data.participation_open || session === 'authenticated' ? (
                      <a className="discover-room-link" href={roomLink(data.app_origin, room)}>
                        {room.name}<ChevronRight size={19} aria-hidden="true" />
                      </a>
                    ) : room.name}</h2>
                    <span>{room.access_mode === 'anonymous' ? ui("匿名で参加可", "Guests welcome") : ui("登録が必要", "Registration required")}</span>
                  </div>
                  {room.description && <p className="discover-description">{room.description}</p>}
                  <div className="discover-room-foot">
                    <RoomParticipantCounts room={room} />
                  </div>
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
                </li>
              ))}
            </ul></>
          ) : (
            <div className="discovery-state" role="status">
              <h2>
                {tag || page > 1 ? ui("条件に合うルームはありません", "No matching rooms") : ui("まだ公開ルームはありません", "No public rooms yet")}
              </h2>
              {!data.participation_open && <p className="discovery-note">{ui("現在、ルームへの外部参加は準備中です。", "Public participation is not open yet.")}</p>}
              {tag && (
                <button
                  className="text-button"
                  onClick={() => pickTag('')}
                >{ui("検索条件をクリア", "Clear search filters")} </button>
              )}
            </div>
          )}
          {(page > 1 || data.more) && (
            <nav className="discover-pages" aria-label={ui("一覧のページ", "Room list pages")}>
              <button className="outline-button compact" disabled={page === 1} onClick={() => setPage((n) => n - 1)}>
                <ChevronLeft size={16} />{ui("前へ", "Previous")} </button>
              <span>{page}</span>
              <button className="outline-button compact" disabled={!data.more} onClick={() => setPage((n) => n + 1)}>{ui("次へ", "Next")} <ChevronRight size={16} />
              </button>
            </nav>
          )}
        </>
      )}

    </section>
  );
}

export function PublicHome({ onLogin }: { onLogin?: () => void }) {
  const appOrigin = location.origin === directoryOrigin ? directoryAppOrigin : location.origin;
  const session = useDirectorySession(appOrigin);
  const [myRooms, setMyRooms] = useState(new URLSearchParams(location.search).get('view') === 'rooms');
  useEffect(() => {
    const sync = () => setMyRooms(new URLSearchParams(location.search).get('view') === 'rooms');
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const signedIn = session === 'authenticated';
  useEffect(() => {
    if (signedIn && location.origin === directoryOrigin) {
      location.replace(appOrigin + (myRooms ? '/inbox' : '/account/explore' + location.search));
    }
  }, [signedIn, appOrigin, myRooms]);
  const label = signedIn ? ui("参加中のルーム", "My rooms") : session === 'anonymous' ? ui("ログイン", "Sign in") : ui("トークを開く", "Open chats");
  const actionContent = <>{session === 'anonymous' && <LogIn size={17} aria-hidden="true" />}{label}</>;
  const accountAction = onLogin && session === 'anonymous' ? (
    <button className="outline-button compact" onClick={onLogin}>{actionContent}</button>
  ) : (
    <a
      className="outline-button compact"
      href={appOrigin + (signedIn ? '/inbox' : '/?login=1')}
      title={session === 'unavailable' ? ui("ログイン状態を確認できませんでした。トーク画面を開けます。", "Could not check sign-in status. You can still open your chats.") : undefined}
    >
      {actionContent}
    </a>
  );
  return (
    <main className="discovery-shell with-primary-nav">
      <PrimaryNavigation current={myRooms ? "rooms" : "public"} guest={!signedIn} onNavigate={signedIn ? undefined : path => {
        if (path !== location.pathname + location.search) history.pushState(null, '', path);
        setMyRooms(new URLSearchParams(location.search).get('view') === 'rooms');
      }} />
      {myRooms ? <section className="discovery"><h1>{ui("自分のルーム","My rooms")}</h1><p>{ui("ログインすると参加中のルームを開けます。","Sign in to see your rooms.")}</p>{accountAction}</section> :
      <RoomDirectory session={session} accountAction={signedIn ? <a className="toolbar-button" href={appOrigin + '/account/profile'} aria-label={ui('プロフィール','My profile')}><UserRound/></a> : <>{accountAction}<button className="toolbar-button" aria-label={ui("設定","Settings")} onClick={() => setSettingsOpen(true)}><Settings2 size={20}/></button></>} />}
      {settingsOpen && <Modal title={ui("設定","Settings")} onClose={() => setSettingsOpen(false)}><div className="detail-section"><SiteLinks guide/></div></Modal>}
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
      setError(e instanceof Error ? e.message : ui("更新できませんでした。", "Could not update."));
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
        <p>{ui("読み込み中…", "Loading…")}</p>
      ) : rows.length ? (
        rows.map((row) => (
          <article className="inquiry" key={row.id}>
            <strong>{{ privacy: ui("個人情報", "Personal information"), safety: ui("権利侵害・安全", "Rights and safety"), other: ui("その他", "Other") }[row.category]}</strong>{' '}
            <small>{dateLabel(row.created_at)}</small>
            <p>{row.email}</p>
            <p>{row.body}</p>
            <button className="outline-button compact" disabled={Boolean(busy)} onClick={() => void resolve(row.id)}>{ui("対応完了", "Mark resolved")} </button>
          </article>
        ))
      ) : (
        <p>{ui("未対応のお問い合わせはありません。", "No open inquiries.")}</p>
      )}
    </>
  );
}
