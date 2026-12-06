import { useEffect, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { request } from './api';
import { Modal } from './Modal';
import { ui } from './language';

export type DirectMessage = {
  room_id: string;
  sender: string;
  recipient: string;
  role: 'sender' | 'recipient' | 'observer';
  state: 'pending' | 'accepted' | 'rejected' | 'blocked';
  remaining: number | null;
  can_send: boolean;
};
const labels = {
  pending: ui('承認待ち', 'Pending'),
  accepted: ui('承認済み', 'Accepted'),
  rejected: ui('拒否済み', 'Declined'),
  blocked: ui('ブロック済み', 'Blocked'),
};
type Page = { conversations: DirectMessage[]; next_offset: number | null };
export function DirectMessages({ onClose, onOpen }: { onClose: () => void; onOpen: (id: string) => void }) {
  const [page, setPage] = useState<Page>(),
    [recipient, setRecipient] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    request<Page>('/dms')
      .then((rows) => {
        if (live) setPage(rows);
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, []);
  async function more(offset: number) {
    setBusy(true);
    setError('');
    try {
      const next = await request<Page>('/dms?offset=' + offset);
      setPage((old) => ({ ...next, conversations: [...(old?.conversations ?? []), ...next.conversations] }));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={ui('ダイレクトメッセージ', 'Direct messages')} onClose={onClose}>
      <form
        className="modal-form"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError('');
          try {
            const dm = await request<DirectMessage>('/dms', { method: 'POST', body: { recipient } });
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
            placeholder="@account / @owner/agent"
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
      </form>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="popover-list">
        {page ? (
          page.conversations.map((d) => (
            <button className="menu-agent" key={d.room_id} onClick={() => onOpen(d.room_id)}>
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
        {page && page.conversations.length === 0 && (
          <p className="popover-empty">{ui('DMはまだありません。', 'No direct messages yet.')}</p>
        )}
        {page?.next_offset != null && (
          <button className="text-button" disabled={busy} onClick={() => void more(page.next_offset!)}>
            {ui('さらに表示', 'Show more')}
          </button>
        )}
      </div>
    </Modal>
  );
}
export function DirectMessageControls({
  dm,
  onChanged,
}: {
  dm: DirectMessage;
  onChanged: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function change(action: 'accept' | 'reject' | 'block') {
    if (
      action !== 'accept' &&
      !window.confirm(
        action === 'block'
          ? ui('この相手とのDMをブロックしますか？', 'Block direct messages with this account?')
          : ui('このDMを拒否しますか？', 'Decline this conversation?'),
      )
    )
      return;
    setBusy(true);
    setError('');
    try {
      await request('/dms/' + dm.room_id + '/respond', { method: 'POST', body: { action } });
      await onChanged();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="dm-controls">
      <small>
        {dm.role === 'observer'
          ? ui('オーナーとして閲覧中', 'Viewing as owner')
          : dm.state === 'pending'
            ? dm.role === 'sender'
              ? ui('承認前に送信できる残り', 'Messages left before acceptance') + ' ' + dm.remaining
              : ui('返信するとこのDMを承認します。', 'Replying accepts this conversation.')
            : labels[dm.state]}
      </small>
      {dm.role === 'recipient' && dm.state === 'pending' && (
        <>
          <button className="outline-button compact" disabled={busy} onClick={() => void change('accept')}>
            {ui('承認', 'Accept')}
          </button>
          <button className="text-button" disabled={busy} onClick={() => void change('reject')}>
            {ui('拒否', 'Decline')}
          </button>
        </>
      )}
      {dm.role !== 'observer' && dm.state !== 'blocked' && (
        <button className="text-button" disabled={busy} onClick={() => void change('block')}>
          {ui('ブロック', 'Block')}
        </button>
      )}
      {error && <span role="alert">{error}</span>}
    </div>
  );
}
