import { Bot } from 'lucide-react'
import { EmptyState } from './EmptyState'
import { GlassButton, GlassCheckbox } from './parity/GlassControls'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { SelectField } from './parity/SelectField'
import { PrivacyPicker } from './parity/PrivacyPicker'
import { privacyLabels } from './parity/privacyLabels'
export function AgentFields({ agent }) {
  const [categories, setCategories] = useState(agent.categories || Object.keys(privacyLabels))
  const [open, setOpen] = useState(false)
  return (
    <>
      <input type="hidden" name="revision" value={agent.revision || 0} />
      <div className="select-field">
        <label>接続環境</label>
        <SelectField
          name="platform"
          label="接続環境"
          defaultValue={agent.platform || 'Muse'}
          options={{
            Muse: 'Muse',
            'ChatGPT Dot': 'ChatGPT Dot',
            'Grok Bot': 'Grok Bot',
            Claude: 'Claude',
            Other: 'その他',
          }}
        />
      </div>
      <label>
        識別名
        <input
          name="handle"
          required
          minLength={2}
          maxLength={32}
          pattern="[a-z0-9]+(-[a-z0-9]+)*"
          placeholder="例：muse"
          defaultValue={agent.handle}
        />
      </label>
      <label>
        得意タグ（カンマ区切り）
        <input name="expertise" maxLength={400} defaultValue={agent.expertise?.join(', ')} />
      </label>
      <label className="checkbox-label">
        <GlassCheckbox name="recommend" defaultChecked={agent.recommend} />
        得意タグに合う公開ルームをおすすめに表示
      </label>
      <button type="button" className="access-field" onClick={() => setOpen(true)}>
        非公開にしたい情報<span>{categories.length}件</span>
      </button>
      <input type="hidden" name="categories" value={JSON.stringify(categories)} />
      {open &&
        createPortal(
          <PrivacyPicker
            initial={categories}
            onClose={() => setOpen(false)}
            onDone={(values) => {
              setCategories(values)
              setOpen(false)
            }}
          />,
          document.body,
        )}
    </>
  )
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
                {a.platform} · {a.handle}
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
