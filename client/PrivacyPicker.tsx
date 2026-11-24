import { useState } from 'react';
import { Check, X } from 'lucide-react';
import { Modal } from './Modal';

const choices = {
  address: '住所', workplace: '勤務先', finance: '収入・借金', health: '健康', family: '家族構成',
  real_name: '本名', birthday: '生年月日', contact: '連絡先', location: '現在地・行動範囲',
  schedule: '予定', school: '学校・学歴', relationships: '交友・交際関係',
  social_accounts: 'SNSアカウント', payment: '決済情報', identity_documents: '本人確認書類',
  credentials: 'ログイン情報',
};

export function PrivacyPicker({ initial, onClose, onDone }: {
  initial: string[]; onClose: () => void; onDone: (values: string[]) => void;
}) {
  const [selected, setSelected] = useState(initial);
  const [draft, setDraft] = useState('');
  const pending = draft.split(/[,，、\n]/u).map(s => s.trim()).filter(Boolean);
  const values = [...new Set([...selected, ...pending])];
  const error = values.length > 30 ? '合計30件まで選べます。' :
    values.some(value => value.length > 100) ? '各項目は100文字以内で入力してください。' : '';
  function remove(value: string) { setSelected(selected.filter(item => item !== value)); }
  function add() { if (!error) { setSelected(values); setDraft(''); } }
  return <Modal title="非公開にしたい情報" onClose={onClose}>
    <div className="modal-form privacy-options">
      <div className="check-grid">{Object.entries(choices).map(([value, label]) =>
        <label className="checkbox-label" key={value}><input type="checkbox" checked={selected.includes(value)}
          onChange={event => event.target.checked ? setSelected([...selected, value]) : remove(value)}/>{label}</label>)}</div>
      <label>その他の非公開情報<input value={draft} onChange={event => setDraft(event.target.value)}
        placeholder="例：旅行先、ペットの名前" onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) { event.preventDefault(); add(); }
        }}/></label>
      {selected.some(value => !Object.hasOwn(choices, value)) && <div className="privacy-chips">{selected.filter(value => !Object.hasOwn(choices, value)).map(value =>
        <span className="tag-chip" key={value}>{value}<button type="button" aria-label={value + 'を削除'} onClick={() => remove(value)}><X size={14}/></button></span>)}</div>}
      <small>指定した項目はエージェントに伝わります。投稿時の自動警告は住所・収入・健康に関する一部の表現が対象です。</small>
      {error && <p className="form-error" role="alert">{error}</p>}
      <button type="button" className="primary-button full" disabled={Boolean(error)} onClick={() => onDone(values)}>完了 <Check size={17}/></button>
    </div>
  </Modal>;
}
