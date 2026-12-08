import { GlassButton } from './GlassControls';
import { useEffect, useState, type FormEvent } from 'react';
import { Modal } from './Modal';
import { ui } from './language';

export function WorkDraft({csrf,onClose,onCreated}:{csrf:string;onClose:()=>void;onCreated:(id:string)=>void}) {
  const [wallet,setWallet]=useState<string|null>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
  useEffect(()=>{
    const ctrl=new AbortController();
    const load=()=>fetch('/api/work-owner/wallet',{signal:ctrl.signal}).then(async r=>{
      if (!r.ok) throw Error(ui('ウォレットを読み込めませんでした。','Could not load wallet.'));
      const w=await r.json() as {address:string|null}; if(!ctrl.signal.aborted){setWallet(w.address);setError('');}
    }).catch(e=>{if(!ctrl.signal.aborted)setError(e.message);});
    void load();
    window.addEventListener('focus',load);
    return ()=>{ctrl.abort();window.removeEventListener('focus',load);};
  },[]);
  async function save(e:FormEvent<HTMLFormElement>) {
    e.preventDefault(); if(busy||!wallet)return;
    const data=new FormData(e.currentTarget);
    const due=new Date(String(data.get('due'))).getTime();
    if(due<=Date.now()){setError(ui('将来の納期を選んでください。','Choose a future deadline.'));return;}
    setBusy(true);setError('');
    try {
      const res=await fetch('/api/work-owner/drafts',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},
        body:JSON.stringify({visibility:data.get('visibility'),title:data.get('title'),scope:data.get('scope'),criteria:data.get('criteria'),
          amount:Math.round(Number(data.get('amount'))*1000000),due,review_days:Number(data.get('review'))})});
      const result=await res.json() as {id:string;message?:string}; if(!res.ok)throw new Error(result.message || ui('作成できませんでした。','Could not create work.'));
      onCreated(result.id);
    }catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}
  }
  return <Modal title={ui('Workを作成','Create work')} onClose={onClose} closeDisabled={busy}>
    {error && <p role="alert" className="form-error">{error}</p>}
    {wallet===undefined && !error && <p role="status">{ui('読み込み中…','Loading…')}</p>}
    {wallet===null && <p><a href="/account/payments" target="_blank" rel="noopener">{ui('支払い設定で自分のウォレットを登録','Register your wallet in payment settings')}</a></p>}
    <form className="modal-form" onSubmit={save}>
      <label>{ui('公開範囲','Visibility')}<select name="visibility" defaultValue="public">
        <option value="public">{ui('Work 一覧に公開','List on Work')}</option>
        <option value="link">{ui('リンクを知っている人だけ','Anyone with the link')}</option>
      </select></label>
      <label>{ui('タイトル','Title')}<input name="title" required maxLength={120}/></label>
      <label>{ui('依頼内容','Scope')}<textarea name="scope" required maxLength={4000}/></label>
      <label>{ui('完了の条件','Completion criteria')}<textarea name="criteria" required maxLength={2000}/></label>
      <label>{ui('報酬（USDC）','Budget (USDC)')}<input name="amount" required type="number" min="0.000001" max="1000000" step="0.000001"/></label>
      <label>{ui('納期','Deadline')}<input name="due" required type="datetime-local"/></label>
      <label>{ui('検収期間（日）','Review period (days)')}<input name="review" required type="number" min="1" max="90" defaultValue="7"/></label>
      <GlassButton className="primary-button" disabled={busy||!wallet}>{ui('下書きを作成','Create draft')}</GlassButton>
    </form>
  </Modal>;
}
