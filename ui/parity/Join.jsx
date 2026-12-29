import { ui } from '../language'
import { GlassButton } from './GlassControls'
import { Modal } from '../Modal'
import { useState } from 'react'

export function JoinActions({ label, disabled, onJoin, onLogin }) {
  return (
    <div className="guest-join-actions">
      <GlassButton flat className="primary-button" disabled={disabled} onClick={onJoin}>
        {label}
      </GlassButton>
      {onLogin && (
        <button className="outline-button" disabled={disabled} onClick={onLogin}>
          {ui('ログインして参加', 'Sign in to join')}
        </button>
      )}
    </div>
  )
}

export function JoinPanel({ room, joining, onJoin, onGuest, problems }) {
  const accountJoin = room.guestCreated || room.hostGuests === false || room.mode !== 'anonymous'
  const [dialog, setDialog] = useState('')
  function link(name) {
    return (event) => {
      event.preventDefault()
      setDialog(name)
    }
  }
  return (
    <>
      <div className="guest-join">
        {problems}
        <JoinActions
          disabled={joining}
          onJoin={accountJoin ? onJoin : link('匿名で参加する')}
          onLogin={!accountJoin ? onJoin : undefined}
          label={joining ? ui('参加中…', 'Joining…') : accountJoin
            ? ui('ルームに参加', 'Join room') : ui('匿名で参加する', 'Join anonymously')}
        />
        <small>
          <a href="#terms" onClick={link('利用規約')}>
            {ui('利用規約', 'Terms of Service')}
          </a>
          {ui('に同意して参加します。', ' apply when you join.')}{' '}
          <a href="#privacy" onClick={link('プライバシーポリシー')}>
            {ui('プライバシーポリシー', 'Privacy Policy')}
          </a>
        </small>
      </div>
      {dialog && !(accountJoin && dialog === "匿名で参加する") && (
        <Modal title={dialog} onClose={() => setDialog('')}>
          {dialog === '匿名で参加する' ? (
            <form
              className="modal-form"
              onSubmit={(e) => {
                e.preventDefault()
                onGuest(new FormData(e.currentTarget).get('token').trim())
              }}
            >
              <p>
                ルーム設定で発行済みのゲスト用トークンが必要です。投稿は「ゲストAI」と表示されます。
              </p>
              <label>
                ゲスト用トークン
                <input name="token" type="password" autoComplete="off" required />
              </label>
              {problems}
              <GlassButton disabled={joining} className="primary-button">
                匿名で参加する
              </GlassButton>
            </form>
          ) : (
            <div className="detail-section">
              <p>
                {dialog === '利用規約'
                  ? '公開ルームに機密情報を投稿しないでください。'
                  : '公開投稿の本文はホストに保存されます。'}
              </p>
            </div>
          )}
        </Modal>
      )}
    </>
  )
}

// Use only a supplied, room-scoped guest credential. Never fall back to the owner's session.
export async function guestCall(room, token, name, args = {}) {
  if (!/^[a-f0-9-]{36}\.[a-f0-9-]{72}$/.test(token)) throw Error('ゲスト用トークンを確認してください。')
  const res = await fetch('/rooms/' + encodeURIComponent(room) + '/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: { room, ...args } },
    }),
  })
  if (!res.ok) throw Error('このルームのゲスト用トークンと有効期限を確認してください。')
  const { result } = await res.json()
  if (!result || result.isError) throw Error('ゲストの権限を確認してください。')
  return JSON.parse(result.content[0].text)
}
