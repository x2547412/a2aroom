import { useId, useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { isValidTag, maxTagLength, maxTags, splitTags } from '../shared/directory';

type SaveTags = (operation: 'add' | 'remove', labels: string[]) => Promise<void>;

export function useRoomTags(saved?: string[], save?: SaveTags) {
  const [local, setLocal] = useState<string[]>([]);
  const tags = saved ?? local;
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState('');
  const values = splitTags([...tags, draft].join(' '));
  const error = values.length > maxTags ? `タグは${maxTags}個まで設定できます。` :
    values.some(tag => !isValidTag(tag)) ? `タグは記号の # を含まない${maxTagLength}文字以内で入力してください。` : '';

  async function change(operation: 'add' | 'remove', labels: string[]) {
    if (busy || (operation === 'add' && error)) return;
    try {
      setSaveError('');
      if (save && labels.length) {
        setBusy(true);
        await save(operation, labels);
      } else if (!save) {
        setLocal(operation === 'add' ? values : tags.filter(tag => !labels.includes(tag)));
      }
      if (operation === 'add') setDraft('');
    } catch (cause) {
      setSaveError(cause instanceof Error ? cause.message : 'タグを保存できませんでした。');
    } finally { setBusy(false); }
  }
  return { tags, draft, setDraft, values, error, saveError, busy,
    commit: () => change('add', values.filter(tag => !tags.includes(tag))),
    remove: (tag: string) => change('remove', [tag]) };
}

export function RoomTags({ field }: { field: ReturnType<typeof useRoomTags> }) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  return <div className="room-tags">
    <label htmlFor={id}>タグ <span className="optional">任意</span></label>
    <div className="tag-editor">
      {field.tags.map(tag => <span key={tag} className="tag-chip">{tag}
        <button type="button" disabled={field.busy} aria-label={`${tag}を削除`} onClick={() => { field.remove(tag); input.current?.focus(); }}><X size={14}/></button>
      </span>)}
      <div className="tag-entry">
        <input id={id} ref={input} name="tags" readOnly={field.busy} value={field.draft} placeholder="タグを入力" enterKeyHint="done" autoComplete="off"
          aria-invalid={Boolean(field.error)} aria-describedby={id + '-hint'} onChange={event => field.setDraft(event.target.value)}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            event.preventDefault();
            field.commit();
          }}/>
        {field.draft.trim() && <button type="button" aria-label="タグを追加" disabled={field.busy || Boolean(field.error)} onClick={() => { field.commit(); input.current?.focus(); }}><Plus size={18}/></button>}
      </div>
    </div>
    {field.saveError && <p className="form-error" role="alert">{field.saveError}</p>}
    <small id={id + '-hint'} className={field.error ? 'form-error' : ''}>{field.busy ? '保存中…' : field.error || `スペースか読点で区切って${maxTags}個まで。`}</small>
  </div>;
}
