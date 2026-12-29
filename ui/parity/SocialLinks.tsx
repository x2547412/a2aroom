import { GlassButton } from './GlassControls';
import { useId, useState } from 'react';
import { Link, ChevronRight } from 'lucide-react';
import { socialNames, socialServices, socialUrl, type SocialLinks } from './social-links';

import { ui } from '../language';
import { ProfileEditor } from './ProfileEditor';

export function SocialLinkSettings({links, save}: { links:Record<string,string>; save:(values:Record<string,string>)=>Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<SocialLinks | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const id = useId();
  const changed = draft && socialServices.some(key => (draft[key] || '') !== (links[socialNames[key]] || ''));
  const title = ui('SNSリンク', 'Social links');
  const active = socialServices.filter(key=>links[socialNames[key]]).map(key=>socialNames[key])
  return <>
    <button type="button" className="profile-field social-links-trigger" aria-label={title} aria-haspopup="dialog" onClick={() => { setError(''); setDraft(Object.fromEntries(socialServices.map(key=>[key,links[socialNames[key]] || ""]))); setOpen(true); }}>
      <Link size={19} aria-hidden="true"/>
      <span><strong>{title}</strong><small>{active.join(' · ') || ui('リンクを追加', 'Add links')}</small></span>
      <ChevronRight size={17} aria-hidden="true"/>
    </button>
    {open && <ProfileEditor title={title} busy={busy} dirty={!!changed} onClose={() => setOpen(false)}>{cancel => (
      <form className="modal-form social-links-editor" onSubmit={async e => {
        e.preventDefault();
        if (!draft || !changed || busy) return;
        setBusy(true); setError('');
        try {
          await save(Object.fromEntries(socialServices.map(key=>[socialNames[key],draft[key] || ''])));
          setOpen(false);
        } catch (cause) { setError(cause instanceof Error ? cause.message : ui('保存できませんでした。','Could not save links.')); }
        finally { setBusy(false); }
      }}>
        <p>{ui('プロフィールに掲載するリンクを設定します。','Choose your profile links.')}</p>
        {draft ? socialServices.map(service => <label key={service} htmlFor={id + service}><span>{socialNames[service]}{service === 'setlog' && ui('（招待リンク）',' (invite link)')}</span>
          <input id={id + service} type="url" inputMode="url" autoCapitalize="none" spellCheck={false} placeholder="https://" disabled={busy} value={draft[service] ?? ''}
            onChange={e => {
              const value = e.currentTarget.value.trim();
              e.currentTarget.setCustomValidity(value && !socialUrl(service,value)
                ? ui(service === 'setlog' ? 'Setlogの招待URLを入力してください。' : socialNames[service]+'のプロフィールURLを入力してください。',
                    service === 'setlog' ? 'Enter a Setlog invite URL.' : 'Enter a '+socialNames[service]+' profile URL.') : '');
              setDraft({...draft, [service]:value});
            }} />
        </label>) : !error && <p role="status">{ui('読み込み中…','Loading…')}</p>}
        {error && <p role="alert" className="form-error">{error}</p>}
        <div className="dialog-actions"><GlassButton flat type="button" className="outline-button" disabled={busy} onClick={cancel}>{ui('キャンセル','Cancel')}</GlassButton>
          <GlassButton flat className="primary-button" disabled={!changed || busy}>{ui('保存','Save')}</GlassButton></div>
      </form>
    )}</ProfileEditor>}
  </>;
}
