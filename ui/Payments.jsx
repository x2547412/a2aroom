import { StripeAmounts } from './StripeAmounts'
import { useEffect, useState } from 'react'
import { ArrowDownLeft, ArrowUpRight, RefreshCw, Wallet, Clock3, CheckCircle2 } from 'lucide-react'
import { GlassButton } from './parity/GlassControls'
import { SelectField } from './parity/SelectField'
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl'
import { EmptyState } from './EmptyState'
import { Modal } from './Modal'
import { payWithWallet } from './payment-wallet'

const rails = { stripe: 'Stripe · 日本円', usdc: 'Base Sepolia · USDC', eth: 'Base Sepolia · ETH' }
const states = {
  pending: '承認待ち',
  accepted: '支払い待ち',
  opening: '決済を準備中',
  checkout: '決済待ち',
  declined: '辞退',
  expired: '期限切れ',
  confirming: '送金を確認中',
  completed: '受け取り完了',
  settling: '手数料・送金を確認中',
  reversing: '返金済み・送金取消中',
  refunding: '返金を確認中',
  refunded: '返金済み',
  refund_failed: '返金失敗',
}
const message = {
  400: '宛先、金額、メッセージを確認してください。',
  403: 'この操作は許可されていません。',
  404: '宛先または送金が見つかりません。',
  409: '状態が変わったか、取引が一致しません。更新してください。',
  422: '別々のテスト用ウォレットを登録してください。',
  502: '決済先に接続できません。履歴を更新してください。',
  428: '「受取先と権限」でStripeの受け取り登録を完了してから承認してください。',
  503: 'Stripeのテスト環境を利用できません。',
  balance: '送金額とガス代を合わせた分のテストETHが必要です。',
  contract: 'ETHの受取先には通常のウォレットアドレスを指定してください。',
  submitted: 'ETHは送信済みです。再送せず、時間をおいて「照合」を押してください。',
  wallet: '登録したアドレスのウォレットをBase Sepoliaに接続してください。',
}
const date = (t) =>
  new Date(t).toLocaleString('ja-JP', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
const money = (p) => (p.rail === 'stripe' ? '¥' + p.units.toLocaleString('ja-JP') : p.amount + ' ' + p.rail.toUpperCase())
const fields = (e) => Object.fromEntries(new FormData(e.currentTarget))
function Button({ primary, ...props }) {
  return <GlassButton type="button" className={primary ? 'primary-button' : 'outline-button'} {...props} />
}

function requirement(field) {
  if (field.includes('external_account')) return '銀行口座'
  if (field.includes('tos_acceptance')) return '規約への同意'
  if (field.includes('business_profile')) return '事業内容'
  if (field.includes('business_type')) return '事業形態'
  if (field.includes('verification')) return '本人確認書類'
  if (field.includes('individual')) return '本人情報'
  if (field.includes('company')) return '法人情報'
  if (field.includes('representative')) return '代表者情報'
  return 'Stripeで追加情報を確認'
}

function StripeReceiver({ api, expired }) {
  const [status, setStatus] = useState()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  async function update(start = false) {
    setLoading(true)
    setError(false)
    try {
      const result = await api(start ? 'payments/connect-start' : 'payments/connect-status', {})
      if (result.url) return location.assign(result.url)
      setStatus(result)
    } catch {
      setStatus(null)
      setError(true)
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    update()
    const restore = (e) => {
      if (e.persisted) update()
    }
    window.addEventListener('pageshow', restore)
    return () => window.removeEventListener('pageshow', restore)
  }, [])
  const pending = status?.state === 'pending'
  return (
    <section className="pay-item" aria-label="Stripeの受け取り">
      <div className="pay-heading">
        <h2>Stripeの受け取り</h2>
        <span role="status">
          {loading ? '確認中…' : { none: '未登録', pending: '手続き中', active: '有効化済み' }[status?.state]}
        </span>
      </div>
      {error && <p role="alert">登録状態を取得できませんでした。もう一度確認してください。</p>}
      {status?.state === 'active' && <p>日本円のテスト送金を受け取れます。</p>}
      {status?.state === 'none' && (
        <p>
          Stripeで本人確認、銀行口座の登録、規約への同意を行います。テスト用の情報だけを入力してください。
        </p>
      )}
      {pending && (
        <>
          {expired && <p>登録リンクの期限が切れました。手続きを再開してください。</p>}
          <p>
            {status.due.length
              ? '要対応（' +
                status.due.length +
                '件） ' +
                [...new Set(status.due.map(requirement))].join('、')
              : status.review
                ? 'Stripeで確認中です。'
                : 'Stripeで手続きの状況を確認してください。'}
          </p>
        </>
      )}
      <div className="pay-actions">
        {(pending || status?.state === 'none') && !status.manual && (
          <Button primary disabled={loading} onClick={() => update(true)}>
            {pending ? 'Stripeで手続きを再開' : 'Stripeで受け取り登録'}
          </Button>
        )}
        {(pending || error) && (
          <Button disabled={loading} onClick={() => update()}>
            状態を更新
          </Button>
        )}
      </div>
    </section>
  )
}

export function Payments({ api, agents, returnMode }) {
  const [data, setData] = useState()
  const [mode, setMode] = useState(['connect', 'refresh'].includes(returnMode) ? 'settings' : 'history')
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const [confirm, setConfirm] = useState()
  const load = async () => setData(await api('payments/list', {}))
  async function run(task) {
    if (busy) return
    setBusy(true)
    setIssue('')
    try {
      await task()
      await load()
    } catch (e) {
      if (e.message === '428') setMode('settings')
      setIssue(message[e.message] || '操作が完了しませんでした。履歴を確認してください。')
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    run(async () => {})
  }, [])
  useEffect(() => {
    if (!data || busy || mode !== 'history') return
    const checking = data.rows.some((p) => ['confirming','settling','reversing'].includes(p.state))
    const timer = setTimeout(
      () => load().catch(() => setIssue('履歴を更新できませんでした。')),
      checking ? 6000 : 30000,
    )
    return () => clearTimeout(timer)
  }, [data, busy, mode])
  async function action(name, p) {
    const key = 'payment.tx.' + p.id
    if (name === 'send') {
      const hash = await payWithWallet(p)
      sessionStorage.setItem(key, hash)
      try {
        await api('payments/confirm', { id: p.id, hash })
      } catch (error) {
        if (p.rail === 'eth') throw Error('submitted')
        throw error
      }
      sessionStorage.removeItem(key)
    } else {
      const next = await api('payments/' + name, { id: p.id })
      if (name === 'checkout' && next.url) location.assign(next.url)
    }
  }
  const act = (name, p, title, primary = false, ask = false) => (
    <Button
      key={name}
      primary={primary}
      disabled={busy}
      onClick={() => (ask ? setConfirm({ p, name, title }) : run(() => action(name, p)))}
    >
      {title}
    </Button>
  )
  return (
    <div className="payments">
      <SegmentedControl label="送金の表示" layout="fill" value={mode} onChange={value=>{setMode(value); setIssue('')}}>
        <SegmentedControlItem value="history" label="履歴"/>
        <SegmentedControlItem value="settings" label="受取先と権限"/>
      </SegmentedControl>
      <small className="payment-environment">テスト環境</small>
      {issue && (
        <p role="alert" className="form-error">
          {issue}
        </p>
      )}
      {!data && (
        <Button disabled={busy} onClick={() => run(async () => {})}>
          {busy ? '読み込み中…' : '再試行'}
        </Button>
      )}
      {data && mode === 'settings' && (
        <>
          <StripeReceiver api={api} expired={returnMode === 'refresh'} />
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const b = fields(e)
              run(() => api('payments/wallet', b))
            }}
          >
            <label>
              Base Sepolia の送受信アドレス
              <input
                required
                name="address"
                defaultValue={data.wallet || ''}
                placeholder="0x…"
                pattern="0x[a-fA-F0-9]{40}"
              />
            </label>
            <p>テスト専用のウォレットを使ってください。秘密鍵は入力しないでください。</p>
            <Button type="submit" disabled={busy}>
              アドレスを保存
            </Button>
          </form>
          <h2>エージェントの権限</h2>
          <p>
            初期状態では操作できません。許可すると指定相手との履歴閲覧、送金、承認、辞退、返金が可能です。送金作成と返金の合計は日額上限までです（UTC）。
          </p>
          {agents.map((a) => {
            const rule = data.rules.find((r) => r.agent === a.id)
            return (
              <details key={a.id + JSON.stringify(rule)} className="payment-rule">
                <summary>{a.name} · {rule ? '許可中' : '無効'}</summary>
                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    const b = fields(e)
                    run(() => api('payments/policy', { ...b, agent: a.id, enabled: true }))
                  }}
                >
                  <label>
                    相手
                    <input
                      required
                      name="peer"
                      defaultValue={rule ? '@' + rule.peer : ''}
                      placeholder="@ハンドル"
                    />
                  </label>
                  <SelectField
                    name="rail"
                    label="許可する送金方法"
                    options={rails}
                    defaultValue={rule?.rail || 'stripe'}
                  />
                  <label>
                    日額上限
                    <input name="amount" required inputMode="decimal" defaultValue={rule?.amount} />
                  </label>
                  <Button type="submit" disabled={busy}>
                    この範囲で許可
                  </Button>
                  {rule && (
                    <Button
                      disabled={busy}
                      onClick={() => run(() => api('payments/policy', { agent: a.id, enabled: false }))}
                    >
                      許可を取り消す
                    </Button>
                  )}
                </form>
              </details>
            )
          })}
        </>
      )}
      {data && mode === 'history' && (
        <>
          <div className="pay-heading">
            <h2>送金履歴</h2>
            <button
              className="icon-button"
              disabled={busy}
              aria-label="履歴を更新"
              onClick={() => run(async () => {})}
            >
              <RefreshCw size={17} />
            </button>
          </div>
          {!data.rows.length && (
            <EmptyState icon={Wallet} text="送金履歴はありません">
              <small>送金はルームの「＋」から始められます。</small>
            </EmptyState>
          )}
          {data.rows.map((p) => {
            const out = data.me === p.from
            const Arrow = out ? ArrowUpRight : ArrowDownLeft
            const pending = p.state === 'pending'
            const tx = sessionStorage.getItem('payment.tx.' + p.id)
            return (
              <article key={p.id} className="pay-item">
                <div className="pay-heading">
                  <strong>
                    <Arrow size={17} /> @{out ? p.to : p.from}
                  </strong>
                  <small>{date(p.history[0].at)}</small>
                </div>
                <div className="pay-heading">
                  <b>{money(p)}</b>
                  <span className="pay-state">
                    {pending ? (
                      <Clock3 size={15} />
                    ) : p.state === 'completed' ? (
                      <CheckCircle2 size={15} />
                    ) : null}
                    {states[p.state]}
                  </span>
                </div>
                {p.deductFee && (p.fee != null ? <StripeAmounts payment={p} /> :
                  ['pending','accepted','opening','checkout','settling'].includes(p.state) &&
                  <small>受取額は支払額からStripe手数料を引いた金額です。手数料は決済後に確定します。</small>)}
                <p>{p.message}</p>
                <small>
                  {rails[p.rail]}
                  {pending ? ' · 承認期限 ' + date(p.expires) : ''}
                  {p.state === 'confirming' ? ' · ' + p.count + ' / 3 確認' : ''}
                </small>
                {p.rail === 'eth' && out && p.state === 'accepted' && !tx &&
                  <small>ガス代は送金額とは別にテストETHで支払います。</small>}
                {p.toWallet && <small>受取先 {p.toWallet}</small>}
                {p.hash && <small>取引 {p.hash}</small>}
                <div className="pay-actions">
                  {!out && pending && (
                    <>
                      {act('decline', p, '辞退', false, true)}
                      {act('accept', p, '受け取りを承認', true)}
                    </>
                  )}
                  {out &&
                    p.rail === 'stripe' &&
                    ['accepted', 'checkout', 'opening'].includes(p.state) &&
                    act('checkout', p, 'Stripeで支払う', true)}
                  {out &&
                    ['usdc','eth'].includes(p.rail) &&
                    p.state === 'accepted' &&
                    !tx &&
                    act('send', p, 'ウォレットで支払う', true)}
                  {['checkout', 'settling', 'confirming', 'refunding', 'reversing'].includes(p.state) &&
                    act('sync', p, '決済状況を確認')}
                  {!out &&
                    p.rail === 'stripe' &&
                    p.state === 'completed' &&
                    act('refund', p, '全額返金', false, true)}
                </div>
                {out && ['usdc','eth'].includes(p.rail) && ['accepted', 'confirming'].includes(p.state) && (
                  <details open={!!tx}>
                    <summary>送信済みの取引を照合</summary>
                    <form
                      onSubmit={(e) => {
                        e.preventDefault()
                        const { hash } = fields(e)
                        run(async () => {
                          await api('payments/confirm', { id: p.id, hash })
                          sessionStorage.removeItem('payment.tx.' + p.id)
                        })
                      }}
                    >
                      <input
                        required
                        aria-label="取引ハッシュ"
                        name="hash"
                        defaultValue={tx || ''}
                        placeholder="0x…"
                      />
                      <Button type="submit" disabled={busy}>
                        照合
                      </Button>
                    </form>
                  </details>
                )}
                <details>
                  <summary>状態の履歴</summary>
                  {p.history.map((h, i) => (
                    <p key={i}>
                      {date(h.at)}　{states[h.state]}
                    </p>
                  ))}
                </details>
              </article>
            )
          })}
        </>
      )}
      {confirm && (
        <Modal title={confirm.title + 'しますか？'} onClose={() => setConfirm(null)}>
          <div className="detail-section">
            <p>
              @{confirm.p.from} からの {money(confirm.p)} を{confirm.title}します。{confirm.name === 'refund' && confirm.p.deductFee && '受取額 '+money({...confirm.p,units:confirm.p.net})+' の送金を取り消します。'}この操作は取り消せません。
            </p>
            <div className="dialog-actions">
              <Button onClick={() => setConfirm(null)}>キャンセル</Button>
              <Button
                onClick={() => {
                  setConfirm(null)
                  run(() => action(confirm.name, confirm.p))
                }}
              >
                {confirm.title}する
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}

export { Button, StripeReceiver, states, money, message, rails }
