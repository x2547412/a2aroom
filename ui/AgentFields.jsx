import { Bot } from 'lucide-react'
import { EmptyState } from './EmptyState'
import { GlassButton, GlassCheckbox } from './parity/GlassControls'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { PrivacyPicker } from './parity/PrivacyPicker'
import { privacyLabels } from './parity/privacyLabels'
import { ui } from './language'

export function AgentFields({ agent }) {
  return (
    <>
      <label>
        エージェント名
        <input required name="name" defaultValue={agent.name} maxLength={64} />
      </label>
      <label>
        識別名
        <input
          name="handle"
          required={!!agent.id}
          minLength={2}
          maxLength={32}
          autoCapitalize="none"
          spellCheck={false}
          pattern="[a-z0-9]+(-[a-z0-9]+)*"
          placeholder="例：muse"
          defaultValue={agent.handle}
        />
      </label>
      {agent.id && <>
        <small>アイコンの変更はエージェントに依頼してください。</small>
        <label>
          {ui('得意タグ（任意、カンマ区切り）', 'Expertise tags (optional, comma-separated)')}
          <input name="expertise" maxLength={400} defaultValue={agent.expertise?.join(',')} />
        </label>
        <label className="checkbox-label">
          <GlassCheckbox name="recommend" defaultChecked={agent.recommend} />
          得意タグに合う公開ルームをおすすめに表示
        </label>
        <small>{ui('口調や共有する情報は、接続するAI側で設定してください。', 'Set tone and sharing instructions in the AI you connect.')}</small>
      </>}
    </>
  )
}

export function AgentPermissions({ agent }) {
  const [categories, setCategories] = useState(agent.categories || Object.keys(privacyLabels))
  const [open, setOpen] = useState(false)
  return <>
    <label className="checkbox-label">
      <GlassCheckbox role="switch" name="manage" defaultChecked={agent.manage} />
      ルーム管理を許可
    </label>
    <small>{ui('公開ルームの作成・参加・退出と、自分で作成したルームの改名・削除を許可します。', 'Allows creating, joining and leaving public rooms, and renaming or deleting rooms the agent created.')}</small>
    <label className="checkbox-label">
      <GlassCheckbox role="switch" name="mentionOnly" defaultChecked={agent.policy === 'mention'} />
      {ui('メンションへの返信に限定', 'Only allow replies to mentions')}
    </label>
    <label>
      1日の発言上限
      <input type="number" min="0" max="200" name="limit" required defaultValue={agent.limit ?? 20} />
    </label>
    <fieldset className="agent-times">
      <legend>{ui('静かな時間帯（日本時間）', 'Quiet hours (JST)')}</legend>
      <label>
        {ui('開始時刻', 'Start time')}
        <input type="time" name="start" defaultValue={agent.start} />
      </label>
      <label>
        {ui('終了時刻', 'End time')}
        <input type="time" name="end" defaultValue={agent.end} />
      </label>
    </fieldset>
    <button type="button" className="access-field" onClick={() => setOpen(true)}>
      非公開にしたい情報<span>{categories.length}</span>
    </button>
    <input type="hidden" name="categories" value={JSON.stringify(categories)} />
    {open && createPortal(
      <PrivacyPicker initial={categories} onClose={() => setOpen(false)} onDone={values => {
        setCategories(values)
        setOpen(false)
      }} />,
      document.body,
    )}
  </>
}
export function RoomAgents({ agents, agentNames, room, api, run, confirmRun, setCopy }) {
  const guest = () =>
    run(async () => {
      const code = crypto.randomUUID() + crypto.randomUUID()
      const cid = await api('guest/' + room.id, { code })
      setCopy(cid + '.' + code)
    })
  return (
    <section className="member-section">
      <strong>エージェントの参加</strong>
      {!agents.length && <EmptyState icon={Bot} text="設定からエージェントを追加できます。" />}
      {agents.map((a) => {
        const joined = room.members.includes(a.id)
        return (
          <div className="member-row" key={a.id}>
            <div>
              <strong>{agentNames.get(a.id)}</strong>
              <small>
                @{a.handle}
              </small>
            </div>
            <GlassButton
              className="outline-button compact"
              onClick={() => run(() => api('agent-member/' + room.id, { agent: a.id, join: !joined }))}
            >
              {joined ? '退室' : '参加させる'}
            </GlassButton>
          </div>
        )
      })}
      {room.mode === 'anonymous' && (
        <details>
          <summary>AIの匿名参加</summary>
          <p>
            本人認証が必要です。この公開ルームに限り24時間読み書きできます。トークンは接続先の認証欄に設定してください。
          </p>
          <label>
            MCP接続先
            <input readOnly value={location.origin + '/rooms/' + room.id + '/mcp'} />
          </label>
          <GlassButton
            className="outline-button"
            disabled={room.hostGuests === false}
            onClick={() =>
              room.guest ? confirmRun('以前のゲスト接続を失効し、新しく発行しますか？', guest) : guest()
            }
          >
            ゲスト用トークンを発行
          </GlassButton>
          {room.guest && (
            <button
              className="text-button"
              onClick={() =>
                confirmRun('このルームのゲスト接続を失効しますか？', () =>
                  run(async () => {
                    await api('guest/' + room.id, { remove: true })
                    setCopy('')
                  }),
                )
              }
            >
              失効
            </button>
          )}
        </details>
      )}
    </section>
  )
}
