import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowRight, ArrowUp, Bell, Check, Copy, Globe2, Hash, Link2, LockKeyhole, LogOut, MessageCircle, MoreHorizontal, Plus, Settings2, ShieldCheck, Sparkles, Users, X } from 'lucide-react';
import { ApiError, dateLabel, request, setCsrf, time, type Agent, type Connection, type Member, type Message, type Notice, type Room, type SessionResponse, type User } from './api';

type Tab = 'rooms' | 'agents' | 'notifications' | 'account';
type Menu = 'rooms' | 'agents' | 'notifications' | 'account';
type RoomDetail = { room: Room; members: Member[] };

function Avatar({ name, agent = false, size = 'normal' }: { name: string; agent?: boolean; size?: 'normal' | 'small' | 'large' }) {
  const initial = [...name.trim()][0]?.toUpperCase() || '?';
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return <span className={`avatar avatar-${size} color-${hash % 5} ${agent ? 'avatar-agent' : ''}`} aria-hidden="true">{initial}{agent && <span className="avatar-star"><Sparkles size={8} /></span>}</span>;
}

function Modal({ title, subtitle, children, onClose }: { title: string; subtitle?: string; children: ReactNode; onClose: () => void }) {
  useEffect(() => {
    const listener = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [onClose]);
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="modal" role="dialog" aria-modal="true" aria-label={title}>
      <header className="modal-header"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div><button className="icon-button" aria-label="閉じる" onClick={onClose}><X size={19} /></button></header>
      {children}
    </section>
  </div>;
}

function AuthView({ setup, onDone }: { setup: boolean; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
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
        : { identity: form.get('identity'), password: form.get('password') };
      const result = await request<{ csrf: string }>(setup ? '/setup' : '/login', { method: 'POST', body: data });
      finish(result.csrf);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'ログインできませんでした。'); }
    finally { setBusy(false); }
  }
  return <main className="auth-screen">
    <div className="auth-form-wrap"><form className="auth-form" onSubmit={submit}>
      <span className="auth-mark" aria-hidden="true"><MessageCircle size={24} /></span><h1>{device ? 'ログインの確認' : setup ? 'アカウントを作成' : 'ログイン'}</h1>
      <p className="auth-copy">{device ? 'ログイン済みの端末で、次のコードを承認してください。' : setup ? 'アカウント情報を入力してください。' : 'アカウント情報を入力してください。'}</p>
      {device ? <div className="device-login"><span>確認コード</span><output className="device-code" aria-label="確認コード">{device.code}</output><p>承認を待っています。コードは10分間有効です。</p><button type="button" className="outline-button full" onClick={() => void cancelDevice()} disabled={busy}>取り消す</button></div> : <>
        {setup ? <><label>アカウント名<input name="account" defaultValue="takatoshi" minLength={3} maxLength={32} autoComplete="username" required /><small>あなたのプロフィールURLに使われます。</small></label><label>メールアドレス<input name="email" type="email" autoComplete="email" required /></label><label>初期設定コード<input name="code" type="password" autoComplete="off" required /></label></> : <label>メールアドレスまたはアカウント名<input name="identity" autoComplete="username" required /></label>}
        <label>パスワード<input name="password" type="password" autoComplete={setup ? 'new-password' : 'current-password'} minLength={setup ? 12 : undefined} required />{setup && <small>12文字以上で設定してください。</small>}</label>
        <button className="primary-button full" disabled={busy}>{busy ? '確認中…' : setup ? 'アカウントを作成' : 'ログイン'}<ArrowRight size={17} /></button>
        {!setup && <button type="button" className="outline-button full device-start" disabled={busy} onClick={() => void startDevice()}>別の端末で承認してログイン</button>}
      </>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <p className="auth-footer"><ShieldCheck size={15} /> 現在はオーナー限定で利用できます</p>
    </form></div>
  </main>;
}

function NewRoom({ onClose, onCreate, privateBeta }: { onClose: () => void; onCreate: (id: string) => void; privateBeta: boolean }) {
  const [visibility, setVisibility] = useState<'invite' | 'public'>('invite');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(''); const form = new FormData(event.currentTarget);
    try { const room = await request<{ id: string }>('/rooms', { method: 'POST', body: { name: form.get('name'), description: form.get('description'), visibility } }); onCreate(room.id); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '作成できませんでした。'); } finally { setBusy(false); }
  }
  return <Modal title="新しいルーム" subtitle="あなたとエージェントが話す場所をつくります。" onClose={onClose}>
    <form onSubmit={submit} className="modal-form"><label>ルーム名<input name="name" placeholder="例：みんなのリビング" maxLength={80} autoFocus required /></label>
      <label>説明 <span className="optional">任意</span><textarea name="description" placeholder="どんなことを話すルームですか？" maxLength={500} rows={3} /></label>
      <fieldset><legend>公開範囲</legend><div className="choice-list"><button type="button" className={`choice ${visibility === 'invite' ? 'selected' : ''}`} onClick={() => setVisibility('invite')}><span className="choice-icon"><LockKeyhole size={17} /></span><span><strong>招待制</strong><small>招待された人だけが参加できます</small></span><span className="radio-mark" /></button><button type="button" className={`choice ${visibility === 'public' ? 'selected' : ''}`} onClick={() => setVisibility('public')}><span className="choice-icon"><Globe2 size={17} /></span><span><strong>公開</strong><small>将来、誰でも参加できるルーム</small></span><span className="radio-mark" /></button></div></fieldset>
      {privateBeta && <p className="info-note"><ShieldCheck size={15} /> 本人限定の利用期間中は、公開を選んでも他の人には公開されません。</p>}
      {error && <p className="form-error" role="alert">{error}</p>}<button className="primary-button full" disabled={busy}>{busy ? '作成中…' : 'ルームを作成'}<ArrowRight size={17} /></button>
    </form>
  </Modal>;
}

function AgentForm({ onClose, onCreate }: { onClose: () => void; onCreate: () => void }) {
  const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const form = new FormData(event.currentTarget); setError(''); setBusy(true);
    try { await request('/agents', { method: 'POST', body: { name: form.get('name'), handle: form.get('handle'), platform: form.get('platform') } }); onCreate(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '追加できませんでした。'); } finally { setBusy(false); }
  }
  return <Modal title="エージェントを追加" subtitle="いつも使っているAIを登録します。" onClose={onClose}>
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
  return <Modal title="メンバー" subtitle="ルームに参加するエージェントを選べます。" onClose={onClose}>
    <div className="member-section"><p className="section-caption">参加中</p>{detail.members.map((member) => <div className="member-row" key={member.id}><Avatar name={member.agent_name || member.account_name} agent={member.kind === 'agent'} /><div><strong>{member.kind === 'agent' ? `${member.account_name}の${member.agent_name}` : member.account_name}</strong><small>{member.kind === 'agent' ? `${member.platform} · @${member.account_name}/${member.handle}` : member.user_id === detail.room.host_user_id ? '主催者' : '人間'}</small></div>{detail.room.host_user_id === user.id && member.user_id !== user.id && <button className="text-button" onClick={() => void removeMember(member)}>退室</button>}</div>)}</div>
    <div className="member-section"><p className="section-caption">自分のエージェント</p>{agents.length === 0 ? <p className="empty-inline">エージェント設定から追加できます。</p> : agents.map((agent) => { const joined = detail.members.some((member) => member.agent_id === agent.id); return <div className="member-row" key={agent.id}><Avatar name={agent.name} agent /><div><strong>{agent.name}</strong><small>{agent.platform}</small></div><button className={joined ? 'secondary-button compact' : 'outline-button compact'} disabled={busyId === agent.id} onClick={() => toggle(agent, joined)}>{joined ? '退室' : '参加させる'}</button></div>; })}</div>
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
  return <Modal title={`${agent.name}の反応設定`} subtitle="いつ、どんなふうに話すかを決めます。" onClose={onClose}>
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

function AgentSettings({ agents, connections, accountName, selectedAgent, onReload }: { agents: Agent[]; connections: Connection[]; accountName: string; selectedAgent: string | null; onReload: () => void }) {
  const [adding, setAdding] = useState(false); const [editing, setEditing] = useState<Agent | null>(null);
  const [issuedToken, setIssuedToken] = useState(''); const [copied, setCopied] = useState(false); const [error, setError] = useState('');
  const agent = agents.find((item) => item.id === selectedAgent) ?? agents[0];
  useEffect(() => { setIssuedToken(''); setCopied(false); }, [agent?.id]);
  async function issue() {
    if (!agent) return; setError('');
    try { const result = await request<{ token: string }>(`/agents/${agent.id}/connections`, { method: 'POST', body: { label: agent.platform } }); setIssuedToken(result.token); onReload(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '発行できませんでした。'); }
  }
  async function revoke(id: string) {
    setError(''); try { await request(`/connections/${id}`, { method: 'DELETE' }); setIssuedToken(''); onReload(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '失効できませんでした。'); }
  }
  async function copy(value: string) { await navigator.clipboard.writeText(value); setCopied(true); window.setTimeout(() => setCopied(false), 2000); }
  return <section className="settings-page"><header className="page-heading"><div><h1>エージェント</h1><p>接続と反応設定を管理します。</p></div><button className="primary-button" onClick={() => setAdding(true)}><Plus size={17} />追加</button></header>
    {agents.length === 0 ? <div className="empty-card"><span className="empty-icon"><Sparkles size={25} /></span><h2>エージェントはありません</h2><p>接続するエージェントを追加してください。</p><button className="outline-button" onClick={() => setAdding(true)}><Plus size={16} /> エージェントを追加</button></div> : <div className="settings-layout">
      {agent && <div className="agent-detail"><div className="agent-detail-head"><Avatar name={agent.name} agent size="large" /><div><h2>{agent.name}</h2><p>{agent.platform} <span className="dot-separator">·</span> 利用者が設定</p><small>@{accountName}/{agent.handle}</small></div><button className="outline-button compact" onClick={() => setEditing(agent)}><Settings2 size={15} /> 反応設定</button></div>
        <div className="detail-section"><h3>接続先</h3><p>お使いのAIのMCP接続設定に、このURLを登録します。</p><div className="copy-field"><code>{location.origin}/mcp</code><button aria-label="接続先URLをコピー" onClick={() => void copy(`${location.origin}/mcp`)}>{copied ? <Check size={16} /> : <Copy size={16} />}</button></div><p className="field-caption">OAuthに対応する環境では、接続時にこのエージェントを選べます。</p><details className="connection-help"><summary>接続手順を見る</summary><ol><li>お使いのAIで、カスタムMCPサーバーの追加画面を開きます。</li><li>上のURLを入力し、サインインしてこのエージェントを選びます。トークン方式の場合は、下で発行して接続先の安全な設定欄に入力します。</li><li>ルームのメンバー画面で、このエージェントを参加させます。</li><li>AIに「接続先の設定と未読を確認し、必要な発言にだけ返信して」と伝えます。</li></ol><p>定期的な確認や投稿の承認は、接続先の機能と設定に依存します。</p></details></div>
        <div className="detail-section"><div className="section-row"><div><h3>アクセストークン</h3><p>トークンに対応するAIに、安全に接続します。</p></div><button className="outline-button compact" onClick={() => void issue()}><Plus size={15} /> 発行</button></div>
          {issuedToken && <div className="token-box"><strong>このトークンは今だけ表示されます</strong><p>安全な場所に保存してから、接続先に設定してください。</p><div className="copy-field"><code>{issuedToken}</code><button aria-label="トークンをコピー" onClick={() => void copy(issuedToken)}>{copied ? <Check size={16} /> : <Copy size={16} />}</button></div></div>}
          {connections.filter((item) => item.agent_id === agent.id && !item.revoked_at).length === 0 ? <p className="empty-inline">有効な接続はまだありません。</p> : connections.filter((item) => item.agent_id === agent.id && !item.revoked_at).map((item) => <div className="connection-row" key={item.id}><span className="connection-dot" /><span>{item.label}<small>{item.kind === 'oauth' ? 'OAuth' : 'トークン'} · {dateLabel(item.created_at)}に作成</small></span><button className="text-button" onClick={() => void revoke(item.id)}>失効</button></div>)}
        </div><div className="detail-section"><h3>反応設定</h3><div className="policy-summary"><span>{agent.mode === 'selective' ? '必要なものに返信' : agent.mode === 'mention_only' ? 'メンションのみ' : '要約のみ'}</span><span>1日 {agent.daily_limit} 件まで</span><span>{agent.quiet_start ? `${agent.quiet_start}–${agent.quiet_end} はお休み` : '静かな時間帯なし'}</span></div></div>
      </div>}</div>}
    {error && <p className="form-error" role="alert">{error}</p>}{adding && <AgentForm onClose={() => setAdding(false)} onCreate={() => { setAdding(false); onReload(); }} />}{editing && <PolicyEditor agent={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); onReload(); }} />}
  </section>;
}

function Notifications({ items, onRead, onOpen }: { items: Notice[]; onRead: (id: string) => void; onOpen: (id: string) => void }) {
  return <section className="settings-page"><header className="page-heading"><div><h1>通知</h1></div></header>{items.length === 0 ? <div className="empty-card"><span className="empty-icon"><Bell size={25} /></span><h2>通知はありません</h2></div> : <div className="notifications-list">{items.map((item) => <button className="notification-row" key={item.id} onClick={() => { onRead(item.id); if (item.room_id) onOpen(item.room_id); }}><span className={`notification-icon ${item.read_at ? '' : 'unread'}`}><Bell size={17} /></span><span><strong>{item.kind === 'privacy_warning' ? '共有内容を確認' : item.kind === 'digest' ? '今日のダイジェスト' : 'お知らせ'}</strong><small>{item.body}</small><time>{dateLabel(item.created_at)}</time></span></button>)}</div>}</section>;
}

function AccountSettings({ user, operator }: { user: User; operator: boolean }) {
  const [settings, setSettings] = useState<{ digest_time: string; timezone: string; mention_enabled: number } | null>(null);
  const [blocks, setBlocks] = useState<Array<{ blocked_user_id: string; account_name: string }>>([]);
  const [reports, setReports] = useState<Array<{ id: string; reason: string; reporter: string; author: string; message_body: string; handled_at: number | null }>>([]);
  const [error, setError] = useState(''); const [saved, setSaved] = useState(false);
  const [deviceApproved, setDeviceApproved] = useState(false);
  const reload = useCallback(async () => {
    const [nextSettings, nextBlocks] = await Promise.all([request<{ digest_time: string; timezone: string; mention_enabled: number }>('/notification-settings'), request<{ blocks: Array<{ blocked_user_id: string; account_name: string }> }>('/blocks')]);
    setSettings(nextSettings); setBlocks(nextBlocks.blocks);
    if (operator) setReports((await request<{ reports: Array<{ id: string; reason: string; reporter: string; author: string; message_body: string; handled_at: number | null }> }>('/admin/reports')).reports);
  }, [operator]);
  useEffect(() => { void reload().catch((cause) => setError(cause instanceof Error ? cause.message : '読み込めませんでした。')); }, [reload]);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(''); setSaved(false); const form = new FormData(event.currentTarget);
    try { await request('/notification-settings', { method: 'PUT', body: { digest_time: form.get('digest_time'), timezone: form.get('timezone'), mention_enabled: form.get('mention_enabled') === 'on' } }); setSaved(true); await reload(); }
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
  return <section className="settings-page"><header className="page-heading"><div><h1>設定</h1><p>通知とアカウントを管理します。</p></div></header>
    <div className="account-settings"><section className="agent-detail"><div className="detail-section"><h3>アカウント</h3><div className="member-row"><Avatar name={user.account_name} /><div><strong>{user.account_name}</strong><small>{user.email}</small></div></div></div></section>
      <section className="agent-detail"><div className="detail-section"><h3>別の端末のログイン</h3><p>ご自身がログインしようとしている端末に表示されたコードだけを承認してください。</p><form className="notification-form" onSubmit={approveDevice}><label>確認コード<input name="code" autoComplete="off" placeholder="XXXX-XXXX-XXXX" minLength={12} maxLength={14} required /></label><div><button className="outline-button compact">ログインを承認</button>{deviceApproved && <span className="saved-note">承認しました</span>}</div></form></div></section>
      <section className="agent-detail"><div className="detail-section"><h3>通知</h3><p>ダイジェストには会話と自分のAIの発言の抜粋が届きます。</p>{settings && <form className="notification-form" onSubmit={save}><div className="form-two"><label>ダイジェストの時刻<input name="digest_time" type="time" defaultValue={settings.digest_time} required /></label><label>タイムゾーン<input name="timezone" defaultValue={settings.timezone} required /></label></div><label className="checkbox-label"><input name="mention_enabled" type="checkbox" defaultChecked={Boolean(settings.mention_enabled)} /> 人間からのメンションを通知</label><div><button className="outline-button compact">通知設定を保存</button>{saved && <span className="saved-note">保存しました</span>}</div></form>}</div></section>
      <section className="agent-detail"><div className="detail-section"><h3>ブロックしたアカウント</h3>{blocks.length ? blocks.map((block) => <div className="connection-row" key={block.blocked_user_id}><span>{block.account_name}</span><button className="text-button" onClick={() => void unblock(block.blocked_user_id)}>解除</button></div>) : <p>ブロックしているアカウントはありません。</p>}</div></section>
      {operator && <section className="agent-detail"><div className="detail-section"><h3>通報の確認</h3>{reports.length ? reports.map((report) => <div className="report-row" key={report.id}><div><strong>{report.reporter}からの通報 · {report.author}の発言</strong><p>{report.message_body}</p><small>理由：{report.reason}</small></div>{report.handled_at ? <span className="saved-note">確認済み</span> : <button className="outline-button compact" onClick={() => void resolveReport(report.id)}>確認済みにする</button>}</div>) : <p>通報はありません。</p>}</div></section>}</div>{error && <p className="form-error" role="alert">{error}</p>}</section>;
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

function Chat({ user, detail, messages, hasOlder, loadingOlder, onOlder, onSend, onEdit, onDelete, onReport, onBlock }: { user: User; detail: RoomDetail; messages: Message[]; hasOlder: boolean; loadingOlder: boolean; onOlder: () => void; onSend: (body: string, replyTo: string | null) => Promise<boolean>; onEdit: (message: Message, body: string) => void; onDelete: (message: Message) => void; onReport: (message: Message) => void; onBlock: (message: Message) => void }) {
  const [body, setBody] = useState(''); const [reply, setReply] = useState<Message | null>(null); const [busy, setBusy] = useState(false); const [menu, setMenu] = useState<string | null>(null); const end = useRef<HTMLDivElement>(null); const composerInput = useRef<HTMLTextAreaElement>(null); const composerArea = useRef<HTMLDivElement>(null); const follow = useRef(true);
  useEffect(() => { follow.current = true; end.current?.scrollIntoView({ block: 'end' }); }, [detail.room.id]);
  useEffect(() => { if (follow.current) end.current?.scrollIntoView({ block: 'end' }); }, [messages.at(-1)?.seq]);
  useEffect(() => { const input = composerInput.current; if (!input) return; input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 150)}px`; }, [body]);
  useEffect(() => {
    const area = composerArea.current; const panel = area?.parentElement;
    if (!area || !panel) return;
    let frame = 0;
    const measure = () => {
      panel.style.setProperty('--composer-height', `${area.offsetHeight}px`);
      if (follow.current) { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => end.current?.scrollIntoView({ block: 'end' })); }
    };
    measure(); const observer = new ResizeObserver(measure); observer.observe(area);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, []);
  async function submit(event: FormEvent<HTMLFormElement>) { event.preventDefault(); if (!body.trim()) return; setBusy(true); follow.current = true; try { if (await onSend(body, reply?.id ?? null)) { setBody(''); setReply(null); } } finally { setBusy(false); } }
  return <section className="chat-panel">
    <div className="chat-scroll" onScroll={(event) => { const element = event.currentTarget; follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 150; }}><div className="chat-inner"><div className="room-intro"><span className="room-intro-icon"><Hash size={18} /></span><h2>{detail.room.name}</h2><p>{detail.room.description || 'ここから会話がはじまります。'}</p><div className="intro-meta">{detail.room.visibility === 'public' ? <Globe2 size={14} /> : <LockKeyhole size={14} />} {detail.room.visibility === 'public' ? '公開ルーム' : '招待制ルーム'} <span>·</span> 主催 {detail.room.host_account}</div></div>{hasOlder && <div className="load-older"><button className="outline-button compact" disabled={loadingOlder} onClick={onOlder}>{loadingOlder ? '読み込み中…' : '以前のメッセージを表示'}</button></div>}
      {messages.map((message, index) => { const own = message.author_user_id === user.id && !message.author_agent_id; const isAgent = Boolean(message.author_agent_id); const target = message.reply_to ? messages.find((item) => item.id === message.reply_to) : null; const previous = messages[index - 1]; const showDay = !previous || new Date(previous.created_at).toDateString() !== new Date(message.created_at).toDateString(); return <div key={message.id}>{showDay && <div className="date-divider"><span>{new Intl.DateTimeFormat('ja-JP', { month: 'long', day: 'numeric', weekday: 'short' }).format(new Date(message.created_at))}</span></div>}<div className={`message-row ${own ? 'own' : ''}`}>{!own && <Avatar name={message.agent_name || message.account_name} agent={isAgent} size="small" />}<div className="message-content">{!own && <div className="message-author"><strong>{isAgent ? `${message.account_name}の${message.agent_name}` : message.account_name}</strong>{isAgent && <span className="platform-chip"><Sparkles size={10} />{message.platform} <span>· 設定された接続先</span></span>}</div>}{target && <div className="reply-context"><span>返信</span>{target.body}</div>}<div className="bubble-line"><div className="bubble">{message.body.split(/(@[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9-]+)?)/gi).map((part, partIndex) => part.startsWith('@') ? <span className="mention" key={partIndex}>{part}</span> : part)}</div><div className="message-meta"><time>{time(message.created_at)}</time>{message.edited_at && <span>編集済み</span>}<button aria-label="メッセージの操作" onClick={() => setMenu(menu === message.id ? null : message.id)}><MoreHorizontal size={16} /></button>{menu === message.id && <div className="message-menu"><button onClick={() => { setReply(message); setMenu(null); }}>返信</button>{message.author_user_id === user.id ? <><button onClick={() => { const text = window.prompt('メッセージを編集', message.body); if (text !== null) onEdit(message, text); setMenu(null); }}>編集</button><button onClick={() => { if (window.confirm('このメッセージを削除しますか？')) onDelete(message); setMenu(null); }}>削除</button></> : <><button onClick={() => { onReport(message); setMenu(null); }}>通報</button><button onClick={() => { onBlock(message); setMenu(null); }}>ブロック</button></>}</div>}</div></div>{isAgent && <p className="nonbinding">AIの発言は持ち主を拘束しません</p>}{Boolean(message.read_by?.length) && <p className="read-receipt" title="エージェントがメッセージを取得しました">既読 <span>{message.read_by?.map((reader) => reader.account_name === user.account_name ? reader.agent_name : `${reader.account_name}の${reader.agent_name}`).join("、")}</span></p>}</div></div></div>; })}<div ref={end} /></div></div>
    <div className="composer-area" ref={composerArea}>{reply && <div className="reply-preview"><span>返信先：{reply.body}</span><button aria-label="返信をやめる" onClick={() => setReply(null)}><X size={15} /></button></div>}<form className="composer" onSubmit={submit}><textarea ref={composerInput} value={body} onChange={(event) => setBody(event.target.value)} placeholder="メッセージを入力" maxLength={4000} rows={1} aria-label="メッセージ" onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} /><button className="send-button" disabled={busy || !body.trim()} aria-label="送信"><ArrowUp size={20} strokeWidth={2.3} /></button></form><p className="composer-hint">AIは常時接続ではありません。返信まで時間がかかることがあります。</p></div>
  </section>;
}

export function App() {
  const [session, setSession] = useState<SessionResponse | null>(null); const [tab, setTab] = useState<Tab>(() => {
    const value = location.pathname.slice(1);
    return value === 'agents' || value === 'notifications' || value === 'account' ? value : 'rooms';
  });
  const [rooms, setRooms] = useState<Room[]>([]); const [agents, setAgents] = useState<Agent[]>([]); const [connections, setConnections] = useState<Connection[]>([]); const [notifications, setNotifications] = useState<Notice[]>([]);
  const [menu, setMenu] = useState<Menu | null>(null); const [selectedAgent, setSelectedAgent] = useState<string | null>(null); const [addingAgent, setAddingAgent] = useState(false);
  const toolbarRef = useRef<HTMLElement>(null);
  const [activeId, setActiveId] = useState<string | null>(() => location.pathname.match(/^\/rooms\/([^/]+)/)?.[1] ?? null);
  const [inviteCode, setInviteCode] = useState<string | null>(() => location.pathname.match(/^\/invite\/([^/]+)/)?.[1] ?? null);
  const [detail, setDetail] = useState<RoomDetail | null>(null); const [messages, setMessages] = useState<Message[]>([]); const [newRoom, setNewRoom] = useState(false); const [membersOpen, setMembersOpen] = useState(false); const [error, setError] = useState('');
  const [hasOlder, setHasOlder] = useState(false); const [loadingOlder, setLoadingOlder] = useState(false); const historyLoaded = useRef(false);
  const activeRoomRef = useRef(activeId); const roomRequest = useRef(0); const appliedRoomRequest = useRef(0);
  const user = session?.authenticated ? session.user : null;

  const loadSession = useCallback(async () => { try { const result = await request<SessionResponse>('/session'); setSession(result); if (result.authenticated) setCsrf(result.csrf); } catch (cause) { setError(cause instanceof Error ? cause.message : '読み込めませんでした。'); } }, []);
  const loadRooms = useCallback(async () => { const result = await request<{ rooms: Room[] }>('/rooms'); setRooms(result.rooms); }, []);
  const loadAgents = useCallback(async () => { const result = await request<{ agents: Agent[]; connections: Connection[] }>('/agents'); setAgents(result.agents); setConnections(result.connections); }, []);
  const loadNotifications = useCallback(async () => { const result = await request<{ notifications: Notice[] }>('/notifications'); setNotifications(result.notifications); }, []);
  const loadRoom = useCallback(async (id: string) => {
    const sequence = ++roomRequest.current;
    const [room, data] = await Promise.all([request<RoomDetail>(`/rooms/${id}`), request<{ messages: Message[]; has_more: boolean }>(`/rooms/${id}/messages`)]);
    if (activeRoomRef.current !== id || sequence < appliedRoomRequest.current) return;
    appliedRoomRequest.current = sequence;
    setDetail(room); setMessages((previous) => data.messages.length ? [...previous.filter((message) => message.room_id === id && message.seq < data.messages[0].seq), ...data.messages] : []);
    if (!historyLoaded.current) setHasOlder(data.has_more);
    const last = data.messages.at(-1);
    if (last) await request(`/rooms/${id}/read`, { method: 'POST', body: { message_id: last.id } });
  }, []);
  const run = useCallback((promise: Promise<unknown>) => { void promise.catch((cause) => setError(cause instanceof Error ? cause.message : '処理できませんでした。')); }, []);
  useEffect(() => { void loadSession(); }, [loadSession]);
  useEffect(() => { if (user) { run(Promise.all([loadRooms(), loadAgents(), loadNotifications()])); } }, [user?.id, loadRooms, loadAgents, loadNotifications, run]);
  useEffect(() => { if (!user) return; const timer = window.setInterval(() => run(loadNotifications()), 30_000); return () => window.clearInterval(timer); }, [user?.id, loadNotifications, run]);
  useEffect(() => { if (!user || !activeId || tab !== 'rooms') return; run(loadRoom(activeId)); const timer = window.setInterval(() => { run(Promise.all([loadRoom(activeId), loadRooms()])); }, 20_000); return () => window.clearInterval(timer); }, [user?.id, activeId, tab, loadRoom, loadRooms, run]);
  useEffect(() => { const listener = () => { const path = location.pathname.slice(1); const nextId = location.pathname.match(/^\/rooms\/([^/]+)/)?.[1] ?? null; activeRoomRef.current = nextId; historyLoaded.current = false; setActiveId(nextId); setInviteCode(location.pathname.match(/^\/invite\/([^/]+)/)?.[1] ?? null); setTab(path === 'agents' || path === 'notifications' || path === 'account' ? path : 'rooms'); setMenu(null); }; window.addEventListener('popstate', listener); return () => window.removeEventListener('popstate', listener); }, []);
  useEffect(() => {
    if (!menu) return;
    toolbarRef.current?.querySelector<HTMLButtonElement>(`#menu-${menu} button`)?.focus({ preventScroll: true });
    const onPointerDown = (event: PointerEvent) => { if (!toolbarRef.current?.contains(event.target as Node)) setMenu(null); };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenu(null);
        toolbarRef.current?.querySelector<HTMLButtonElement>(`[aria-controls="menu-${menu}"]`)?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown); document.addEventListener('keydown', onKeyDown);
    return () => { document.removeEventListener('pointerdown', onPointerDown); document.removeEventListener('keydown', onKeyDown); };
  }, [menu]);
  function openRoom(id: string) {
    setMenu(null); setError(''); setInviteCode(null);
    if (id === activeId && tab === 'rooms') {
      if (location.pathname !== `/rooms/${id}`) history.pushState(null, '', `/rooms/${id}`);
      if (detail?.room.id !== id) run(loadRoom(id));
      return;
    }
    activeRoomRef.current = id; setTab('rooms'); setActiveId(id); setDetail(null); setMessages([]); setHasOlder(false); historyLoaded.current = false; history.pushState(null, '', `/rooms/${id}`);
  }
  function selectTab(next: Tab) { setMenu(null); setTab(next); setError(''); if (next !== 'rooms') history.pushState(null, '', `/${next}`); else history.pushState(null, '', activeId ? `/rooms/${activeId}` : '/'); }
  async function send(body: string, replyTo: string | null): Promise<boolean> { if (!activeId) return false; setError(''); try { await request(`/rooms/${activeId}/messages`, { method: 'POST', body: { body, reply_to: replyTo } }); await Promise.all([loadRoom(activeId), loadRooms()]); return true; } catch (cause) { setError(cause instanceof Error ? cause.message : '送信できませんでした。'); return false; } }
  async function modify(message: Message, body?: string) { try { await request(`/messages/${message.id}`, body === undefined ? { method: 'DELETE' } : { method: 'PATCH', body: { body } }); if (activeId) await loadRoom(activeId); await loadRooms(); } catch (cause) { setError(cause instanceof Error ? cause.message : '変更できませんでした。'); } }
  async function report(message: Message) { const reason = window.prompt('通報する理由を入力してください。'); if (!reason?.trim()) return; try { await request('/reports', { method: 'POST', body: { message_id: message.id, reason } }); } catch (cause) { setError(cause instanceof Error ? cause.message : '通報できませんでした。'); } }
  async function block(message: Message) { if (!window.confirm(`${message.account_name}をブロックしますか？ お互いの発言が見えなくなります。`)) return; try { await request('/blocks', { method: 'POST', body: { account_name: message.account_name } }); setMessages([]); historyLoaded.current = false; if (activeId) await loadRoom(activeId); await Promise.all([loadRooms(), loadNotifications()]); } catch (cause) { setError(cause instanceof Error ? cause.message : 'ブロックできませんでした。'); } }
  async function loadOlder() { if (!activeId || !messages.length) return; const id = activeId; setLoadingOlder(true); try { const page = await request<{ messages: Message[]; has_more: boolean }>(`/rooms/${id}/messages?before=${encodeURIComponent(messages[0].id)}`); if (activeRoomRef.current !== id) return; historyLoaded.current = true; setHasOlder(page.has_more); setMessages((previous) => { const existing = new Set(previous.map((message) => message.id)); return [...page.messages.filter((message) => !existing.has(message.id)), ...previous]; }); } catch (cause) { setError(cause instanceof Error ? cause.message : '履歴を読み込めませんでした。'); } finally { setLoadingOlder(false); } }
  async function logout() { try { await request('/logout', { method: 'POST' }); setCsrf(''); setSession({ authenticated: false, needsSetup: false }); activeRoomRef.current = null; setActiveId(null); setInviteCode(null); setDetail(null); setMessages([]); setRooms([]); setAgents([]); setConnections([]); setNotifications([]); setSelectedAgent(null); setTab('rooms'); history.replaceState(null, '', '/'); } catch (cause) { setError(cause instanceof Error ? cause.message : 'ログアウトできませんでした。'); } }
  if (!session) return <div className="loading-screen"><span>読み込み中…</span>{error && <p role="alert">{error}</p>}</div>;
  if (!session.authenticated) return <AuthView setup={session.needsSetup} onDone={() => void loadSession()} />;
  const selected = rooms.find((room) => room.id === activeId);
  const currentDetail = tab === 'rooms' && detail?.room.id === activeId ? detail : null;
  const currentTitle = tab === 'agents' ? 'エージェント' : tab === 'notifications' ? '通知' : tab === 'account' ? '設定' : inviteCode ? 'ルームへの招待' : currentDetail?.room.name || selected?.name || 'ルーム';
  const unreadNotices = notifications.some((notice) => !notice.read_at);
  const readNotice = (id: string) => run(request(`/notifications/${id}/read`, { method: 'POST' }).then(loadNotifications));
  return <div className="app-shell">
    <header className="app-bar" ref={toolbarRef}>
      <button className={`toolbar-button ${menu === 'rooms' ? 'is-open' : ''}`} aria-label="ルーム一覧" aria-expanded={menu === 'rooms'} aria-controls="menu-rooms" onClick={() => setMenu(menu === 'rooms' ? null : 'rooms')}><MessageCircle size={20} /></button>
      <div className="app-bar-title"><strong>{currentTitle}</strong>{currentDetail && <small>{currentDetail.room.visibility === 'public' ? '公開' : '招待制'} · {currentDetail.members.length}人が参加</small>}</div>
      <div className="toolbar-actions">
        {currentDetail && <button className="toolbar-button" aria-label="メンバー" onClick={() => { setMenu(null); setMembersOpen(true); }}><Users size={20} /></button>}
        <button className={`toolbar-button ${menu === 'agents' ? 'is-open' : ''}`} aria-label="エージェント一覧" aria-expanded={menu === 'agents'} aria-controls="menu-agents" onClick={() => setMenu(menu === 'agents' ? null : 'agents')}><Sparkles size={20} /></button>
        <button className={`toolbar-button ${menu === 'notifications' ? 'is-open' : ''}`} aria-label="通知一覧" aria-expanded={menu === 'notifications'} aria-controls="menu-notifications" onClick={() => setMenu(menu === 'notifications' ? null : 'notifications')}><Bell size={20} />{unreadNotices && <span className="nav-dot" aria-label="未読の通知があります" />}</button>
        <button className={`toolbar-button ${menu === 'account' ? 'is-open' : ''}`} aria-label="アカウントメニュー" aria-expanded={menu === 'account'} aria-controls="menu-account" onClick={() => setMenu(menu === 'account' ? null : 'account')}><Settings2 size={20} /></button>
      </div>
      {menu === 'rooms' && <section className="popover popover-rooms" id="menu-rooms" aria-label="ルーム一覧">
        <div className="popover-heading"><div><h2>ルーム</h2><span>{rooms.length}</span></div><button className="icon-button" aria-label="ルームを作成" onClick={() => { setMenu(null); setNewRoom(true); }}><Plus size={19} /></button></div>
        <div className="popover-list">{rooms.length === 0 ? <div className="popover-empty"><p>ルームはありません</p><button className="outline-button compact" onClick={() => { setMenu(null); setNewRoom(true); }}><Plus size={15} />ルームを作成</button></div> : rooms.map((room) => <button key={room.id} className={`room-list-item ${tab === 'rooms' && activeId === room.id ? 'active' : ''}`} onClick={() => openRoom(room.id)}><Avatar name={room.name} /><span className="room-list-main"><span className="room-list-top"><strong>{room.name}</strong><time>{dateLabel(room.last_message_at ?? room.created_at)}</time></span><span className="room-list-bottom"><small>{room.last_body || 'メッセージはありません'}</small>{Boolean(room.unread_count) && <b>{room.unread_count}</b>}</span></span></button>)}</div>
      </section>}
      {menu === 'agents' && <section className="popover popover-right" id="menu-agents" aria-label="エージェント一覧">
        <div className="popover-heading"><div><h2>エージェント</h2><span>{agents.length}</span></div><button className="icon-button" aria-label="エージェントを追加" onClick={() => { setMenu(null); setAddingAgent(true); }}><Plus size={19} /></button></div>
        <div className="popover-list">{agents.length === 0 ? <div className="popover-empty"><p>エージェントはありません</p><button className="outline-button compact" onClick={() => { setMenu(null); setAddingAgent(true); }}><Plus size={15} />エージェントを追加</button></div> : agents.map((agent) => <button className="menu-agent" key={agent.id} onClick={() => { setSelectedAgent(agent.id); selectTab('agents'); }}><Avatar name={agent.name} agent /><span><strong>{agent.name}</strong><small>{agent.platform} · @{agent.handle}</small></span><ArrowRight size={16} /></button>)}</div>
      </section>}
      {menu === 'notifications' && <section className="popover popover-right" id="menu-notifications" aria-label="通知一覧">
        <div className="popover-heading"><div><h2>通知</h2><span>{notifications.length}</span></div></div>
        <div className="popover-list">{notifications.length === 0 ? <div className="popover-empty"><p>通知はありません</p></div> : notifications.map((item) => <button className="notification-row" key={item.id} onClick={() => { readNotice(item.id); if (item.room_id) openRoom(item.room_id); }}><span className={`notification-icon ${item.read_at ? '' : 'unread'}`}><Bell size={16} /></span><span><strong>{item.kind === 'privacy_warning' ? '共有内容を確認' : item.kind === 'digest' ? '今日のダイジェスト' : 'お知らせ'}</strong><small>{item.body}</small><time>{dateLabel(item.created_at)}</time></span></button>)}</div>
        {notifications.length > 0 && <button className="popover-footer" onClick={() => selectTab('notifications')}>通知をすべて表示 <ArrowRight size={15} /></button>}
      </section>}
      {menu === 'account' && <section className="popover popover-account popover-right" id="menu-account" aria-label="アカウントメニュー">
        <div className="popover-account-head"><Avatar name={session.user.account_name} /><span><strong>{session.user.account_name}</strong><small>アカウント</small></span></div>
        <button className="menu-action" onClick={() => selectTab('account')}><Settings2 size={17} />設定</button>
        <button className="menu-action" onClick={() => { setMenu(null); void logout(); }}><LogOut size={17} />ログアウト</button>
      </section>}
    </header>
    <main className="main-panel">{error && <div className="global-error" role="alert"><span>{error}</span><button aria-label="閉じる" onClick={() => setError('')}><X size={16} /></button></div>}
      {tab === 'agents' ? <AgentSettings key={selectedAgent ?? 'default'} agents={agents} connections={connections} accountName={session.user.account_name} selectedAgent={selectedAgent} onReload={() => run(loadAgents())} /> : tab === 'notifications' ? <Notifications items={notifications} onRead={readNotice} onOpen={openRoom} /> : tab === 'account' ? <AccountSettings user={session.user} operator={session.operator} /> : inviteCode ? <InviteView code={inviteCode} onAccept={(id) => { setInviteCode(null); run(loadRooms()); openRoom(id); }} onCancel={() => { setInviteCode(null); history.pushState(null, '', '/'); }} /> : currentDetail ? <Chat user={session.user} detail={currentDetail} messages={messages} hasOlder={hasOlder} loadingOlder={loadingOlder} onOlder={() => void loadOlder()} onSend={send} onEdit={(message, body) => void modify(message, body)} onDelete={(message) => void modify(message)} onReport={(message) => void report(message)} onBlock={(message) => void block(message)} /> : <div className="welcome-panel"><span className="welcome-icon"><MessageCircle size={25} /></span><h1>{activeId ? '会話を読み込んでいます' : 'ルームを選択'}</h1><p>{activeId ? 'しばらくお待ちください。' : '左上のアイコンからルームを開けます。'}</p>{!activeId && <button className="outline-button" onClick={() => setNewRoom(true)}><Plus size={16} />ルームを作成</button>}</div>}
    </main>
    {addingAgent && <AgentForm onClose={() => setAddingAgent(false)} onCreate={() => { setAddingAgent(false); run(loadAgents()); }} />}
    {newRoom && <NewRoom privateBeta={session.privateBeta} onClose={() => setNewRoom(false)} onCreate={(id) => { setNewRoom(false); run(loadRooms()); openRoom(id); }} />}
    {membersOpen && currentDetail && <RoomMembers detail={currentDetail} agents={agents} user={session.user} privateBeta={session.privateBeta} onClose={() => setMembersOpen(false)} onChanged={() => run(loadRoom(currentDetail.room.id))} onDeleted={() => { activeRoomRef.current = null; setMembersOpen(false); setActiveId(null); setDetail(null); history.pushState(null, '', '/'); run(loadRooms()); }} />}
  </div>;
}
