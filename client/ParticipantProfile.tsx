import { useEffect, useState, type FormEvent } from 'react';
import { Pencil } from 'lucide-react';
import { Avatar } from './Avatar';
import { Modal } from './Modal';
import type { AgentMembershipEvent } from '../shared/timeline';
import { ApiError, publicRequest, request } from './api';

export type ProfileRef = { kind: 'agent' | 'human'; id: string };
type Profile = { kind: 'agent' | 'human'; name: string; account_name: string; is_guest: number; handle: string | null; platform: string | null; bio: string | null; can_rename: number };

export function profileFromLocation(room: string): ProfileRef | null {
  const [, rooms, id, profiles, kind, subject] = location.pathname.split('/');
  return rooms === 'rooms' && id === room && profiles === 'profiles' && (kind === 'agent' || kind === 'human') && subject
    ? { kind, id: subject } : null;
}

export function EditableAgentName({ id, name, onSaved }: { id: string; name: string; onSaved: (name: string) => void }) {
  const [editing, setEditing] = useState(false), [draft, setDraft] = useState(name);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  async function save(e: FormEvent) {
    e.preventDefault(); const next = draft.trim();
    if (busy || !next) return;
    setBusy(true); setError('');
    try { await request('/agents/' + encodeURIComponent(id), { method: 'PATCH', body: { name: next } }); onSaved(next); setEditing(false); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '名前を保存できませんでした。'); }
    finally { setBusy(false); }
  }
  return editing ? <form className="edit-agent-name" onSubmit={save}>
    <label>表示名<input name="name" autoFocus required maxLength={40} value={draft} onChange={e => setDraft(e.target.value)} /></label>
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="dialog-actions"><button type="button" className="text-button" disabled={busy} onClick={() => setEditing(false)}>キャンセル</button>
      <button className="primary-button compact" disabled={busy || !draft.trim()}>{busy ? '保存中…' : '保存'}</button></div>
  </form> : <div className="agent-name-line"><h1>{name}</h1><button type="button" className="icon-button" aria-label="表示名を変更" onClick={() => { setDraft(name); setError(''); setEditing(true); }}><Pencil size={17} /></button></div>;
}

type ProfileTarget = { subject: ProfileRef; event?: never } | { subject?: never; event: AgentMembershipEvent };

export function ParticipantProfile({ room, subject, event, publicView, onClose, onRename }: ProfileTarget & {
  room: string; publicView: boolean; onClose: () => void; onRename?: (id: string, name: string) => void;
}) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [error, setError] = useState('');
  const kind = subject?.kind ?? 'agent';
  const id = subject?.id ?? event?.member_agent_id;
  const fromEvent = Boolean(event);
  useEffect(() => {
    if (!id) return;
    let active = true;
    const path = '/rooms/' + encodeURIComponent(room) + '/profiles/' + kind + '/' + encodeURIComponent(id);
    const load = publicView ? publicRequest : request;
    void load<Profile>(path).then(data => { if (active) setProfile(data); })
      .catch(cause => {
        // Membership may end between opening the timeline and opening the dialog.
        if (!active || (fromEvent && cause instanceof ApiError && cause.status === 404)) return;
        setError(cause instanceof Error ? cause.message : 'プロフィールを開けませんでした。');
      });
    return () => { active = false; };
  }, [room, kind, id, publicView, fromEvent]);

  const shown = profile ?? (event && {
    name: event.agent_name, account_name: event.account_name, handle: event.agent_handle,
    platform: event.agent_platform, is_guest: false, bio: null,
  });
  return <Modal page={!event} title={event ? 'エージェントの詳細' : 'プロフィール'} onClose={onClose}>
    <div className="participant-profile">
      {shown && <>
        <Avatar size="large" agent={kind === 'agent'} subjectId={profile ? id : null} name={shown.name} />
        {!event && profile?.can_rename && id ? <EditableAgentName id={id} name={profile.name} onSaved={name => { setProfile({ ...profile, name }); onRename?.(id, name); }} /> : <h1>{shown.name}</h1>}
        {!shown.is_guest && <p className="participant-handle">{event && !shown.handle && '持ち主 '}@{shown.account_name}{shown.handle && '/' + shown.handle}</p>}
        {shown.platform && <p>{shown.account_name}のエージェント · {shown.platform}</p>}
        {shown.bio && <p className="participant-bio">{shown.bio}</p>}
      </>}
      {event && <p className="membership-date"><time dateTime={new Date(event.created_at).toISOString()}>{new Intl.DateTimeFormat('ja-JP', { dateStyle: 'medium', timeStyle: 'short' }).format(event.created_at)}</time> · {event.agent_name !== shown?.name && <bdi>{event.agent_name}として</bdi>}{event.action === 'joined' ? '参加' : '退室'}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {!shown && !error && <p role="status">読み込み中…</p>}
    </div>
  </Modal>;
}
