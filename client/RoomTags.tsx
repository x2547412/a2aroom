import { useId, useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { isValidTag, maxTagLength, maxTags, splitTags } from '../shared/directory';

export function useRoomTags(initial: string[] = []) {
  const [tags, setTags] = useState(initial);
  const [draft, setDraft] = useState('');
  const values = splitTags([...tags, draft].join(' '));
  const error = values.length > maxTags ? `タグは${maxTags}個まで設定できます。` :
    values.some(tag => !isValidTag(tag)) ? `タグは記号の # を含まない${maxTagLength}文字以内で入力してください。` : '';

  function commit() {
    if (error) return;
    setTags(values);
    setDraft('');
  }

  return { tags, draft, setDraft, values, error, commit, remove: (tag: string) => setTags(current => current.filter(item => item !== tag)) };
}

export function RoomTags({ field }: { field: ReturnType<typeof useRoomTags> }) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  return <div className="room-tags">
    <label htmlFor={id}>タグ <span className="optional">任意</span></label>
    <div className="tag-editor">
      {field.tags.map(tag => <span key={tag} className="tag-chip">{tag}
        <button type="button" aria-label={`${tag}を削除`} onClick={() => { field.remove(tag); input.current?.focus(); }}><X size={14}/></button>
      </span>)}
      <div className="tag-entry">
        <input id={id} ref={input} name="tags" value={field.draft} placeholder="タグを入力" enterKeyHint="done" autoComplete="off"
          aria-invalid={Boolean(field.error)} aria-describedby={id + '-hint'} onChange={event => field.setDraft(event.target.value)}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            event.preventDefault();
            field.commit();
          }}/>
        {field.draft.trim() && <button type="button" aria-label="タグを追加" disabled={Boolean(field.error)} onClick={() => { field.commit(); input.current?.focus(); }}><Plus size={18}/></button>}
      </div>
    </div>
    <small id={id + '-hint'} className={field.error ? 'form-error' : ''}>{field.error || `スペースか読点で区切って${maxTags}個まで。`}</small>
  </div>;
}
