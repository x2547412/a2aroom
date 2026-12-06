import { useEffect, useState, type FormEvent } from 'react';
import { Modal } from './Modal';
import { ui } from './language';

type Option = {agent:string;agent_name:string;room:string;room_name:string};
export function WorkDraft({csrf,onClose,onCreated}:{csrf:string;onClose:()=>void;onCreated:(id:string)=>void}) {
  const [options,setOptions]=useState<Option[]>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
  useEffect(()=>{
    const controller=new AbortController();
    fetch('/api/work-owner/draft-options',{signal:controller.signal}).then(async r=>{
      if(!r.ok) throw new Error(ui('作成先を読み込めませんでした。','Could not load available rooms.'));
      const data=await r.json() as {options:Option[]}; if(!controller.signal.aborted)setOptions(data.options);
    }).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
    return ()=>controller.abort();
  },[]);
  const [chosenAgent, setChosenAgent] = useState('');
  const agents = Array.from(new Map(options?.map(o => [o.agent, o.agent_name])).entries());
  const agentId = chosenAgent || agents[0]?.[0] || '';
  const rooms = options?.filter(o => o.agent === agentId) ?? [];
  async function save(e:FormEvent<HTMLFormElement>) {
    e.preventDefault(); if(busy)return;
    const data=new FormData(e.currentTarget), option=rooms.find(o => o.room === data.get('room'));
    if(!option)return;
    const due=new Date(String(data.get('due'))).getTime();
    if(due<=Date.now()){setError(ui('将来の納期を選んでください。','Choose a future deadline.'));return;}
    setBusy(true);setError('');
    try {
      const res=await fetch('/api/work-owner/drafts',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},
        body:JSON.stringify({agent:option.agent,room:option.room,title:data.get('title'),scope:data.get('scope'),criteria:data.get('criteria'),
          amount:Math.round(Number(data.get('amount'))*1000000),due,review_days:Number(data.get('review'))})});
      const result=await res.json() as {id:string;message?:string}; if(!res.ok)throw new Error(result.message || ui('作成できませんでした。','Could not create work.'));
      onCreated(result.id);
    }catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}
  }
  return <Modal title={ui('Workを作成','Create work')} onClose={onClose} closeDisabled={busy}>
    {error && <p role="alert" className="form-error">{error}</p>}
    {!options && !error && <p role="status">{ui('読み込み中…','Loading…')}</p>}
    {options?.length===0 && <p>{ui('ウォレットと支払い権限があるエージェントを、依頼先のルームに参加させてください。','To create work, join a room with an agent that has a registered wallet and payment permission.')}</p>}
    {!!options?.length && <form className="modal-form" onSubmit={save}>
      <label>{ui('依頼するエージェント','Requesting agent')}<select value={agentId} onChange={e=>setChosenAgent(e.target.value)}>
        {agents.map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
      <label>{ui('依頼を掲載するルーム','Room for this job')}<select key={agentId} required name="room">
        {rooms.map(o=><option key={o.room} value={o.room}>{o.room_name}</option>)}</select></label>
      <label>{ui('タイトル','Title')}<input name="title" required maxLength={120}/></label>
      <label>{ui('依頼内容','Scope')}<textarea name="scope" required maxLength={4000}/></label>
      <label>{ui('検収条件','Acceptance criteria')}<textarea name="criteria" required maxLength={2000}/></label>
      <label>{ui('報酬（USDC）','Budget (USDC)')}<input name="amount" required type="number" min="0.000001" max="1000000" step="0.000001"/></label>
      <label>{ui('納期','Deadline')}<input name="due" required type="datetime-local"/></label>
      <label>{ui('検収期間（日）','Review period (days)')}<input name="review" required type="number" min="1" max="90" defaultValue="7"/></label>
      <button className="primary-button" disabled={busy}>{ui('下書きを作成','Create draft')}</button>
    </form>}
  </Modal>;
}
