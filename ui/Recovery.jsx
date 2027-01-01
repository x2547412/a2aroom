import { privateHistory, excerpt } from './ChatResponses'
import { Modal } from './Modal'
import { SelectField } from './parity/SelectField'
import { GlassButton, GlassCheckbox } from './parity/GlassControls'
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Check, LockKeyhole, ShieldCheck, LoaderCircle, MessageCircle } from 'lucide-react'
import { backup, recover, isBackupPin, setupDMBackup } from './backup'
import { PinField, RestoreField } from './PinField'

function pinError(pin, archive) {
  if (archive && !archive.numericPin) return pin ? '' : '以前のパスコードを入力してください。'
  if (archive && !archive.fourDigitPin)
    return /^[0-9]{4,6}$/.test(pin) ? '' : '半角数字4〜6桁で入力してください。'
  return isBackupPin(pin) ? '' : '半角数字4桁で入力してください。'
}

export function Recovery({ api, me, rows, archives, author, reload, openDM, openInbox }) {
  const [setup, setSetup] = useState(false)
  const [pinSession, setPinSession] = useState(null)
  const [busy, setBusy] = useState(false),
    [note, setNote] = useState(''),
    [history, setHistory] = useState(null)
  const own = archives.some((a) => a.owner === me)
  async function submit(e, owner, write, cached = false) {
    e.preventDefault()
    if (busy) return
    const form = e.currentTarget
    const fields = new FormData(form)
    const pin = fields.get('pin')
    const error = pinError(pin, write ? null : archives.find((a) => a.owner === owner))
    if (!cached && error) return setNote(error)
    if (write && pin !== fields.get('again')) return setNote('確認用のPINが一致しません。')
    setBusy(true)
    setNote('処理中…')
    setHistory(null)
    try {
      if (write) {
        await backup(api, me, rows, pin, owner)
        await reload()
        setNote('保存しました。新しいPINを忘れないでください。')
      } else {
        const records = await recover(api, me, owner, cached ? null : pin)
        if (!records) throw Error('この端末で初めて開く場合はPINまたは以前のパスコードが必要です。')
        await reload()
        setHistory({ owner, records })
        const count = records.filter((r) => r.active).length
        const failed = records.some((r) => r.kind === 'dm' && !r.closed && !r.active)
        setNote(
          (count
            ? 'DMを' + count + '件、この端末でも送受信できるようにしました。'
            : records.length
              ? '履歴を復元しました。'
              : 'この端末でDMの同期を開始しました。') +
            (failed ? '一部のDMは履歴のみです。通信状態を確認して再度お試しください。' : ''),
        )
      }
      form.reset()
    } catch (error) {
      setNote(
        /[ぁ-んァ-ン一-龥]/.test(error.message)
          ? error.message
          : '復元・保存に失敗しました。端末のデータを消さずに再度お試しください。',
      )
    } finally {
      setBusy(false)
    }
  }
  function editor(owner, change) {
    return (
      <form onSubmit={(e) => submit(e, owner, true)}>
        <PinField label="新しいPIN（4桁）" />
        <PinField name="again" label="PINをもう一度入力" />
        {change && (
          <label className="checkbox-label">
            <GlassCheckbox required />
            バックアップを置き換えます。以前のPINやパスコードは使えなくなります。
          </label>
        )}
        <GlassButton className="primary-button full" disabled={busy}>
          {change ? 'PINを変更' : 'バックアップを作成'}
        </GlassButton>
      </form>
    )
  }
  return (
    <>
      <p>
        別のブラウザで同じアカウントにログインし、PINで復元すると、DMの続きを送受信できます。招待制ルームと終了したDMは履歴のみ復元します。
      </p>
      <small>
        20回連続で間違えると復元できなくなります。PINを忘れた場合は同期済みの端末で変更できます。PINも同期端末も失うと復元できません。
      </small>
      {archives.map((a) => (
        <form
          key={a.generation}
          onSubmit={(e) => submit(e, a.owner, false, e.nativeEvent.submitter?.value === 'cached')}
        >
          <strong>{author(a.owner)} のバックアップ</strong>
          <small>最終保存 {new Date(a.time).toLocaleString()}</small>
          <RestoreField archive={a} />
          <GlassButton className="primary-button full" disabled={busy}>
            鍵と履歴を復元
          </GlassButton>
          <GlassButton className="outline-button" formNoValidate value="cached" disabled={busy}>
            この端末で復元済みの履歴を開く
          </GlassButton>
        </form>
      ))}
      {note && <p role="status">{note}</p>}
      {history &&
        history.records.map((r, i) => (
          <section className="detail-section" key={i}>
            <strong style={{ overflowWrap: 'anywhere' }}>
              {rows.find((room) => room.id === r.id)?.name || (r.kind==='dm' ? 'DM' : r.name)}
            </strong>
            {r.active && (
              <GlassButton className="outline-button" onClick={() => openDM(r.id)}>
                DMを開く
              </GlassButton>
            )}
            {r.kind === 'dm' && !r.active && <small>履歴のみ</small>}
            {privateHistory(r.log,me).map((m) => (
              <p key={m.sequence} className="message-body">
                <small>{author(m.author)}</small>
                <br />
                {m.text.startsWith('[添付]') ? excerpt(m) : m.text}
              </p>
            ))}
          </section>
        ))}
      {history && history.owner !== me && (
        <details>
          <summary>復元したバックアップのPINを変更</summary>
          {editor(history.owner, true)}
        </details>
      )}
      <strong>この端末の会話</strong>
      <small>4桁のPINを設定すると、同期した鍵と履歴を暗号化して自動保存します。</small>
      {archives.length ? (
        editor(me, own)
      ) : (
        <GlassButton className="primary-button full" onClick={() => setSetup(true)}>
          PINを設定
        </GlassButton>
      )}
      {setup && (
        <DMPin
          api={api}
          me={me}
          archives={pinSession || archives}
          pending={setPinSession}
          author={author}
          reload={reload}
          finish={openInbox}
          close={() => setSetup(false)}
        />
      )}
    </>
  )
}

// Keep one native input focused across the two steps, including on mobile.
export function DMPin({ api, me, archives, author, pending, reload, finish, close, operate, hints }) {
  const [selected, setSelected] = useState('')
  const [step, setStep] = useState('start')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [warning, setWarning] = useState('')
  const first = useRef('')
  const open = useRef(null)
  useEffect(() => () => pending(null), [pending])
  const sources = [...archives].sort((a, b) => b.time - a.time)
  const archive = sources.find((a) => a.generation === selected) || sources[0]
  const confirming = step === 'confirm'
  const ready = step === 'ready'
  const saving = !archive && busy && !ready
  useEffect(() => {
    if (ready) open.current?.focus({ preventScroll: true })
  }, [ready])
  const title = archive
    ? archive.numericPin
      ? 'PINでDMを復元'
      : 'パスコードでDMを復元'
    : ready
      ? 'DMを利用できます'
      : busy
        ? 'PINを設定しています'
        : confirming
          ? 'PINをもう一度入力'
          : 'DMのPINを設定'
  const description = archive
    ? hints?.restore || '別の端末で設定した' +
      (archive.numericPin ? 'PIN' : 'パスコード') +
      'を入力すると、このブラウザでもDMの続きを読めます。'
    : ready
      ? hints?.ready || 'PINを設定しました。別の端末でもこのPINでDMを復元できます。'
      : busy
        ? 'DMの鍵と履歴を暗号化して保存しています。'
        : confirming
          ? '確認のため、先ほどと同じ4桁の数字を入力してください。'
          : 'DMの履歴を保護するために、4桁の数字を決めてください。'
  const Icon = ready ? Check : confirming ? ShieldCheck : busy ? LoaderCircle : LockKeyhole

  function restart(form) {
    first.current = ''
    form.reset()
    setStep('start')
    setError('')
    form.querySelector('input')?.focus({ preventScroll: true })
  }
  function complete(el) {
    if (busy || ready) return
    const pin = el.value
    el.form.reset()
    if (!confirming) {
      first.current = pin
      setStep('confirm')
    } else if (first.current !== pin) {
      setError('PINが一致しません。もう一度入力してください。')
    } else {
      first.current = ''
      save(el.form, pin)
    }
  }
  async function save(form, pin) {
    setError('')
    setBusy(true)
    pending(archives)
    let keepOpen = false
    try {
      let note = ''
      if (operate) {
        note = await operate(pin, archive)
      } else if (archive) {
        const records = await recover(api, me, archive.owner, pin)
        if (records.some((r) => r.kind === 'dm' && !r.closed && !r.active))
          note = '一部のDMは履歴のみ復元しました。設定からもう一度復元してください。'
      } else {
        const skipped = await setupDMBackup(api, me, pin)
        if (skipped)
          note = '未同期の会話が' + skipped + '件あります。元の端末で会話を開いて同期してください。'
      }
      form.reset()
      await reload()
      if (!form.isConnected) return
      if (archive) return finish(note)
      keepOpen = true
      setWarning(note)
      setStep('ready')
    } catch (e) {
      form.reset()
      setStep('start')
      if (operate && e.pinMessage) {
        setError(e.pinMessage)
      } else if (e.message === '409') {
        await reload().catch(() => {})
        setError('別の端末でバックアップが更新されました。もう一度お試しください。')
      } else {
        setError(
          /[ぁ-んァ-ン一-龥]/.test(e.message)
            ? e.message
            : '処理に失敗しました。通信状態とブラウザの保存設定を確認してください。',
        )
      }
    } finally {
      if (!keepOpen) pending(null)
      setBusy(false)
    }
  }
  function submit(event) {
    event.preventDefault()
    if (busy || ready) return
    const form = event.currentTarget
    const input = form.querySelector('input[type=password]')
    const message = pinError(input.value, archive)
    if (message || !form.checkValidity()) return setError(message || '入力内容を確認してください。')
    if (archive) save(form, input.value)
    else complete(input)
  }
  return (
    <Modal title={title} closeDisabled={busy} onClose={close}>
      <form
        key={archive?.generation || 'new'}
        className="modal-form dm-pin"
        data-step={archive ? 'restore' : saving ? 'saving' : step}
        noValidate
        onSubmit={submit}
      >
        {confirming && !busy && (
          <button
            className="icon-button pin-back"
            type="button"
            aria-label="PINを入力し直す"
            onClick={(e) => restart(e.currentTarget.form)}
          >
            <ArrowLeft size={19} />
          </button>
        )}
        <div className="pin-emblem" aria-hidden="true">
          <MessageCircle size={50} strokeWidth={1.5} />
          <span key={step}>
            <Icon size={20} className={archive && busy ? 'pin-spinner' : ''} />
          </span>
        </div>
        <div className="pin-copy" aria-live="polite" aria-atomic="true">
          <div key={title}>
            <h2>{title}</h2>
            <p>{description}</p>
          </div>
        </div>
        {ready ? (
          <>
            {warning && <small>{warning}</small>}
            <GlassButton ref={open} type="button" className="primary-button" onClick={() => finish(warning)}>
              DMを開く
            </GlassButton>
          </>
        ) : saving ? (
          <div className="pin-saving" aria-hidden="true">
            <LoaderCircle className="pin-spinner" size={28} />
          </div>
        ) : (
          <>
            <fieldset disabled={busy}>
              {sources.length > 1 && (
                <div className="select-field">
                  <label htmlFor="dm-archive">復元元</label>
                  <SelectField
                    id="dm-archive"
                    label="復元元"
                    value={archive.generation}
                    options={Object.fromEntries(
                      sources.map((a) => [
                        a.generation,
                        author(a.owner) + ' · ' + new Date(a.time).toLocaleString(),
                      ]),
                    )}
                    onChange={(value) => {
                      setSelected(value)
                      setError('')
                    }}
                  />
                </div>
              )}
              {archive ? (
                <RestoreField archive={archive} onEdit={setError} />
              ) : (
                <PinField
                  label={<span className="pin-label">{confirming ? 'PINをもう一度入力' : 'PIN（4桁）'}</span>}
                  name={confirming ? 'again' : 'pin'}
                  onEdit={setError}
                  onComplete={complete}
                />
              )}
            </fieldset>
            {error ? (
              <p role="alert">{error}</p>
            ) : (
              archive && <small>20回連続で間違えると復元できなくなります。</small>
            )}
            {archive && (
              <GlassButton type="submit" className="primary-button" disabled={busy}>
                {busy ? '復元中…' : 'DMを復元'}
              </GlassButton>
            )}
          </>
        )}
        {!archive && (
          <div className="pin-progress" aria-hidden="true">
            <i />
            <i />
            <i />
          </div>
        )}
      </form>
    </Modal>
  )
}
