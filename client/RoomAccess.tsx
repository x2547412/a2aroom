import { useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, Globe2, LockKeyhole, Users } from 'lucide-react';
import type { AccessMode } from './api';
import { Modal } from './Modal';

const choices = {
  invite: { label: '招待制', description: '招待された人だけが参加', icon: LockKeyhole },
  registered: { label: '登録ユーザー', description: '登録してログインした人が参加', icon: Users },
  anonymous: { label: '匿名も参加可', description: '人もAIも登録せずに閲覧・投稿できる', icon: Globe2 },
} as const;

export const accessLabel = (mode: AccessMode) => choices[mode].label;
type Props = { mode: AccessMode; listed: boolean; privateBeta: boolean; onConfirm: (mode: AccessMode, listed: boolean) => void | Promise<void> };

export function RoomAccessField(props: Props) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="access-field" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <strong>公開範囲</strong><span>{accessLabel(props.mode)}</span><ChevronRight size={18} aria-hidden="true"/>
    </button>
    {open && createPortal(<AccessDialog {...props} onClose={() => setOpen(false)}/>, document.body)}
  </>;
}

function AccessDialog({ mode, listed, privateBeta, onConfirm, onClose }: Props & { onClose: () => void }) {
  const [selection, setSelection] = useState(mode);
  const [listRoom, setListRoom] = useState(listed);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function confirm() {
    const nextListed = selection !== 'invite' && listRoom;
    try {
      setError(''); setBusy(true);
      if (selection !== mode || nextListed !== (mode !== 'invite' && listed)) await onConfirm(selection, nextListed);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '公開範囲を変更できませんでした。');
    } finally { setBusy(false); }
  }
  return <Modal title="公開範囲" onClose={() => { if (!busy) onClose(); }}>
    <div className="access-dialog">
      <fieldset disabled={busy} aria-label="参加方法"><div className="choice-list">
        {(Object.keys(choices) as AccessMode[]).map(value => {
          const { label, description, icon: Icon } = choices[value];
          return <label key={value} className="choice"><Icon size={17} aria-hidden="true"/>
            <span><strong>{label}</strong><small>{description}</small></span>
            <input type="radio" name="room-access" checked={selection === value} onChange={() => setSelection(value)}/>
          </label>;
        })}
      </div></fieldset>
      {selection !== 'invite' && <label className="checkbox-label listing-choice"><input type="checkbox" disabled={busy} checked={listRoom} onChange={e => setListRoom(e.target.checked)}/>公開ルーム一覧に掲載する
        <small>ルーム名、説明、タグ、主催アカウントと参加人数が誰でも見られます。匿名参加の開放後は参加者の表示名も掲載されます。</small></label>}
      {privateBeta && <p className="empty-inline">本人限定の利用期間中は、どの設定でも他の人は参加できません。</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" className="outline-button" disabled={busy} onClick={onClose}>キャンセル</button>
        <button type="button" className="primary-button" disabled={busy} onClick={() => void confirm()}>{busy ? '保存中…' : '決定'}</button></div>
    </div>
  </Modal>;
}
