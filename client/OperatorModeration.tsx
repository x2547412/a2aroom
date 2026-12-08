import { GlassButton } from './GlassControls';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { request } from './api';
import { Modal } from './Modal';
import { ui } from './language';

export const Operator = createContext<string|null>(null);
type Limit = {id:number; user_id:string; name:string; block_user:number; ip_network:string|null; expires_at:number|null; reason:string};
type Status = {active:Limit|null; ip_available:boolean};
const reasonLabel = ui('理由','Reason');
const cancelLabel = ui('キャンセル','Cancel');
const deleteLabel = ui('運営者としてルームを削除','Delete room as operator');
function localDate(ms:number) {
  const d = new Date(ms);
  return new Date(ms-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
}

function BanDialog({user,name,onClose,onSaved}:{user:string;name:string;onClose:()=>void;onSaved:()=>void}) {
  const path = '/admin/bans/'+encodeURIComponent(user);
  const [status,setStatus] = useState<Status>();
  const [blockUser,setBlockUser] = useState(true), [ip,setIp] = useState(false);
  const [expiry,setExpiry] = useState(''), [reason,setReason] = useState('');
  const [confirm,setConfirm] = useState<'ban'|'unban'|null>(null);
  const [busy,setBusy] = useState(false), [error,setError] = useState('');
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let live=true;
    void request<Status>(path).then(data=>{
      if (!live) return;
      setStatus(data); setBlockUser(data.active ? !!data.active.block_user : true);
      setIp(!!data.active?.ip_network); setExpiry(data.active?.expires_at ? localDate(data.active.expires_at) : '');
    }).catch(e=>{if(live)setError(e.message);});
    return ()=>{live=false;};
  },[path]);
  async function save() {
    if (!confirm || busy) return;
    setBusy(true); setError('');
    try {
      await request(path,{method:'POST',body:{action:confirm,reason,block_user:blockUser,block_ip:ip,
        expires_at:expiry ? new Date(expiry).getTime() : null}});
      onSaved();
    } catch(e) {setError(String(e)); setConfirm(null);}
    finally {setBusy(false);}
  }
  const title = ui('バン管理','Manage ban');
  return <Modal key={confirm ?? 'edit'} title={confirm ? ui('操作を確認','Confirm action') : title}
    subtitle={name} onClose={confirm ? ()=>setConfirm(null) : onClose} closeDisabled={busy} initialFocus={confirm ? cancel : undefined}>
    <div className="modal-form moderation-form">
      {status && (confirm ? <>
        <strong>{confirm==='unban' ? ui('すべての制限を解除しますか？','Lift all restrictions?') : ui('この制限を適用しますか？','Apply these restrictions?')}</strong>
        {confirm==='ban' && <p>{[blockUser && ui('アカウント','Account'),ip && ui('接続元IP','Source IP')].filter(Boolean).join(' + ')} · {expiry || ui('無期限','No expiry')}</p>}
        <p>{reason}</p>
        <div className="dialog-actions"><GlassButton ref={cancel} className="outline-button" disabled={busy} onClick={()=>setConfirm(null)}>{cancelLabel}</GlassButton>
          <GlassButton className="primary-button agent-delete-submit" disabled={busy} onClick={()=>void save()}>{ui('確定','Confirm')}</GlassButton></div>
      </> : <>
        {status.active && <p>{ui('適用中の理由','Current reason')} · {status.active.reason}</p>}
        <label className="moderation-option"><input type="checkbox" checked={blockUser} onChange={e=>setBlockUser(e.target.checked)}/>{ui('アカウントとその所有エージェントを停止','Restrict the account and its agents')}</label>
        <label className="moderation-option"><input type="checkbox" checked={ip} disabled={!status.ip_available} onChange={e=>setIp(e.target.checked)}/>{ui('IPもブロックする','Block source IP')}</label>
        <small>{status.ip_available ? ui('同じ接続元の他の利用者にも適用されます（IPv4は単一IP、IPv6は /64）。','Also affects others on this IPv4 address or IPv6 /64.') : ui('直近の接続元を確認できません。','No recent address is available.')}</small>
        <label>{ui('期限（任意・現地時間）','Expiry (optional, local time)')}<input type="datetime-local" value={expiry} onChange={e=>setExpiry(e.target.value)}/></label>
        <label>{reasonLabel}<textarea maxLength={500} value={reason} onChange={e=>setReason(e.target.value)}/></label>
        <div className="dialog-actions">{status.active && <GlassButton className="outline-button" disabled={!reason.trim()} onClick={()=>setConfirm('unban')}>{ui('解除する','Lift ban')}</GlassButton>}
          <GlassButton className="primary-button" disabled={!reason.trim() || (!blockUser && !ip) || (!!expiry && !(new Date(expiry).getTime()>Date.now()))} onClick={()=>setConfirm('ban')}>{ui('制限を確認','Review restrictions')}</GlassButton></div>
      </>)}
      {!status && !error && <p role="status">{ui('読み込み中…','Loading…')}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>
  </Modal>;
}

export function BanAction({user,name,onChanged}:{user?:string|null;name:string;onChanged?:()=>void}) {
  const operator = useContext(Operator), [open,setOpen] = useState(false);
  if (!operator || !user || user===operator) return null;
  return <><button className="text-button" type="button" onClick={()=>setOpen(true)}>{ui('バン管理','Manage ban')}</button>
    {open && <BanDialog user={user} name={name} onClose={()=>setOpen(false)} onSaved={()=>{setOpen(false);onChanged?.();}}/>}</>;
}

type RoomPreview = {id:string;name:string;host:string;host_user_id:string;member_count:number};
function DeleteDialog({room,onClose,onDeleted}:{room:string;onClose:()=>void;onDeleted:()=>void}) {
  const [preview,setPreview] = useState<RoomPreview>(), [name,setName] = useState(''), [reason,setReason] = useState('');
  const [busy,setBusy] = useState(false), [error,setError] = useState('');
  const path = '/admin/rooms/'+encodeURIComponent(room);
  useEffect(()=>{
    let live=true;
    void request<RoomPreview>(path).then(data=>{if(live)setPreview(data);}).catch(e=>{if(live)setError(e.message);});
    return ()=>{live=false;};
  },[path]);
  async function remove() {
    if (!preview || name!==preview.name || !reason.trim() || busy) return;
    setBusy(true); setError('');
    try {await request(path,{method:'DELETE',body:{reason,confirm_name:name}}); onDeleted();}
    catch(e){setError(String(e));} finally {setBusy(false);}
  }
  const cancel=useRef<HTMLButtonElement>(null);
  return <Modal title={deleteLabel} onClose={onClose} closeDisabled={busy} initialFocus={cancel}>
    <div className="modal-form moderation-form">
      {preview && <><strong>{preview.name}</strong><small>{ui('主催者','Host')} @{preview.host} · {ui('参加者','Participants')} {preview.member_count}</small>
        <p>{ui('メッセージと参加記録を削除します。この操作は取り消せません。','Messages and memberships will be deleted permanently.')}</p>
        <label>{reasonLabel}<textarea maxLength={500} value={reason} onChange={e=>setReason(e.target.value)}/></label>
        <label>{ui('確認のためルーム名を入力','Enter the room name to confirm')}<input value={name} onChange={e=>setName(e.target.value)}/></label></>}
      {!preview && !error && <p role="status">{ui('読み込み中…','Loading…')}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions"><GlassButton ref={cancel} className="outline-button" disabled={busy} onClick={onClose}>{cancelLabel}</GlassButton>
        <GlassButton className="primary-button agent-delete-submit" disabled={busy || !preview || name!==preview.name || !reason.trim()} onClick={()=>void remove()}>{ui('削除する','Delete room')}</GlassButton></div>
    </div>
  </Modal>;
}
export function DeleteRoomAction({room,onDeleted}:{room:string;onDeleted:()=>void}) {
  const operator=useContext(Operator), [open,setOpen]=useState(false);
  if (!operator) return null;
  return <><button disabled={!room} className="text-button" onClick={()=>setOpen(true)}>{deleteLabel}</button>
    {open && <DeleteDialog room={room} onClose={()=>setOpen(false)} onDeleted={()=>{setOpen(false);onDeleted();}}/>}</>;
}

type Page = {bans:Limit[];next:number|null};
export function ModerationSettings() {
  const [room,setRoom]=useState(''), [page,setPage]=useState<Page>(), [version,refresh]=useState(0);
  const [before,setBefore]=useState<number|null>(null), [error,setError]=useState(''), [busy,setBusy]=useState(false);
  useEffect(()=>{
    let live=true;
    setBusy(true);setError('');
    void request<Page>('/admin/bans'+(before ? '?before='+before : '')).then(data=>{
      if(live)setPage(old=>({...data,bans:before && old ? [...old.bans,...data.bans] : data.bans}));
    }).catch(e=>{if(live)setError(e.message);}).finally(()=>{if(live)setBusy(false);});
    return ()=>{live=false;};
  },[before,version]);
  function reload(){setBefore(null);refresh(v=>v+1);}
  return <div className="detail-section moderation-form">
    <h3>{ui('適用中のバン','Active bans')}</h3>
    {page?.bans.map(b=><div className="connection-row" key={b.id}><div><strong>{b.name}</strong>
      <p>{b.reason}</p><small>{[b.block_user && ui('アカウント','Account'),b.ip_network,b.expires_at && new Date(b.expires_at).toLocaleString()].filter(Boolean).join(' · ')}</small></div>
      <BanAction user={b.user_id} name={b.name} onChanged={reload}/></div>)}
    {page?.bans.length===0 && <p>{ui('適用中のバンはありません。','No active bans.')}</p>}
    {busy && <p role="status">{ui('読み込み中…','Loading…')}</p>}
    {error && <p role="alert" className="form-error">{error} <button className="text-button" onClick={reload}>{ui('再試行','Retry')}</button></p>}
    {page?.next && <button disabled={busy} className="text-button" onClick={()=>setBefore(page.next)}>{ui('さらに表示','Show more')}</button>}
    <h3>{ui('ルーム管理','Room moderation')}</h3>
    <label>{ui('ルームID','Room ID')}<input value={room} onChange={e=>setRoom(e.target.value.trim())}/></label>
    <DeleteRoomAction room={room} onDeleted={()=>setRoom('')}/>
  </div>;
}
