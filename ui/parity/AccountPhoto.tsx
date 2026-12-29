import { Avatar } from './Avatar'
import { EditableName } from './EditableName'
import { SocialLinkSettings } from './SocialLinks'
import { GlassButton, GlassCheckbox } from './GlassControls';
import { ui } from '../language';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ProfileEditor } from './ProfileEditor'
import { Camera, Minus, Plus, Copy, Check, ChevronRight, TextAlignStart, AtSign } from 'lucide-react';
import { Modal } from '../Modal';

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
  if (!ctx) throw new Error(ui("画像を処理できませんでした。", "Could not process the image."));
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
  throw new Error(ui("画像を小さくできませんでした。別の画像を選んでください。", "Choose a smaller image and try again."));
}

function CropPhoto({ file, onClose, onSave }: { file: File; onClose: () => void; onSave: (image: HTMLImageElement, crop: Crop) => Promise<void> }) {
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [crop, setCrop] = useState<Crop>(centered);
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const preview = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; crop: Crop } | null>(null);
  useEffect(() => {
    let active = true;
    const photo = new Image(), reader = new FileReader();
    reader.onerror = () => setError(ui("画像を読み込めませんでした。", "Cannot read image."));
    reader.onload = () => {
    if (!active) return;
    photo.src = String(reader.result);
    void photo.decode().then(() => {
      if (!active) return;
      if (!photo.naturalWidth || !photo.naturalHeight || photo.naturalWidth * photo.naturalHeight > 50_000_000) setError(ui("画像の大きさを確認してください。", "Check the image dimensions."));
      else setImage(photo);
    }).catch(() => { if (active) setError(ui("この画像を読み込めませんでした。", "Could not load this image.")); });
    };
    reader.readAsDataURL(file);
    return () => { active = false; reader.abort(); };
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
    catch (cause) { setError(cause instanceof Error ? cause.message : ui("画像を保存できませんでした。", "Could not save the image.")); }
    finally { setBusy(false); }
  }
  return <Modal title={ui("画像をトリミング", "Crop image")} onClose={() => { if (!busy) onClose(); }}>
    <div className="crop-controls">
      <div className="crop-frame" tabIndex={0} role="group" aria-label={ui("切り抜く位置", "Crop position")} aria-describedby="crop-instructions"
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
      <p id="crop-instructions">{ui("ドラッグか矢印キーで、丸の中に位置を合わせます。", "Drag or use the arrow keys to position the image inside the circle.")}</p>
      <label className="crop-zoom"><Minus aria-hidden="true" size={16} /><input type="range" aria-label={ui("拡大率", "Zoom")} min="1" max="4" step=".01" value={crop.zoom} disabled={!image || busy} onChange={e => setCrop({ ...crop, zoom: Number(e.target.value) })} /><Plus aria-hidden="true" size={18} /></label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions"><GlassButton className="outline-button" disabled={busy} onClick={onClose}>{ui("キャンセル", "Cancel")}</GlassButton><GlassButton className="primary-button" disabled={!image || busy} onClick={() => void save()}>{busy ? ui("保存中…", "Saving…") : ui("保存", "Save")}</GlassButton></div>
    </div>
  </Modal>;
}

export type ProfilePhoto = { mime: string; data: string };
export function PhotoPicker({ children, disabled, onSave }: { children: React.ReactNode; disabled?: boolean; onSave: (photo: ProfilePhoto) => Promise<void> }) {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null), [error, setError] = useState('');
  return <>
    <button className="photo-trigger" type="button" aria-label={ui("プロフィール画像を変更", "Change profile photo")} disabled={disabled} onClick={() => input.current?.click()}>
      {children}<span><Camera size={14} /></span>
    </button>
    <input hidden type="file" ref={input} accept="image/jpeg,image/png,image/webp" onChange={e => {
      const selected = e.currentTarget.files?.[0]; e.currentTarget.value = '';
      if (!selected) return;
      if (!['image/jpeg','image/png','image/webp'].includes(selected.type) || selected.size > 10 * 1024 * 1024) { setError(ui("10MB以下のJPEG・PNG・WebP画像を選んでください。", "Choose a JPEG, PNG or WebP image under 10 MB.")); return; }
      setError(''); setFile(selected);
    }} />
    {error && <p className="form-error" role="alert">{error}</p>}
    {file && <CropPhoto file={file} onClose={() => setFile(null)} onSave={async (image, crop) => onSave(await encodePhoto(image, crop))} />}
  </>;
}

type Profile = {name:string; bio:string; bioPublic:boolean; photo?:string; social?:Record<string,string>}
type Save = (patch:Record<string,unknown>) => Promise<void>

function DirectHandle({handle}:{handle:string}) {
  const input = useRef<HTMLInputElement>(null)
  const [status, setStatus] = useState('')
  useEffect(()=>{
    if (!status) return
    const timer = setTimeout(()=>setStatus(''), 2500)
    return ()=>clearTimeout(timer)
  },[status])
  async function copy() {
    try {
      await navigator.clipboard.writeText(handle)
      setStatus('copied')
    } catch {
      input.current?.focus()
      input.current?.select()
      setStatus('manual')
    }
  }
  return <div className="dm-handle profile-field">
    <AtSign size={19} aria-hidden="true"/>
    <label>
      <strong>{ui('DM用ハンドル','DM handle')}</strong>
      <input ref={input} readOnly value={handle} onFocus={e=>e.target.select()} onClick={e=>e.currentTarget.select()}/>
    </label>
    <button type="button" className="icon-button" aria-label={ui('ハンドルをコピー','Copy handle')} onClick={copy}>
      {status==='copied' ? <Check size={19}/> : <Copy size={17}/>}
    </button>
    <small role="status">{status==='copied' ? ui('コピーしました','Copied')
      : status==='manual' ? ui('選択した文字列をコピーしてください。','Copy the selected text.') : ''}</small>
  </div>
}

function BioEditor({user, save, close}:{user:Profile; save:Save; close:()=>void}) {
  const [bio,setBio] = useState(user.bio ?? '')
  const [isPublic,setPublic] = useState(Boolean(user.bioPublic))
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState(false)
  const count = Array.from(bio.trim()).length
  const dirty = bio !== (user.bio ?? '') || isPublic !== Boolean(user.bioPublic)
  return <ProfileEditor title={ui('自己紹介','Bio')} busy={busy} dirty={dirty} onClose={close}>
    {cancel => <form className="modal-form bio-editor" onSubmit={async event => {
      event.preventDefault()
      if (!dirty || busy || count>300) return
      setBusy(true)
      setError(false)
      try {
        await save({bio:bio.trim(),bioPublic:isPublic})
        close()
      } catch {
        setError(true)
        setBusy(false)
      }
    }}>
      <textarea id="profile-bio" rows={5} value={bio} disabled={busy}
        aria-label={ui('自己紹介','Bio')} aria-describedby="bio-count" aria-invalid={count>300}
        placeholder={ui('好きなことや活動について書いてみましょう','Share your interests or what you do')}
        onChange={e=>setBio(e.target.value)}/>
      <small id="bio-count">{count} / 300</small>
      <label className="checkbox-label">
        <GlassCheckbox checked={isPublic} disabled={busy} onChange={e=>setPublic(e.target.checked)}/>
        {ui('公開プロフィールに表示','Show on public profile')}
      </label>
      {error && <p className="form-error" role="alert">{ui('保存できませんでした。もう一度お試しください。','Could not save. Try again.')}</p>}
      <div className="dialog-actions">
        <GlassButton type="button" flat className="outline-button" disabled={busy} onClick={cancel}>{ui('キャンセル','Cancel')}</GlassButton>
        <GlassButton type="submit" flat className="primary-button" disabled={!dirty || busy || count>300}>{busy ? ui('保存中…','Saving…') : ui('保存','Save')}</GlassButton>
      </div>
    </form>}
  </ProfileEditor>
}

export function AccountPhoto({ user, handle, save, onRemove }: {
  user: Profile; handle?: string; save:Save; onRemove:()=>void
}) {
  const [editing,setEditing] = useState(false)
  const photo = user.photo?.startsWith('data:image/') ? user.photo : undefined
  const [loadedPhoto, setLoadedPhoto] = useState<string | null>(null)
  return <>
    <div className="settings-profile">
      <PhotoPicker onSave={body => save({photo:'data:'+body.mime+';base64,'+body.data})}>
        <Avatar name={user.name} size="large" credentialedSrc={photo} onPhotoChange={setLoadedPhoto} />
      </PhotoPicker>
      <div>
        <EditableName dialog maxLength={60} as="strong" name={user.name} onSave={name => save({name})} />
        {photo && loadedPhoto === photo && (
          <button type="button" className="text-button remove-photo" onClick={onRemove}>{ui("画像を削除", "Remove photo")}</button>
        )}
      </div>
    </div>
    {handle && <DirectHandle handle={handle}/>}
    <button type="button" className="profile-field bio-trigger" aria-haspopup="dialog" onClick={()=>setEditing(true)}>
      <TextAlignStart size={19} aria-hidden="true"/>
      <span>
        <strong>{ui('自己紹介','Bio')}</strong>
        <small>{user.bio || ui('自己紹介を追加','Add a bio')}</small>
      </span>
      <ChevronRight size={17} aria-hidden="true"/>
    </button>
    {editing && <BioEditor user={user} save={save} close={()=>setEditing(false)}/>}
    <SocialLinkSettings links={user.social || {}} save={save}/>
  </>
}
