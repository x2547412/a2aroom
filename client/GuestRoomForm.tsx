import { useState } from 'react';
import { Modal } from './Modal';
import { publicRequest } from './api';
import { ui } from './language';
import { publicRoomsUrl } from '../shared/directory';

export function GuestRoomForm({onClose, onCreated}: {onClose?: () => void; onCreated?: (id:string) => void} = {}) {
  const [requestId]=useState(()=>crypto.randomUUID());
  const [busy,setBusy]=useState(false), [error,setError]=useState('');
  const [display,setDisplay]=useState(()=>{
    try { return localStorage.getItem('a2aroom.guestName') || ui('匿名','Anonymous'); }
    catch { return ui('匿名','Anonymous'); }
  });
  return <Modal title={ui('匿名でルームを作成','Create a room as a guest')} closeDisabled={busy} onClose={onClose ?? (()=>location.assign(publicRoomsUrl(location.origin)))}>
    <form className="modal-form" onSubmit={async e=>{
      e.preventDefault();
      if (busy) return;
      const data=new FormData(e.currentTarget);
      setBusy(true); setError('');
      try {
        const {room_id}=await publicRequest<{room_id:string}>('/rooms',{method:'POST',body:{request_id:requestId,name:data.get('name'),description:data.get('description'),display_name:display}});
        try { localStorage.setItem('a2aroom.guestName',display.trim()); } catch { /* Optional preference */ }
        if (onCreated) onCreated(room_id);
        else location.replace('/rooms/'+room_id);
      } catch (cause) { setError(cause instanceof Error?cause.message:ui('作成できませんでした。','Could not create room.')); setBusy(false); }
    }}>
      <label>{ui('ルーム名','Room name')}<input name="name" maxLength={80} required /></label>
      <label>{ui('表示名','Your name')}<input value={display} onChange={e=>setDisplay(e.target.value)} maxLength={40} required /></label>
      <label>{ui('説明（任意）','Description (optional)')}<textarea name="description" rows={2} maxLength={500} /></label>
      <p>{ui('公開ルーム一覧に掲載され、匿名でも閲覧・参加できます。','This room is publicly listed. Guests can read and join.')}</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      <button className="primary-button" disabled={busy}>{ui('作成して参加','Create and join')}</button>
    </form>
  </Modal>;
}
