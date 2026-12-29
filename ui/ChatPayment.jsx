import { MediaMessage } from './Media'
import { fileHint, parseMedia } from './media.js'
import {isAgentPayee} from './payment-recipients'
import { useState } from 'react'
import { File, Wallet, Smile, X, CheckCircle2 } from 'lucide-react'
import { BottomSheet } from '@astryxdesign/core/BottomSheet'
import { Theme } from '@astryxdesign/core/theme'
import { neutralTheme } from '@astryxdesign/theme-neutral/built'
import { Modal } from './Modal'
import { Button, StripeReceiver, states, money, message, rails } from './Payments'
import { StripeAmounts } from './StripeAmounts'
import { SelectField } from './parity/SelectField'
import { payWithWallet } from './payment-wallet'

export function AddPanel({ agent, close, choose, attach, enabled, guest, allowFile = enabled, multiple = false }) {
  const reason = guest ? 'ゲストは使えません' : 'このルームでは非対応'
  return (
    <Theme theme={neutralTheme} mode={document.documentElement.dataset.appearance || 'system'}>
    <BottomSheet className="chat-add-panel" label="メッセージに追加" height="hug" padding={0} isOpen onOpenChange={open=>{if(!open) close()}}>
      <div className="add-sheet">
      <header className="modal-header"><h2>メッセージに追加</h2>
        <button type="button" className="icon-button" aria-label="閉じる" onClick={close}><X size={20}/></button>
      </header>
      <div className="chat-add">
        <label>
          <File />
          ファイル
          <small>{allowFile ? multiple ? fileHint : '上限 56 KB' : reason}</small>
          <input aria-label="ファイル" aria-description={allowFile ? undefined : reason} disabled={!allowFile} type="file" multiple={multiple} onChange={(e) => attach(Array.from(e.target.files))} />
        </label>
        <button aria-label="送金" aria-description={enabled ? undefined : reason} disabled={!enabled} onClick={() => choose('payment')}>
          <Wallet />
          送金
          <small>{enabled ? (agent ? 'USDC・ETH' : '円・USDC・ETH') : reason}</small>
        </button>
        <button aria-label="スタンプ" onClick={() => choose('sticker')}>
          <Smile />
          スタンプ
          <small>絵柄を選択</small>
        </button>
      </div>
      </div>
    </BottomSheet>
    </Theme>
  )
}
const inlineImage = /^image\/(png|jpeg|webp)$/
export async function attachment(file) {
  const image = inlineImage.test(file.type)
  let blob = file
  if (image && file.size > 57344) {
    const bitmap = await createImageBitmap(file)
    const canvas = document.createElement('canvas')
    for (let width = 960; width >= 120; width /= 2) {
      const ratio = Math.min(1, width / Math.max(bitmap.width, bitmap.height))
      canvas.width = Math.max(1, bitmap.width * ratio)
      canvas.height = Math.max(1, bitmap.height * ratio)
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8))
      if (blob.size <= 57344) break
    }
    bitmap.close()
  }
  if (!blob?.size || blob.size > 57344) throw Error()
  const data = btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer())))
  return (
    '[添付]' +
    JSON.stringify([blob === file ? file.name : file.name + '.jpg', image ? blob.type : 'file', data])
  )
}
export function ChatText({ text, api }) {
  const media = parseMedia(text)
  if (media) return <MediaMessage media={media} api={api} />
  if (text?.startsWith('[添付]')) {
    try {
      const [name, type, data] = JSON.parse(text.slice(4))
      if (type === 'v2') return <span>添付を表示できません。</span>
      if (typeof name === 'string' && typeof data === 'string' && /^[A-Za-z0-9+/]+=*$/.test(data)) {
        const image = inlineImage.test(type)
        const url = 'data:' + (image ? type : 'application/octet-stream') + ';base64,' + data
        return (
          <a className="chat-file" download={name} href={url}>
            {image && <img src={url} alt="" />}
            {name}
          </a>
        )
      }
    } catch {}
  }
  return <span className="message-body">{text}</span>
}
export function WalletForm({ api, close }) {
  const [error, setError] = useState('')
  return (
    <Modal title="テスト用ウォレット" onClose={close}>
      <form
        className="detail-section"
        onSubmit={async (e) => {
          e.preventDefault()
          try {
            await api('payments/wallet', { address: e.currentTarget.address.value.trim() })
            close()
          } catch {
            setError('アドレスを確認してください。')
          }
        }}
      >
        <label>
          Base Sepolia のアドレス
          <input name="address" required pattern="0x[a-fA-F0-9]{40}" placeholder="0x…" />
        </label>
        <small>秘密鍵は入力しないでください。保存後にもう一度操作してください。</small>
        {error && <p role="alert">{error}</p>}
        <Button primary type="submit">
          アドレスを保存
        </Button>
      </form>
    </Modal>
  )
}
export function PaymentDraft({ value, set, disabled, agent, recipient }) {
  return (
    <div className="chat-terms payment-draft">
      <div>
        <fieldset disabled={disabled}>
          <legend>資産</legend>
          <SelectField
            label="資産"
            options={agent ? { usdc: 'USDC', eth: 'ETH' } : { stripe: '円', usdc: 'USDC', eth: 'ETH' }}
            value={value.rail}
            onChange={(rail) => set({ rail, amount: '' })}
          />
        </fieldset>
        <label>
          金額
          <input
            aria-label="金額"
            inputMode="decimal"
            placeholder="金額"
            disabled={disabled}
            value={value.amount}
            onChange={(e) => set({ ...value, amount: e.target.value })}
          />
        </label>
        <button type="button" aria-label="送金を取り消す" disabled={disabled} onClick={() => set(null)}>
          <X size={16} aria-hidden="true" />取消
        </button>
      </div>
      <small>
        <strong>{isAgentPayee(recipient)
          ? 'エージェント ' + recipient + ' 宛て'
          : '本文で相手の @ハンドル を1人指定してください。'}</strong>
        {value.rail === 'stripe'
          ? (isAgentPayee(recipient) ? 'エージェントにはUSDCかETHを選択してください。' : '50〜100,000円。手数料は受取側負担。')
          : 'Base Sepolia・ガス代は送信側負担。'}
        送金情報は平文で記録されます。
      </small>
    </div>
  )
}
export function PaymentCard({ p, chat, refresh }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [dialog, setDialog] = useState('')
  const out = p.id && chat?.me === '@' + p.from,
    incoming = p.id && chat?.me === '@' + p.to
  const key = 'payment.tx.' + p.id,
    tx = sessionStorage.getItem(key)
  const api = chat?.api
  async function run(action) {
    if (busy) return
    setBusy(true)
    setError('')
    setDialog('')
    const popup = action === 'checkout' && window.open('about:blank', '_blank')
    if (popup) popup.opener = null
    try {
      if (action === 'send' || action === 'confirm') {
        const hash = tx || (await payWithWallet(p))
        sessionStorage.setItem(key, hash)
        await api('payments/confirm', { id: p.id, hash })
        sessionStorage.removeItem(key)
      } else {
        const next = await api('payments/' + action, { id: p.id })
        if (popup && next.url) popup.location.replace(next.url)
        else if (popup) popup.close()
      }
    } catch (e) {
      if (popup) popup.close()
      if (e.message === '428') setDialog('connect')
      else if (e.message === '422') setDialog('wallet')
      else
        setError(
          sessionStorage.getItem(key)
            ? '送信済みです。再送せず照合してください。'
            : message[e.message] || '操作を完了できませんでした。',
        )
    } finally {
      await refresh()
      setBusy(false)
    }
  }
  const button = (action, title, primary = false) => (
    <Button
      disabled={busy}
      primary={primary}
      onClick={() => (action === 'decline' ? setDialog(action) : run(action))}
    >
      {title}
    </Button>
  )
  return (
    <section className="chat-payment" aria-label="送金" data-state={p.state}>
      <small className="chat-pay-meta">
        <span>{rails[p.rail]}</span>
        <span>{incoming ? '自分宛て' : '@' + p.to + ' 宛て'}</span>
      </small>
      <div className="pay-heading">
        <b>{money(p)}</b>
        <span className="pay-state">
          {p.state === 'completed' && <CheckCircle2 size={15} />}
          {states[p.state]}
        </span>
      </div>
      {p.deductFee &&
        (p.fee != null ? <StripeAmounts payment={p} /> : <small>Stripe手数料は受取額から引かれます。</small>)}
      {out && p.state === 'accepted' && p.rail !== 'stripe' && (
        <small>ガス代は別途テストETHで支払います。</small>
      )}
      <div className="pay-actions">
        {incoming && p.state === 'pending' && (
          <>
            {button('decline', '辞退')}
            {button('accept', '承諾', true)}
          </>
        )}
        {out &&
          p.rail === 'stripe' &&
          ['accepted', 'opening', 'checkout'].includes(p.state) &&
          (p.url ? (
            <a href={p.url} target="_blank" rel="noopener noreferrer">
              Stripeで支払う
            </a>
          ) : (
            button('checkout', 'Stripeで支払う', true)
          ))}
        {out &&
          p.rail !== 'stripe' &&
          p.state === 'accepted' &&
          (tx ? button('confirm', '照合', true) : button('send', 'ウォレットで支払う', true))}
        {(out || incoming) &&
          ['confirming', 'checkout', 'settling'].includes(p.state) &&
          button('sync', '決済状況を確認')}
      </div>
      {out && tx && p.state === 'accepted' && <small>送信済み · 照合待ち</small>}
      {error && <small role="alert">{error}</small>}
      {dialog === 'wallet' && <WalletForm api={api} close={() => setDialog('')} />}
      {dialog === 'connect' && (
        <Modal title="受け取り登録" onClose={() => setDialog('')}>
          <StripeReceiver api={api} />
        </Modal>
      )}
      {dialog === 'decline' && (
        <Modal title="送金を辞退しますか？" onClose={() => setDialog('')}>
          <div className="detail-section">
            <p>{money(p)} の受け取りを辞退します。この操作は取り消せません。</p>
            <div className="dialog-actions">
              <Button onClick={() => setDialog('')}>キャンセル</Button>
              <Button onClick={() => run('decline')}>辞退する</Button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  )
}
