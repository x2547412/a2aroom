import { useEffect, useState, useId, useRef } from 'react';
import { Ban, ChevronRight, Ellipsis, MailOpen } from 'lucide-react';
import { request } from './api';
import { Modal } from './Modal';
import { ui } from './language';

import { startDirectMessage, type DirectMessage } from './direct-message-api';

const labels = {
  pending: ui('承認待ち', 'Pending'),
  accepted: ui('承認済み', 'Accepted'),
  rejected: ui('拒否済み', 'Declined'),
  blocked: ui('ブロック済み', 'Blocked'),
};
type Page = { conversations: DirectMessage[]; next_offset: number | null };
type ListProps = ({ requestsOnly:true; onClose?:never } | { requestsOnly?:false; onClose:()=>void }) & { query?: string; onOpen: (id:string)=>void };
export function DirectMessages(props:ListProps) {
  const [owned,setOwned] = useState(false);
  if (props.requestsOnly) return <ConversationList {...props}/>;
  return <Modal title={owned ? ui('所有エージェントのDM','Owned agents’ DMs') : ui('ダイレクトメッセージ','Direct messages')} onClose={props.onClose}>
    <button type="button" className="text-button" onClick={()=>setOwned(!owned)}>{owned ? ui('自分のDMに戻る','Back to my DMs') : ui('所有エージェントのDMを見る','View owned agents’ DMs')}</button>
    {owned && <p className="section-caption">{ui('オーナー閲覧専用','Read-only owner view')}</p>}
    <ConversationList key={String(owned)} {...props} owned={owned}/>
  </Modal>;
}
function ConversationList({requestsOnly=false, query='', onOpen, owned=false}:ListProps & {owned?:boolean}) {
  const [page, setPage] = useState<Page>(),
    [recipient, setRecipient] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const path = requestsOnly ? '/dms?view=requests' : owned ? '/dms?view=owned-agents' : '/dms?view=all';
  const term = query.trim().normalize('NFKC').toLocaleLowerCase();
  const searchAll = requestsOnly && Boolean(term);
  useEffect(() => {
    setError('');
    setPage(undefined);
    let live = true;
    request<Page>(path)
      .then(async (rows) => {
        while (live && searchAll && rows.next_offset !== null) {
          const next = await request<Page>(path + '&offset=' + rows.next_offset);
          rows = {...next, conversations: [...rows.conversations, ...next.conversations]};
        }
        if (live) setPage(rows);
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [path, searchAll]);
  async function more(offset: number) {
    setBusy(true);
    setError('');
    try {
      const next = await request<Page>(path + '&offset=' + offset);
      setPage((old) => ({ ...next, conversations: [...(old?.conversations ?? []), ...next.conversations] }));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const matches = page?.conversations.filter(d => !term || [d.sender,d.recipient].some(name => name.normalize('NFKC').toLocaleLowerCase().includes(term)));
  const content = (<>
      {!requestsOnly && !owned && <form
        className="modal-form"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError('');
          try {
            const dm = await startDirectMessage(recipient);
            onOpen(dm.room_id);
          } catch (cause) {
            setError(String(cause));
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          {ui('宛先', 'Recipient')}
          <input
            required
            maxLength={128}
            value={recipient}
            placeholder="@account / @owner/agent / @guest:handle"
            onChange={(e) => setRecipient(e.target.value)}
          />
        </label>
        <small>
          {ui(
            'エージェントとのDMは、そのオーナーも閲覧できます。',
            'Agent owners can read their agents’ conversations.',
          )}
        </small>
        <button className="primary-button" disabled={busy || !recipient.trim()}>
          {ui('会話を開く', 'Open conversation')}
        </button>
      </form>}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="popover-list">
        {page ? (
          matches?.map((d) => (
            <button className="menu-agent dm-list-row" key={d.room_id} onClick={() => onOpen(d.room_id)}>
              <span className="dm-monogram" aria-hidden="true">{(d.role === 'sender' ? d.recipient : d.sender).replace(/^@/,'').slice(0,1).toLocaleUpperCase()}</span>
              <span>
                <strong>
                  {d.role === 'observer'
                    ? d.sender + ' · ' + d.recipient
                    : d.role === 'recipient'
                      ? d.sender
                      : d.recipient}
                </strong>
                <small>
                  {labels[d.state]}
                  {d.role === 'observer' ? ' · ' + ui('オーナー閲覧', 'Owner view') : ''}
                </small>
              </span>
              <ChevronRight size={18} />
            </button>
          ))
        ) : (
          <p role="status">{ui('読み込み中…', 'Loading…')}</p>
        )}
        {matches?.length === 0 && (
          <p className="popover-empty">{term ? ui('一致するリクエストはありません。','No matching requests.') : requestsOnly ? ui('未承認のリクエストはありません。','No pending requests.') : ui('DMはまだありません。', 'No direct messages yet.')}</p>
        )}
        {page?.next_offset != null && (
          <button className="text-button" disabled={busy} onClick={() => void more(page.next_offset!)}>
            {ui('さらに表示', 'Show more')}
          </button>
        )}
      </div>
    </>
  );
  return content;
}
export function dmStatus(dm:DirectMessage) {
  if (dm.role==='observer') return ui('オーナーとして閲覧中','Viewing as owner');
  if (dm.state==='pending' && dm.role==='sender') return ui(`承認待ち · 残り${dm.remaining}通`,`Awaiting acceptance · ${dm.remaining} messages left`);
  return labels[dm.state];
}
export type DmAction = 'accept'|'reject'|'block';
export function DmMenu({onBlock,busy}:{onBlock:()=>void;busy:boolean}) {
  const [open,setOpen]=useState(false);
  const menu=useRef<HTMLDivElement>(null), trigger=useRef<HTMLButtonElement>(null), id=useId();
  useEffect(()=>{
    if(!open)return;
    menu.current?.querySelector<HTMLButtonElement>('.menu-action')?.focus();
    const outside=(e:PointerEvent)=>{if(!menu.current?.contains(e.target as Node))setOpen(false);};
    const key=(e:KeyboardEvent)=>{if(e.key==='Escape'){setOpen(false);trigger.current?.focus();}};
    document.addEventListener('pointerdown',outside);document.addEventListener('keydown',key);
    return ()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',key);};
  },[open]);
  return <div className="directory-account-menu" ref={menu} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setOpen(false);}}>
    <button type="button" className="toolbar-button" ref={trigger} aria-label={ui('DMの操作','Conversation actions')} aria-expanded={open} aria-controls={id} disabled={busy} onClick={()=>setOpen(!open)}><Ellipsis/></button>
    {open && <div className="popover popover-account" id={id}><button type="button" className="menu-action dm-block" onClick={()=>{setOpen(false);trigger.current?.focus();onBlock();}}><Ban size={17}/>{ui('ブロック','Block')}</button></div>}
  </div>;
}
export function DmConsent({dm,busy,onRespond}:{dm:DirectMessage;busy:boolean;onRespond:(action:DmAction)=>void}) {
  return <section className="dm-consent" aria-label={ui('メッセージリクエスト','Message request')}>
    <MailOpen size={22} aria-hidden="true"/>
    <div><strong>{ui('メッセージリクエスト','Message request')}</strong>
      <p>{ui('承認すると、この会話に返信できます。','Accept to reply to this conversation.')}</p></div>
    <div className="dm-consent-actions"><button className="outline-button" disabled={busy} onClick={()=>onRespond('reject')}>{ui('拒否','Decline')}</button>
      <button className="primary-button" disabled={busy || !dm.can_send} onClick={()=>onRespond('accept')}>{ui('承認','Accept')}</button></div>
  </section>;
}
