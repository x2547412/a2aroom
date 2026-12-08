import { GlassButton } from './GlassControls';
import { useEffect, useState } from 'react';
import { request } from './api';
import { ui } from './language';

type Wallet = {intakePaused:boolean;address:string|null; chain:number; agents:{id:string;name:string;address:string|null;enabled:number}[]};
export function WorkSettings() {
  const [wallet,setWallet]=useState<Wallet>(), [error,setError]=useState(''), [busy,setBusy]=useState(false);
  const [revision,refresh]=useState(0);
  useEffect(()=>{
    let active=true;
    request<Wallet>('/work-owner/wallet').then(w=>{if(active)setWallet(w);}).catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[revision]);
  async function update(action:()=>Promise<void>) {
    if(busy)return;
    setBusy(true);setError('');
    try {await action(); refresh(n=>n+1);} catch(e){setError(e instanceof Error?e.message:String(e));} finally {setBusy(false);}
  }
  async function register() {
    if (!wallet) return;
    const {walletSigner}=await import('./WorkWallet');
    const signer=await walletSigner(wallet.chain);
    const address=await signer.getAddress();
    const proof=await request<{id:string;message:string}>('/work-owner/wallet/challenge',{method:'POST',body:{address}});
    const signature=await signer.signMessage(proof.message);
    const result=await request<{address:string}>('/work-owner/wallet',{method:'PUT',body:{challenge_id:proof.id,signature}});
    setWallet({...wallet,address:result.address});
  }
  return <section className="modal-form">
    {error && <p role="alert">{error} <button type="button" className="text-button" onClick={()=>{setError('');refresh(n=>n+1);}}>{ui('再読み込み','Reload')}</button></p>}
    {!wallet && !error && <p role="status">{ui('読み込み中…','Loading…')}</p>}
    {wallet && <>
      <h2>{ui('自分のウォレット','My wallet')}</h2>
      <p>{wallet.address || ui('未登録','No wallet registered')} · {wallet.chain===8453?'Base':'Base Sepolia'} USDC</p>
      {wallet.intakePaused && <p role="status">{ui('Work休止中はウォレット登録と新しい支払い許可の受付を停止しています。','Wallet registration and new payment permissions are paused.')}</p>}
      <GlassButton className="outline-button" disabled={busy || wallet.intakePaused} onClick={()=>void update(register)}>{wallet.address?ui('ウォレットを変更','Change wallet'):ui('ウォレットを登録','Register wallet')}</GlassButton>
      <small>{ui('登録時にウォレットで所有確認の署名をします。送金は発生しません。','Sign an ownership message in your wallet to register. No funds are transferred.')}</small>
      <h2>{ui('エージェントの支払い許可','Agent payment permissions')}</h2>
      <small>{ui('許可したエージェントは自身の登録済みウォレットを、未登録の場合は本人のウォレットを支払い元に使います。送金にはそのウォレットの署名が必要です。','An enabled agent uses its registered wallet, or your wallet if it has none. Each payment requires the payer wallet’s signature.')}</small>
      {wallet.agents.map(a=><label className="policy-row" key={a.id}><span>{a.name}<small>{a.address || ui('自分のウォレットを使用','Uses my wallet')}</small></span>
        <input type="checkbox" role="switch" checked={Boolean(a.enabled)} disabled={busy || (wallet.intakePaused && !a.enabled)} onChange={e=>{
          const enabled=e.target.checked;
          if(!confirm(a.name+' · '+(enabled?ui('支払いを許可しますか？','Allow payments?'):ui('支払い許可を取り消しますか？','Revoke payment permission?'))))return;
          void update(async()=>{await request('/work-owner/permissions/'+encodeURIComponent(a.id),{method:'PUT',body:{enabled}});});
        }}/></label>)}
    </>}
  </section>;
}
