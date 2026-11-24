import { maxIdChanges } from '../shared/account-id';
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Camera, ChevronRight, Minus, Plus } from 'lucide-react';
import { Avatar, ImageContext, imageSource } from './Avatar';
import { EditableName } from './EditableName';
import { Modal } from './Modal';
import { request, type User } from './api';

type Crop = { x: number; y: number; zoom: number };
const centered: Crop = { x: .5, y: .5, zoom: 1 };
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

function cropBox(image: HTMLImageElement, crop: Crop) {
  const w = image.naturalWidth, h = image.naturalHeight;
  const size = Math.min(w, h) / crop.zoom;
  return { left: clamp(crop.x * w - size / 2, 0, w - size), top: clamp(crop.y * h - size / 2, 0, h - size), size };
}

async function encodePhoto(image: HTMLImageElement, crop: Crop) {
  const { left, top, size } = cropBox(image, crop);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('画像を処理できませんでした。');
  for (const pixels of [256, 192, 128]) {
    canvas.width = canvas.height = pixels;
    ctx.drawImage(image, left, top, size, size, 0, 0, pixels, pixels);
    for (const quality of [.84, .68, .5]) {
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', quality));
      if (!blob || blob.size > 40000) continue;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      return { mime: blob.type, data: btoa(String.fromCharCode(...bytes)) };
    }
  }
  throw new Error('画像を小さくできませんでした。別の画像を選んでください。');
}

function CropPhoto({ file, onClose, onSave }: { file: File; onClose: () => void; onSave: (image: HTMLImageElement, crop: Crop) => Promise<void> }) {
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [crop, setCrop] = useState<Crop>(centered);
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const preview = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; crop: Crop } | null>(null);
  useEffect(() => {
    let active = true;
    const url = URL.createObjectURL(file), photo = new Image();
    photo.src = url;
    void photo.decode().then(() => {
      if (!active) return;
      if (!photo.naturalWidth || !photo.naturalHeight || photo.naturalWidth * photo.naturalHeight > 50_000_000) setError('画像の大きさを確認してください。');
      else setImage(photo);
    }).catch(() => { if (active) setError('この画像を読み込めませんでした。'); });
    return () => { active = false; URL.revokeObjectURL(url); };
  }, [file]);
  useLayoutEffect(() => {
    if (!image || !preview.current) return;
    const box = cropBox(image, crop);
    const canvas = preview.current, ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, box.left, box.top, box.size, box.size, 0, 0, canvas.width, canvas.height);
  }, [image, crop]);
  function pan(start: Crop, dx: number, dy: number) {
    if (!image) return;
    const box = cropBox(image, start);
    const left = clamp(box.left - dx * box.size, 0, image.naturalWidth - box.size);
    const top = clamp(box.top - dy * box.size, 0, image.naturalHeight - box.size);
    setCrop({ x: (left + box.size / 2) / image.naturalWidth, y: (top + box.size / 2) / image.naturalHeight, zoom: start.zoom });
  }
  async function save() {
    if (!image || busy) return;
    setBusy(true); setError('');
    try { await onSave(image, crop); onClose(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '画像を保存できませんでした。'); }
    finally { setBusy(false); }
  }
  return <Modal title="画像をトリミング" onClose={() => { if (!busy) onClose(); }}>
    <div className="crop-controls">
      <div className="crop-frame" tabIndex={0} role="group" aria-label="切り抜く位置" aria-describedby="crop-instructions"
        onPointerDown={e => {
          if (!image || busy || e.button !== 0 || !e.isPrimary) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, crop };
        }} onPointerMove={e => {
          const start = drag.current;
          if (!start || start.id !== e.pointerId) return;
          const width = e.currentTarget.clientWidth;
          pan(start.crop, (e.clientX - start.x) / width, (e.clientY - start.y) / width);
        }} onLostPointerCapture={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
        onKeyDown={e => {
          if (busy || !['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)) return;
          e.preventDefault();
          pan(crop, e.key==='ArrowLeft' ? -.04 : e.key==='ArrowRight' ? .04 : 0, e.key==='ArrowUp' ? -.04 : e.key==='ArrowDown' ? .04 : 0);
        }}>
        <canvas ref={preview} width={480} height={480} />
      </div>
      <p id="crop-instructions">ドラッグか矢印キーで、丸の中に位置を合わせます。</p>
      <label className="crop-zoom"><Minus aria-hidden="true" size={16} /><input type="range" aria-label="拡大率" min="1" max="4" step=".01" value={crop.zoom} disabled={!image || busy} onChange={e => setCrop({ ...crop, zoom: Number(e.target.value) })} /><Plus aria-hidden="true" size={18} /></label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button className="outline-button" disabled={busy} onClick={onClose}>キャンセル</button><button className="primary-button" disabled={!image || busy} onClick={() => void save()}>{busy ? '保存中…' : '保存'}</button></div>
    </div>
  </Modal>;
}

export function AccountPhoto({ user, onNameSaved, onIdSaved }: { user: User; onIdSaved: (id: string, remaining: number) => void; onNameSaved: (name: string) => void }) {
  const { images, refresh } = useContext(ImageContext);
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null), [error, setError] = useState('');
  const [removing, setRemoving] = useState(false);
  const [draftId, setDraftId] = useState<string | null>(null);
  const [savingId, setSavingId] = useState(false), [idError, setIdError] = useState('');
  const path = '/images/user/' + encodeURIComponent(user.id);
  async function remove() {
    setRemoving(true); setError('');
    try { await request(path, { method: 'DELETE' }); await refresh(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '画像を削除できませんでした。'); }
    finally { setRemoving(false); }
  }
  return <>
    <div className="settings-profile">
      <button className="photo-trigger" type="button" aria-label="プロフィール画像を変更" disabled={removing} onClick={() => input.current?.click()}>
        <Avatar name={user.display_name || user.account_name} size="large" subjectId={user.id} /><span><Camera size={14} /></span>
      </button>
      <div><EditableName as="strong" name={user.display_name || user.account_name} onSave={async name => {
        const saved = await request<{ display_name: string }>('/account/profile', { method: 'PATCH', body: { display_name: name } });
        onNameSaved(saved.display_name);
      }} /><small>{user.email}</small></div>
    </div>
    <button type="button" className="profile-id-row" aria-label="アカウントIDを変更" onClick={() => { setIdError(''); setDraftId(user.account_name); }}>
      <span>アカウントID</span><span className="profile-id-value">@{user.account_name}</span><ChevronRight size={16} aria-hidden="true" />
    </button>
    {draftId !== null && <Modal title="アカウントIDを変更" onClose={() => { if (!savingId) setDraftId(null); }}>
      <form className="modal-form" onSubmit={async e => {
        e.preventDefault();
        if (savingId) return;
        setSavingId(true); setIdError('');
        try {
          const saved = await request<{ account_name: string; id_changes_remaining: number }>('/account/id', { method: 'PATCH', body: { previous: user.account_name, account_name: draftId } });
          onIdSaved(saved.account_name, saved.id_changes_remaining); setDraftId(null);
        } catch (cause) { setIdError(cause instanceof Error ? cause.message : 'IDを変更できませんでした。'); }
        finally { setSavingId(false); }
      }}>
        <strong>変更できる回数：残り{user.id_changes_remaining ?? maxIdChanges}回</strong>
        <label>新しいID<input disabled={user.id_changes_remaining === 0} required autoCapitalize="none" spellCheck={false} minLength={3} maxLength={32} pattern="[a-z0-9]+(-[a-z0-9]+)*" value={draftId} onChange={e => setDraftId(e.target.value.toLowerCase())} /></label>
        <small>半角英数字とハイフンで3〜32文字。変更は通算{maxIdChanges}回までです。以前のIDに戻す場合も1回に数えます。旧IDのルームリンクは引き続き使えます。</small>
        {/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(draftId) && draftId.length >= 3 && <small>{draftId}.a2aroom.com から同じルームを開けます。</small>}
        {idError && <p className="form-error" role="alert">{idError}</p>}
        <button className="primary-button" disabled={user.id_changes_remaining === 0 || savingId || draftId === user.account_name}>{savingId ? '保存中…' : '変更を保存'}</button>
      </form>
    </Modal>}
    <input hidden type="file" ref={input} accept="image/jpeg,image/png,image/webp" onChange={e => {
      const selected = e.currentTarget.files?.[0]; e.currentTarget.value = '';
      if (!selected) return;
      if (!['image/jpeg','image/png','image/webp'].includes(selected.type) || selected.size > 10 * 1024 * 1024) { setError('10MB以下のJPEG・PNG・WebP画像を選んでください。'); return; }
      setError(''); setFile(selected);
    }} />
    {imageSource(images, 'user', user.id) && <button className="text-button" disabled={removing} onClick={() => void remove()}>画像を削除</button>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {file && <CropPhoto file={file} onClose={() => setFile(null)} onSave={async (image, crop) => {
      const body = await encodePhoto(image, crop);
      await request(path, { method: 'PUT', body }); await refresh();
    }} />}
  </>;
}
