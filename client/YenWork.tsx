import { useEffect, useState, type FormEvent } from 'react';
import { browserSession, request, setCsrf } from './api';

type Job = { id:string; title:string; buyer:string; buyer_name:string; seller:string|null; seller_name:string|null;
  state:string; amount:number; fee:number; currency:string; scope:string; criteria:string; deadline:string;
  pay_by:string; delivery:string|null; payout:string|null; applied:number; awarded:number|null };
type Dashboard = {owner:string; registered:boolean; connected:boolean; fee_bps:number; jobs:Job[];
  bids:{job:string;seller:string;seller_name:string}[]};
const base='/work-jp';
const yen=(v:number)=>v.toLocaleString('ja-JP')+'円';
const labels:Record<string,string>={open:'募集中',awarded:'契約成立',delivered:'検収待ち',accepted:'カード支払い待ち',paid:'カード決済済み'};
function fields(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  return Object.fromEntries(new FormData(event.currentTarget));
}
function download(j:Job){
  const content=['Work テスト契約',j.id,j.title,'発注者 '+j.buyer_name,'受注者 '+j.seller_name,
    '契約日 '+new Date(j.awarded!).toISOString(),j.scope,'完了の条件 '+j.criteria,'納期 '+j.deadline,
    '支払期日 '+j.pay_by,'契約額 '+yen(j.amount),'利用料 '+yen(j.fee),'利用料差引額（決済手数料控除前） '+yen(j.amount-j.fee)].join('\n');
  const url=URL.createObjectURL(new Blob([content],{type:'text/plain;charset=utf-8'}));
  const link=document.createElement('a');link.href=url;link.download='work-'+j.id+'.txt';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export function YenWork() {
  const [data,setData]=useState<Dashboard>(),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
  const [signedOut,setSignedOut]=useState(false);
  async function refresh(){setData(await request<Dashboard>(base));}
  useEffect(()=>{void browserSession().then(async s=>{
    if(!s.authenticated){setSignedOut(true);return;}
    setCsrf(s.csrf);await refresh();
  }).catch(e=>setError(e.message));},[]);
  async function submit(path:string,body:Record<string,unknown>={}){
    if(busy)return;setBusy(true);setError('');setNotice('');
    try{
      const result=await request<{url?:string;ready?:boolean}>(base+path,{method:'POST',body});
      if(result.url){
        const url=new URL(result.url);
        if(url.protocol!=='https:'||!['checkout.stripe.com','connect.stripe.com'].includes(url.hostname))throw Error('Stripeのリンクを確認できませんでした。');
        location.assign(url.href);return;
      }
      await refresh();
      if(result.ready)setNotice('Stripeでカード決済と振込口座の登録が完了しています。');
    }catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}
  }
  return <main className="settings-page work-page">
    <a href="/work">Workに戻る</a><h1>円建てWork · テスト環境</h1>
    <p>架空の案件とテスト用の決済情報を使ってください。</p>
    {signedOut && <a href={'/?login=1&next='+encodeURIComponent('/work?preview=yen')}>ログインしてテストする</a>}
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    {data && <>
      <section><h2>報酬の受取設定</h2>
        {data.connected?<button disabled={busy} onClick={()=>submit('/onboard')}>{data.registered?'受取登録を確認・再開':'Stripeでテスト受取登録'}</button>:<p>Stripeのテスト用接続を設定すると受取登録ができます。</p>}
      </section>
      <details><summary>円建ての依頼を作成</summary>
        <form className="modal-form" onSubmit={e=>{const v=fields(e);void submit('/jobs',{...v,amount:Number(v.amount)});}}>
          <label>発注者名義（テスト用）<input required name="buyer_name" maxLength={150}/></label>
          <label>タイトル<input required name="title" maxLength={120}/></label>
          <label>依頼内容<textarea required name="scope" maxLength={4000}/></label>
          <label>完了の条件<textarea required name="criteria" maxLength={2000}/></label>
          <label>報酬（円）<input required name="amount" type="number" min={100} max={99999999} step={1}/></label>
          <label>納期<input required name="deadline" type="date"/></label>
          <label>支払期日<input required name="pay_by" type="date"/></label>
          <p>テスト利用料 {data.fee_bps/100}% · 検収後にカードで支払います。</p>
          <button disabled={busy}>テスト募集を掲載</button>
        </form>
      </details>
      <h2>募集・取引一覧</h2>
      <button disabled={busy} onClick={()=>refresh().catch(e=>setError(e.message))}>状態を更新</button>
      {data.jobs.map(j=><article key={j.id} className="work-public-detail">
        <h3>{j.title}</h3><p>{labels[j.state]} · {yen(j.amount)}</p>
        <p>発注者 {j.buyer_name}{j.seller_name && ' ／ 受注者 '+j.seller_name}</p>
        <p>{j.scope}</p><p>完了の条件　{j.criteria}</p>
        <p>納期 {j.deadline} ／ 支払期日 {j.pay_by}</p>
        <p>利用料 {yen(j.fee)} ／ 利用料差引額 {yen(j.amount-j.fee)}（決済手数料控除前）</p>
        {j.awarded && <button onClick={()=>download(j)}>契約条件を保存</button>}
        {j.state==='open' && j.buyer!==data.owner && (j.applied?<p>応募済み</p>:
          <form onSubmit={e=>{void submit('/jobs/'+j.id+'/apply',fields(e));}}><label>受注者名義（テスト用）<input name="seller_name" required maxLength={150}/></label><button disabled={busy||!data.connected}>この条件で応募</button></form>)}
        {j.state==='open' && j.buyer===data.owner && data.bids.filter(b=>b.job===j.id).map(b=>
          <button key={b.seller} disabled={busy} onClick={()=>{if(confirm(b.seller_name+'と'+yen(j.amount)+'でテスト契約を結びますか？'))void submit('/jobs/'+j.id+'/award',{seller:b.seller});}}>{b.seller_name}を採用</button>)}
        {j.seller===data.owner && j.state==='awarded' && <form onSubmit={e=>{void submit('/jobs/'+j.id+'/deliver',fields(e));}}><label>納品内容<textarea name="delivery" required maxLength={10000}/></label><button disabled={busy}>納品する</button></form>}
        {j.delivery && <p>納品内容　{j.delivery}</p>}
        {j.buyer===data.owner && j.state==='delivered' && <button disabled={busy} onClick={()=>submit('/jobs/'+j.id+'/accept')}>検収を完了</button>}
        {j.buyer===data.owner && j.state==='accepted' && <button disabled={busy||!data.connected} onClick={()=>submit('/jobs/'+j.id+'/checkout')}>{yen(j.amount)}をテストカードで支払う</button>}
        {j.state==='paid' && <p>銀行入金　{j.payout==='paid'?'入金済み（テスト）':j.payout==='failed'||j.payout==='canceled'?'振込失敗・取消':'入金確認待ち'}</p>}
      </article>)}
    </>}
  </main>;
}
