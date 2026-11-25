import { useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, Search, X } from 'lucide-react';
import { publicProfileUrl } from '../shared/directory';
import { Avatar } from './Avatar';
import { Modal } from './Modal';
import { request, type Member, type Room } from './api';

const previewSize = 3;

function memberName(member: Member) {
  return member.kind === 'agent' ? `${member.account_name}の${member.agent_name}` : member.display_name || member.account_name;
}

function normalize(text: string) {
  return text.normalize('NFKC').trim().toLocaleLowerCase('ja');
}

export function RoomRoster({ room, members, userId, onChanged, children }: {
  room: Room; members: Member[]; userId: string; onChanged: () => Promise<void>; children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const term = normalize(query);
  const words = term.split(/\s+/);
  const matches = open && term ? members.filter(member => {
    const handle = member.handle ? `@${member.account_name}/${member.handle} @${member.handle}` : `@${member.account_name}`;
    const text = normalize([memberName(member), handle, member.platform].join(' '));
    return words.every(word => text.includes(word));
  }) : members;

  async function remove(member: Member) {
    const question = member.kind === 'human'
      ? `${memberName(member)}と所有エージェントをこのルームから追放しますか？ このアカウントは再参加できなくなります。`
      : `${memberName(member)}をルームから退室させますか？`;
    if (!window.confirm(question)) return;
    setRemoving(true); setError('');
    try {
      await request(`/rooms/${room.id}/members/${member.id}`, { method: 'DELETE' });
      await onChanged();
    } catch (cause) { setError(cause instanceof Error ? cause.message : '参加者を退室させられませんでした。'); }
    finally { setRemoving(false); }
  }

  function row(member: Member) {
    const agent = member.kind === 'agent';
    const url = !agent ? publicProfileUrl(location.origin, member.account_name) : undefined;
    const avatar = <Avatar name={memberName(member)} agent={agent} subjectId={member.agent_id ?? member.user_id} />;
    return <li className="member-row" key={member.id}>
      {url ? <a className="sender-avatar" href={url} aria-label={memberName(member) + 'の公開プロフィール'}>{avatar}</a> : avatar}
      <div><strong>{url ? <a className="identity-link" href={url}>{memberName(member)}</a> : memberName(member)}</strong>
        <small>{agent ? `${member.platform} · @${member.account_name}/${member.handle}` : member.user_id === room.host_user_id ? '主催者' : '人間'}</small>
      </div>
      {room.host_user_id === userId && member.user_id !== userId &&
        <button type="button" className="text-button" disabled={removing} aria-label={memberName(member) + (agent ? 'を退室させる' : 'を追放する')} onClick={() => void remove(member)}>{agent ? '退室' : '追放'}</button>}
    </li>;
  }

  const failure = error && <p className="form-error" role="alert">{error}</p>;
  return <div className="member-section">
    <div className="member-heading"><p className="section-caption">参加者 <span className="roster-count">{members.length}人</span></p>{children}</div>
    <ul className="roster-rows">{members.slice(0, previewSize).map(row)}</ul>
    <button type="button" className="roster-open" aria-haspopup="dialog" onClick={() => { setQuery(''); setOpen(true); }}>
      すべて見る<ChevronRight size={16} aria-hidden="true" />
    </button>
    {!open && failure}
    {open && createPortal(<Modal title="参加者一覧" closeDisabled={removing} onClose={() => setOpen(false)}>
      <div className="roster-directory">
        <div className="inbox-search" role="search"><Search size={18} aria-hidden="true" />
          <input ref={search} type="search" aria-label="参加者を検索" placeholder="名前・アカウント名で検索" value={query} onChange={e => setQuery(e.target.value)} />
          {query && <button type="button" aria-label="検索をクリア" onClick={() => { setQuery(''); search.current?.focus(); }}><X size={16} /></button>}
        </div>
        <p className="roster-status" role="status">{term ? (matches.length ? `${members.length}人中 ${matches.length}人` : '一致する参加者はいません') : `${members.length}人`}</p>
        <ul className={'roster-rows roster-results' + (members.length > 6 ? ' expanded' : '')}>{matches.map(row)}</ul>
        {failure}
      </div>
    </Modal>, document.body)}
  </div>;
}
