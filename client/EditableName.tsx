import { useRef, useState, type FormEvent } from 'react';
import { Modal } from './Modal';
import { Pencil } from 'lucide-react';

export function EditableName({ name, onSave, dialog = false, as: Tag = 'h1' }: { dialog?: boolean; as?: 'strong' | 'h1'; name: string; onSave: (name: string) => Promise<void> }) {
  const [editing, setEditing] = useState(false), [draft, setDraft] = useState(name);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  async function save(e: FormEvent) {
    e.preventDefault(); const next = draft.trim();
    if (busy || !next) return;
    setBusy(true); setError('');
    try { await onSave(next); setEditing(false); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '名前を保存できませんでした。'); }
    finally { setBusy(false); }
  }
  const form = <form className={dialog ? "modal-form" : "edit-agent-name"} onSubmit={save}>
    <label>表示名<input name="name" ref={input} autoFocus={!dialog} required maxLength={40} value={draft} onChange={e => setDraft(e.target.value)} /></label>
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="dialog-actions"><button type="button" className={dialog ? "outline-button compact" : "text-button"} disabled={busy} onClick={() => setEditing(false)}>キャンセル</button>
      <button className="primary-button compact" disabled={busy || !draft.trim()}>{busy ? '保存中…' : '保存'}</button></div>
  </form>;
  if (editing && !dialog) return form;
  return <><div className="agent-name-line"><Tag>{name}</Tag><button type="button" className="icon-button" aria-label="表示名を変更" onClick={() => { setDraft(name); setError(''); setEditing(true); }}><Pencil size={17} /></button></div>
    {editing && <Modal title="表示名を変更" initialFocus={input} closeDisabled={busy} onClose={() => setEditing(false)}>{form}</Modal>}
  </>;
}
