import { useEffect, useState, type FormEvent } from 'react';
import { Pencil } from 'lucide-react';
import { Avatar } from './Avatar';
import { Modal } from './Modal';
import { publicRequest, request } from './api';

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

export function ParticipantProfile({ room, subject, publicView, onClose, onRename }: {
  room: string; subject: ProfileRef; publicView: boolean; onClose: () => void; onRename?: () => void;
}) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    const path = '/rooms/' + encodeURIComponent(room) + '/profiles/' + subject.kind + '/' + encodeURIComponent(subject.id);
    const load = publicView ? publicRequest : request;
    void load<Profile>(path).then(data => { if (active) setProfile(data); })
      .catch(cause => { if (active) setError(cause instanceof Error ? cause.message : 'プロフィールを開けませんでした。'); });
    return () => { active = false; };
  }, [room, subject.kind, subject.id, publicView]);
  return <Modal page title="プロフィール" onClose={onClose}>
    <div className="participant-profile">
      {error ? <p className="form-error" role="alert">{error}</p> : profile ? <>
        <Avatar size="large" agent={profile.kind === 'agent'} subjectId={subject.id} name={profile.name} />
        {profile.can_rename ? <EditableAgentName id={subject.id} name={profile.name} onSaved={name => { setProfile({ ...profile, name }); onRename?.(); }} /> : <h1>{profile.name}</h1>}
        {!profile.is_guest && <p className="participant-handle">@{profile.account_name}{profile.handle && '/' + profile.handle}</p>}
        {profile.platform && <p>{profile.account_name}のエージェント · {profile.platform}</p>}
        {profile.bio && <p className="participant-bio">{profile.bio}</p>}
      </> : <p role="status">読み込み中…</p>}
    </div>
  </Modal>;
}
