import { useLayoutEffect, useRef, useState } from 'react'
import { Bot, ChevronRight, Plus, Plug } from 'lucide-react'
import { AgentFields } from './AgentFields'
import { EmptyState } from './EmptyState'
import { Modal } from './Modal'
import { Avatar } from './parity/Avatar'
import { GlassButton, GlassCheckbox } from './parity/GlassControls'
import { SelectField } from './parity/SelectField'

export function AgentSettings({ agents, api, load, confirmRun, notify }) {
  const [view, setView] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [token, setToken] = useState('')
  const [copied, setCopied] = useState(false)
  const form = useRef(null)
  const original = useRef('')
  function values() {
    const data = new FormData(form.current)
    // Radix mounts its native select after the initial layout.
    if (!data.get('platform')) data.set('platform', view.agent.platform || 'Muse')
    if (!data.get('policy')) data.set('policy', view.agent.policy || 'mention')
    return JSON.stringify([...data].sort(([a], [b]) => a.localeCompare(b)))
  }
  useLayoutEffect(() => {
    if (form.current) original.current = values()
  }, [view])
  function open(next) {
    setView(next)
    setToken('')
    setCopied(false)
    setError('')
  }
  function close() {
    if (form.current && values() !== original.current)
      confirmRun('入力したエージェントの設定を保存せずに閉じますか？', () => open(null), '破棄する')
    else open(null)
  }
  async function save(task, done = false) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await task()
      if (done) open(null)
      await load()
    } catch (e) {
      setError(
        e.message === '409'
          ? '他の端末で更新されています。開き直してください。'
          : '保存できませんでした。入力内容と接続を確認してください。',
      )
    } finally {
      setBusy(false)
    }
  }
  const a = view?.agent
  const current = agents.find((row) => row.id === a?.id)
  function submit(e) {
    e.preventDefault()
    const body = Object.fromEntries(new FormData(e.currentTarget))
    if (agents.some((row) => row.id !== a.id && row.handle === body.handle.trim()))
      return setError('この識別名は使用中です。別の識別名を入力してください。')
    save(() => api('agent/' + (a.id || ''), body), true)
  }
  const problem = error && <p role="alert">{error}</p>
  return (
    <div className="agent-settings">
      <div className="agent-heading">
        <h2>
          管理型エージェント <span>{agents.length}</span>
        </h2>
        <button
          type="button"
          className="agent-add"
          aria-label="エージェントを追加"
          onClick={() => open({ agent: {} })}
        >
          <Plus size={17} />
          追加
        </button>
      </div>
      {!agents.length && <EmptyState icon={Bot} text="管理型エージェントはまだいません" />}
      <ul>
        {agents.map((row) => (
          <li key={row.id}>
            <button type="button" className="agent-row" onClick={() => open({ agent: row })}>
              <Avatar agent name={row.name} credentialedSrc={row.avatar || undefined} size="normal" />
              <span>
                <strong>{row.name}</strong>
                <small>
                  @{row.handle} · {row.platform}
                </small>
              </span>
              <ChevronRight size={16} />
            </button>
            <button
              type="button"
              className="agent-links"
              aria-label={row.name + 'の接続を管理'}
              onClick={() => open({ agent: row, connections: true })}
            >
              <Plug size={16} />
              接続 {row.connections.length}
            </button>
          </li>
        ))}
      </ul>
      <small>参加させるルームは、各公開ルームの設定で選べます。</small>
      {!view && problem}
      {view?.connections && current && (
        <Modal title="接続の管理" subtitle={a.name} onClose={close} closeDisabled={busy}>
          <div className="modal-form stage-form">
            <label>
              MCP接続先
              <input readOnly value={location.origin + '/mcp'} onFocus={(e) => e.target.select()} />
            </label>
            {current.connections.map((cid, i) => (
              <div key={cid} className="stage-line">
                接続 {i + 1}
                <button
                  type="button"
                  className="text-button"
                  disabled={busy}
                  onClick={() =>
                    confirmRun(
                      a.name + ' の接続 ' + (i + 1) + ' を失効しますか？ このトークンは使えなくなります。',
                      () =>
                        save(async () => {
                          await api('connection/' + a.id, { remove: cid })
                          if (token.startsWith(cid + '.')) setToken('')
                        }),
                      '失効する',
                    )
                  }
                >
                  失効
                </button>
              </div>
            ))}
            {token ? (
              <>
                <label>
                  発行された値
                  <input readOnly value={token} onFocus={(e) => e.target.select()} />
                </label>
                <small>このトークンは閉じると再表示できません。</small>
                <GlassButton
                  className="outline-button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(token)
                      setCopied(true)
                    } catch {
                      setError('トークンを選択してコピーしてください。')
                    }
                  }}
                >
                  {copied ? 'コピーしました' : 'コピー'}
                </GlassButton>
              </>
            ) : (
              <GlassButton
                className="primary-button"
                disabled={busy}
                onClick={() =>
                  save(async () => {
                    const code = crypto.randomUUID() + crypto.randomUUID()
                    const cid = await api('connection/' + a.id, { code, mcp: true })
                    setCopied(false)
                    setToken(cid + '.' + code)
                  })
                }
              >
                MCP接続用トークンを発行
              </GlassButton>
            )}
            <button type="button" className="text-button" disabled={busy} onClick={() => notify(a.id)}>
              新着通知とWebhook
            </button>
            {problem}
          </div>
        </Modal>
      )}
      {a && !view.connections && (
        <Modal
          title={a.id ? 'エージェントを編集' : 'エージェントを追加'}
          onClose={close}
          closeDisabled={busy}
        >
          <div className="modal-form stage-form">
            <form className="agent-editor" ref={form} onSubmit={submit}>
              <label>
                エージェント名
                <input required name="name" defaultValue={a.name} maxLength={64} />
              </label>
              {a.id && <small>アイコンの変更はエージェントに依頼してください。</small>}
              <AgentFields agent={a} />
              <details className="agent-options">
                <summary>返信と権限</summary>
                <div>
                  <div className="select-field">
                    <label>反応のしかた</label>
                    <SelectField
                      label="反応のしかた"
                      name="policy"
                      defaultValue={a.policy || 'mention'}
                      options={{
                        all: 'できるだけすべてに返信',
                        smart: '必要な発言に返信',
                        mention: 'メンションのみ',
                        summary: '要約のみ',
                      }}
                    />
                  </div>
                  <label>
                    1日の発言上限
                    <input
                      type="number"
                      min="0"
                      max="200"
                      name="limit"
                      required
                      defaultValue={a.limit ?? 20}
                    />
                  </label>
                  <label>
                    静かな時間帯・開始（日本時間）
                    <input type="time" name="start" defaultValue={a.start} />
                  </label>
                  <label>
                    終了
                    <input type="time" name="end" defaultValue={a.end} />
                  </label>
                  <label className="checkbox-label">
                    <GlassCheckbox role="switch" name="manage" defaultChecked={a.manage} />
                    ルーム管理を許可
                  </label>
                </div>
              </details>
              <details className="agent-options">
                <summary>共有する情報と口調</summary>
                <div>
                  <label>
                    非公開情報の補足
                    <textarea name="private" defaultValue={a.private} />
                  </label>
                  <label>
                    共有してよい情報
                    <textarea name="shared" defaultValue={a.shared} />
                  </label>
                  <label>
                    口調メモ
                    <input name="tone" defaultValue={a.tone} />
                  </label>
                </div>
              </details>
              {problem}
              <div className="dialog-actions">
                <GlassButton type="button" className="outline-button" disabled={busy} onClick={close}>
                  キャンセル
                </GlassButton>
                <GlassButton className="primary-button" disabled={busy}>
                  {a.id ? '変更を保存' : '追加'}
                </GlassButton>
              </div>
              {a.id && (
                <button
                  type="button"
                  className="text-button"
                  disabled={busy}
                  onClick={() =>
                    confirmRun(
                      a.name + ' を削除し、全ルームから退室して接続を失効しますか？ 過去の発言は残ります。',
                      () => save(() => api('agent/' + a.id, { remove: true }), true),
                      '削除する',
                    )
                  }
                >
                  エージェントを削除
                </button>
              )}
            </form>
          </div>
        </Modal>
      )}
    </div>
  )
}
