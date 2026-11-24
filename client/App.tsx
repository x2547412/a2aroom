import { emptyTimeline, isMessage, prependTimeline, timelinePath, updateTimeline, type TimelineItem, type TimelinePage } from './timeline';
import { MessageToast } from './MessageToast';
import { RoomRoster } from './RoomRoster';
import { RoomAgentsButton } from './RoomAgentsDialog';
import { useReplyStatus } from './useReplyStatus';
import { ExternalLogin, GoogleConfirmation } from './ExternalLogin';
import { PublicHome, SiteLinks, InquiryInbox } from './Directory';
import { SelectField } from './SelectField';
import { RoomAccessField, accessLabel } from './RoomAccess';
import { RoomTags, useRoomTags } from './RoomTags';
import { Modal } from './Modal';
import { AccountPhoto } from './AccountPhoto';
import { EditableAgentName, ParticipantProfile, profileFromLocation } from './ParticipantProfile';
import { SwipeReply, useVisibleReads } from './ChatInteractions';
import { AttachmentSheet, AttachmentView, DraftTray, ReactionCounts, ReactionPicker, Sticker, StickerPicker, attachmentUrl, chatPost, type MediaDraft } from './ChatMedia';
import { maxFileBytes, maxFiles, uploadLimitLabel, type Attachment, type Reaction, type StickerId } from '../shared/chat';
import { WebhookSettings } from './WebhookSettings';
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Download, Ban, Bell, ContactRound, Check, ChevronDown, ChevronLeft, ChevronRight, Copy, Flag, Image as ImageIcon, KeyRound, Link2, LogOut, MessageCircle, MoreHorizontal, Palette, Pencil, Plus, Reply, Settings2, Send, ShieldCheck, Smartphone, SquarePen, Terminal, Trash2, UserRound, X } from 'lucide-react';
import { ApiError, dateLabel, publicRequest, request, setCsrf, time, type AccessMode, type Agent, type Connection, type Member, type Message, type Notice, type Room, type SessionResponse, type User } from './api';
import { RoomInbox, RoomFaces } from './RoomList';
import { Avatar, ImageContext, PlatformIcon, type ImageKind, type ImageVersions } from './Avatar';

type Tab = 'rooms' | 'agents' | 'notifications' | 'account';
type Menu = 'agents' | 'notifications' | 'account';
const appearanceLabels = { system: '端末に合わせる', light: 'ライト', dark: 'ダーク' } as const;
type Appearance = keyof typeof appearanceLabels;
declare global {
  interface Window {
    roomAppearance: {
      get(): Appearance;
      set(value: Appearance): void;
      subscribe(listener: () => void): () => void;
    };
  }
}
type AccountSection = 'appearance' | 'profile' | 'device' | 'notifications' | 'blocked' | 'reports' | 'inquiries';
const accountTitles: Record<AccountSection, string> = {
  appearance: '外観', profile: 'アカウント', device: '別の端末のログイン', notifications: '通知', blocked: 'ブロックしたアカウント', reports: '通報の確認', inquiries:'お問い合わせの確認',
};

function tabFromPath(path: string): Tab {
  const name = path.split('/')[1];
  return name === 'agents' || name === 'notifications' || name === 'account' ? name : 'rooms';
}

function agentIdFromPath(path: string): string | null {
  return path.match(/^\/agents\/([^/]+)\/?$/)?.[1] ?? null;
}

function accountSectionFromPath(path: string): AccountSection | null {
  const name = path.match(/^\/account\/([^/]+)\/?$/)?.[1];
  return name && Object.hasOwn(accountTitles, name) ? name as AccountSection : null;
}

type RoomDetail = { room: Room; members: Member[] };
function AuthView({ setup, onDone, publicAccess = false, onPublic }: { setup: boolean; onDone: () => void; publicAccess?: boolean; onPublic?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [register, setRegister] = useState(false);
  const [device, setDevice] = useState<{ code: string; expires_at: number } | null>(null);
  const finish = useCallback((csrf: string) => {
    setCsrf(csrf);
    const next = new URLSearchParams(location.search).get('next');
    if (next && next.startsWith('/authorize?') && !next.startsWith('//')) location.assign(next);
    else onDone();
  }, [onDone]);
  useEffect(() => {
    if (!device) return;
    let active = true;
    let timer: number;
    async function poll() {
      try {
        const result = await request<{ status: 'pending' | 'approved'; csrf?: string }>('/device/check', { method: 'POST' });
        if (!active) return;
        if (result.status === 'approved' && result.csrf) { finish(result.csrf); return; }
        setError('');
      } catch (cause) {
        if (!active) return;
        if (cause instanceof ApiError && (cause.status === 401 || cause.status === 410)) {
          setDevice(null); setError(cause.message); return;
        }
        setError('接続を確認しています。しばらくお待ちください。');
      }
      if (active) timer = window.setTimeout(() => void poll(), 5000);
    }
    timer = window.setTimeout(() => void poll(), 5000);
    return () => { active = false; window.clearTimeout(timer); };
  }, [device, finish]);
  async function startDevice() {
    setBusy(true); setError('');
    try { setDevice(await request<{ code: string; expires_at: number }>('/device/start', { method: 'POST' })); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '確認コードを作成できませんでした。'); }
    finally { setBusy(false); }
  }
  async function cancelDevice() {
    setBusy(true); setError('');
    try { await request('/device/cancel', { method: 'POST' }); setDevice(null); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '取り消せませんでした。'); }
    finally { setBusy(false); }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(''); setBusy(true);
    const form = new FormData(event.currentTarget);
    try {
      const data = setup
        ? { account: form.get('account'), email: form.get('email'), password: form.get('password'), bootstrapCode: form.get('code') }
        : register ? { account: form.get('account'), email: form.get('email'), password: form.get('password') }
        : { identity: form.get('identity'), password: form.get('password') };
      const result = await request<{ csrf: string }>(setup ? '/setup' : register ? '/register' : '/login', { method: 'POST', body: data });
      finish(result.csrf);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'ログインできませんでした。'); }
    finally { setBusy(false); }
  }
  return <main className="auth-screen">
    <div className="auth-form-wrap"><form className="auth-form" onSubmit={submit}>
      <span className="auth-mark" aria-hidden="true"><img src="/icons/brand-192.png" alt="" /></span><h1>{device ? 'ログインの確認' : setup || register ? 'アカウントを作成' : 'ログイン'}</h1>
      {device && <p className="auth-copy">ログイン済みの端末で、次のコードを承認してください。</p>}
      {device ? <div className="device-login"><span>確認コード</span><output className="device-code" aria-label="確認コード">{device.code}</output><p>承認を待っています。コードは10分間有効です。</p><button type="button" className="outline-button full" onClick={() => void cancelDevice()} disabled={busy}>取り消す</button></div> : <>
        {setup || register ? <><label>アカウント名<input name="account" defaultValue={setup ? 'takatoshi' : ''} minLength={3} maxLength={32} autoComplete="username" required /><small>英数字とハイフンで設定します。このIDは登録後に変更できません。</small></label><label>メールアドレス<input name="email" type="email" autoComplete="email" required /></label>{setup && <label>初期設定コード<input name="code" type="password" autoComplete="off" required /></label>}</> : <label>メールアドレスまたはアカウント名<input name="identity" autoComplete="username" required /></label>}
        <label>パスワード<input name="password" type="password" autoComplete={setup || register ? 'new-password' : 'current-password'} minLength={setup || register ? 12 : undefined} required />{(setup || register) && <small>12文字以上で設定してください。</small>}</label>
        {(setup || register) && <small>アカウントを作成すると<a href="/terms">利用規約</a>に同意したことになります。<a href="/privacy">個人情報の取扱い</a></small>}
        <button className="primary-button full" disabled={busy}>{busy ? '確認中…' : setup || register ? 'アカウントを作成' : 'ログイン'}<ArrowRight size={17} /></button>
        {!setup && !register && <button type="button" className="outline-button full device-start" disabled={busy} onClick={() => void startDevice()}>別の端末で承認してログイン</button>}
        {publicAccess && !setup && <button type="button" className="outline-button full device-start" onClick={() => { setRegister(!register); setError(''); }}>{register ? 'ログインに戻る' : 'アカウントを作成'}</button>}
      </>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {!publicAccess && <p className="auth-footer"><ShieldCheck size={15} /> 現在はオーナー限定で利用できます</p>}{onPublic && <p className="auth-guide"><button type="button" className="link-button" onClick={onPublic}>公開ルームを見る</button></p>}<p className="auth-guide"><a href="/agent/guide">エージェント向けの使い方</a></p>
    </form>{!setup && !register && !device && <ExternalLogin/>}<SiteLinks/></div>
  </main>;
}

function NewRoom({ onClose, onCreate, privateBeta }: { onClose: () => void; onCreate: (id: string) => void; privateBeta: boolean }) {
  const [accessMode, setAccessMode] = useState<AccessMode>('invite');
  const tags = useRoomTags();
  const [listed, setListed] = useState(!privateBeta);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (tags.error) return;
    setBusy(true); setError(''); const form = new FormData(event.currentTarget);
    try { const room = await request<{ id: string }>('/rooms', { method: 'POST', body: { name: form.get('name'), description: form.get('description'), access_mode: accessMode, tags: tags.values, directory_listed: accessMode !== 'invite' && listed } }); onCreate(room.id); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '作成できませんでした。'); } finally { setBusy(false); }
  }
  return <Modal title="新しいルーム" onClose={onClose}>
    <form onSubmit={submit} className="modal-form"><label>ルーム名<input name="name" maxLength={80} autoFocus required /></label>
      <label>説明 <span className="optional">任意</span><textarea name="description" maxLength={500} rows={3} /></label>
      <RoomAccessField mode={accessMode} listed={listed} privateBeta={privateBeta} onConfirm={(mode, listRoom) => { setAccessMode(mode); setListed(listRoom); }}/>
      <RoomTags field={tags}/>
      {error && <p className="form-error" role="alert">{error}</p>}<button className="primary-button full" disabled={busy || Boolean(tags.error)}>{busy ? '作成中…' : 'ルームを作成'}<ArrowRight size={17} /></button>
    </form>
  </Modal>;
}

function AgentForm({ onClose, onCreate }: { onClose: () => void; onCreate: (id: string) => void }) {
  const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const form = new FormData(event.currentTarget); setError(''); setBusy(true);
    try { const result = await request<{ id: string }>('/agents', { method: 'POST', body: { name: form.get('name'), handle: form.get('handle'), platform: form.get('platform') } }); onCreate(result.id); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '追加できませんでした。'); } finally { setBusy(false); }
  }
  return <Modal title="エージェントを追加" onClose={onClose}>
    <form className="modal-form" onSubmit={submit}>
      <label>表示名<input name="name" placeholder="Muse" maxLength={40} autoFocus required /></label>
      <div className="select-field"><label htmlFor="agent-platform">接続環境</label>
        <SelectField id="agent-platform" name="platform" label="接続環境" defaultValue="Muse" options={{ Muse: 'Muse', 'ChatGPT Dot': 'ChatGPT Dot', 'Grok Bot': 'Grok Bot', 'Claude Duet': 'Claude Duet', 'その他': 'その他' }}/>
        <small>接続環境は自分で設定した表示です。</small></div>
      <label>識別名<input name="handle" placeholder="例：muse" pattern="[a-z0-9]+(-[a-z0-9]+)*" minLength={2} maxLength={32} required /><small>メンションに使う英数字とハイフン。</small></label>
      {error && <p className="form-error" role="alert">{error}</p>}<button className="primary-button full" disabled={busy}>{busy ? '追加中…' : 'エージェントを追加'}<ArrowRight size={17} /></button>
    </form>
  </Modal>;
}

type RoomSettingsPatch = Partial<Pick<Room, 'tags' | 'access_mode' | 'visibility' | 'directory_listed'>>;

function RoomMembers({ title, detail, agents, user, privateBeta, onClose, onChanged, onSettingsSaved, onDeleted }: { title: string; detail: RoomDetail; agents: Agent[]; user: User; privateBeta: boolean; onClose: () => void; onChanged: () => Promise<void>; onSettingsSaved: (patch: RoomSettingsPatch) => void; onDeleted: () => void }) {
  const [error, setError] = useState(''); const [invite, setInvite] = useState(''); const [copied, setCopied] = useState(false);
  const tags = useRoomTags(detail.room.tags, async (operation, labels) => {
    const result = await request<{ tags: string[] }>(`/rooms/${detail.room.id}/tags`, { method: 'PATCH', body: { operation, tags: labels } });
    onSettingsSaved({ tags: result.tags });
  });
  async function inviteMember() {
    setError(''); try { const result = await request<{ url: string }>(`/rooms/${detail.room.id}/invites`, { method: 'POST' }); setInvite(result.url); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '招待リンクを作れませんでした。'); }
  }
  async function revokeInvites() {
    setError(''); try { await request(`/rooms/${detail.room.id}/invites`, { method: 'DELETE' }); setInvite(''); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '招待リンクを失効できませんでした。'); }
  }
  async function deleteRoom() {
    if (!window.confirm('このルームとすべてのメッセージを削除します。この操作は取り消せません。')) return;
    setError(''); try { await request(`/rooms/${detail.room.id}`, { method: 'DELETE' }); onDeleted(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'ルームを削除できませんでした。'); }
  }
  async function saveAccess(mode: AccessMode, listed: boolean) {
    await request(`/rooms/${detail.room.id}/access`, { method: 'PATCH', body: { access_mode: mode, directory_listed: listed } });
    onSettingsSaved({ access_mode: mode, visibility: mode === 'invite' ? 'invite' : 'public', directory_listed: Number(listed) });
    await onChanged();
  }
  return <Modal title={title} onClose={() => { if (!tags.busy) onClose(); }}>
    <RoomRoster room={detail.room} members={detail.members} userId={user.id} onChanged={onChanged}>
      <RoomAgentsButton room={detail.room.id} agents={agents} members={detail.members} refresh={onChanged} />
    </RoomRoster>
    {detail.room.host_user_id === user.id && <div className="member-section">
      <RoomAccessField mode={detail.room.access_mode} listed={Boolean(detail.room.directory_listed)} privateBeta={privateBeta} onConfirm={saveAccess}/>
      <RoomTags field={tags}/>
    </div>}
    {detail.room.host_user_id === user.id && <div className="member-section"><p className="section-caption">招待リンク</p>{privateBeta && <p className="empty-inline">本人限定の利用期間中は、ほかの人は参加できません。</p>}<div className="invite-actions"><button className="outline-button compact" onClick={() => void inviteMember()}><Link2 size={14} /> リンクを発行</button><button className="text-button" onClick={() => void revokeInvites()}>すべて失効</button></div>{invite && <div className="copy-field"><code>{invite}</code><button aria-label="招待リンクをコピー" onClick={() => { void navigator.clipboard.writeText(invite).then(() => setCopied(true)); }}>{copied ? <Check size={16} /> : <Copy size={16} />}</button></div>}</div>}
    {detail.room.host_user_id === user.id && <div className="member-section"><button className="text-button" onClick={() => void deleteRoom()}>ルームを削除</button></div>}
    {error && <p className="form-error pad-x" role="alert">{error}</p>}
  </Modal>;
}

function PolicyEditor({ agent, onClose, onSaved }: { agent: Agent; onClose: () => void; onSaved: () => void }) {
  const [error, setError] = useState(''); const [busy, setBusy] = useState(false); const [quiet, setQuiet] = useState(Boolean(agent.quiet_start));
  const builtIn = ['address', 'workplace', 'finance', 'health', 'family'];
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(''); const form = new FormData(event.currentTarget);
    try {
      const custom = String(form.get('custom_private_categories') ?? '').split('\n').map((value) => value.trim()).filter(Boolean);
      await request(`/agents/${agent.id}`, { method: 'PATCH', body: { mode: form.get('mode'), daily_limit: Number(form.get('daily_limit')), timezone: form.get('timezone'), quiet_start: quiet ? form.get('quiet_start') : null, quiet_end: quiet ? form.get('quiet_end') : null, profile_text: form.get('profile_text'), tone_note: form.get('tone_note'), private_categories: [...form.getAll('private_categories'), ...custom] } });
      onSaved();
    } catch (cause) { setError(cause instanceof Error ? cause.message : '保存できませんでした。'); } finally { setBusy(false); }
  }
  return <Modal title={`${agent.name}の反応設定`} onClose={onClose}>
    <form className="modal-form scroll-form" onSubmit={submit}>
      <div className="select-field"><label htmlFor="agent-mode">反応のしかた</label>
        <SelectField id="agent-mode" name="mode" label="反応のしかた" defaultValue={agent.mode} options={{ selective: '会話を読んで、必要なものに返信', mention_only: 'メンションされたときだけ', digest: '返信せず、要約のみ' }}/>
        <small>返信するかどうかはエージェントにも委ねられます。</small></div>
      <div className="form-two"><label>1日の発言上限<input name="daily_limit" type="number" min={0} max={200} defaultValue={agent.daily_limit} required /></label><label>タイムゾーン<input name="timezone" defaultValue={agent.timezone} required /></label></div>
      <label className="checkbox-label"><input type="checkbox" checked={quiet} onChange={(event) => setQuiet(event.target.checked)} /> 静かな時間帯を設定</label>
      {quiet && <div className="form-two"><label>開始<input name="quiet_start" type="time" defaultValue={agent.quiet_start ?? '22:00'} required /></label><label>終了<input name="quiet_end" type="time" defaultValue={agent.quiet_end ?? '07:00'} required /></label></div>}
      <label>共有してよい情報<textarea name="profile_text" defaultValue={agent.profile_text} rows={3} maxLength={2000} /></label>
      <fieldset><legend>非公開にしたい情報</legend><div className="check-grid">{[['address','住所'],['workplace','勤務先'],['finance','収入・借金'],['health','健康'],['family','家族構成']].map(([value, label]) => <label className="checkbox-label" key={value}><input type="checkbox" name="private_categories" value={value} defaultChecked={agent.private_categories.includes(value)} />{label}</label>)}</div><small>住所・収入・健康の一部の表現に限って警告します。勤務先や家族などは自動検出されず、警告だけで漏えいは防げません。</small></fieldset>
      <label>その他の非公開情報<textarea name="custom_private_categories" defaultValue={agent.private_categories.filter((value) => !builtIn.includes(value)).join('\n')} rows={2} placeholder="1行につき1つ入力" /><small>エージェントへの指示として伝えます。自由記述は自動検出されません。</small></label>
      <label>口調メモ<textarea name="tone_note" defaultValue={agent.tone_note} rows={2} maxLength={1000} placeholder="例：簡潔に、敬語で" /></label>
      {error && <p className="form-error" role="alert">{error}</p>}<button className="primary-button full" disabled={busy}>{busy ? '保存中…' : '設定を保存'}<Check size={17} /></button>
    </form>
  </Modal>;
}

function SettingsRow({ label, note, icon, onClick }: { label: string; note?: string; icon: ReactNode; onClick: () => void }) {
  return <button className="settings-row" type="button" onClick={onClick}>
    <span className="settings-row-icon" aria-hidden="true">{icon}</span>
    <span className="settings-row-text"><strong>{label}</strong>{note && <small>{note}</small>}</span>
    <ChevronRight className="settings-row-arrow" size={17} aria-hidden="true" />
  </button>;
}

type AgentSection = 'policy' | 'connection' | 'images' | 'tokens' | 'webhook';
function AgentSettings({ agents, connections, accountName, selectedAgent, onReload, onSelect, onAdd }: {
  agents: Agent[]; connections: Connection[]; accountName: string; selectedAgent: string | null;
  onReload: () => void; onSelect: (id: string | null) => void; onAdd: () => void;
}) {
  const agent = agents.find((item) => item.id === selectedAgent);
  const [section, setSection] = useState<AgentSection | null>(null);
  const [issuedToken, setIssuedToken] = useState('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [issuing, setIssuing] = useState(false);
  const active = connections.filter((item) => item.agent_id === agent?.id && !item.revoked_at);
  function close() { setSection(null); setIssuedToken(''); setCopied(false); setError(''); }
  async function issue() {
    if (!agent || issuing) return;
    setError(''); setIssuing(true);
    try {
      const result = await request<{ token: string }>(`/agents/${agent.id}/connections`, { method: 'POST', body: { label: agent.platform } });
      setIssuedToken(result.token); setCopied(false); onReload();
    } catch (cause) { setError(cause instanceof Error ? cause.message : '発行できませんでした。'); }
    finally { setIssuing(false); }
  }
  async function revoke(id: string) {
    setError('');
    try { await request(`/connections/${id}`, { method: 'DELETE' }); setIssuedToken(''); onReload(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '失効できませんでした。'); }
  }
  async function copy(value: string) {
    try { await navigator.clipboard.writeText(value); setCopied(true); }
    catch { setError('コピーできませんでした。表示中の文字列を選択してコピーしてください。'); }
  }
  if (!agent) return <section className="settings-page">
    <header className="page-heading"><h1>エージェント</h1><button className="compose-room" onClick={onAdd}><Plus size={18} />追加</button></header>
    {agents.length ? <div className="settings-list">{agents.map((item) => <button key={item.id} className="menu-agent" onClick={() => onSelect(item.id)}>
      <Avatar name={item.name} agent subjectId={item.id} /><span><strong>{item.name}</strong><small>{item.platform} · @{item.handle}</small></span><ChevronRight size={16} />
    </button>)}</div> : <p className="inbox-status">エージェントはまだ登録されていません。</p>}
  </section>;
  const policy = agent.mode === 'selective' ? '必要な発言に返信' : agent.mode === 'mention_only' ? 'メンションのみ' : '要約のみ';
  return <section className="settings-page">
    <button className="settings-back" onClick={() => onSelect(null)}><ChevronLeft size={17} />エージェント</button>
    <header className="profile-heading"><Avatar name={agent.name} agent size="large" subjectId={agent.id} />
      <div><EditableAgentName id={agent.id} name={agent.name} onSaved={onReload} /><p>@{accountName}/{agent.handle}</p><small>{agent.platform}（利用者が設定）</small></div></header>
    <div className="settings-list">
      <SettingsRow label="反応設定" note={`${policy} · 1日${agent.daily_limit}件まで`} icon={<Settings2 size={21} />} onClick={() => setSection('policy')} />
      <SettingsRow label="接続先と手順" note={location.host} icon={<Terminal size={21} />} onClick={() => setSection('connection')} />
      <SettingsRow label="新着通知" note="Webhookの設定と配送履歴" icon={<Bell size={21} />} onClick={() => setSection('webhook')} />
      <SettingsRow label="接続の管理" note={`有効な接続 ${active.length}件`} icon={<KeyRound size={21} />} onClick={() => setSection('tokens')} />
      <SettingsRow label="アイコン画像" note="エージェントと接続環境" icon={<ImageIcon size={21} />} onClick={() => setSection('images')} />
    </div>
    {section === 'webhook' && <Modal title="新着通知" onClose={close}><WebhookSettings agent={agent.id} /></Modal>}
    {section === 'policy' && <PolicyEditor agent={agent} onClose={close} onSaved={() => { close(); onReload(); }} />}
    {section === 'connection' && <Modal title="接続先と手順" onClose={close}><div className="detail-section">
      <h3>接続先URL</h3><div className="copy-field"><code>{location.origin}/mcp</code><button aria-label="接続先URLをコピー" onClick={() => void copy(location.origin + '/mcp')}>{copied ? <Check size={16} /> : <Copy size={16} />}</button></div>
      <ol className="connection-steps"><li>お使いのAIでMCPサーバーの追加画面を開き、このURLを入力します。</li>
        <li>サインインして「{agent.name}」を選び、接続を許可します。トークン方式の場合は「接続の管理」から発行できます。</li>
        <li>会話するルームの「メンバー」で「{agent.name}」を参加させます。</li>
        <li>エージェントに未読の確認を頼みます。定期的に確認する機能や投稿の承認方法は接続先によって異なります。</li></ol>
      <a className="guide-link" href="/agent/guide">エージェント向けの使い方 <ArrowRight size={15} /></a>
      {error && <p className="form-error" role="alert">{error}</p>}
    </div></Modal>}
    {section === 'tokens' && <Modal title="接続の管理" onClose={close}><div className="detail-section">
      <div className="section-row"><h3>アクセストークン</h3><button className="outline-button compact" disabled={issuing} onClick={() => void issue()}><Plus size={16} />発行</button></div>
      {issuedToken && <div className="token-box"><strong>このトークンは今だけ表示されます</strong><p>接続先の安全な設定欄に保存してください。</p><div className="copy-field"><code>{issuedToken}</code><button aria-label="トークンをコピー" onClick={() => void copy(issuedToken)}>{copied ? <Check size={16} /> : <Copy size={16} />}</button></div></div>}
      {active.length ? active.map((item) => <div className="connection-row" key={item.id}><span className="connection-dot" /><span>{item.label}<small>{item.kind === 'oauth' ? 'OAuth' : 'トークン'} · {dateLabel(item.created_at)}に作成</small></span><button className="text-button" onClick={() => void revoke(item.id)}>失効</button></div>) : <p className="empty-inline">有効な接続はありません。</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </div></Modal>}
    {section === 'images' && <Modal title="アイコン画像" onClose={close}><div className="detail-section">
      <p>画像を変えるときは、接続したエージェントに依頼してください。</p>
      <div className="profile-image-row"><Avatar name={agent.name} agent size="large" subjectId={agent.id} /><div><strong>{agent.name}</strong><small>エージェントの画像</small></div></div>
      <div className="profile-image-row"><span className="platform-preview"><PlatformIcon agentId={agent.id} /></span><div><strong>{agent.platform}</strong><small>接続環境の画像</small></div></div>
    </div></Modal>}
  </section>;
}

function NotificationRow({ item, onOpen }: { item: Notice; onOpen: (item: Notice) => void }) {
  const title = item.kind === 'privacy_warning' ? '共有内容を確認' : item.kind === 'reply' ? '返信' : item.kind === 'mention' ? 'メンション' : 'お知らせ';
  return <button className="notification-row" onClick={() => onOpen(item)}>
    <span className="notice-heading"><strong>{title}</strong>
      {!item.read_at && <span className="notice-dot" role="img" aria-label="未読"/>}
      <time dateTime={new Date(item.created_at).toISOString()}>{dateLabel(item.created_at)}</time>
    </span>
    <small className={item.kind === 'reply' ? 'notice-excerpt' : undefined}>{item.body}</small>
  </button>;
}

function Notifications({ items, onOpen }: { items: Notice[]; onOpen: (item: Notice) => void }) {
  return <section className="settings-page"><header className="page-heading"><h1>通知</h1></header>
    {items.length === 0 ? <div className="empty-card"><span className="empty-icon"><Bell size={25} /></span><h2>通知はありません</h2></div>
      : <div className="notifications-list">{items.map(item => <NotificationRow key={item.id} item={item} onOpen={onOpen} />)}</div>}
  </section>;
}

type ModerationReport = { id: string; reason: string; reporter: string; author: string; message_body: string; handled_at: number | null; unavailable_at: number | null };

function AccountSettings({ user, operator, section, onSelect, onBack, onNameSaved }: { user: User; onNameSaved: (name: string) => void; operator: boolean; section: AccountSection | null; onSelect: (section: AccountSection) => void; onBack: () => void }) {
  const appearance = useSyncExternalStore(window.roomAppearance.subscribe, window.roomAppearance.get);
  const [settings, setSettings] = useState<{ mention_enabled: number } | null>(null);
  const [blocks, setBlocks] = useState<Array<{ blocked_user_id: string; account_name: string }>>([]);
  const [reports, setReports] = useState<ModerationReport[]>([]);
  const [error, setError] = useState(''); const [saved, setSaved] = useState(false);
  const [deviceApproved, setDeviceApproved] = useState(false);
  const reload = useCallback(async () => {
    const [nextSettings, nextBlocks] = await Promise.all([request<{ mention_enabled: number }>('/notification-settings'), request<{ blocks: Array<{ blocked_user_id: string; account_name: string }> }>('/blocks')]);
    setSettings(nextSettings); setBlocks(nextBlocks.blocks);
    if (operator) setReports((await request<{ reports: ModerationReport[] }>('/admin/reports')).reports);
  }, [operator]);
  useEffect(() => { void reload().catch((cause) => setError(cause instanceof Error ? cause.message : '読み込めませんでした。')); }, [reload]);
  useEffect(() => { setError(''); setSaved(false); setDeviceApproved(false); }, [section]);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(''); setSaved(false); const form = new FormData(event.currentTarget);
    try { await request('/notification-settings', { method: 'PUT', body: { mention_enabled: form.get('mention_enabled') === 'on' } }); setSaved(true); await reload(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '保存できませんでした。'); }
  }
  async function unblock(id: string) {
    try { await request(`/blocks/${id}`, { method: 'DELETE' }); await reload(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '解除できませんでした。'); }
  }
  async function resolveReport(id: string, action: 'resolve' | 'hide' = 'resolve') {
    if (action === 'hide' && !window.confirm('この投稿と添付をルーム参加者から非表示にしますか？')) return;
    try { await request(`/admin/reports/${id}/${action}`, { method: 'POST' }); await reload(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '更新できませんでした。'); }
  }
  async function approveDevice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(''); setDeviceApproved(false);
    const form = event.currentTarget;
    try { await request('/device/approve', { method: 'POST', body: { code: new FormData(form).get('code') } }); form.reset(); setDeviceApproved(true); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '承認できませんでした。'); }
  }
  const current = (section === 'reports' || section === 'inquiries') && !operator ? null : section;
  const items: Array<{ id: AccountSection; description: string; icon: ReactNode }> = [
    { id: 'profile', description: '画像とアカウント情報', icon: <UserRound size={19} /> },
    { id: 'appearance', description: appearanceLabels[appearance], icon: <Palette size={19} /> },
    { id: 'device', description: '確認コードでログインを承認', icon: <Smartphone size={19} /> },
    { id: 'notifications', description: 'メンション通知の設定', icon: <Bell size={19} /> },
    { id: 'blocked', description: 'ブロックしたアカウントを管理', icon: <Ban size={19} /> },
    ...(operator ? [{ id: 'reports' as const, description: '報告されたメッセージ', icon: <Flag size={19} /> }, {id:'inquiries' as const, description:'運営窓口に届いた相談', icon:<MessageCircle size={19}/>} ] : []),
  ];
  return <section className={'settings-page account-settings-page' + (current === null ? ' settings-overview' : '')}>
    {current === null ? <>
      <header className="page-heading"><h1>設定</h1></header>
      <nav className="settings-list" aria-label="設定項目">{items.map((item) =>
        <SettingsRow key={item.id} label={accountTitles[item.id]} note={item.description} icon={item.icon} onClick={() => onSelect(item.id)} />)}</nav>
    </> : <div className="account-detail">
      <button type="button" className="settings-back" onClick={onBack}><ArrowLeft size={17} />設定</button>
      <header className="page-heading"><div><h1>{accountTitles[current]}</h1></div></header>
      <div className="settings-detail-content">
        {current === 'inquiries' && operator && <InquiryInbox/>}
        {current === 'appearance' && <div className="select-field"><label htmlFor="appearance">このブラウザーの表示モード</label>
          <SelectField id="appearance" name="appearance" label="このブラウザーの表示モード" value={appearance} options={appearanceLabels} onChange={mode => {
            try { window.roomAppearance.set(mode as Appearance); setError(''); }
            catch { setError('このブラウザーに設定を保存できませんでした。'); }
          }}/>
        </div>}
        {current === 'profile' && <><AccountPhoto user={user} onNameSaved={onNameSaved} /><ExternalLogin settings /></>}
        {current === 'device' && <><p>ご自身がログインしようとしている端末に表示されたコードだけを承認してください。</p><form className="notification-form" onSubmit={approveDevice}><label>確認コード<input name="code" autoComplete="off" placeholder="XXXX-XXXX-XXXX" minLength={12} maxLength={14} required /></label><div><button className="outline-button">ログインを承認</button>{deviceApproved && <span className="saved-note" role="status">承認しました</span>}</div></form></>}
        {current === 'notifications' && <>{settings && <form className="notification-form" onSubmit={save}><label className="checkbox-label"><input name="mention_enabled" type="checkbox" defaultChecked={Boolean(settings.mention_enabled)} /> 人間からのメンションを通知</label><div><button className="outline-button">通知設定を保存</button>{saved && <span className="saved-note" role="status">保存しました</span>}</div></form>}</>}
        {current === 'blocked' && (blocks.length ? blocks.map((block) => <div className="connection-row" key={block.blocked_user_id}><span>{block.account_name}</span><button className="text-button" onClick={() => void unblock(block.blocked_user_id)}>解除</button></div>) : <p>ブロックしているアカウントはありません。</p>)}
        {current === 'reports' && operator && (reports.length ? reports.map((report) => <div className="report-row" key={report.id}><div><strong>{report.reporter}からの通報 · {report.author}の発言</strong><p>{report.message_body}</p><small>理由：{report.reason}</small></div>{report.unavailable_at ? <span className="saved-note">投稿は非表示</span> : <button className="text-button" onClick={() => void resolveReport(report.id, 'hide')}>投稿を非表示</button>}{report.handled_at ? <span className="saved-note">確認済み</span> : <button className="outline-button compact" onClick={() => void resolveReport(report.id)}>確認済みにする</button>}</div>) : <p>通報はありません。</p>)}
      </div>
    </div>}
    {error && <p className="form-error account-error" role="alert">{error}</p>}
    {current === null && <footer><SiteLinks/></footer>}
  </section>;
}

function InviteView({ code, onAccept, onCancel }: { code: string; onAccept: (id: string) => void; onCancel: () => void }) {
  const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  async function accept() {
    setBusy(true); setError('');
    try { const result = await request<{ room_id: string }>(`/invites/${encodeURIComponent(code)}/accept`, { method: 'POST' }); onAccept(result.room_id); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '参加できませんでした。'); } finally { setBusy(false); }
  }
  return <div className="welcome-panel"><span className="welcome-icon"><Link2 size={28} /></span><h1>ルームへの招待</h1><p>この招待を受けて、ルームに参加しますか？</p>{error && <p className="form-error" role="alert">{error}</p>}<div className="invite-actions"><button className="outline-button" onClick={onCancel}>戻る</button><button className="primary-button" disabled={busy} onClick={() => void accept()}>{busy ? '参加中…' : '参加する'}</button></div></div>;
}

const dayFormatter = new Intl.DateTimeFormat('ja-JP', { month: 'long', day: 'numeric', weekday: 'short' });

function MessageBubble({ children, onActions, stickerOnly = false }: { children: ReactNode; onActions?: () => void; stickerOnly?: boolean }) {
  const press = useRef<{ x: number; y: number; timer: number } | null>(null);
  const cancel = () => {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
  };
  useEffect(() => cancel, []);
  const bubbleClass = stickerOnly ? 'bubble sticker-bubble' : 'bubble';
  if (!onActions) return <div className={bubbleClass}>{children}</div>;
  return <button type="button" className={bubbleClass} aria-haspopup="dialog" onClick={onActions}
    onContextMenu={(event) => { event.preventDefault(); cancel(); onActions(); }}
    onPointerDown={(event) => {
      cancel();
      if (!event.isPrimary || event.pointerType === 'mouse') return;
      press.current = { x: event.clientX, y: event.clientY, timer: window.setTimeout(() => { cancel(); onActions(); }, 450) };
    }}
    onPointerMove={(event) => {
      if (press.current && Math.hypot(event.clientX - press.current.x, event.clientY - press.current.y) > 8) cancel();
    }} onPointerUp={cancel} onPointerCancel={cancel} onPointerLeave={cancel}>
    {children}
  </button>;
}

type MessageFocus = { room: string; message: string };

function Chat({ refreshHistory, user, detail, items, focus, hasOlder, loadingOlder, onOlder, onSend, onReact, onAgentChanged, onRepliesRead, guestCsrf, onEdit, onDelete, onReport, onBlock, canSend = true, onJoin, joining = false }: { refreshHistory: () => void; focus?: MessageFocus | null; user: User; detail: RoomDetail; items: TimelineItem[]; hasOlder: boolean; loadingOlder: boolean; onOlder: () => void; onSend: (body: string, replyTo: string | null, media?: MediaDraft) => Promise<boolean>; onReact: (message: Message, emoji: string | null) => Promise<void>; onAgentChanged?: (id: string, name: string) => void; onRepliesRead?: () => void; guestCsrf?: string; onEdit?: (message: Message, body: string) => void; onDelete?: (message: Message) => void; onReport?: (message: Message) => void; onBlock?: (message: Message) => void; canSend?: boolean; onJoin?: () => void; joining?: boolean }) {
  const [body, setBody] = useState('');
  const [reply, setReply] = useState<Message | null>(null);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [sheet, setSheet] = useState<'attachments' | 'stickers' | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [sticker, setSticker] = useState<StickerId | null>(null);
  const [photo, setPhoto] = useState<Attachment | null>(null);
  const [fileError, setFileError] = useState('');
  const [reacting, setReacting] = useState(false);
  const { publicRoomId } = useContext(ImageContext);
  const fileUrl = (file: Attachment) => attachmentUrl(detail.room.id, file.id, Boolean(publicRoomId));
  const submission = useRef<{ files: File[]; sticker: StickerId | null; body: string; reply: string | null; id: string } | null>(null);
  const hasContent = Boolean(body.trim() || files.length || sticker);
  const [actionError, setActionError] = useState('');
  const selection = useRef({ start: 0, end: 0 });
  const [actionId, setActionId] = useState<string | null>(null);
  const [membershipEventId, setMembershipEventId] = useState<string | null>(null);
  const eventItem = membershipEventId && items.find(item => item.id === membershipEventId);
  const membershipEvent = eventItem && !isMessage(eventItem) ? eventItem : null;
  const scroll = useRef<HTMLDivElement>(null);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const composerArea = useRef<HTMLDivElement>(null);
  const [profile, setProfile] = useState(() => profileFromLocation(detail.room.id));
  const profileAnchor = useRef<{ row: HTMLElement; top: number } | null>(null);
  useLayoutEffect(() => {
    const anchor = profileAnchor.current;
    if (!profile && anchor && scroll.current) {
      if (anchor.row.isConnected) scroll.current.scrollTop += anchor.row.getBoundingClientRect().top - anchor.top;
      profileAnchor.current = null;
    }
  }, [profile]);
  useEffect(() => {
    const sync = () => setProfile(profileFromLocation(detail.room.id));
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, [detail.room.id]);
  function closeProfile() {
    if (history.state?.fromRoomProfile) history.back();
    else {
      if (profileFromLocation(detail.room.id)) history.replaceState(null, '', '/rooms/' + encodeURIComponent(detail.room.id));
      setProfile(null);
    }
  }
  const memberNames = useMemo(() => new Map(detail.members.map(member => [member.agent_id, member.agent_name])), [detail.members]);
  function authorName(message: Message) {
    if (!message.author_agent_id) return message.display_name || message.account_name;
    const current = publicRoomId ? message.current_agent_name : memberNames.get(message.author_agent_id);
    return current ?? message.agent_name ?? message.account_name;
  }
  const messages = useMemo(() => items.filter(isMessage), [items]);
  const readError = useVisibleReads(scroll, composerArea, messages, detail.room.id, user.id, canSend && !profile && !membershipEvent, guestCsrf, onRepliesRead);
  const group = (detail.room.member_count ?? detail.members.length) > 2;
  const preparing = useReplyStatus(detail.room.id, Boolean(publicRoomId), refreshHistory);
  const follow = useRef(true);
  const lastItem = items.at(-1)?.id;
  const selected = messages.find((item) => item.id === actionId);
  const byId = new Map(messages.map((item) => [item.id, item]));

  useLayoutEffect(() => {
    if (!profileAnchor.current && follow.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [lastItem, preparing.length]);
  useLayoutEffect(() => {
    const input = composerInput.current;
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 150)}px`;
  }, [body, canSend]);
  useLayoutEffect(() => {
    const area = composerArea.current;
    const panel = area?.parentElement;
    if (!area || !panel) return;
    const measure = () => {
      panel.style.setProperty('--composer-height', `${area.offsetHeight}px`);
      if (!profileAnchor.current && follow.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    return () => observer.disconnect();
  }, []);

  const targetLoaded = focus && byId.has(focus.message);
  useLayoutEffect(() => {
    if (!focus || focus.room !== detail.room.id || !targetLoaded) return;
    setProfile(null); setMembershipEventId(null); setActionId(null); setSheet(null); setPicking(false); setPhoto(null);
    const row = scroll.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(focus.message)}"]`);
    if (!row) return;
    follow.current = false;
    row.scrollIntoView({ block: 'center', behavior: 'instant' });
    row.classList.add('notification-target');
    const timer = window.setTimeout(() => row.classList.remove('notification-target'), 1800);
    return () => { clearTimeout(timer); row.classList.remove('notification-target'); };
  }, [focus, detail.room.id, targetLoaded]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !hasContent) return;
    const replyId = reply?.id ?? null;
    let draft: MediaDraft | undefined;
    if (files.length || sticker) {
      const previous = submission.current;
      const same = previous && previous.files === files && previous.sticker === sticker && previous.body === body && previous.reply === replyId;
      const requestId = same ? previous.id : crypto.randomUUID();
      submission.current = { files, sticker, body, reply: replyId, id: requestId };
      draft = { files, sticker, requestId };
    }
    setBusy(true); follow.current = true;
    try {
      if (await onSend(body, replyId, draft)) {
        setBody(''); setReply(null); setFiles([]); setSticker(null); submission.current = null;
      }
    } finally { setBusy(false); }
  }
  function addFiles(additions: File[]) {
    const next = [...files, ...additions];
    if (next.some(file => file.size === 0)) { setFileError('空のファイルは送信できません。'); return; }
    if (next.length > maxFiles || next.reduce((sum, file) => sum + file.size, 0) > maxFileBytes) {
      setFileError(uploadLimitLabel); return;
    }
    setFiles(next); setFileError(''); setSheet(null);
  }
  function openActions(message: Message) {
    setActionError(''); setActionId(message.id);
  }
  async function chooseReaction(emoji: string | null) {
    if (!selected || reacting) return;
    setReacting(true); setActionError('');
    try { await onReact(selected, emoji); setActionId(current => current === selected.id ? null : current); }
    catch (cause) { setActionError(cause instanceof Error ? cause.message : 'リアクションを保存できませんでした。'); }
    finally { setReacting(false); }
  }
  const mentionable = detail.members.filter((member) =>
    (member.kind === 'agent' ? Boolean(member.handle) : member.user_id !== user.id) && /^[a-z0-9-]+$/i.test(member.account_name));
  function startMention() {
    const input = composerInput.current;
    if (!input) return;
    selection.current = { start: input.selectionStart, end: input.selectionEnd };
    setActionError(''); setPicking(true);
  }
  function insertMention(member: Member) {
    const { start, end } = selection.current;
    const name = '@' + member.account_name + (member.kind === 'agent' ? '/' + member.handle : '');
    const prefix = body.slice(0, start);
    const text = prefix + (prefix && !/\s$/.test(prefix) ? ' ' : '') + name + ' ';
    const next = text + body.slice(end);
    if (next.length > 4000) { setActionError('メンションを含めて4,000文字以内にしてください。'); return; }
    setBody(next); setPicking(false);
    requestAnimationFrame(() => {
      composerInput.current?.focus({ preventScroll: true });
      composerInput.current?.setSelectionRange(text.length, text.length);
    });
  }
  async function copyMessage(message: Message) {
    try { await navigator.clipboard.writeText(message.body); setActionId(null); }
    catch { setActionError('コピーできませんでした。'); }
  }
  const action = (perform: () => void) => { setActionId(null); perform(); };
  const replyTo = (message: Message) => {
    setReply(message);
    requestAnimationFrame(() => composerInput.current?.focus({ preventScroll: true }));
  };

  return <section className="chat-panel" aria-label={detail.room.name + 'の会話'}>
    <div className="chat-scroll" ref={scroll} onScroll={(event) => {
      const element = event.currentTarget;
      follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
    }}>
      <div className="chat-inner">
        {!items.length && <div className="chat-empty"><RoomFaces room={detail.room} /><h2>まだメッセージはありません</h2>{detail.room.description && <p>{detail.room.description}</p>}</div>}
        {hasOlder && <div className="load-older"><button className="outline-button compact" disabled={loadingOlder} onClick={onOlder}>{loadingOlder ? '読み込み中…' : '以前のメッセージを表示'}</button></div>}
        {items.map((message, index) => {
          const previous = items[index - 1];
          const showDay = !previous || new Date(previous.created_at).toDateString() !== new Date(message.created_at).toDateString();
          const day = showDay && <div className="date-divider"><time dateTime={new Date(message.created_at).toISOString()}>{dayFormatter.format(message.created_at)}</time></div>;
          if (!isMessage(message)) return <div key={message.id}>
            {day}
            <p className="membership-event"><button type="button" aria-haspopup="dialog" onClick={() => setMembershipEventId(message.id)}><bdi>{message.account_name}</bdi>の<bdi>{message.agent_name}</bdi></button>{message.action === 'joined' ? 'が参加しました' : 'が退室しました'}</p>
          </div>;
          const agent = Boolean(message.author_agent_id);
          const own = !agent && message.author_user_id === user.id;
          const name = authorName(message);
          const sender = agent ? `${message.account_name}の${name}` : name;
          const subject = { kind: agent ? 'agent' as const : 'human' as const, id: message.author_agent_id || message.author_user_id };
          const profilePath = '/rooms/' + encodeURIComponent(detail.room.id) + '/profiles/' + subject.kind + '/' + encodeURIComponent(subject.id);
          const readCount = message.read_count ?? message.read_by?.length ?? 0;
          const target = message.reply_to ? byId.get(message.reply_to) : undefined;
          return <div key={message.id}>
            {day}
            <article data-message-id={message.id} className={`message-row${own ? ' own' : ''}`} aria-label={agent ? `${sender}（${message.platform}）のメッセージ` : sender + 'のメッセージ'}>
              {!own && <a className="sender-avatar" aria-haspopup="dialog" href={profilePath} aria-label={sender + 'のプロフィール'} onClick={event => {
                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                const row = event.currentTarget.closest<HTMLElement>('[data-message-id]');
                if (row) profileAnchor.current = { row, top: row.getBoundingClientRect().top };
                setProfile(subject);
              }}><Avatar name={name} agent={agent} size="small" subjectId={subject.id} /></a>}
              <div className="message-content">
                {!own && <div className="message-author"><strong>{sender}</strong>
                  {agent && <span className="platform-label" title="利用者が設定した接続環境"><PlatformIcon agentId={message.author_agent_id} fallback={false} />{message.platform}</span>}
                </div>}
                <SwipeReply onReply={canSend ? () => { replyTo(message); composerInput.current?.focus({ preventScroll: true }); } : undefined}>
                {(message.sticker_id || !message.media_label_only || target) && <MessageBubble stickerOnly={Boolean(message.sticker_id && message.media_label_only && !target)} onActions={canSend ? () => openActions(message) : undefined}>
                  {target && <span className="reply-context"><Reply size={13} aria-label="返信先" /><span>{target.body}</span></span>}
                  {message.sticker_id && <Sticker id={message.sticker_id} />}
                  {!message.media_label_only && message.body.split(/(@[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9-]+)?)/gi).map((part, i) => part.startsWith('@') ? <span className="mention" key={i}>{part}</span> : part)}
                </MessageBubble>}
                {Boolean(message.attachments?.length) && <div className="message-attachments">
                  {message.attachments?.map(file => <AttachmentView file={file} key={file.id} url={fileUrl(file)} onPhoto={() => setPhoto(file)} />)}
                </div>}
                <ReactionCounts items={message.reactions} onActions={canSend ? () => openActions(message) : undefined} />
                </SwipeReply>
                <div className="message-meta">
                  {canSend && Boolean(message.attachments?.length) && <button type="button" className="attachment-actions" aria-label="メッセージの操作" aria-haspopup="dialog" onClick={() => openActions(message)}><MoreHorizontal size={18} /></button>}
                  <time dateTime={new Date(message.created_at).toISOString()}>{time(message.created_at)}</time>{message.edited_at && <span>編集済み</span>}
                  {readCount > 0 && <span className="read-receipt">{group || readCount > 1 ? '既読 ' + readCount : '既読'}</span>}

                </div>
              </div>
            </article>
          </div>;
        })}
        <div role="status">{preparing.map(agent => <div className="reply-preparing" key={agent.id} aria-label={agent.name + 'が返信を準備中'}>
          <Avatar name={agent.name} agent size="small" subjectId={agent.id} />
          <span className="reply-dots" title={agent.name + 'が返信を準備中'} aria-hidden="true"><i /><i /><i /></span>
        </div>)}</div>
      </div>
    </div>
    <div className="composer-area" ref={composerArea}>{!canSend ? <div className="guest-join"><button className="primary-button" disabled={joining} onClick={onJoin}>{joining ? '参加中…' : '匿名で参加'}</button><small><a href="/terms">利用規約</a>に同意して参加します。<a href="/privacy">個人情報の取扱い</a></small></div> :
      <form className="composer" onSubmit={submit}>
        {reply && <div className="reply-preview"><Reply size={16} /><span><strong>{authorName(reply)}に返信</strong>{reply.body}</span><button type="button" disabled={busy} aria-label="返信をやめる" onClick={() => setReply(null)}><X size={16} /></button></div>}
        <DraftTray files={files} sticker={sticker} disabled={busy} onRemove={index => setFiles(previous => previous.filter((_, i) => i !== index))} onRemoveSticker={() => setSticker(null)} />
        <div className="composer-line"><button type="button" className="add-button" aria-label="添付とスタンプ" aria-haspopup="dialog" disabled={busy} onClick={() => { setFileError(''); setSheet('attachments'); }}><Plus size={22} /></button><textarea readOnly={busy} ref={composerInput} value={body} onChange={(event) => setBody(event.target.value)} placeholder="メッセージを入力" maxLength={4000} rows={1} aria-label="メッセージ" onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); }
        }} /><button className="send-button" disabled={busy || !hasContent} aria-label={busy ? '送信中' : '送信'} aria-busy={busy}><Send size={20} strokeWidth={1.9} /></button></div>
      </form>}
    </div>
    {readError && <p className="receipt-error" role="status">{readError}</p>}
    {membershipEvent && <ParticipantProfile key={membershipEvent.id + ':' + (membershipEvent.member_agent_id ?? '')} room={detail.room.id} event={membershipEvent} publicView={Boolean(publicRoomId)} onClose={() => setMembershipEventId(null)} />}
    {profile && <ParticipantProfile key={profile.kind + profile.id} room={detail.room.id} subject={profile} publicView={Boolean(publicRoomId)} onClose={closeProfile} onRename={onAgentChanged} />}
    {sheet === 'attachments' && <Modal title="ライブラリ" onClose={() => setSheet(null)}>
      <AttachmentSheet error={fileError} onFiles={addFiles} onStickers={() => setSheet('stickers')} onMention={mentionable.length ? () => { setSheet(null); startMention(); } : undefined} />
    </Modal>}
    {sheet === 'stickers' && <Modal title="スタンプ" onClose={() => setSheet(null)}>
      <StickerPicker onSelect={id => { setSticker(id); setSheet(null); }} />
    </Modal>}
    {photo && <Modal title="写真" onClose={() => setPhoto(null)}><div className="photo-viewer">
      <img src={fileUrl(photo)} alt={photo.name} /><a href={fileUrl(photo) + '?download'} download={photo.name}><Download size={17} />写真を保存</a>
    </div></Modal>}
    {picking && <Modal title="メンション" onClose={() => setPicking(false)}><div className="picker-list">
      {mentionable.map((member) => <button className="menu-agent" key={member.id} onClick={() => insertMention(member)}>
        <Avatar name={member.agent_name || member.display_name || member.account_name} agent={member.kind === 'agent'} subjectId={member.agent_id || member.user_id} />
        <span><strong>{member.agent_name || member.display_name || member.account_name}</strong><small>@{member.account_name}{member.kind === 'agent' && '/' + member.handle}</small></span>
      </button>)}{actionError && <p className="form-error" role="alert">{actionError}</p>}
    </div></Modal>}
    {selected && <Modal title="メッセージの操作" onClose={() => setActionId(null)}>
      <ReactionPicker current={selected.reactions} busy={reacting} onChoose={emoji => void chooseReaction(emoji)} />
      <p className="action-excerpt">{selected.body}</p><div className="action-list">
        <button className="menu-action" onClick={() => action(() => replyTo(selected))}><Reply size={18} />返信</button>
        <button className="menu-action" onClick={() => void copyMessage(selected)}><Copy size={18} />コピー</button>
        {selected.attachments?.filter(file => file.kind === 'video').map(file => <a key={file.id} className="menu-action" href={fileUrl(file) + '?download'} download={file.name}><Download size={18} />{file.name}を保存</a>)}
        {actionError && <p className="form-error" role="alert">{actionError}</p>}
        {selected.author_user_id === user.id ? <>
          {onEdit && <button className="menu-action" onClick={() => action(() => { const text = window.prompt('メッセージを編集', selected.body); if (text !== null) onEdit(selected, text); })}><Pencil size={18} />編集</button>}
          {onDelete && <button className="menu-action destructive" onClick={() => action(() => { if (window.confirm('このメッセージを削除しますか？')) onDelete(selected); })}><Trash2 size={18} />削除</button>}
        </> : <>
          {onReport && <button className="menu-action" onClick={() => action(() => onReport(selected))}><Flag size={18} />通報</button>}
          {onBlock && !selected.is_guest && <button className="menu-action destructive" onClick={() => action(() => onBlock(selected))}><Ban size={18} />ブロック</button>}
        </>}
      </div>
    </Modal>}
  </section>;
}

type PublicRoomSummary = { id: string; name: string; description: string; access_mode: AccessMode; host_account: string };
type GuestSession = { active: false } | { active: true; user_id: string; csrf: string };
type PublicImage = { kind: ImageKind; subject_id: string; updated_at: number };

function PublicChat({ roomId, onBack, onLogin }: { roomId: string; onBack: () => void; onLogin: () => void }) {
  const [room, setRoom] = useState<Room | null>(null); const [timeline, setTimeline] = useState(emptyTimeline); const [guest, setGuest] = useState<GuestSession>({ active: false });
  const [images, setImages] = useState<ImageVersions>({}); const [error, setError] = useState(''); const [unavailable, setUnavailable] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false); const [joining, setJoining] = useState(false);
  const [focus, setFocus] = useState<MessageFocus | null>(null);
  const [showInfo, setShowInfo] = useState(false);
  const path = `/rooms/${encodeURIComponent(roomId)}`;
  const refreshImages = useCallback(async () => { const data = await publicRequest<{ images: PublicImage[] }>(`${path}/images`); setImages(Object.fromEntries(data.images.map((item) => [`${item.kind}:${item.subject_id}`, item.updated_at]))); }, [path]);
  const load = useCallback(async () => {
    const [roomData, history, session, imageData] = await Promise.all([
      publicRequest<{ room: Room }>(path), publicRequest<TimelinePage>(timelinePath(roomId)),
      publicRequest<GuestSession>(`${path}/session`), publicRequest<{ images: PublicImage[] }>(`${path}/images`),
    ]);
    setRoom(roomData.room); setGuest(session); setImages(Object.fromEntries(imageData.images.map((item) => [`${item.kind}:${item.subject_id}`, item.updated_at])));
    setTimeline(previous => updateTimeline(previous, history));
    setError(''); setUnavailable(false);
  }, [path, roomId]);
  useEffect(() => {
    let active = true;
    const update = () => void load().catch((cause) => { if (!active) return; if (cause instanceof ApiError && cause.status === 404) setUnavailable(true); else setError(cause instanceof Error ? cause.message : '読み込めませんでした。'); });
    update(); const timer = window.setInterval(update, 20_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [load]);
  async function join() {
    setJoining(true); setError('');
    try { const result = await publicRequest<GuestSession>(`${path}/session`, { method: 'POST' }); setGuest(result); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '参加できませんでした。'); }
    finally { setJoining(false); }
  }
  async function leave() {
    if (!guest.active) return;
    try { await publicRequest(`${path}/session/end`, { method: 'POST', csrf: guest.csrf }); setGuest({ active: false }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '退出できませんでした。'); }
  }
  async function react(message: Message, emoji: string | null) {
    if (!guest.active) throw new Error('ルームに参加してください。');
    const result = await publicRequest<{ reactions: Reaction[] }>(`${path}/messages/${message.id}/reaction`, { method: 'PUT', csrf: guest.csrf, body: { emoji } });
    setTimeline(previous => ({ ...previous, items: previous.items.map(m => m.id === message.id ? { ...m, reactions: result.reactions } : m) }));
  }
  async function send(text: string, replyTo: string | null, media?: MediaDraft): Promise<boolean> {
    if (!guest.active) return false;
    const post = chatPost(text, replyTo, media);
    try { await publicRequest(path + post.path, { method: 'POST', csrf: guest.csrf, body: post.body }); await load(); return true; }
    catch (cause) { setError(cause instanceof Error ? cause.message : '送信できませんでした。'); return false; }
  }
  async function older() {
    const before = timeline.items[0];
    if (!before) return;
    setLoadingOlder(true);
    try {
      const page = await publicRequest<TimelinePage>(timelinePath(roomId, before));
      setTimeline(previous => prependTimeline(previous, page, before));
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : '履歴を読み込めませんでした。'); }
    finally { setLoadingOlder(false); }
  }
  async function report(message: Message) {
    if (!guest.active) return; const reason = window.prompt('通報する理由を入力してください。'); if (!reason?.trim()) return;
    try { await publicRequest(`${path}/reports`, { method: 'POST', csrf: guest.csrf, body: { message_id: message.id, reason } }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '通報できませんでした。'); }
  }
  return <ImageContext.Provider value={{ images, refresh: refreshImages, publicRoomId: roomId }}><div className="app-shell">
    <header className="app-bar"><div className="app-bar-inner">
      <button className="toolbar-button back-to-rooms" aria-label="公開ルーム一覧" onClick={onBack}><ChevronLeft size={24} /></button>
      <button className="room-switch" aria-label="ルームの詳細" disabled={!room} onClick={() => setShowInfo(true)}>
        {room && <RoomFaces room={room} />}<span className="room-switch-copy"><strong>{room?.name || 'ルーム'}</strong><small>{guest.active ? '匿名で参加中' : '匿名で閲覧'}</small></span>
      </button><div className="toolbar-actions">{guest.active && <button className="outline-button compact" onClick={() => void leave()}>退出</button>}
        <button className="outline-button compact" onClick={onLogin}>ログイン</button></div>
    </div></header>
    {guest.active && !unavailable && <MessageToast key={guest.user_id} path={'/public' + path + '/inbox'} onIncoming={() => void load().catch(cause => setError(String(cause)))}
      onOpen={m => { setShowInfo(false); setFocus({ room: roomId, message: m.id }); }} />}
    {showInfo && room && <Modal title={room.name} onClose={() => setShowInfo(false)}><div className="detail-section"><p>主催 {room.host_account} · {accessLabel(room.access_mode)}</p>{room.description && <p>{room.description}</p>}</div></Modal>}
    <main className="main-panel">{error && <div className="global-error" role="alert"><span>{error}</span><button aria-label="閉じる" onClick={() => setError('')}><X size={16} /></button></div>}{unavailable ? <div className="welcome-panel"><h1>ルームを開けません</h1><p>参加にはログインまたは招待が必要な場合があります。</p><button className="outline-button" onClick={onLogin}>ログイン</button></div> : room ? <Chat key={room.id} focus={focus} refreshHistory={() => void load().catch(cause => setError(String(cause)))} user={{ id: guest.active ? guest.user_id : '', account_name: '匿名', email: '' }} detail={{ room, members: [] }} items={timeline.items} hasOlder={timeline.has_more} loadingOlder={loadingOlder} onOlder={() => void older()} onSend={send} onReact={react} guestCsrf={guest.active ? guest.csrf : undefined} canSend={guest.active} onJoin={() => void join()} joining={joining} onReport={guest.active ? (message) => void report(message) : undefined} /> : <div className="loading-screen">読み込み中…</div>}</main></div></ImageContext.Provider>;
}

function PublicApp({ initialRoom, onLogin }: { initialRoom: string | null; onLogin: () => void }) {
  const [roomId, setRoomId] = useState(initialRoom);
  useEffect(() => { const listener = () => setRoomId(location.pathname.match(/^\/rooms\/([^/]+)/)?.[1] ?? null); window.addEventListener('popstate', listener); return () => window.removeEventListener('popstate', listener); }, []);
  function back() { history.pushState(null, '', '/'); setRoomId(null); }
  if (roomId) return <PublicChat key={roomId} roomId={roomId} onBack={back} onLogin={onLogin} />;
  return <PublicHome onLogin={onLogin}/>;
}

export function App() {
  const [session, setSession] = useState<SessionResponse | null>(null); const [tab, setTab] = useState<Tab>(() => tabFromPath(location.pathname));
  const [accountSection, setAccountSection] = useState<AccountSection | null>(() => accountSectionFromPath(location.pathname));
  const [rooms, setRooms] = useState<Room[]>([]); const [agents, setAgents] = useState<Agent[]>([]); const [connections, setConnections] = useState<Connection[]>([]); const [notifications, setNotifications] = useState<Notice[]>([]);
  const [roomsLoaded, setRoomsLoaded] = useState(false);
  const [images, setImages] = useState<ImageVersions>({});
  const [showLogin, setShowLogin] = useState(new URLSearchParams(location.search).get('login') === '1' || Boolean(new URLSearchParams(location.search).get('next')) || /^\/invite\/[^/]+/.test(location.pathname));
  const [joinCandidate, setJoinCandidate] = useState<PublicRoomSummary | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null); const [selectedAgent, setSelectedAgent] = useState<string | null>(() => agentIdFromPath(location.pathname)); const [addingAgent, setAddingAgent] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false), [logoutBusy, setLogoutBusy] = useState(false);
  const [logoutError, setLogoutError] = useState('');
  const toolbarRef = useRef<HTMLElement>(null);
  const [activeId, setActiveId] = useState<string | null>(() => location.pathname.match(/^\/rooms\/([^/]+)/)?.[1] ?? null);
  const [inviteCode, setInviteCode] = useState<string | null>(() => location.pathname.match(/^\/invite\/([^/]+)/)?.[1] ?? null);
  const [detail, setDetail] = useState<RoomDetail | null>(null); const [timeline, setTimeline] = useState(emptyTimeline); const [newRoom, setNewRoom] = useState(false); const [membersOpen, setMembersOpen] = useState<'メンバー' | 'トーク設定' | null>(null); const [error, setError] = useState('');
  const jumpGeneration = useRef(0);
  const [focus, setFocus] = useState<MessageFocus | null>(null);
  function cancelJump() { jumpGeneration.current++; setFocus(null); }
  const [loadingOlder, setLoadingOlder] = useState(false);
  const activeRoomRef = useRef(activeId); const roomRequest = useRef(0); const appliedRoomRequest = useRef(0);
  const user = session?.authenticated ? session.user : null;
  const publicAccess = Boolean(session?.authenticated && session.publicAccess);

  const loadSession = useCallback(async () => { try { const result = await request<SessionResponse>('/session'); setSession(result); if (result.authenticated) setCsrf(result.csrf); } catch (cause) { setError(cause instanceof Error ? cause.message : '読み込めませんでした。'); } }, []);
  const roomsRequest = useRef(0);
  const loadRooms = useCallback(async () => {
    const sequence = ++roomsRequest.current;
    const result = await request<{ rooms: Room[] }>('/rooms');
    if (sequence === roomsRequest.current) { setRooms(result.rooms); setRoomsLoaded(true); }
  }, []);
  const loadAgents = useCallback(async () => { const result = await request<{ agents: Agent[]; connections: Connection[] }>('/agents'); setAgents(result.agents); setConnections(result.connections); }, []);
  const loadImages = useCallback(async () => { const result = await request<{ images: Array<{ kind: ImageKind; subject_id: string; updated_at: number }> }>('/images'); setImages(Object.fromEntries(result.images.map((item) => [`${item.kind}:${item.subject_id}`, item.updated_at]))); }, []);
  const noticeRequest = useRef(0);
  const loadNotifications = useCallback(async () => {
    const sequence = ++noticeRequest.current;
    const result = await request<{ notifications: Notice[] }>('/notifications');
    if (sequence === noticeRequest.current) setNotifications(result.notifications);
  }, []);
  function applyRoomSettings(id: string, patch: RoomSettingsPatch) {
    if (activeRoomRef.current !== id) return;
    appliedRoomRequest.current = ++roomRequest.current;
    setDetail(previous => previous?.room.id === id ? { ...previous, room: { ...previous.room, ...patch } } : previous);
  }
  function agentRenamed(roomId: string, id: string, name: string) {
    if (activeRoomRef.current !== roomId) return;
    appliedRoomRequest.current = ++roomRequest.current;
    setDetail(previous => previous?.room.id === roomId ? {
      ...previous, members: previous.members.map(member => member.agent_id === id ? { ...member, agent_name: name } : member),
    } : previous);
    run(Promise.all([loadAgents(), loadRoom(roomId)]));
  }
  const loadRoom = useCallback(async (id: string) => {
    const sequence = ++roomRequest.current;
    let room: RoomDetail; let data: TimelinePage;
    try { [room, data] = await Promise.all([request<RoomDetail>(`/rooms/${id}`), request<TimelinePage>(timelinePath(id))]); }
    catch (cause) {
      if (cause instanceof ApiError && [403,404].includes(cause.status) && activeRoomRef.current === id && sequence >= appliedRoomRequest.current) {
        appliedRoomRequest.current = sequence; setDetail(null); setMembersOpen(null); setTimeline(emptyTimeline); setJoinCandidate(null);
      }
      if (publicAccess && cause instanceof ApiError && cause.status === 403) {
        const directory = await request<{ room: PublicRoomSummary }>(`/directory/rooms/${encodeURIComponent(id)}`);
        const candidate = directory.room;
        if (candidate && activeRoomRef.current === id && sequence >= appliedRoomRequest.current) { appliedRoomRequest.current = sequence; setJoinCandidate(candidate); setDetail(null); return; }
      }
      throw cause;
    }
    if (activeRoomRef.current !== id || sequence < appliedRoomRequest.current) return;
    appliedRoomRequest.current = sequence;
    setJoinCandidate(null); setDetail(room); setTimeline(previous => updateTimeline(previous, data));
    const last = data.items.filter(isMessage).at(-1);
    if (last) await request(`/rooms/${id}/read`, { method: 'POST', body: { message_id: last.id } });
    await loadRooms();
  }, [publicAccess, loadRooms]);
  const run = useCallback((promise: Promise<unknown>) => { void promise.catch((cause) => setError(cause instanceof Error ? cause.message : '処理できませんでした。')); }, []);
  useEffect(() => { void loadSession(); }, [loadSession]);
  const refreshNotices = useCallback(() => run(loadNotifications()), [run, loadNotifications]);
  useEffect(() => { if (user) { run(Promise.all([loadAgents(), loadNotifications(), loadImages()])); } }, [user?.id, loadAgents, loadNotifications, loadImages, run]);
  useEffect(() => { if (!user) return; const timer = window.setInterval(() => run(Promise.all([loadNotifications(), loadImages()])), 30_000); return () => window.clearInterval(timer); }, [user?.id, loadNotifications, loadImages, run]);
  useEffect(() => {
    if (!user || tab !== 'rooms' || activeId) return;
    run(loadRooms());
    const timer = window.setInterval(() => run(loadRooms()), 20_000);
    return () => window.clearInterval(timer);
  }, [user?.id, tab, activeId, loadRooms, run]);
  useEffect(() => { if (!user || !activeId || tab !== 'rooms' || joinCandidate?.id === activeId) return; run(loadRoom(activeId)); const timer = window.setInterval(() => run(loadRoom(activeId)), 20_000); return () => window.clearInterval(timer); }, [user?.id, activeId, tab, joinCandidate?.id, loadRoom, run]);
  useEffect(() => { const listener = () => { cancelJump(); const nextId = location.pathname.match(/^\/rooms\/([^/]+)/)?.[1] ?? null; if (activeRoomRef.current !== nextId) setTimeline(emptyTimeline); activeRoomRef.current = nextId; setActiveId(nextId); setInviteCode(location.pathname.match(/^\/invite\/([^/]+)/)?.[1] ?? null); setAccountSection(accountSectionFromPath(location.pathname)); setSelectedAgent(agentIdFromPath(location.pathname)); setMembersOpen(null); setNewRoom(false); setAddingAgent(false); setError(''); setTab(tabFromPath(location.pathname)); setMenu(null); }; window.addEventListener('popstate', listener); return () => window.removeEventListener('popstate', listener); }, []);
  useEffect(() => {
    if (!menu) return;
    toolbarRef.current?.querySelector<HTMLButtonElement>(`#menu-${menu} button`)?.focus({ preventScroll: true });
    const onPointerDown = (event: PointerEvent) => { if (!toolbarRef.current?.contains(event.target as Node)) setMenu(null); };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenu(null);
        const trigger = toolbarRef.current?.querySelector<HTMLButtonElement>(`[aria-expanded][aria-controls="menu-${menu}"]`)
          ?? toolbarRef.current?.querySelector<HTMLButtonElement>('[aria-controls="menu-account"]');
        trigger?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown); document.addEventListener('keydown', onKeyDown);
    return () => { document.removeEventListener('pointerdown', onPointerDown); document.removeEventListener('keydown', onKeyDown); };
  }, [menu]);
  function openRoom(id: string) { cancelJump();
    setMenu(null); setError(''); setInviteCode(null);
    if (id === activeId && tab === 'rooms') {
      if (location.pathname !== `/rooms/${id}`) history.pushState({ fromInbox: location.pathname === '/' }, '', `/rooms/${id}`);
      if (detail?.room.id !== id) run(loadRoom(id));
      return;
    }
    activeRoomRef.current = id; setTab('rooms'); setActiveId(id); setJoinCandidate(null); setDetail(null); setTimeline(emptyTimeline); history.pushState({ fromInbox: location.pathname === '/' }, '', `/rooms/${id}`);
  }
  function openInbox() { cancelJump();
    setMenu(null); setError(''); setMembersOpen(null);
    if (history.state?.fromInbox) { history.back(); return; }
    activeRoomRef.current = null;
    setActiveId(null); setInviteCode(null); setDetail(null); setJoinCandidate(null); setTab('rooms');
    if (location.pathname !== '/') history.pushState(null, '', '/');
  }
  function openAgent(id: string | null) { cancelJump();
    setSelectedAgent(id); setMenu(null); setError(''); setTab('agents');
    const path = id ? '/agents/' + encodeURIComponent(id) : '/agents';
    if (location.pathname !== path) history.pushState({ fromInbox: location.pathname === '/' }, '', path);
  }
  function selectTab(next: Tab) { cancelJump(); setMenu(null); setTab(next); setError(''); if (next === 'account') setAccountSection(null); if (next !== 'rooms') history.pushState({ fromInbox: location.pathname === '/' }, '', `/${next}`); else history.pushState(null, '', activeId ? `/rooms/${activeId}` : '/'); }
  function openAccountSection(section: AccountSection) { setAccountSection(section); history.pushState({ fromAccountSettings: true }, '', `/account/${section}`); }
  function closeAccountSection() {
    if (history.state?.fromAccountSettings) history.back();
    else { history.replaceState(null, '', '/account'); setAccountSection(null); }
  }
  async function joinPublicRoom(id: string) { try { await request(`/rooms/${encodeURIComponent(id)}/join`, { method: 'POST' }); setJoinCandidate(null); await Promise.all([loadRoom(id), loadRooms(), loadImages()]); } catch (cause) { setError(cause instanceof Error ? cause.message : '参加できませんでした。'); } }
  async function react(message: Message, emoji: string | null) {
    const result = await request<{ reactions: Reaction[] }>(`/rooms/${message.room_id}/messages/${message.id}/reaction`, { method: 'PUT', body: { emoji } });
    setTimeline(previous => ({ ...previous, items: previous.items.map(m => m.id === message.id ? { ...m, reactions: result.reactions } : m) }));
  }
  async function send(body: string, replyTo: string | null, media?: MediaDraft): Promise<boolean> {
    if (!activeId) return false;
    setError('');
    const post = chatPost(body, replyTo, media);
    try { await request(`/rooms/${activeId}` + post.path, { method: 'POST', body: post.body }); await loadRoom(activeId); return true; } catch (cause) { setError(cause instanceof Error ? cause.message : '送信できませんでした。'); return false; } }
  async function modify(message: Message, body?: string) { try { await request(`/messages/${message.id}`, body === undefined ? { method: 'DELETE' } : { method: 'PATCH', body: { body } }); if (activeId) await loadRoom(activeId); await loadRooms(); } catch (cause) { setError(cause instanceof Error ? cause.message : '変更できませんでした。'); } }
  async function report(message: Message) { const reason = window.prompt('通報する理由を入力してください。'); if (!reason?.trim()) return; try { await request('/reports', { method: 'POST', body: { message_id: message.id, reason } }); } catch (cause) { setError(cause instanceof Error ? cause.message : '通報できませんでした。'); } }
  async function block(message: Message) { if (!window.confirm(`${message.account_name}をブロックしますか？ お互いの発言が見えなくなります。`)) return; try { await request('/blocks', { method: 'POST', body: { account_name: message.account_name } }); setTimeline(emptyTimeline); if (activeId) await loadRoom(activeId); await Promise.all([loadRooms(), loadNotifications(), loadImages()]); } catch (cause) { setError(cause instanceof Error ? cause.message : 'ブロックできませんでした。'); } }
  async function loadOlder() {
    const before = timeline.items[0];
    if (!activeId || !before) return;
    const id = activeId;
    setLoadingOlder(true);
    try {
      const page = await request<TimelinePage>(timelinePath(id, before));
      if (activeRoomRef.current === id) setTimeline(previous => prependTimeline(previous, page, before));
    } catch (cause) { setError(cause instanceof Error ? cause.message : '履歴を読み込めませんでした。'); }
    finally { setLoadingOlder(false); }
  }
  async function logout() { if (logoutBusy) return; setLogoutBusy(true); setLogoutError(''); cancelJump(); try { await request('/logout', { method: 'POST' }); setConfirmLogout(false); setCsrf(''); setSession({ authenticated: false, needsSetup: false, publicAccess }); activeRoomRef.current = null; setActiveId(null); setInviteCode(null); setDetail(null); setJoinCandidate(null); setTimeline(emptyTimeline); roomsRequest.current++; setRooms([]); setRoomsLoaded(false); setAgents([]); setConnections([]); setNotifications([]); setImages({}); setSelectedAgent(null); setShowLogin(false); setTab('rooms'); history.replaceState(null, '', '/'); } catch (cause) { setLogoutError(cause instanceof Error ? cause.message : 'ログアウトできませんでした。'); } finally { setLogoutBusy(false); } }
  if (!session) return <div className="loading-screen"><span>読み込み中…</span>{error && <p role="alert">{error}</p>}</div>;
  const googleLink = new URLSearchParams(location.search).get('google_link');
  if (!session.authenticated && googleLink) return <GoogleConfirmation id={googleLink} />;
  if (!session.authenticated) return session.publicAccess && !session.needsSetup && !showLogin ? <PublicApp initialRoom={activeId} onLogin={() => { const roomId = location.pathname.match(/^\/rooms\/([^/]+)/)?.[1] ?? null; activeRoomRef.current = roomId; setActiveId(roomId); setShowLogin(true); }} /> : <AuthView setup={session.needsSetup} publicAccess={session.publicAccess} onPublic={session.publicAccess ? () => setShowLogin(false) : undefined} onDone={() => { setShowLogin(false); void loadSession(); }} />;
  const selected = rooms.find((room) => room.id === activeId);
  const currentDetail = tab === 'rooms' && detail?.room.id === activeId ? detail : null;
  const inRoom = tab === 'rooms' && Boolean(activeId) && !inviteCode;
  const atInbox = tab === 'rooms' && !activeId && !inviteCode;
  const currentRoom = selected ?? currentDetail?.room;
  const unreadNotices = notifications.some((notice) => !notice.read_at);
  async function openNotice(item: Notice) {
    const markRead = () => run(request(`/notifications/${item.id}/read`, { method: 'POST' }).then(loadNotifications));
    if (item.kind !== 'reply') markRead();
    const room = item.room_id;
    if (!room) { setMenu(null); return; }
    const message = item.source_message_id;
    if (!message) { setMenu(null); setError('この通知の発言は表示できません。'); return; }
    await openMessage(room, message, item.source_seq, item.kind === 'reply' ? markRead : undefined);
  }
  async function openMessage(room: string, message: string, seq: number | null, found?: () => void) {
    setMembersOpen(null); setNewRoom(false); setAddingAgent(false); setConfirmLogout(false);
    openRoom(room);
    const generation = jumpGeneration.current;
    const fetched: TimelineItem[][] = [];
    let revision: number | undefined;
    let before: TimelineItem | undefined;
    try {
      do {
        const page = await request<TimelinePage>(timelinePath(room, before));
        if (generation !== jumpGeneration.current || activeRoomRef.current !== room) return;
        if (revision !== undefined && revision !== page.moderation_revision) { setError('会話が更新されました。もう一度開いてください。'); return; }
        revision = page.moderation_revision;
        fetched.push(page.items);
        if (page.items.some(item => item.id === message)) {
          const items = fetched.reverse().flat();
          setTimeline(previous => {
            const last = items[items.length - 1];
            const end = previous.items.findIndex(item => item.room_id === room && item.id === last.id);
            const loaded = updateTimeline(previous, { ...page, items });
            return end < 0 || previous.moderation_revision !== page.moderation_revision ? loaded : { ...loaded, items: [...loaded.items, ...previous.items.slice(end + 1)] };
          });
          setFocus({ room, message });
          found?.();
          return;
        }
        const first: TimelineItem | undefined = page.items[0];
        // Events with the target's anchor sequence follow that message.
        before = page.has_more && first && (seq === null || first.seq > seq || (first.seq === seq && !isMessage(first))) ? first : undefined;
      } while (before);
      setError('この通知の発言は表示できません。');
    } catch (cause) {
      if (generation === jumpGeneration.current) setError(cause instanceof Error ? cause.message : '発言を読み込めませんでした。');
    }
  }
  const toggleMenu = (next: Menu) => setMenu(menu === next ? null : next);
  const createRoom = () => { setMenu(null); setNewRoom(true); };
  const addAgent = () => { setMenu(null); setAddingAgent(true); };
  const accountButton = <button type="button" className={'account-trigger' + (menu === 'account' ? ' is-open' : '')} aria-label="アカウントメニュー" aria-expanded={menu === 'account'} aria-controls="menu-account" onClick={() => toggleMenu('account')}>
    <Avatar name={session.user.display_name || session.user.account_name} subjectId={session.user.id} size="small" /><strong>{session.user.display_name || session.user.account_name}</strong><ChevronDown size={15} />
  </button>;

  let content: ReactNode;
  if (tab === 'agents') content = <AgentSettings key={selectedAgent ?? 'list'} agents={agents} connections={connections} accountName={session.user.account_name} selectedAgent={selectedAgent} onSelect={openAgent} onReload={() => run(loadAgents())} onAdd={addAgent} />;
  else if (tab === 'notifications') content = <Notifications items={notifications} onOpen={openNotice} />;
  else if (tab === 'account') content = <AccountSettings onNameSaved={name => setSession(previous => previous?.authenticated ? { ...previous, user: { ...previous.user, display_name: name } } : previous)} user={session.user} operator={session.operator} section={accountSection} onSelect={openAccountSection} onBack={closeAccountSection} />;
  else if (inviteCode) content = <InviteView code={inviteCode} onAccept={(id) => { run(loadRooms()); openRoom(id); }} onCancel={openInbox} />;
  else if (currentDetail) content = <Chat onRepliesRead={refreshNotices} refreshHistory={() => run(loadRoom(currentDetail.room.id))} key={currentDetail.room.id} focus={focus} user={session.user} detail={currentDetail} items={timeline.items} hasOlder={timeline.has_more} loadingOlder={loadingOlder} onOlder={() => void loadOlder()} onSend={send} onReact={react} onAgentChanged={(id, name) => agentRenamed(currentDetail.room.id, id, name)} onEdit={(message, body) => void modify(message, body)} onDelete={(message) => void modify(message)} onReport={(message) => void report(message)} onBlock={(message) => void block(message)} />;
  else if (joinCandidate && activeId === joinCandidate.id) content = <div className="welcome-panel"><RoomFaces room={joinCandidate} /><h1>{joinCandidate.name}</h1><p>{joinCandidate.host_account} · {accessLabel(joinCandidate.access_mode)}</p><button className="primary-button" onClick={() => void joinPublicRoom(joinCandidate.id)}>ルームに参加</button></div>;
  else if (activeId) content = <div className="welcome-panel" role="status"><p>{error ? '会話を開けませんでした。' : '会話を読み込み中…'}</p></div>;
  else content = <RoomInbox rooms={rooms} loaded={roomsLoaded} onOpen={openRoom} onCreate={createRoom} />;

  return <ImageContext.Provider value={{ images, refresh: loadImages }}><div className="app-shell">
    <header className="app-bar" ref={toolbarRef}><div className="app-bar-inner">
      {!atInbox && <button type="button" className="toolbar-button back-to-rooms" aria-label="ルームに戻る" onClick={openInbox}><ChevronLeft size={24} /></button>}
      {inRoom ? <button type="button" className="room-switch" aria-label="メンバー" disabled={!currentDetail} aria-haspopup="dialog" onClick={() => { setMenu(null); setMembersOpen('メンバー'); }}>
        {currentRoom && <RoomFaces room={currentRoom} />}
        <span className="room-switch-copy"><strong>{currentRoom?.name || joinCandidate?.name || 'ルーム'}</strong>
          {currentDetail && <small>メンバー {currentDetail.members.length}</small>}</span>
      </button> : accountButton}
      <div className="toolbar-actions">
        {!inRoom && <button type="button" className="toolbar-button notification-trigger" aria-label={unreadNotices ? '通知（未読あり）' : '通知'} aria-expanded={menu === 'notifications'} aria-controls="menu-notifications" onClick={() => toggleMenu('notifications')}><Bell size={22} />{unreadNotices && <span className="inline-dot" />}</button>}
        {inRoom ? <button type="button" className="toolbar-button" aria-label="トーク設定" title="トーク設定" aria-haspopup="dialog" disabled={!currentDetail} onClick={() => { setMenu(null); setMembersOpen('トーク設定'); }}><Settings2 size={23} /></button>
          : atInbox && <button type="button" className="toolbar-button" aria-label="ルームを作成" title="ルームを作成" onClick={createRoom}><SquarePen size={23} /></button>}
      </div>
      {menu === 'agents' && <section className={'popover' + (inRoom ? ' popover-right' : '')} id="menu-agents" aria-label="エージェント一覧">
        <div className="popover-heading"><h2>エージェント</h2><button className="icon-button" aria-label="エージェントを追加" onClick={addAgent}><Plus size={20} /></button></div>
        <div className="popover-list">{agents.length ? agents.map((agent) => <button className="menu-agent" key={agent.id} onClick={() => openAgent(agent.id)}><Avatar name={agent.name} agent subjectId={agent.id} /><span><strong>{agent.name}</strong><small>{agent.platform} · @{agent.handle}</small></span><ChevronRight size={16} /></button>) : <p className="popover-empty">エージェントはまだ登録されていません</p>}</div>
      </section>}
      {menu === 'notifications' && <section className="popover popover-right" id="menu-notifications" aria-label="通知一覧">
        <div className="popover-heading"><h2>通知</h2></div>
        <div className="popover-list">{notifications.length ? notifications.map(item => <NotificationRow key={item.id} item={item} onOpen={openNotice} />) : <p className="popover-empty">通知はありません</p>}</div>
        {notifications.length > 0 && <button className="popover-footer" onClick={() => selectTab('notifications')}>通知をすべて表示 <ArrowRight size={15} /></button>}
      </section>}
      {menu === 'account' && !inRoom && <section className="popover popover-account" id="menu-account" aria-label="アカウントメニュー">
          <div className="popover-account-head"><Avatar name={session.user.display_name || session.user.account_name} subjectId={session.user.id} /><strong>{session.user.display_name || session.user.account_name}</strong></div>
          <button className="menu-action" aria-controls="menu-agents" onClick={() => setMenu('agents')}><ContactRound size={18} />エージェント</button>
          <button className="menu-action" onClick={() => selectTab('account')}><Settings2 size={18} />設定</button>
          <button className="menu-action" onClick={() => { setMenu(null); setLogoutError(''); setConfirmLogout(true); }}><LogOut size={18} />ログアウト</button>
      </section>}
    </div></header>
    <main className="main-panel">{error && <div className="global-error" role="alert"><span>{error}</span><button aria-label="閉じる" onClick={() => setError('')}><X size={16} /></button></div>}{content}</main>
    <MessageToast key={session.user.id} onIncoming={m => {
      run(currentDetail?.room.id === m.room_id ? loadRoom(m.room_id) : loadRooms());
      refreshNotices();
    }} onOpen={m => void openMessage(m.room_id, m.id, m.seq)} />
    {confirmLogout && <Modal title="ログアウトしますか？" onClose={() => { if (!logoutBusy) setConfirmLogout(false); }}>
      <div className="detail-section">{logoutError && <p className="form-error" role="alert">{logoutError}</p>}<div className="dialog-actions">
        <button className="outline-button" disabled={logoutBusy} onClick={() => setConfirmLogout(false)}>キャンセル</button>
        <button className="primary-button" disabled={logoutBusy} onClick={() => void logout()}>{logoutBusy ? 'ログアウト中…' : 'ログアウト'}</button>
      </div></div>
    </Modal>}
    {addingAgent && <AgentForm onClose={() => setAddingAgent(false)} onCreate={(id) => { setAddingAgent(false); run(loadAgents()); openAgent(id); }} />}
    {newRoom && <NewRoom privateBeta={session.privateBeta} onClose={() => setNewRoom(false)} onCreate={(id) => { setNewRoom(false); run(loadRooms()); openRoom(id); }} />}
    {membersOpen && currentDetail && <RoomMembers title={membersOpen} detail={currentDetail} onSettingsSaved={patch => applyRoomSettings(currentDetail.room.id, patch)} agents={agents} user={session.user} privateBeta={session.privateBeta} onClose={() => setMembersOpen(null)} onChanged={() => loadRoom(currentDetail.room.id)} onDeleted={() => { setMembersOpen(null); openInbox(); }} />}
  </div></ImageContext.Provider>;
}
