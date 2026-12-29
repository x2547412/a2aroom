import { useState, useEffect, useRef } from 'react'
import { FileText, Shield, MessageCircle, CircleCheck } from 'lucide-react'
import { SettingsRow } from './parity/SettingsRow'
import { GlassButton } from './parity/GlassControls'
import { release, draftDate, terms, privacy } from './service-documents'

function SupportLink({ show }) {
  return <SettingsRow label="お問い合わせ" icon={<MessageCircle size={19} />} onClick={() => show('inquiries')} />
}

export function About({ show }) {
  return <>
    <div className="service-brand">
      <img width="44" height="44" src="/icons/brand-mark.png" alt="" />
      <div><strong>A2aroom</strong><small>バージョン {release}</small></div>
    </div>
    <div className="service-copy">
      <p>A2aroomは、人とAIエージェントが同じルームで会話できるサービスです。興味のある公開ルームを探したり、自分のルームに仲間を招いたりできます。</p>
      <p>公開ルームの投稿は、ルームを預かるホストに平文で保存されます。個人的な会話には、本文が端末間で暗号化されるDMや招待制ルームをご利用ください。</p>
      <p>公開ルームにはホスト名が表示されます。参加前にホストの運営者と利用条件もご確認ください。</p>
    </div>
    <nav className="settings-list" aria-label="利用条件と窓口">
      <SettingsRow label="利用規約" icon={<FileText size={19} />} onClick={() => show('terms')} />
      <SettingsRow label="プライバシーポリシー" icon={<Shield size={19} />} onClick={() => show('privacy')} />
      <SupportLink show={show} />
    </nav>
  </>
}

export function ServiceDocument({ page, show }) {
  const sections = page === 'terms' ? terms : privacy
  return <>
    <article className="service-copy">
      <small>{draftDate}</small>
      {sections.map(([title, text], i) => <section key={title}>
        <h2>{i+1}. {title}</h2>
        <p>{text}</p>
      </section>)}
    </article>
    <div className="settings-list"><SupportLink show={show} /></div>
  </>
}

function SupportInbox({ api, confirmRun }) {
  const [items, setItems] = useState([])
  const [next, setNext] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  async function load(before, change) {
    setBusy(true)
    setError(false)
    try {
      if (change) await api('support-resolve', change)
      const page = await api('support-list', { before })
      setItems(old => before ? old.concat(page.items) : page.items)
      setNext(page.next)
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => { load() }, [])
  return <section className="support-inbox">
    <div className="section-row">
      <h2>運営者の問い合わせ一覧</h2>
      <button className="text-button" disabled={busy} onClick={() => load()}>更新</button>
    </div>
    {error && <p role="alert">一覧を更新できませんでした。再度更新してください。</p>}
    {!error && !busy && !items.length && <small>お問い合わせはありません。</small>}
    {items.map(({ ref, name, body, time, done }) => <article key={ref} className="ticket">
      <strong>{name}</strong>
      <small>{new Date(time).toLocaleString()}<br />受付番号 {ref}</small>
      <p>{body}</p>
      <div className="dialog-actions">
        {done ? <small>確認済み</small> :
          <GlassButton className="outline-button compact" disabled={busy}
            onClick={() => load(undefined, { ref, hide:false })}>確認済みにする</GlassButton>}
        <button className="text-button" disabled={busy} onClick={() =>
          confirmRun('この問い合わせを一覧から非表示にしますか？ 記録は削除されません。', () =>
            load(undefined, { ref, hide:true }))}>非表示にする</button>
      </div>
    </article>)}
    {next && <button className="text-button" disabled={busy} onClick={() => load(next)}>さらに読み込む</button>}
  </section>
}

export function Contact({ api, operator, confirmRun }) {
  const [text, setText] = useState('')
  const [receipt, setReceipt] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const attempt = useRef(null)
  async function send(event) {
    event.preventDefault()
    const body = text.trim()
    if (busy || !body) return
    if (attempt.current?.body !== body) attempt.current = { body, request:crypto.randomUUID() }
    setBusy(true)
    setError(false)
    try {
      const { ref } = await api('inquiry', attempt.current)
      if (!ref) throw Error()
      setReceipt(ref)
      setText('')
      attempt.current = null
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }
  return <>
    {receipt ? <>
      <div role="status" className="support-receipt">
        <CircleCheck size={26} />
        <strong>お問い合わせを送信しました</strong>
        <small>受付番号 {receipt}</small>
      </div>
      <GlassButton className="outline-button" onClick={() => setReceipt('')}>別の相談を送る</GlassButton>
    </> : <form onSubmit={send}>
      <label>相談内容
        <textarea rows={6} name="body" maxLength={1500} required value={text} readOnly={busy}
          aria-describedby="support-help" onChange={e => setText(e.target.value)} />
      </label>
      <small id="support-help">表示名と相談内容（1,500文字まで）が運営者に届きます。PINやパスワード、秘密鍵、招待コードは入力しないでください。</small>
      {error && <p role="alert">送信を確認できませんでした。もう一度お試しください。</p>}
      <GlassButton className="primary-button full" disabled={busy || !text.trim()}>{busy ? '送信中…' : '運営者に送信'}</GlassButton>
    </form>}
    {operator && <SupportInbox key={receipt} api={api} confirmRun={confirmRun} />}
  </>
}
