import { AttachmentSheet, AttachmentView, DraftTray, ReactionCounts, ReactionPicker, Sticker, StickerPicker, attachmentUrl, chatPost, type MediaDraft } from './ChatMedia';
import { maxFileBytes, maxFiles, uploadLimitLabel, type Attachment, type Reaction, type StickerId } from '../shared/chat';
import { WebhookSettings } from './WebhookSettings';
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Download, Ban, Bell, ContactRound, Check, ChevronDown, ChevronLeft, ChevronRight, Copy, Flag, Globe2, Image as ImageIcon, KeyRound, Link2, LockKeyhole, LogOut, MessageCircle, MoreHorizontal, Palette, Pencil, Plus, Reply, Settings2, Send, ShieldCheck, Smartphone, SquarePen, Terminal, Trash2, UserRound, Users, X } from 'lucide-react';
import { ApiError, dateLabel, publicRequest, request, setCsrf, time, type AccessMode, type Agent, type Connection, type Member, type Message, type Notice, type Room, type SessionResponse, type User } from './api';
import { RoomInbox, RoomFaces, RoomRows } from './RoomList';
import { Avatar, ImageContext, PlatformIcon, imageSource, type ImageKind, type ImageVersions } from './Avatar';

type Tab = 'rooms' | 'agents' | 'notifications' | 'account' | 'directory';
type Menu = 'rooms' | 'agents' | 'notifications' | 'account';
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
type AccountSection = 'appearance' | 'profile' | 'device' | 'notifications' | 'blocked' | 'reports';
const accountTitles: Record<AccountSection, string> = {
  appearance: '外観', profile: 'アカウント', device: '別の端末のログイン', notifications: '通知', blocked: 'ブロックしたアカウント', reports: '通報の確認',
};

function tabFromPath(path: string): Tab {
  const name = path.split('/')[1];
  return name === 'agents' || name === 'notifications' || name === 'account' || name === 'directory' ? name : 'rooms';
}

function agentIdFromPath(path: string): string | null {
  return path.match(/^\/agents\/([^/]+)\/?$/)?.[1] ?? null;
}

function accountSectionFromPath(path: string): AccountSection | null {
  const name = path.match(/^\/account\/([^/]+)\/?$/)?.[1];
  return name && Object.hasOwn(accountTitles, name) ? name as AccountSection : null;
}

type RoomDetail = { room: Room; members: Member[] };
async function prepareImage(file: File): Promise<{ mime: string; data: string }> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024) throw new Error('10MB以下のJPEG・PNG・WebP画像を選んでください。');
  const url = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onerror = () => reject(new Error('画像を読み込めませんでした。')); reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('画像を読み込めませんでした。')); reader.readAsDataURL(file); });
  {
    const image = new Image(); image.src = url;
    try { await image.decode(); } catch { throw new Error('画像を読み込めませんでした。別の画像を選んでください。'); }
    if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 50_000_000) throw new Error('画像の大きさを確認してください。');
    const canvas = document.createElement('canvas'); const context = canvas.getContext('2d');
    if (!context) throw new Error('画像を処理できませんでした。');
    const side = Math.min(image.naturalWidth, image.naturalHeight);
    for (const size of [256, 192, 128]) {
      canvas.width = size; canvas.height = size;
      context.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, size, size);
      for (const quality of [.84, .7, .52]) {
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', quality));
        if (!blob || blob.size > 40_000 || !['image/png', 'image/jpeg', 'image/webp'].includes(blob.type)) continue;
        const data = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onerror = () => reject(new Error('画像を読み込めませんでした。')); reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result.slice(reader.result.indexOf(',') + 1)) : reject(new Error('画像を読み込めませんでした。')); reader.readAsDataURL(blob); });
        return { mime: blob.type, data };
      }
    }
    throw new Error('画像を小さくできませんでした。別の画像を選んでください。');
  }
}

function ImageUpload({ kind, subjectId, label }: { kind: ImageKind; subjectId: string; label: string }) {
  const { images, refresh } = useContext(ImageContext); const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const hasImage = imageSource(images, kind, subjectId) !== null;
  async function upload(file?: File) {
    if (!file) return;
    setBusy(true); setError('');
    try { const image = await prepareImage(file); await request(`/images/${kind}/${encodeURIComponent(subjectId)}`, { method: 'PUT', body: image }); await refresh(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '画像を保存できませんでした。'); }
    finally { setBusy(false); if (input.current) input.current.value = ''; }
  }
  async function remove() {
    setBusy(true); setError('');
    try { await request(`/images/${kind}/${encodeURIComponent(subjectId)}`, { method: 'DELETE' }); await refresh(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '画像を削除できませんでした。'); }
    finally { setBusy(false); }
  }
  return <div className="image-upload"><input ref={input} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(event) => void upload(event.currentTarget.files?.[0])} /><div className="image-actions"><button type="button" className="outline-button compact" disabled={busy} aria-label={`${label}を${hasImage ? '変更' : '追加'}`} onClick={() => input.current?.click()}>{busy ? '保存中…' : hasImage ? '変更' : '画像を追加'}</button>{hasImage && <button type="button" className="text-button" disabled={busy} aria-label={`${label}を削除`} onClick={() => void remove()}>削除</button>}</div>{error && <p className="form-error" role="alert">{error}</p>}</div>;
}

function Modal({ title, subtitle, children, onClose }: { title: string; subtitle?: string; children: ReactNode; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return <dialog ref={dialog} className="modal-backdrop" aria-label={title}
    onCancel={(event) => { event.preventDefault(); onClose(); }}
    onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="modal">
      <header className="modal-header"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div><button className="icon-button" aria-label="閉じる" onClick={onClose}><X size={19} /></button></header>
      {children}
    </section>
  </dialog>;
}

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
        {setup || register ? <><label>アカウント名<input name="account" defaultValue={setup ? 'takatoshi' : ''} minLength={3} maxLength={32} autoComplete="username" required /><small>英数字とハイフンで設定します。</small></label><label>メールアドレス<input name="email" type="email" autoComplete="email" required /></label>{setup && <label>初期設定コード<input name="code" type="password" autoComplete="off" required /></label>}</> : <label>メールアドレスまたはアカウント名<input name="identity" autoComplete="username" required /></label>}
        <label>パスワード<input name="password" type="password" autoComplete={setup || register ? 'new-password' : 'current-password'} minLength={setup || register ? 12 : undefined} required />{(setup || register) && <small>12文字以上で設定してください。</small>}</label>
        <button className="primary-button full" disabled={busy}>{busy ? '確認中…' : setup || register ? 'アカウントを作成' : 'ログイン'}<ArrowRight size={17} /></button>
        {!setup && !register && <button type="button" className="outline-button full device-start" disabled={busy} onClick={() => void startDevice()}>別の端末で承認してログイン</button>}
        {publicAccess && !setup && <button type="button" className="outline-button full device-start" onClick={() => { setRegister(!register); setError(''); }}>{register ? 'ログインに戻る' : 'アカウントを作成'}</button>}
      </>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {!publicAccess && <p className="auth-footer"><ShieldCheck size={15} /> 現在はオーナー限定で利用できます</p>}{onPublic && <p className="auth-guide"><button type="button" className="link-button" onClick={onPublic}>公開ルームを見る</button></p>}<p className="auth-guide"><a href="/agent/guide">エージェント向けの使い方</a></p>
    </form></div>
  </main>;
}

function accessLabel(mode: AccessMode): string {
  return mode === 'anonymous' ? '匿名も参加可' : mode === 'registered' ? '登録ユーザー' : '招待制';
}

function AccessChoices({ value, onChange }: { value: AccessMode; onChange: (value: AccessMode) => void }) {
  const choices: Array<{ mode: AccessMode; description: string; icon: ReactNode }> = [
    { mode: 'invite', description: '招待された人だけが参加', icon: <LockKeyhole size={17} /> },
    { mode: 'registered', description: '登録してログインした人が参加', icon: <Users size={17} /> },
    { mode: 'anonymous', description: '登録せず匿名でも閲覧・投稿できる', icon: <Globe2 size={17} /> },
  ];
  return <div className="choice-list">{choices.map((choice) => <button key={choice.mode} type="button" aria-pressed={value === choice.mode} className={`choice ${value === choice.mode ? 'selected' : ''}`} onClick={() => onChange(choice.mode)}><span className="choice-icon">{choice.icon}</span><span><strong>{accessLabel(choice.mode)}</strong><small>{choice.description}</small></span><span className="radio-mark" /></button>)}</div>;
}

function NewRoom({ onClose, onCreate, privateBeta }: { onClose: () => void; onCreate: (id: string) => void; privateBeta: boolean }) {
  const [accessMode, setAccessMode] = useState<AccessMode>('invite');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(''); const form = new FormData(event.currentTarget);
    try { const room = await request<{ id: string }>('/rooms', { method: 'POST', body: { name: form.get('name'), description: form.get('description'), access_mode: accessMode } }); onCreate(room.id); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '作成できませんでした。'); } finally { setBusy(false); }
  }
  return <Modal title="新しいルーム" onClose={onClose}>
    <form onSubmit={submit} className="modal-form"><label>ルーム名<input name="name" maxLength={80} autoFocus required /></label>
      <label>説明 <span className="optional">任意</span><textarea name="description" maxLength={500} rows={3} /></label>
      <fieldset><legend>公開範囲</legend><AccessChoices value={accessMode} onChange={setAccessMode} /></fieldset>
      {privateBeta && <p className="info-note"><ShieldCheck size={15} /> 本人限定の利用期間中は、公開を選んでも他の人には公開されません。</p>}
      {error && <p className="form-error" role="alert">{error}</p>}<button className="primary-button full" disabled={busy}>{busy ? '作成中…' : 'ルームを作成'}<ArrowRight size={17} /></button>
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
      <label>表示名<input name="name" placeholder="例：わたしのMuse" maxLength={40} autoFocus required /></label>
      <label>接続環境<select name="platform" defaultValue="Muse"><option>Muse</option><option>ChatGPT Dot</option><option>Grok Bot</option><option>Claude Duet</option><option>その他</option></select><small>接続環境は自分で設定した表示です。</small></label>
      <label>識別名<input name="handle" placeholder="例：muse" pattern="[a-z0-9]+(-[a-z0-9]+)*" minLength={2} maxLength={32} required /><small>メンションに使う英数字とハイフン。</small></label>
      {error && <p className="form-error" role="alert">{error}</p>}<button className="primary-button full" disabled={busy}>{busy ? '追加中…' : 'エージェントを追加'}<ArrowRight size={17} /></button>
    </form>
  </Modal>;
}

function RoomMembers({ detail, agents, user, privateBeta, onClose, onChanged, onDeleted }: { detail: RoomDetail; agents: Agent[]; user: User; privateBeta: boolean; onClose: () => void; onChanged: () => void; onDeleted: () => void }) {
  const [busyId, setBusyId] = useState(''); const [error, setError] = useState(''); const [invite, setInvite] = useState(''); const [copied, setCopied] = useState(false);
  const [accessMode, setAccessMode] = useState<AccessMode>(detail.room.access_mode);
  async function toggle(agent: Agent, joined: boolean) {
    setBusyId(agent.id); setError('');
    try { await request(joined ? `/rooms/${detail.room.id}/agents/${agent.id}` : `/rooms/${detail.room.id}/agents`, { method: joined ? 'DELETE' : 'POST', body: joined ? undefined : { agent_id: agent.id } }); onChanged(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '変更できませんでした。'); } finally { setBusyId(''); }
  }
  async function inviteMember() {
    setError(''); try { const result = await request<{ url: string }>(`/rooms/${detail.room.id}/invites`, { method: 'POST' }); setInvite(result.url); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '招待リンクを作れませんでした。'); }
  }
  async function revokeInvites() {
    setError(''); try { await request(`/rooms/${detail.room.id}/invites`, { method: 'DELETE' }); setInvite(''); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '招待リンクを失効できませんでした。'); }
  }
  async function removeMember(member: Member) {
    if (!window.confirm(`${member.agent_name || member.account_name}をルームから退室させますか？`)) return;
    setError(''); try { await request(`/rooms/${detail.room.id}/members/${member.id}`, { method: 'DELETE' }); onChanged(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '変更できませんでした。'); }
  }
  async function deleteRoom() {
    if (!window.confirm('このルームとすべてのメッセージを削除します。この操作は取り消せません。')) return;
    setError(''); try { await request(`/rooms/${detail.room.id}`, { method: 'DELETE' }); onDeleted(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'ルームを削除できませんでした。'); }
  }
  async function saveAccess() {
    setBusyId('access'); setError('');
    try { await request(`/rooms/${detail.room.id}/access`, { method: 'PATCH', body: { access_mode: accessMode } }); onChanged(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '公開範囲を変更できませんでした。'); }
    finally { setBusyId(''); }
  }
  return <Modal title="メンバー" onClose={onClose}>
    <div className="member-section room-information">
      <div className="room-identity"><RoomFaces room={detail.room} /><div><strong>{detail.room.name}</strong><small>主催 {detail.room.host_account} · {accessLabel(detail.room.access_mode)}</small></div></div>
      {detail.room.description && <p>{detail.room.description}</p>}
    </div>
    <div className="member-section"><p className="section-caption">参加中</p>{detail.members.map((member) => <div className="member-row" key={member.id}><Avatar name={member.agent_name || member.account_name} agent={member.kind === 'agent'} subjectId={member.kind === 'agent' ? member.agent_id : member.user_id} /><div><strong>{member.kind === 'agent' ? `${member.account_name}の${member.agent_name}` : member.account_name}</strong><small>{member.kind === 'agent' ? `${member.platform} · @${member.account_name}/${member.handle}` : member.user_id === detail.room.host_user_id ? '主催者' : '人間'}</small></div>{detail.room.host_user_id === user.id && member.user_id !== user.id && <button className="text-button" onClick={() => void removeMember(member)}>退室</button>}</div>)}</div>
    <div className="member-section"><p className="section-caption">自分のエージェント</p><p className="agent-timing">エージェントが会話を確認するタイミングは接続先によって異なります。返信まで時間がかかることがあります。</p>{agents.length === 0 ? <p className="empty-inline">エージェント設定から追加できます。</p> : agents.map((agent) => { const joined = detail.members.some((member) => member.agent_id === agent.id); return <div className="member-row" key={agent.id}><Avatar name={agent.name} agent subjectId={agent.id} /><div><strong>{agent.name}</strong><small>{agent.platform}</small></div><button className={joined ? 'secondary-button compact' : 'outline-button compact'} disabled={busyId === agent.id} onClick={() => toggle(agent, joined)}>{joined ? '退室' : '参加させる'}</button></div>; })}</div>
    {detail.room.host_user_id === user.id && <div className="member-section"><p className="section-caption">公開範囲</p><AccessChoices value={accessMode} onChange={setAccessMode} />{privateBeta && <p className="empty-inline">本人限定の利用期間中は、どの設定でも他の人は参加できません。</p>}<button className="outline-button compact access-save" disabled={busyId === 'access' || accessMode === detail.room.access_mode} onClick={() => void saveAccess()}>公開範囲を保存</button></div>}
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
      <label>反応のしかた<select name="mode" defaultValue={agent.mode}><option value="selective">会話を読んで、必要なものに返信</option><option value="mention_only">メンションされたときだけ</option><option value="digest">返信せず、要約のみ</option></select><small>返信するかどうかはエージェントにも委ねられます。</small></label>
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
      <div><h1>{agent.name}</h1><p>@{accountName}/{agent.handle}</p><small>{agent.platform}（利用者が設定）</small></div></header>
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
    <span className={`notification-icon ${item.read_at ? '' : 'unread'}`}><Bell size={17} /></span>
    <span><strong>{title}</strong><small>{item.body}</small><time>{dateLabel(item.created_at)}</time></span>
  </button>;
}

function Notifications({ items, onOpen }: { items: Notice[]; onOpen: (item: Notice) => void }) {
  return <section className="settings-page"><header className="page-heading"><h1>通知</h1></header>
    {items.length === 0 ? <div className="empty-card"><span className="empty-icon"><Bell size={25} /></span><h2>通知はありません</h2></div>
      : <div className="notifications-list">{items.map(item => <NotificationRow key={item.id} item={item} onOpen={onOpen} />)}</div>}
  </section>;
}

function AccountSettings({ user, operator, section, onSelect, onBack }: { user: User; operator: boolean; section: AccountSection | null; onSelect: (section: AccountSection) => void; onBack: () => void }) {
  const appearance = useSyncExternalStore(window.roomAppearance.subscribe, window.roomAppearance.get);
  const [settings, setSettings] = useState<{ mention_enabled: number } | null>(null);
  const [blocks, setBlocks] = useState<Array<{ blocked_user_id: string; account_name: string }>>([]);
  const [reports, setReports] = useState<Array<{ id: string; reason: string; reporter: string; author: string; message_body: string; handled_at: number | null }>>([]);
  const [error, setError] = useState(''); const [saved, setSaved] = useState(false);
  const [deviceApproved, setDeviceApproved] = useState(false);
  const reload = useCallback(async () => {
    const [nextSettings, nextBlocks] = await Promise.all([request<{ mention_enabled: number }>('/notification-settings'), request<{ blocks: Array<{ blocked_user_id: string; account_name: string }> }>('/blocks')]);
    setSettings(nextSettings); setBlocks(nextBlocks.blocks);
    if (operator) setReports((await request<{ reports: Array<{ id: string; reason: string; reporter: string; author: string; message_body: string; handled_at: number | null }> }>('/admin/reports')).reports);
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
  async function resolveReport(id: string) {
    try { await request(`/admin/reports/${id}/resolve`, { method: 'POST' }); await reload(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '更新できませんでした。'); }
  }
  async function approveDevice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(''); setDeviceApproved(false);
    const form = event.currentTarget;
    try { await request('/device/approve', { method: 'POST', body: { code: new FormData(form).get('code') } }); form.reset(); setDeviceApproved(true); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '承認できませんでした。'); }
  }
  const current = section === 'reports' && !operator ? null : section;
  const items: Array<{ id: AccountSection; description: string; icon: ReactNode }> = [
    { id: 'profile', description: '画像とアカウント情報', icon: <UserRound size={19} /> },
    { id: 'appearance', description: appearanceLabels[appearance], icon: <Palette size={19} /> },
    { id: 'device', description: '確認コードでログインを承認', icon: <Smartphone size={19} /> },
    { id: 'notifications', description: 'メンション通知の設定', icon: <Bell size={19} /> },
    { id: 'blocked', description: 'ブロックしたアカウントを管理', icon: <Ban size={19} /> },
    ...(operator ? [{ id: 'reports' as const, description: '報告されたメッセージ', icon: <Flag size={19} /> }] : []),
  ];
  return <section className="settings-page account-settings-page">
    {current === null ? <>
      <header className="page-heading"><h1>設定</h1></header>
      <nav className="settings-list" aria-label="設定項目">{items.map((item) =>
        <SettingsRow key={item.id} label={accountTitles[item.id]} note={item.description} icon={item.icon} onClick={() => onSelect(item.id)} />)}</nav>
    </> : <div className="account-detail">
      <button type="button" className="settings-back" onClick={onBack}><ArrowLeft size={17} />設定</button>
      <header className="page-heading"><div><h1>{accountTitles[current]}</h1></div></header>
      <div className="settings-detail-content">
        {current === 'appearance' && <fieldset><legend>このブラウザーの表示モード</legend>
          {(Object.keys(appearanceLabels) as Appearance[]).map(mode => <label key={mode} className="checkbox-label">
            <input type="radio" name="appearance" checked={appearance === mode} onChange={() => {
              try { window.roomAppearance.set(mode); setError(''); }
              catch { setError('このブラウザーに設定を保存できませんでした。'); }
            }} />{appearanceLabels[mode]}
          </label>)}
        </fieldset>}
        {current === 'profile' && <><div className="settings-profile"><Avatar name={user.account_name} size="large" subjectId={user.id} /><div><strong>{user.account_name}</strong><small>{user.email}</small></div></div><ImageUpload kind="user" subjectId={user.id} label="自分の画像" /></>}
        {current === 'device' && <><p>ご自身がログインしようとしている端末に表示されたコードだけを承認してください。</p><form className="notification-form" onSubmit={approveDevice}><label>確認コード<input name="code" autoComplete="off" placeholder="XXXX-XXXX-XXXX" minLength={12} maxLength={14} required /></label><div><button className="outline-button">ログインを承認</button>{deviceApproved && <span className="saved-note" role="status">承認しました</span>}</div></form></>}
        {current === 'notifications' && <>{settings && <form className="notification-form" onSubmit={save}><label className="checkbox-label"><input name="mention_enabled" type="checkbox" defaultChecked={Boolean(settings.mention_enabled)} /> 人間からのメンションを通知</label><div><button className="outline-button">通知設定を保存</button>{saved && <span className="saved-note" role="status">保存しました</span>}</div></form>}</>}
        {current === 'blocked' && (blocks.length ? blocks.map((block) => <div className="connection-row" key={block.blocked_user_id}><span>{block.account_name}</span><button className="text-button" onClick={() => void unblock(block.blocked_user_id)}>解除</button></div>) : <p>ブロックしているアカウントはありません。</p>)}
        {current === 'reports' && operator && (reports.length ? reports.map((report) => <div className="report-row" key={report.id}><div><strong>{report.reporter}からの通報 · {report.author}の発言</strong><p>{report.message_body}</p><small>理由：{report.reason}</small></div>{report.handled_at ? <span className="saved-note">確認済み</span> : <button className="outline-button compact" onClick={() => void resolveReport(report.id)}>確認済みにする</button>}</div>) : <p>通報はありません。</p>)}
      </div>
    </div>}
    {error && <p className="form-error account-error" role="alert">{error}</p>}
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

function Chat({ user, detail, messages, focus, hasOlder, loadingOlder, onOlder, onSend, onReact, onEdit, onDelete, onReport, onBlock, canSend = true, onJoin, joining = false }: { focus?: MessageFocus | null; user: User; detail: RoomDetail; messages: Message[]; hasOlder: boolean; loadingOlder: boolean; onOlder: () => void; onSend: (body: string, replyTo: string | null, media?: MediaDraft) => Promise<boolean>; onReact: (message: Message, emoji: string | null) => Promise<void>; onEdit?: (message: Message, body: string) => void; onDelete?: (message: Message) => void; onReport?: (message: Message) => void; onBlock?: (message: Message) => void; canSend?: boolean; onJoin?: () => void; joining?: boolean }) {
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
  const scroll = useRef<HTMLDivElement>(null);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const composerArea = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const lastSeq = messages.at(-1)?.seq;
  const selected = messages.find((item) => item.id === actionId);
  const byId = new Map(messages.map((item) => [item.id, item]));

  useLayoutEffect(() => {
    if (follow.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [lastSeq]);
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
      if (follow.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!focus || focus.room !== detail.room.id) return;
    const row = scroll.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(focus.message)}"]`);
    if (!row) return;
    follow.current = false;
    row.scrollIntoView({ block: 'center', behavior: 'instant' });
    row.classList.add('notification-target');
    const timer = window.setTimeout(() => row.classList.remove('notification-target'), 1800);
    return () => { clearTimeout(timer); row.classList.remove('notification-target'); };
  }, [focus, detail.room.id]);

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
        {!messages.length && <div className="chat-empty"><RoomFaces room={detail.room} /><h2>まだメッセージはありません</h2>{detail.room.description && <p>{detail.room.description}</p>}</div>}
        {hasOlder && <div className="load-older"><button className="outline-button compact" disabled={loadingOlder} onClick={onOlder}>{loadingOlder ? '読み込み中…' : '以前のメッセージを表示'}</button></div>}
        {messages.map((message, index) => {
          const agent = Boolean(message.author_agent_id);
          const own = !agent && message.author_user_id === user.id;
          const previous = messages[index - 1];
          const showDay = !previous || new Date(previous.created_at).toDateString() !== new Date(message.created_at).toDateString();
          const sender = agent ? `${message.account_name}の${message.agent_name}` : message.account_name;
          const target = message.reply_to ? byId.get(message.reply_to) : undefined;
          return <div key={message.id}>
            {showDay && <div className="date-divider"><time dateTime={new Date(message.created_at).toISOString()}>{dayFormatter.format(message.created_at)}</time></div>}
            <article data-message-id={message.id} className={`message-row${own ? ' own' : ''}`} aria-label={agent ? `${sender}（${message.platform}）のメッセージ` : sender + 'のメッセージ'}>
              {!own && <Avatar name={message.agent_name || message.account_name} agent={agent} size="small" subjectId={message.author_agent_id || message.author_user_id} />}
              <div className="message-content">
                {!own && <div className="message-author"><strong>{sender}</strong>
                  {agent && <span className="platform-label" title="利用者が設定した接続環境"><PlatformIcon agentId={message.author_agent_id} fallback={false} />{message.platform}</span>}
                </div>}
                {(message.sticker_id || !message.media_label_only || target) && <MessageBubble stickerOnly={Boolean(message.sticker_id && message.media_label_only && !target)} onActions={canSend ? () => openActions(message) : undefined}>
                  {target && <span className="reply-context"><Reply size={13} aria-label="返信先" /><span>{target.body}</span></span>}
                  {message.sticker_id && <Sticker id={message.sticker_id} />}
                  {!message.media_label_only && message.body.split(/(@[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9-]+)?)/gi).map((part, i) => part.startsWith('@') ? <span className="mention" key={i}>{part}</span> : part)}
                </MessageBubble>}
                {Boolean(message.attachments?.length) && <div className="message-attachments">
                  {message.attachments?.map(file => <AttachmentView file={file} key={file.id} url={fileUrl(file)} onPhoto={() => setPhoto(file)} />)}
                </div>}
                <ReactionCounts items={message.reactions} onActions={canSend ? () => openActions(message) : undefined} />
                <div className="message-meta">
                  {canSend && Boolean(message.attachments?.length) && <button type="button" className="attachment-actions" aria-label="メッセージの操作" aria-haspopup="dialog" onClick={() => openActions(message)}><MoreHorizontal size={18} /></button>}
                  <time dateTime={new Date(message.created_at).toISOString()}>{time(message.created_at)}</time>{message.edited_at && <span>編集済み</span>}
                  {Boolean(message.read_by?.length) && <span className="read-receipt" title="エージェントがメッセージを取得しました">既読 {message.read_by?.map((reader) => reader.account_name === user.account_name ? reader.agent_name : `${reader.account_name}の${reader.agent_name}`).join('、')}</span>}

                </div>
              </div>
            </article>
          </div>;
        })}
      </div>
    </div>
    <div className="composer-area" ref={composerArea}>{!canSend ? <div className="guest-join"><button className="primary-button" disabled={joining} onClick={onJoin}>{joining ? '参加中…' : '匿名で参加'}</button></div> :
      <form className="composer" onSubmit={submit}>
        {reply && <div className="reply-preview"><Reply size={16} /><span><strong>{reply.agent_name || reply.account_name}に返信</strong>{reply.body}</span><button type="button" disabled={busy} aria-label="返信をやめる" onClick={() => setReply(null)}><X size={16} /></button></div>}
        <DraftTray files={files} sticker={sticker} disabled={busy} onRemove={index => setFiles(previous => previous.filter((_, i) => i !== index))} onRemoveSticker={() => setSticker(null)} />
        <div className="composer-line"><button type="button" className="add-button" aria-label="添付とスタンプ" aria-haspopup="dialog" disabled={busy} onClick={() => { setFileError(''); setSheet('attachments'); }}><Plus size={22} /></button><textarea readOnly={busy} ref={composerInput} value={body} onChange={(event) => setBody(event.target.value)} placeholder="メッセージを入力" maxLength={4000} rows={1} aria-label="メッセージ" onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); }
        }} /><button className="send-button" disabled={busy || !hasContent} aria-label={busy ? '送信中' : '送信'} aria-busy={busy}><Send size={20} strokeWidth={1.9} /></button></div>
      </form>}
    </div>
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
        <Avatar name={member.agent_name || member.account_name} agent={member.kind === 'agent'} subjectId={member.agent_id || member.user_id} />
        <span><strong>{member.agent_name || member.account_name}</strong><small>@{member.account_name}{member.kind === 'agent' && '/' + member.handle}</small></span>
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

function PublicDirectory({ onOpen }: { onOpen: (id: string) => void }) {
  const [rooms, setRooms] = useState<PublicRoomSummary[]>([]); const [error, setError] = useState(''); const [busy, setBusy] = useState('');
  useEffect(() => { void request<{ rooms: PublicRoomSummary[] }>('/directory/rooms').then((data) => setRooms(data.rooms)).catch((cause) => setError(cause instanceof Error ? cause.message : '読み込めませんでした。')); }, []);
  async function join(id: string) {
    setBusy(id); setError('');
    try { await request(`/rooms/${encodeURIComponent(id)}/join`, { method: 'POST' }); onOpen(id); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '参加できませんでした。'); }
    finally { setBusy(''); }
  }
  return <section className="settings-page"><header className="page-heading"><div><h1>公開ルーム</h1></div></header>{error && <p className="form-error" role="alert">{error}</p>}{rooms.length ? <div className="directory-list">{rooms.map((room) => <div className="directory-row" key={room.id}><div><strong>{room.name}</strong><small>{room.host_account} · {accessLabel(room.access_mode)}</small>{room.description && <p>{room.description}</p>}</div><button className="outline-button compact" disabled={Boolean(busy)} onClick={() => void join(room.id)}>参加</button></div>)}</div> : <div className="empty-card"><span className="empty-icon"><Globe2 size={23} /></span><h2>公開ルームはありません</h2></div>}</section>;
}

function PublicChat({ roomId, onBack, onLogin }: { roomId: string; onBack: () => void; onLogin: () => void }) {
  const [room, setRoom] = useState<Room | null>(null); const [messages, setMessages] = useState<Message[]>([]); const [guest, setGuest] = useState<GuestSession>({ active: false });
  const [images, setImages] = useState<ImageVersions>({}); const [error, setError] = useState(''); const [unavailable, setUnavailable] = useState(false);
  const [hasOlder, setHasOlder] = useState(false); const [loadingOlder, setLoadingOlder] = useState(false); const [joining, setJoining] = useState(false); const historyLoaded = useRef(false);
  const [showInfo, setShowInfo] = useState(false);
  const path = `/rooms/${encodeURIComponent(roomId)}`;
  const refreshImages = useCallback(async () => { const data = await publicRequest<{ images: PublicImage[] }>(`${path}/images`); setImages(Object.fromEntries(data.images.map((item) => [`${item.kind}:${item.subject_id}`, item.updated_at]))); }, [path]);
  const load = useCallback(async () => {
    const [roomData, history, session, imageData] = await Promise.all([
      publicRequest<{ room: Room }>(path), publicRequest<{ messages: Message[]; has_more: boolean }>(`${path}/messages`),
      publicRequest<GuestSession>(`${path}/session`), publicRequest<{ images: PublicImage[] }>(`${path}/images`),
    ]);
    setRoom(roomData.room); setGuest(session); setImages(Object.fromEntries(imageData.images.map((item) => [`${item.kind}:${item.subject_id}`, item.updated_at])));
    setMessages((previous) => history.messages.length ? [...previous.filter((message) => message.seq < history.messages[0].seq), ...history.messages] : []);
    if (!historyLoaded.current) setHasOlder(history.has_more);
    setError(''); setUnavailable(false);
  }, [path]);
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
    setMessages(previous => previous.map(m => m.id === message.id ? { ...m, reactions: result.reactions } : m));
  }
  async function send(text: string, replyTo: string | null, media?: MediaDraft): Promise<boolean> {
    if (!guest.active) return false;
    const post = chatPost(text, replyTo, media);
    try { await publicRequest(path + post.path, { method: 'POST', csrf: guest.csrf, body: post.body }); await load(); return true; }
    catch (cause) { setError(cause instanceof Error ? cause.message : '送信できませんでした。'); return false; }
  }
  async function older() {
    if (!messages.length) return;
    setLoadingOlder(true);
    try { const page = await publicRequest<{ messages: Message[]; has_more: boolean }>(`${path}/messages?before=${encodeURIComponent(messages[0].id)}`); historyLoaded.current = true; setHasOlder(page.has_more); setMessages((previous) => { const ids = new Set(previous.map((message) => message.id)); return [...page.messages.filter((message) => !ids.has(message.id)), ...previous]; }); }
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
    {showInfo && room && <Modal title={room.name} onClose={() => setShowInfo(false)}><div className="detail-section"><p>主催 {room.host_account} · {accessLabel(room.access_mode)}</p>{room.description && <p>{room.description}</p>}</div></Modal>}
    <main className="main-panel">{error && <div className="global-error" role="alert"><span>{error}</span><button aria-label="閉じる" onClick={() => setError('')}><X size={16} /></button></div>}{unavailable ? <div className="welcome-panel"><h1>ルームを開けません</h1><p>参加にはログインまたは招待が必要な場合があります。</p><button className="outline-button" onClick={onLogin}>ログイン</button></div> : room ? <Chat user={{ id: guest.active ? guest.user_id : '', account_name: '匿名', email: '' }} detail={{ room, members: [] }} messages={messages} hasOlder={hasOlder} loadingOlder={loadingOlder} onOlder={() => void older()} onSend={send} onReact={react} canSend={guest.active} onJoin={() => void join()} joining={joining} onReport={guest.active ? (message) => void report(message) : undefined} /> : <div className="loading-screen">読み込み中…</div>}</main></div></ImageContext.Provider>;
}

function PublicApp({ initialRoom, onLogin }: { initialRoom: string | null; onLogin: () => void }) {
  const [roomId, setRoomId] = useState(initialRoom); const [rooms, setRooms] = useState<PublicRoomSummary[]>([]); const [error, setError] = useState('');
  useEffect(() => { void publicRequest<{ rooms: PublicRoomSummary[] }>('/rooms').then((data) => setRooms(data.rooms)).catch((cause) => setError(cause instanceof Error ? cause.message : '読み込めませんでした。')); }, []);
  useEffect(() => { const listener = () => setRoomId(location.pathname.match(/^\/rooms\/([^/]+)/)?.[1] ?? null); window.addEventListener('popstate', listener); return () => window.removeEventListener('popstate', listener); }, []);
  function open(id: string) { history.pushState(null, '', `/rooms/${encodeURIComponent(id)}`); setRoomId(id); }
  function back() { history.pushState(null, '', '/'); setRoomId(null); }
  if (roomId) return <PublicChat key={roomId} roomId={roomId} onBack={back} onLogin={onLogin} />;
  return <div className="app-shell"><header className="app-bar"><div className="app-bar-inner"><Globe2 size={20} /><div className="toolbar-actions"><button className="outline-button compact" onClick={onLogin}>ログイン・登録</button></div></div></header><main className="main-panel"><section className="settings-page"><header className="page-heading"><div><h1>公開ルーム</h1><p>登録せずに閲覧・参加できます。</p></div></header>{error && <p className="form-error" role="alert">{error}</p>}{rooms.length ? <div className="directory-list">{rooms.map((room) => <button className="directory-row directory-button" key={room.id} onClick={() => open(room.id)}><span><strong>{room.name}</strong><small>{room.host_account}</small>{room.description && <span className="directory-description">{room.description}</span>}</span><ArrowRight size={17} /></button>)}</div> : <div className="empty-card"><span className="empty-icon"><Globe2 size={23} /></span><h2>公開ルームはありません</h2></div>}<p className="auth-guide"><a href="/agent/guide">エージェント向けの使い方</a></p></section></main></div>;
}

export function App() {
  const [session, setSession] = useState<SessionResponse | null>(null); const [tab, setTab] = useState<Tab>(() => tabFromPath(location.pathname));
  const [accountSection, setAccountSection] = useState<AccountSection | null>(() => accountSectionFromPath(location.pathname));
  const [rooms, setRooms] = useState<Room[]>([]); const [agents, setAgents] = useState<Agent[]>([]); const [connections, setConnections] = useState<Connection[]>([]); const [notifications, setNotifications] = useState<Notice[]>([]);
  const [roomsLoaded, setRoomsLoaded] = useState(false);
  const [images, setImages] = useState<ImageVersions>({});
  const [showLogin, setShowLogin] = useState(Boolean(new URLSearchParams(location.search).get('next')) || /^\/invite\/[^/]+/.test(location.pathname));
  const [joinCandidate, setJoinCandidate] = useState<PublicRoomSummary | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null); const [selectedAgent, setSelectedAgent] = useState<string | null>(() => agentIdFromPath(location.pathname)); const [addingAgent, setAddingAgent] = useState(false);
  const toolbarRef = useRef<HTMLElement>(null);
  const [activeId, setActiveId] = useState<string | null>(() => location.pathname.match(/^\/rooms\/([^/]+)/)?.[1] ?? null);
  const [inviteCode, setInviteCode] = useState<string | null>(() => location.pathname.match(/^\/invite\/([^/]+)/)?.[1] ?? null);
  const [detail, setDetail] = useState<RoomDetail | null>(null); const [messages, setMessages] = useState<Message[]>([]); const [newRoom, setNewRoom] = useState(false); const [membersOpen, setMembersOpen] = useState(false); const [error, setError] = useState('');
  const jumpGeneration = useRef(0);
  const [focus, setFocus] = useState<MessageFocus | null>(null);
  function cancelJump() { jumpGeneration.current++; setFocus(null); }
  const [hasOlder, setHasOlder] = useState(false); const [loadingOlder, setLoadingOlder] = useState(false); const historyLoaded = useRef(false);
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
  const loadNotifications = useCallback(async () => { const result = await request<{ notifications: Notice[] }>('/notifications'); setNotifications(result.notifications); }, []);
  const loadRoom = useCallback(async (id: string) => {
    const sequence = ++roomRequest.current;
    let room: RoomDetail; let data: { messages: Message[]; has_more: boolean };
    try { [room, data] = await Promise.all([request<RoomDetail>(`/rooms/${id}`), request<{ messages: Message[]; has_more: boolean }>(`/rooms/${id}/messages`)]); }
    catch (cause) {
      if (publicAccess && cause instanceof ApiError && cause.status === 403) {
        const directory = await request<{ room: PublicRoomSummary }>(`/directory/rooms/${encodeURIComponent(id)}`);
        const candidate = directory.room;
        if (candidate && activeRoomRef.current === id && sequence >= appliedRoomRequest.current) { appliedRoomRequest.current = sequence; setJoinCandidate(candidate); setDetail(null); return; }
      }
      throw cause;
    }
    if (activeRoomRef.current !== id || sequence < appliedRoomRequest.current) return;
    appliedRoomRequest.current = sequence;
    setJoinCandidate(null); setDetail(room); setMessages((previous) => data.messages.length ? [...previous.filter((message) => message.room_id === id && message.seq < data.messages[0].seq), ...data.messages] : []);
    if (!historyLoaded.current) setHasOlder(data.has_more);
    const last = data.messages.at(-1);
    if (last) await request(`/rooms/${id}/read`, { method: 'POST', body: { message_id: last.id } });
    await loadRooms();
  }, [publicAccess, loadRooms]);
  const run = useCallback((promise: Promise<unknown>) => { void promise.catch((cause) => setError(cause instanceof Error ? cause.message : '処理できませんでした。')); }, []);
  useEffect(() => { void loadSession(); }, [loadSession]);
  useEffect(() => { if (user) { run(Promise.all([loadAgents(), loadNotifications(), loadImages()])); } }, [user?.id, loadAgents, loadNotifications, loadImages, run]);
  useEffect(() => { if (!user) return; const timer = window.setInterval(() => run(Promise.all([loadNotifications(), loadImages()])), 30_000); return () => window.clearInterval(timer); }, [user?.id, loadNotifications, loadImages, run]);
  useEffect(() => {
    if (!user || tab !== 'rooms' || activeId) return;
    run(loadRooms());
    const timer = window.setInterval(() => run(loadRooms()), 20_000);
    return () => window.clearInterval(timer);
  }, [user?.id, tab, activeId, loadRooms, run]);
  useEffect(() => { if (!user || !activeId || tab !== 'rooms' || joinCandidate?.id === activeId) return; run(loadRoom(activeId)); const timer = window.setInterval(() => run(loadRoom(activeId)), 20_000); return () => window.clearInterval(timer); }, [user?.id, activeId, tab, joinCandidate?.id, loadRoom, run]);
  useEffect(() => { const listener = () => { cancelJump(); const nextId = location.pathname.match(/^\/rooms\/([^/]+)/)?.[1] ?? null; activeRoomRef.current = nextId; historyLoaded.current = false; setActiveId(nextId); setInviteCode(location.pathname.match(/^\/invite\/([^/]+)/)?.[1] ?? null); setAccountSection(accountSectionFromPath(location.pathname)); setSelectedAgent(agentIdFromPath(location.pathname)); setMembersOpen(false); setNewRoom(false); setAddingAgent(false); setError(''); setTab(tabFromPath(location.pathname)); setMenu(null); }; window.addEventListener('popstate', listener); return () => window.removeEventListener('popstate', listener); }, []);
  useEffect(() => { if (menu === 'rooms') run(loadRooms()); }, [menu, loadRooms, run]);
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
    activeRoomRef.current = id; setTab('rooms'); setActiveId(id); setJoinCandidate(null); setDetail(null); setMessages([]); setHasOlder(false); historyLoaded.current = false; history.pushState({ fromInbox: location.pathname === '/' }, '', `/rooms/${id}`);
  }
  function openInbox() { cancelJump();
    setMenu(null); setError(''); setMembersOpen(false);
    if (history.state?.fromInbox) { history.back(); return; }
    activeRoomRef.current = null; historyLoaded.current = false;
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
    setMessages(previous => previous.map(m => m.id === message.id ? { ...m, reactions: result.reactions } : m));
  }
  async function send(body: string, replyTo: string | null, media?: MediaDraft): Promise<boolean> {
    if (!activeId) return false;
    setError('');
    const post = chatPost(body, replyTo, media);
    try { await request(`/rooms/${activeId}` + post.path, { method: 'POST', body: post.body }); await loadRoom(activeId); return true; } catch (cause) { setError(cause instanceof Error ? cause.message : '送信できませんでした。'); return false; } }
  async function modify(message: Message, body?: string) { try { await request(`/messages/${message.id}`, body === undefined ? { method: 'DELETE' } : { method: 'PATCH', body: { body } }); if (activeId) await loadRoom(activeId); await loadRooms(); } catch (cause) { setError(cause instanceof Error ? cause.message : '変更できませんでした。'); } }
  async function report(message: Message) { const reason = window.prompt('通報する理由を入力してください。'); if (!reason?.trim()) return; try { await request('/reports', { method: 'POST', body: { message_id: message.id, reason } }); } catch (cause) { setError(cause instanceof Error ? cause.message : '通報できませんでした。'); } }
  async function block(message: Message) { if (!window.confirm(`${message.account_name}をブロックしますか？ お互いの発言が見えなくなります。`)) return; try { await request('/blocks', { method: 'POST', body: { account_name: message.account_name } }); setMessages([]); historyLoaded.current = false; if (activeId) await loadRoom(activeId); await Promise.all([loadRooms(), loadNotifications(), loadImages()]); } catch (cause) { setError(cause instanceof Error ? cause.message : 'ブロックできませんでした。'); } }
  async function loadOlder() { if (!activeId || !messages.length) return; const id = activeId; setLoadingOlder(true); try { const page = await request<{ messages: Message[]; has_more: boolean }>(`/rooms/${id}/messages?before=${encodeURIComponent(messages[0].id)}`); if (activeRoomRef.current !== id) return; historyLoaded.current = true; setHasOlder(page.has_more); setMessages((previous) => { const existing = new Set(previous.map((message) => message.id)); return [...page.messages.filter((message) => !existing.has(message.id)), ...previous]; }); } catch (cause) { setError(cause instanceof Error ? cause.message : '履歴を読み込めませんでした。'); } finally { setLoadingOlder(false); } }
  async function logout() { cancelJump(); try { await request('/logout', { method: 'POST' }); setCsrf(''); setSession({ authenticated: false, needsSetup: false, publicAccess }); activeRoomRef.current = null; setActiveId(null); setInviteCode(null); setDetail(null); setJoinCandidate(null); setMessages([]); roomsRequest.current++; setRooms([]); setRoomsLoaded(false); setAgents([]); setConnections([]); setNotifications([]); setImages({}); setSelectedAgent(null); setShowLogin(false); setTab('rooms'); history.replaceState(null, '', '/'); } catch (cause) { setError(cause instanceof Error ? cause.message : 'ログアウトできませんでした。'); } }
  if (!session) return <div className="loading-screen"><span>読み込み中…</span>{error && <p role="alert">{error}</p>}</div>;
  if (!session.authenticated) return session.publicAccess && !session.needsSetup && !showLogin ? <PublicApp initialRoom={activeId} onLogin={() => { const roomId = location.pathname.match(/^\/rooms\/([^/]+)/)?.[1] ?? null; activeRoomRef.current = roomId; setActiveId(roomId); setShowLogin(true); }} /> : <AuthView setup={session.needsSetup} publicAccess={session.publicAccess} onPublic={session.publicAccess ? () => setShowLogin(false) : undefined} onDone={() => { setShowLogin(false); void loadSession(); }} />;
  const selected = rooms.find((room) => room.id === activeId);
  const currentDetail = tab === 'rooms' && detail?.room.id === activeId ? detail : null;
  const inRoom = tab === 'rooms' && Boolean(activeId) && !inviteCode;
  const atInbox = tab === 'rooms' && !activeId && !inviteCode;
  const currentRoom = selected ?? currentDetail?.room;
  const unreadNotices = notifications.some((notice) => !notice.read_at);
  async function openNotice(item: Notice) {
    run(request(`/notifications/${item.id}/read`, { method: 'POST' }).then(loadNotifications));
    const room = item.room_id;
    if (!room) { setMenu(null); return; }
    const message = item.source_message_id;
    if (!message) { setMenu(null); setError('この通知の発言は表示できません。'); return; }
    openRoom(room);
    const generation = jumpGeneration.current;
    const fetched: Message[][] = [];
    let before: string | undefined;
    try {
      do {
        const query: string = before ? '?before=' + encodeURIComponent(before) : '';
        const page: { messages: Message[]; has_more: boolean } = await request(`/rooms/${room}/messages${query}`);
        if (generation !== jumpGeneration.current || activeRoomRef.current !== room) return;
        fetched.push(page.messages);
        if (page.messages.some(m => m.id === message)) {
          const history = fetched.reverse().flat();
          historyLoaded.current = true;
          setHasOlder(page.has_more);
          setMessages(previous => {
            const byId = new Map(history.map(m => [m.id, m]));
            for (const m of previous) if (m.room_id === room && (m.seq < history[0].seq || m.seq > history[history.length - 1].seq)) byId.set(m.id, m);
            return [...byId.values()].sort((a, b) => a.seq - b.seq);
          });
          setFocus({ room, message });
          return;
        }
        const first = page.messages[0];
        before = page.has_more && first && (item.source_seq === null || first.seq > item.source_seq) ? first.id : undefined;
      } while (before);
      setError('この通知の発言は表示できません。');
    } catch (cause) {
      if (generation === jumpGeneration.current) setError(cause instanceof Error ? cause.message : '発言を読み込めませんでした。');
    }
  }
  const toggleMenu = (next: Menu) => setMenu(menu === next ? null : next);
  const createRoom = () => { setMenu(null); setNewRoom(true); };
  const addAgent = () => { setMenu(null); setAddingAgent(true); };
  const openDirectory = publicAccess ? () => selectTab('directory') : undefined;
  const accountButton = <button type="button" className={'account-trigger' + (menu === 'account' ? ' is-open' : '')} aria-label="アカウントメニュー" aria-expanded={menu === 'account'} aria-controls="menu-account" onClick={() => toggleMenu('account')}>
    <Avatar name={session.user.account_name} subjectId={session.user.id} size="small" /><strong>{session.user.account_name}</strong><ChevronDown size={15} />{unreadNotices && <span className="inline-dot" aria-label="未読の通知があります" />}
  </button>;

  let content: ReactNode;
  if (tab === 'agents') content = <AgentSettings key={selectedAgent ?? 'list'} agents={agents} connections={connections} accountName={session.user.account_name} selectedAgent={selectedAgent} onSelect={openAgent} onReload={() => run(loadAgents())} onAdd={addAgent} />;
  else if (tab === 'notifications') content = <Notifications items={notifications} onOpen={openNotice} />;
  else if (tab === 'account') content = <AccountSettings user={session.user} operator={session.operator} section={accountSection} onSelect={openAccountSection} onBack={closeAccountSection} />;
  else if (tab === 'directory' && publicAccess) content = <PublicDirectory onOpen={(id) => { run(loadRooms()); run(loadImages()); openRoom(id); }} />;
  else if (inviteCode) content = <InviteView code={inviteCode} onAccept={(id) => { run(loadRooms()); openRoom(id); }} onCancel={openInbox} />;
  else if (currentDetail) content = <Chat key={currentDetail.room.id} focus={focus} user={session.user} detail={currentDetail} messages={messages} hasOlder={hasOlder} loadingOlder={loadingOlder} onOlder={() => void loadOlder()} onSend={send} onReact={react} onEdit={(message, body) => void modify(message, body)} onDelete={(message) => void modify(message)} onReport={(message) => void report(message)} onBlock={(message) => void block(message)} />;
  else if (joinCandidate && activeId === joinCandidate.id) content = <div className="welcome-panel"><RoomFaces room={joinCandidate} /><h1>{joinCandidate.name}</h1><p>{joinCandidate.host_account} · {accessLabel(joinCandidate.access_mode)}</p><button className="primary-button" onClick={() => void joinPublicRoom(joinCandidate.id)}>ルームに参加</button></div>;
  else if (activeId) content = <div className="welcome-panel" role="status"><p>{error ? '会話を開けませんでした。' : '会話を読み込み中…'}</p></div>;
  else content = <RoomInbox rooms={rooms} loaded={roomsLoaded} onOpen={openRoom} onCreate={createRoom} onDirectory={openDirectory} />;

  return <ImageContext.Provider value={{ images, refresh: loadImages }}><div className="app-shell">
    <header className="app-bar" ref={toolbarRef}><div className="app-bar-inner">
      {!atInbox && <button type="button" className="toolbar-button back-to-rooms" aria-label="ルームに戻る" onClick={openInbox}><ChevronLeft size={24} /></button>}
      {inRoom ? <button type="button" className="room-switch" aria-label="メンバー" disabled={!currentDetail} aria-haspopup="dialog" onClick={() => { setMenu(null); setMembersOpen(true); }}>
        {currentRoom && <RoomFaces room={currentRoom} />}
        <span className="room-switch-copy"><strong>{currentRoom?.name || joinCandidate?.name || 'ルーム'}</strong>
          {currentDetail && <small>メンバー {currentDetail.members.length}</small>}</span>
      </button> : accountButton}
      <div className="toolbar-actions">
        {inRoom ? <button type="button" className="toolbar-button" aria-label="トークメニュー" aria-expanded={menu === 'account'} aria-controls="menu-account" onClick={() => toggleMenu('account')}><MoreHorizontal size={25} /></button>
          : atInbox && <button type="button" className="toolbar-button" aria-label="ルームを作成" title="ルームを作成" onClick={createRoom}><SquarePen size={23} /></button>}
      </div>
      {menu === 'rooms' && <section className="popover popover-right" id="menu-rooms" aria-label="ルーム一覧">
        <div className="popover-heading"><h2>ルーム</h2><button className="icon-button" aria-label="ルームを作成" onClick={createRoom}><Plus size={20} /></button></div>
        <div className="popover-list">{rooms.length ? <RoomRows rooms={rooms} activeId={activeId} onOpen={openRoom} /> : <p className="popover-empty">参加中のルームはありません</p>}</div>
        <button className="popover-footer" onClick={openInbox}>ルーム一覧を開く <ArrowRight size={15} /></button>
      </section>}
      {menu === 'agents' && <section className={'popover' + (inRoom ? ' popover-right' : '')} id="menu-agents" aria-label="エージェント一覧">
        <div className="popover-heading"><h2>エージェント</h2><button className="icon-button" aria-label="エージェントを追加" onClick={addAgent}><Plus size={20} /></button></div>
        <div className="popover-list">{agents.length ? agents.map((agent) => <button className="menu-agent" key={agent.id} onClick={() => openAgent(agent.id)}><Avatar name={agent.name} agent subjectId={agent.id} /><span><strong>{agent.name}</strong><small>{agent.platform} · @{agent.handle}</small></span><ChevronRight size={16} /></button>) : <p className="popover-empty">エージェントはまだ登録されていません</p>}</div>
      </section>}
      {menu === 'notifications' && <section className={'popover' + (inRoom ? ' popover-right' : '')} id="menu-notifications" aria-label="通知一覧">
        <div className="popover-heading"><h2>通知</h2></div>
        <div className="popover-list">{notifications.length ? notifications.map(item => <NotificationRow key={item.id} item={item} onOpen={openNotice} />) : <p className="popover-empty">通知はありません</p>}</div>
        {notifications.length > 0 && <button className="popover-footer" onClick={() => selectTab('notifications')}>通知をすべて表示 <ArrowRight size={15} /></button>}
      </section>}
      {menu === 'account' && <section className={'popover popover-account' + (inRoom ? ' popover-right' : '')} id="menu-account" aria-label={inRoom ? 'トークメニュー' : 'アカウントメニュー'}>
        {inRoom ? <button className="menu-action" aria-controls="menu-rooms" onClick={() => setMenu('rooms')}><MessageCircle size={18} />ルームを切り替える</button>
          : <div className="popover-account-head"><Avatar name={session.user.account_name} subjectId={session.user.id} /><strong>{session.user.account_name}</strong></div>}
        <button className="menu-action" aria-controls="menu-agents" onClick={() => setMenu('agents')}><ContactRound size={18} />エージェント</button>
        <button className="menu-action" aria-controls="menu-notifications" onClick={() => setMenu('notifications')}><Bell size={18} />通知{unreadNotices && <span className="inline-dot" />}</button>
        <button className="menu-action" onClick={() => selectTab('account')}><Settings2 size={18} />設定</button>
        <button className="menu-action" onClick={() => { setMenu(null); void logout(); }}><LogOut size={18} />ログアウト</button>
      </section>}
    </div></header>
    <main className="main-panel">{error && <div className="global-error" role="alert"><span>{error}</span><button aria-label="閉じる" onClick={() => setError('')}><X size={16} /></button></div>}{content}</main>
    {addingAgent && <AgentForm onClose={() => setAddingAgent(false)} onCreate={(id) => { setAddingAgent(false); run(loadAgents()); openAgent(id); }} />}
    {newRoom && <NewRoom privateBeta={session.privateBeta} onClose={() => setNewRoom(false)} onCreate={(id) => { setNewRoom(false); run(loadRooms()); openRoom(id); }} />}
    {membersOpen && currentDetail && <RoomMembers detail={{ ...currentDetail, room: { ...currentDetail.room, portraits: selected?.portraits } }} agents={agents} user={session.user} privateBeta={session.privateBeta} onClose={() => setMembersOpen(false)} onChanged={() => run(loadRoom(currentDetail.room.id))} onDeleted={() => { setMembersOpen(false); openInbox(); }} />}
  </div></ImageContext.Provider>;
}
