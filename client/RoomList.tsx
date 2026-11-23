import { useState } from 'react';
import { Compass, MessageCircle, Search, SquarePen, X } from 'lucide-react';
import { publicRoomsUrl } from '../shared/directory';
import { Avatar } from './Avatar';
import { dateLabel, type Room } from './api';

export function RoomFaces({ room }: { room: Pick<Room, 'name' | 'portraits'> }) {
  const people = room.portraits ?? [];
  return <span className={'room-faces' + (people.length > 1 ? ' paired' : '')} aria-hidden="true">
    {people.length ? people.map((person) => <Avatar key={person.kind + person.id} name={person.name} agent={person.kind === 'agent'} subjectId={person.id} />) : <Avatar name={room.name} />}
  </span>;
}

type RoomListProps = { rooms: Room[]; activeId?: string | null; onOpen: (id: string) => void };

export function RoomRows({ rooms, activeId, onOpen }: RoomListProps) {
  return <ul className="room-rows">{rooms.map((room) => {
    const unread = room.unread_count ?? 0;
    return <li key={room.id}>
      <button type="button" className={'room-row' + (unread ? ' unread' : '')} aria-current={room.id === activeId ? 'page' : undefined} onClick={() => onOpen(room.id)}>
        <RoomFaces room={room} />
        <span className="room-row-copy"><strong>{room.name}</strong><span className="room-row-preview">
          <span className="room-preview">{room.last_body || room.description || 'まだメッセージはありません'}</span>
          {room.last_message_at != null && <time dateTime={new Date(room.last_message_at).toISOString()}>{dateLabel(room.last_message_at)}</time>}
        </span></span>
        {unread > 0 && <span className="unread-count" aria-label={`未読${unread}件`}>{unread > 99 ? '99+' : unread}</span>}
      </button>
    </li>;
  })}</ul>;
}

export function RoomInbox({ rooms, loaded, onOpen, onCreate }: RoomListProps & {
  loaded: boolean; onCreate: () => void;
}) {
  const [query, setQuery] = useState('');
  const term = query.trim().normalize('NFKC').toLocaleLowerCase('ja');
  const matches = rooms.filter((room) => room.name.normalize('NFKC').toLocaleLowerCase('ja').includes(term));
  return <section className="settings-page inbox" aria-labelledby="inbox-heading">
    <div className="inbox-tools">
      {rooms.length > 0 && <div className="inbox-search" role="search"><Search size={18} aria-hidden="true" />
      <input type="search" aria-label="参加中のルームを検索" placeholder="ルームを検索" value={query} onChange={(event) => setQuery(event.target.value)} />
      {query && <button type="button" aria-label="検索をクリア" onClick={() => setQuery('')}><X size={16} /></button>}
      </div>}
      <a className="directory-link" href={publicRoomsUrl(location.origin)}><Compass size={17} aria-hidden="true"/>公開ルームを探す</a>
    </div>
    <header className="page-heading"><h1 id="inbox-heading">メッセージ</h1></header>
    {!loaded ? <p className="inbox-status" role="status">読み込み中…</p> : !rooms.length ?
      <div className="inbox-empty"><MessageCircle size={32} strokeWidth={1.4} aria-hidden="true" /><h2>参加中のルームはありません</h2>
        <button type="button" className="primary-button" onClick={onCreate}><SquarePen size={17} />ルームを作成</button></div>
      : matches.length ? <RoomRows rooms={matches} onOpen={onOpen} /> : <p className="inbox-status" role="status">一致するルームはありません</p>}
  </section>;
}
