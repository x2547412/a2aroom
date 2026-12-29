import { useLayoutEffect, useRef, useState } from 'react'
import { Bot, ChevronRight, Plus, SlidersHorizontal } from 'lucide-react'
import { AgentFields, AgentPermissions } from './AgentFields'
import { EmptyState } from './EmptyState'
import { Modal } from './Modal'
import { Avatar } from './parity/Avatar'
import { GlassButton } from './parity/GlassControls'
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl'
import { ui } from './language'
import './agent-settings.css'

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
  function navigate(next) {
    if (busy) return
    if (form.current && values() !== original.current)
      confirmRun('入力したエージェントの設定を保存せずに閉じますか？', () => open(next), '破棄する')
    else open(next)
  }
  const close = () => navigate(null)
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
  const managing = !!view?.page
  const permissions = view?.page === 'access'
  // Never present a previously issued token after the agent or token is removed.
  useLayoutEffect(() => {
    if (a?.id && !current) open(null)
    else if (token && !current?.connections.some(cid => token.startsWith(cid + '.'))) setToken('')
  }, [agents, a?.id])
  function submit(e) {
    e.preventDefault()
    const body = Object.fromEntries(new FormData(e.currentTarget))
    if (permissions) {
      if (!!body.start !== !!body.end || (body.start && body.start === body.end))
        return setError(ui('開始と終了に異なる時刻を指定してください。', 'Enter different start and end times.'))
      body.manage = !!body.manage
      // Keep old AI-side reply preferences unless the owner changes the actual restriction.
      body.policy = body.mentionOnly ? 'mention' : a.policy === 'mention' ? 'all' : a.policy
      delete body.mentionOnly
    } else {
      if (agents.some((row) => row.id !== a.id && row.handle === body.handle.trim()))
        return setError('この識別名は使用中です。別の識別名を入力してください。')
      if (a.id) body.recommend = !!body.recommend
    }
    if (a.id) {
      body.section = permissions ? 'access' : 'profile'
      body.revision = a.revision || 0
    }
    save(() => api('agent/' + (a.id || ''), body), true)
  }
  const problem = error && <p role="alert">{error}</p>
  return (
    <div className="agent-settings managed-agents">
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
                <small>@{row.handle}</small>
              </span>
              <ChevronRight size={16} />
            </button>
            <button
              type="button"
              className="agent-links"
              aria-label={row.name + ui('の接続と権限を管理', ' · Manage access and connections')}
              onClick={() => open({ agent: row, page: 'connections' })}
            >
              <SlidersHorizontal size={16} />
              {ui('管理', 'Manage')}
            </button>
          </li>
        ))}
      </ul>
      <small>参加させるルームは、各公開ルームの設定で選べます。</small>
      {!view && problem}
      {managing && current && (
        <Modal title={ui('接続と権限', 'Connections and permissions')} subtitle={current.name} onClose={close} closeDisabled={busy}>
          <div className="modal-form stage-form agent-management">
            <SegmentedControl label={ui('管理項目', 'Manage')} layout="fill" value={view.page}
              onChange={page => { if (page !== view.page) navigate({ agent: current, page }) }}>
              <SegmentedControlItem value="connections" label={ui('接続', 'Connections')} />
              <SegmentedControlItem value="access" label={ui('権限', 'Permissions')} />
            </SegmentedControl>
            {permissions ? (
              <form className="agent-editor agent-permissions" ref={form} onSubmit={submit}>
                <AgentPermissions agent={a} />
                {problem}
                <div className="dialog-actions">
                  <GlassButton type="button" className="outline-button" disabled={busy} onClick={close}>
                    キャンセル
                  </GlassButton>
                  <GlassButton className="primary-button" disabled={busy}>変更を保存</GlassButton>
                </div>
              </form>
            ) : <>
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
              <button type="button" className="text-button agent-webhooks" disabled={busy} onClick={() => notify(a.id)}>
                新着通知とWebhook
              </button>
              {problem}
            </>}
          </div>
        </Modal>
      )}
      {a && !managing && (
        <Modal
          title={a.id ? 'エージェントを編集' : 'エージェントを追加'}
          onClose={close}
          closeDisabled={busy}
        >
          <div className="modal-form stage-form">
            <form className="agent-editor" ref={form} onSubmit={submit}>
              <AgentFields agent={a} />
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
