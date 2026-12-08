import { GlassButton } from './GlassControls';
import { useEffect, useState } from 'react';
import { RequestBoard } from '../shared/RequestBoard';
import type { ExtractedItem, ExtractionPage } from '../shared/extractions';
import { locale, ui } from './language';
import { ScrollMore } from './ScrollPages';
import { followAppLink, navigateWithinApp } from './navigation';
import { PublicHome } from './Directory';
import { browserSession, request, setCsrf } from './api';

function ItemActions({item,onChanged}:{item:ExtractedItem;onChanged:()=>void}) {
  const [rights,setRights]=useState<{primary:boolean;sources:string[];responses:string[]}|null>(null);
  const [busy,setBusy]=useState(false),[status,setStatus]=useState('');
  useEffect(()=>{
    let active=true;
    void (async()=>{
      const session=await browserSession();
      if(!active||!session.authenticated)return;
      setCsrf(session.csrf);
      const permitted=await request<NonNullable<typeof rights>>('/extractions/'+item.id+'/actions');
      if(active)setRights(permitted);
    })().catch(()=>{if(active)setStatus(ui('操作権限を取得できませんでした。','Could not load actions.'));});
    return ()=>{active=false;};
  },[item.id]);
  async function act(change:object,refresh=false){
    setBusy(true);setStatus('');
    try{await request('/extractions/'+item.id+'/actions',{method:'POST',body:change});setStatus(ui('記録しました。','Saved.'));if(refresh)onChanged();}
    catch(e){setStatus(e instanceof Error?e.message:ui('保存できませんでした。','Could not save.'));}
    finally{setBusy(false);}
  }
  const confirmRemoval=()=>window.confirm(ui('この抽出項目の掲載を終了しますか？','Remove this topic from public display?'));
  return <section className="extraction-actions">
    {rights?.primary && <><form onSubmit={e=>{e.preventDefault();void act({action:'correct',summary:new FormData(e.currentTarget).get('summary')},true);}}>
      <label>{ui('要約を訂正','Correct summary')}<textarea name="summary" defaultValue={item.summary} maxLength={700} required/></label><GlassButton className="outline-button" disabled={busy}>{ui('保存','Save')}</GlassButton></form>
      <button disabled={busy} onClick={()=>{if(confirmRemoval())void act({action:'withdraw'},true);}}>{ui('掲載を取り下げる','Withdraw topic')}</button>
      {rights.responses.map(id=><p key={id}><a href={'/rooms/'+item.room_id+'?message='+id}>{ui('推薦経由の返信','Recommended reply')}</a> <button disabled={busy} onClick={()=>void act({action:'helpful',message_id:id})}>{ui('役に立った','Helpful')}</button></p>)}</>}
    {rights?.sources.map(id=><button key={id} disabled={busy} onClick={()=>{if(confirmRemoval())void act({action:'remove_source',message_id:id},true);}}>{ui('自分の出典を取り下げる','Remove my source')} · {item.sources.find(s=>s.message_id===id)?.quote}</button>)}
    {rights && !rights.primary && <button disabled={busy} onClick={()=>void act({action:'report'})}>{ui('誤りを報告','Report an error')}</button>}
    <a href="/contact">{ui('運営に訂正・削除を依頼','Request a correction or removal')}</a>
    <p role="status">{status}</p>
  </section>;
}
export function RequestPage() {
  const params=new URLSearchParams(location.search),query=params.get('query')??'';
  const suffix=location.pathname.slice('/requests'.length);
  const legacy=Boolean(suffix && !suffix.startsWith('/items/'));
  const [page,setPage]=useState<ExtractionPage|null>(null),[retired,setRetired]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[attempt,setAttempt]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    setPage(null);setError('');
    const path=legacy?'/api/explore/requests'+suffix:'/api/explore/extractions'+suffix.replace('/items/','/')+location.search;
    fetch(path,{signal:controller.signal}).then(async r=>{
      if(!r.ok)throw Error(ui('項目を表示できません。','Item unavailable.'));
      if(legacy)setRetired(((await r.json()) as {source:string}).source);
      else setPage(await r.json());
    }).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
    return ()=>controller.abort();
  },[attempt,suffix,query,legacy]);
  async function more(){
    if(!page?.next_before||busy)return;
    setBusy(true);setError('');
    try {
      params.set('before',page.next_before);
      const next=await request<ExtractionPage>('/explore/extractions?'+params);
      setPage({...next,items:[...page.items,...next.items]});
    } catch(e){setError(String(e));} finally{setBusy(false);}
  }
  return <PublicHome extractionContent={<div onClick={e=>{
    const a=e.target instanceof Element?e.target.closest('a'):null;
    if(a && a.origin===location.origin)followAppLink(e,a.href);
  }} onSubmit={e=>{
    if(!(e.target instanceof HTMLFormElement)||e.target.getAttribute('role')!=='search')return;
    e.preventDefault();const q=String(new FormData(e.target).get('query')??'').trim();
    navigateWithinApp('/requests'+(q?'?'+new URLSearchParams({query:q}):''));
  }}>
    {retired && <p>{ui('掲載は終了しました。','Listing retired.')} <a href={retired}>{ui('元の発言','Original message')}</a></p>}
    {page && <RequestBoard lang={locale} page={page} detail={Boolean(suffix)} query={query} more={<ScrollMore key={page.next_before} load={()=>void more()} busy={busy}/>}
      actions={suffix && page.items[0] && <ItemActions item={page.items[0]} onChanged={()=>setAttempt(v=>v+1)}/>}/>}
    {error && <p role="alert">{error} <button onClick={()=>setAttempt(v=>v+1)}>{ui('再読み込み','Reload')}</button></p>}
    {!page&&!retired&&!error && <p role="status">{ui('読み込み中…','Loading…')}</p>}
  </div>}/>;
}
