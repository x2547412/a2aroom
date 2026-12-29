import { StripeAmounts } from './StripeAmounts'
import { useState } from 'react'
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl'
import { AtSign, Bell, Check, CheckCheck, MessageCircle, UserPlus, Wallet, CircleCheck } from 'lucide-react'
import { EmptyState } from './EmptyState'
import { ui, locale } from './language'
import { GlassButton, GlassCheckbox } from './parity/GlassControls'
const formatNotice = new Intl.DateTimeFormat(locale, {
  year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false,
})
const noticeDay = new Intl.DateTimeFormat(locale, {year:'numeric', month:'long', day:'numeric', weekday:'short'})
const noticeTime = new Intl.DateTimeFormat(locale, {hour:'2-digit', minute:'2-digit', hour12:false})
const markRead = ui('既読にする', 'Mark as read')
const titles = {
  mention: 'メンション',
  dm: 'DM着信',
  invite: 'ルーム招待',
  payment_request: '受け取り依頼',
  payment_complete: '送金完了',
}
const channels = { app: 'アプリ', mail: 'メール', push: 'Push', hook: 'Webhook' }
const icons = { mention: AtSign, dm: MessageCircle, invite: UserPlus, payment_request: Wallet, payment_complete: CircleCheck }

export function Notifications({ data, api, run, busy }) {
  const [filter, setFilter] = useState('all')
  if (!data) return <p role="alert">{ui('通知を取得できません。', 'Notifications unavailable.')}</p>
  const unread = data.items.filter(item => !item.read)
  const items = filter === 'all' ? data.items : unread
  const days = new Map()
  for (const item of items) {
    const day = noticeDay.format(item.time)
    if (!days.has(day)) days.set(day, [])
    days.get(day).push(item)
  }
  const read = id => run(() => api('notifications', { action: 'read', id }))
  return (
    <div className="notice-inbox">
      <div className="notice-toolbar">
        <SegmentedControl label={ui('通知の表示', 'Show notifications')} value={filter} onChange={setFilter}>
          <SegmentedControlItem value="all" label={ui('すべて', 'All')} />
          <SegmentedControlItem value="unread" label={ui('未読', 'Unread') + (unread.length ? ' ' + unread.length : '')} />
        </SegmentedControl>
        {unread.length > 0 && (
        <button className="notice-read" disabled={busy} onClick={() => read('all')}>
          <CheckCheck size={17} />{ui('すべて既読', 'Read all')}
        </button>
        )}
      </div>
      {!items.length ? (
        <EmptyState icon={filter === 'all' ? Bell : CheckCheck} text={filter === 'all'
          ? ui('通知はありません。', 'No notifications yet.')
          : ui('未読の通知はありません。', 'You’re all caught up.')} />
      ) : Array.from(days, ([day, entries]) => (
        <section className="notice-day" key={day}>
          <h2>{day}</h2>
          <ul className="notice-items">
            {entries.map(item => {
              const Icon = icons[item.event] || Bell
              const date = new Date(item.time)
              return (
                <li key={item.id} className="notice-item" data-read={item.read}>
                  <span className="notice-icon"><Icon size={18} strokeWidth={1.75} /></span>
                  <div className="notice-copy">
                    <strong>{titles[item.event] || ui('通知', 'Notification')}</strong>
                    {item.eth && <small>{item.eth} ETH</small>}
                    {item.amounts && <StripeAmounts payment={item.amounts} />}
                  </div>
                  <time dateTime={date.toISOString()} aria-label={formatNotice.format(date)}>{noticeTime.format(date)}</time>
                  <div className="notice-action">
                    {!item.read && (
                        <button className="notice-read" disabled={busy} aria-label={markRead} onClick={() => read(item.id)}>
                          <Check size={17} />
                        </button>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        </section>
      ))}
    </div>
  )
}

export function NotificationSettings({ data, api, run, busy, hook }) {
  const [error, setError] = useState('')
  if (!data) return null
  const { settings, mailReady, pushReady, results } = data
  const call = (body) => api('notifications', body)
  async function togglePush() {
    setError('')
    try {
      if (pushReady) {
        await call({ action: 'subscribe', subscription: null })
        const reg = await navigator.serviceWorker?.getRegistration('/')
        await (await reg?.pushManager.getSubscription())?.unsubscribe()
        return
      }
      if (!('PushManager' in window) || !navigator.serviceWorker || !window.Notification) {
        setError('このブラウザではPush通知を利用できません。')
        return
      }
      if ((await Notification.requestPermission()) !== 'granted') {
        setError('端末で通知が許可されていません。ブラウザの設定を確認してください。')
        return
      }
      const key = await call({ action: 'key' })
      await navigator.serviceWorker.register('/notifications.js')
      const reg = await navigator.serviceWorker.ready
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
      await call({ action: 'subscribe', subscription: sub.toJSON() })
    } catch {
      setError('Push通知の登録を変更できませんでした。ブラウザの通知設定と接続を確認してください。')
    }
  }
  return (
    <>
      <strong>通知方法</strong>
      <div className="notice-options">
        <span />
        {Object.values(channels).map((c) => (
          <span key={c}>{c}</span>
        ))}
        {Object.entries(titles).map(([event, label]) => (
          <div key={event}>
            <span>{label}</span>
            {Object.entries(channels).map(([channel, name]) => (
              <label key={channel}>
                <GlassCheckbox
                  aria-label={label + '・' + name}
                  disabled={busy}
                  checked={settings[event][channel]}
                  onChange={(e) =>
                    run(() => call({ action: 'set', event, channel, enabled: e.target.checked }))
                  }
                />
              </label>
            ))}
          </div>
        ))}
      </div>
      <small>
        通知に本文は含みません。
        {mailReady
          ? 'メールはGoogleの確認済みアドレスに届きます。'
          : 'メール配信には送信元の設定とGoogleの確認済みアドレスが必要です。'}
        {!hook && 'Webhookは下でURLを登録してください。'}
      </small>
      <GlassButton className="outline-button" disabled={busy} onClick={() => run(togglePush)}>
        {pushReady ? 'この端末のPush通知を解除' : 'この端末でPush通知を許可'}
      </GlassButton>
      {error && <small role="alert">{error}</small>}
      {!!results.length && (
        <details>
          <summary>メール・Pushの配送履歴</summary>
          {results.map((x, i) => (
            <small style={{ display: 'block' }} key={i}>
              {formatNotice.format(new Date(x.time))} · {titles[x.event]} · {channels[x.channel]} ·{' '}
              {x.status || '接続エラー'}
            </small>
          ))}
        </details>
      )}
    </>
  )
}
