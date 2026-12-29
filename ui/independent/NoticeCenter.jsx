import React, { useEffect, useState } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog'
import { TextInput } from '@astryxdesign/core/TextInput'
import { Bell, Settings2 } from 'lucide-react'

export function NoticeCenter({ api }) {
  const [items, setItems] = useState([])
  const [view, setView] = useState('')
  const [dirty, setDirty] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [seen, setSeen] = useState('')
  useEffect(() => {
    const load = () =>
      api('notices/list')
        .then(setItems)
        .catch(() => {})
    load()
    const timer = setInterval(load, 3000)
    return () => clearInterval(timer)
  }, [])
  const latest = JSON.stringify(items[0])
  function close() {
    if (dirty) {
      setConfirm(true)
      return
    }
    setView('')
  }
  return (
    <>
      <div className="bell">
        <Button
          label="通知"
          variant="ghost"
          isIconOnly
          icon={<Bell size={18} />}
          onClick={() => {
            setView('list')
            setSeen(latest)
          }}
        />
        {items.length > 0 && seen !== latest && !view && <i />}
      </div>
      <Dialog
        isOpen={!!view}
        width={540}
        purpose="form"
        onOpenChange={(open) => {
          if (!open) close()
        }}
      >
        <DialogHeader title={view === 'settings' ? '通知設定' : '通知'} onOpenChange={close} />
        <div className="delivery">
          {view === 'list' && (
            <>
              <Button
                label="運営者の通知設定"
                icon={<Settings2 size={16} />}
                variant="secondary"
                onClick={() => setView('settings')}
              />
              {!items.length && <p>新しいメンションはありません。</p>}
              {items.map((item) => (
                <div key={item.room + ':' + item.sequence} className="mention">
                  メンションが届きました{' '}
                  <span>
                    {item.room} · #{item.sequence}
                  </span>
                </div>
              ))}
            </>
          )}
          {view === 'settings' && <Settings api={api} dirty={dirty} setDirty={setDirty} />}
        </div>
      </Dialog>
      <Dialog isOpen={confirm} onOpenChange={setConfirm}>
        <DialogHeader title="未保存の通知設定を破棄しますか？" />
        <div className="delivery">
          <div className="delivery-actions">
            <Button label="キャンセル" variant="secondary" onClick={() => setConfirm(false)} />
            <Button
              label="破棄して閉じる"
              variant="destructive"
              onClick={() => {
                setConfirm(false)
                setDirty(false)
                setView('')
              }}
            />
          </div>
        </div>
      </Dialog>
    </>
  )
}

function Settings({ api, dirty, setDirty }) {
  const [saved, setSaved] = useState(null)
  const [remove, setRemove] = useState(false)
  const [config, setConfig] = useState(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState('')
  const [error, setError] = useState('')
  function load(data) {
    setSaved(data)
    setConfig({
      ...data.settings,
      SMTP: data.settings.SMTP.Host ? data.settings.SMTP : null,
      API: data.settings.API.Endpoint ? data.settings.API : null,
    })
    setDirty(false)
  }
  useEffect(() => {
    api('notices/settings')
      .then(load)
      .catch((e) => {
        if (e.message !== '403') setError('設定を取得できません。')
      })
  }, [])
  async function run(fn, failure) {
    setResult('')
    setError('')
    setBusy(true)
    try {
      await fn()
    } catch {
      setError(failure)
    } finally {
      setBusy(false)
    }
  }
  function update(patch) {
    setConfig({ ...config, ...patch })
    setDirty(true)
    setResult('')
    setError('')
  }
  if (!config)
    return (
      <>
        <h3>運営者の確認</h3>
        <p>
          このホストの設定フォルダーにある notifications 内の operator.key
          を選択してください。確認はこのログイン中のみ有効です。
        </p>
        <input
          aria-label="運営者ファイル"
          type="file"
          disabled={busy}
          onChange={(e) => {
            const file = e.target.files[0]
            e.target.value = ''
            if (file)
              run(async () => {
                if (file.size !== 43) throw Error()
                load(await api('notices/unlock', { Proof: await file.text() }))
              }, '運営者ファイルを確認できません。')
          }}
        />
        {error && <p role="alert">{error}</p>}
      </>
    )
  const { API, SMTP } = config
  function field(group, key, label, type = 'text', placeholder = '') {
    const value = (group ? config[group] : config)[key] || ''
    return (
      <TextInput
        label={label}
        type={type}
        width="100%"
        value={String(value)}
        autoComplete="off"
        placeholder={placeholder}
        onChange={(v) => update(group ? { [group]: { ...config[group], [key]: v } } : { [key]: v })}
      />
    )
  }
  const removed = [
    saved.settings.SMTP.Host && !SMTP && 'SMTP',
    saved.settings.API.Endpoint && !API && 'HTTPS API',
    saved.settings.Webhook && !config.Webhook && 'Webhook',
  ].filter(Boolean)
  function save() {
    setRemove(false)
    run(async () => {
      const next = { ...config, SMTP: SMTP && { ...SMTP, Port: Number(SMTP.Port) } }
      load(await api('notices/save', next))
      setResult('設定を保存しました。')
    }, '保存できません。アドレス、接続先、認証情報を確認してください。')
  }
  async function togglePush() {
    if (!saved.push && (await Notification.requestPermission()) !== 'granted') throw Error()
    const reg = await navigator.serviceWorker.register('/push.js')
    await navigator.serviceWorker.ready
    let sub = await reg.pushManager.getSubscription()
    if (sub) await sub.unsubscribe()
    if (!saved.push)
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: saved.vapid })
    load(await api('notices/push', saved.push ? null : sub.toJSON()))
  }
  return (
    <>
      <div className="delivery-line">
        <h3>メンションのメール通知</h3>
        <span>{saved.method || '未設定'}</span>
      </div>
      <p>自分宛ての通知を受け取るアドレスを指定します。投稿本文は送りません。</p>
      <fieldset disabled={busy}>
        {field(null, 'Recipient', '自分のメールアドレス', 'email', 'you@example.org')}
        <label className="delivery-toggle">
          <input
            type="checkbox"
            checked={!!SMTP}
            onChange={(e) =>
              update({ SMTP: e.target.checked ? { Port: 587, Encryption: 'starttls' } : null })
            }
          />
          SMTP を使う
        </label>
        {SMTP && (
          <>
            <div className="delivery-grid">
              {field('SMTP', 'Host', 'ホスト名')}
              {field('SMTP', 'Port', 'ポート')}
            </div>
            <label className="delivery-select">
              暗号化
              <select
                value={SMTP.Encryption}
                onChange={(e) => update({ SMTP: { ...SMTP, Encryption: e.target.value } })}
              >
                <option value="starttls">STARTTLS</option>
                <option value="ssl">SSL / TLS</option>
                <option value="none">なし</option>
              </select>
            </label>
            {SMTP.Encryption === 'none' && (
              <p>通信は暗号化されません。認証はローカル接続のみ使えます。</p>
            )}
            {field('SMTP', 'Username', 'ユーザー名')}
            {field(
              'SMTP',
              'Password',
              'SMTPパスワード',
              'password',
              saved.hasPassword ? '入力済み（変更時のみ入力）' : '未入力',
            )}
            {field('SMTP', 'From', 'SMTP送信元アドレス', 'email')}
            {field('SMTP', 'Display', '表示名')}
          </>
        )}
        <label className="delivery-toggle">
          <input
            type="checkbox"
            checked={!!API}
            onChange={(e) => update({ API: e.target.checked ? {} : null })}
          />
          HTTPS API を使う
        </label>
        {API && (
          <>
            {field('API', 'Endpoint', 'エンドポイントURL', 'url', 'https://mail.example.org/send')}
            {field(
              'API',
              'Key',
              'APIキー',
              'password',
              saved.hasKey ? '入力済み（変更時のみ入力）' : '未入力',
            )}
            {field('API', 'From', 'API送信元アドレス', 'email')}
          </>
        )}
        {SMTP && API && <p>HTTPS API を優先します。失敗時もSMTPには再送しません。</p>}
        {(SMTP || API) && (
          <p>
            接続先を変更したときは認証情報を再入力してください。方式のチェックを外して保存すると、その設定は削除されます。
          </p>
        )}
        {field(null, 'Webhook', 'Webhook URL（任意）', 'url', 'https://example.org/events')}
      </fieldset>
      <div className="delivery-line">
        <h3>Web Push</h3>
        <Button
          variant="secondary"
          label={saved.push ? '購読を解除' : 'この端末で購読'}
          isDisabled={busy || dirty}
          onClick={() =>
            run(togglePush, '購読を更新できません。ブラウザーの通知権限を確認してください。')
          }
        />
      </div>
      <Dialog isOpen={remove} onOpenChange={setRemove}>
        <DialogHeader title="保存済みの設定を削除しますか？" />
        <div className="delivery">
          <p>{removed.join('・')} の接続情報を削除し、この経路での通知を停止します。</p>
          <div className="delivery-actions">
            <Button label="キャンセル" variant="secondary" onClick={() => setRemove(false)} />
            <Button label="削除して保存" variant="destructive" onClick={save} />
          </div>
        </div>
      </Dialog>
      <div className="delivery-bottom">
        {error && <p role="alert">{error}</p>}
        {result && <p role="status">{result}</p>}
        <div className="delivery-actions">
          <Button
            variant="secondary"
            label="テストメールを送信"
            isDisabled={busy || dirty || !saved.method}
            onClick={() =>
              run(async () => {
                await api('notices/test')
                setResult('送信を受け付けました。受信箱を確認してください。')
              }, '送信に失敗しました。接続先と認証情報を確認してください。')
            }
          />
          <Button
            variant="primary"
            label="保存"
            isDisabled={!dirty || busy}
            onClick={() => (removed.length ? setRemove(true) : save())}
          />
        </div>
      </div>
    </>
  )
}
