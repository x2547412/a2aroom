import { ChangePost } from './ChangePost'
import { canEditText } from './message-controls'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Languages, Ellipsis, Reply, Copy, Flag, Pencil, Trash2 } from 'lucide-react'
import { createPortal } from 'react-dom'
import { Modal } from './Modal'
import { GlassButton } from './parity/GlassControls'
import { marks, excerpt } from './ChatResponses'
import { ui, locale } from './language'

const clock = new Intl.DateTimeFormat(locale,{hour:'2-digit',minute:'2-digit',hour12:false})
export function PostTime({value}) {
  if (!Number.isSafeInteger(value) || value<=0 || value>8640000000000000)
    return <span>{ui('時刻不明','Time unknown')}</span>
  const date = new Date(value)
  const full = date.toLocaleString(locale,{hour12:false})
  return <time dateTime={date.toISOString()} aria-label={full}>{clock.format(date)}</time>
}

// The action strip follows the actual message, including stickers and payments.
// Use the top layer to escape the scrolling history without duplicating the post.
function PostActions({ id, label, trigger, message, translate, onReply, onReact, onReport, onChange, close }) {
  const panel = useRef(null)
  const [error,setError] = useState(false)
  useLayoutEffect(() => {
    const element = panel.current
    const button = trigger.current
    const content = button.closest('.message-content')
    const own = content.closest('.message-row').classList.contains('own')
    const viewport = window.visualViewport
    const pane = content.closest('.chat-scroll')
    function position() {
      const rect = content.getBoundingClientRect()
      const { offsetWidth: w, offsetHeight: h } = element
      const left = (viewport?.offsetLeft || 0) + 10
      const top = (viewport?.offsetTop || 0) + 10
      const right = left + (viewport?.width || innerWidth) - 20
      const bottom = top + (viewport?.height || innerHeight) - 20
      const above = rect.bottom + h + 4 > bottom && rect.top - h - 8 >= top
      const y = above ? rect.top - h - 8 : rect.bottom + 4
      element.style.left = Math.max(left, Math.min(own ? rect.right - w : rect.left, right - w)) + 'px'
      element.style.top = Math.max(top, Math.min(y, bottom - h)) + 'px'
      element.style.transformOrigin = (own ? 'right ' : 'left ') + (above ? 'bottom' : 'top')
    }
    element.showPopover()
    position()
    element.focus({ preventScroll: true })
    const resize = new ResizeObserver(position)
    resize.observe(content)
    resize.observe(element)
    function follow() {
      const bounds = pane.getBoundingClientRect()
      const target = button.getBoundingClientRect()
      if (target.bottom < bounds.top || target.top > bounds.bottom) element.hidePopover()
      else position()
    }
    pane.addEventListener('scroll', follow)
    viewport?.addEventListener('resize', position)
    return () => {
      resize.disconnect()
      pane.removeEventListener('scroll', follow)
      viewport?.removeEventListener('resize', position)
      element.hidePopover()
    }
  }, [trigger])

  async function copy() {
    try {
      await navigator.clipboard.writeText(message.text.startsWith('[添付]') ? excerpt(message) : message.text)
      close()
    } catch { setError(true) }
  }
  return <div id={id} ref={panel} className="post-actions" popover="auto" role="group"
    tabIndex={-1} aria-label={label} onToggle={event => { if (event.newState === 'closed') close() }}>
    {(onReact || !onReply) && <div className="post-emojis" role="group" aria-label={ui('リアクション','React')}>
      {marks.map(mark=><button key={mark} disabled={!onReact} aria-pressed={message.myReaction===mark}
        onClick={()=>{ close(); onReact(mark) }}>{mark}</button>)}
    </div>}
    <button disabled={!onReply} onClick={()=>{ close(); onReply() }}><Reply size={17}/>{ui('返信','Reply')}</button>
    <button onClick={copy}><Copy size={17}/>{ui('コピー','Copy')}</button>
    {translate && <button onClick={()=>{close();translate()}}><Languages size={17}/>{ui('翻訳','Translate')}</button>}
    {onChange && canEditText(message.text) && <button onClick={()=>{ close(); onChange('edit') }}>
      <Pencil size={16}/>{ui('編集','Edit')}
    </button>}
    {onChange && <button className="post-delete" onClick={()=>{ close(); onChange('delete') }}>
      <Trash2 size={16}/>{ui('削除','Delete')}
    </button>}
    {onReport && <button className="report-trigger" onClick={()=>{ close(); onReport() }}>
      <Flag size={16}/>{ui('通報','Report')}
    </button>}
    {!onReply && !onReact && <small>{ui('投稿できる状態で返信やリアクションが使えます。','Posting access is required.')}</small>}
    {error && <small role="alert">{ui('コピーできませんでした。','Copy failed.')}</small>}
  </div>
}

function ReportPost({message,name,report,close}) {
  const [reason,setReason] = useState('')
  const [state,setState] = useState('ready')
  const busy = state === 'pending'
  async function submit(event) {
    event.preventDefault()
    if (busy || !reason.trim()) return
    setState('pending')
    try {
      await report(message.sequence,reason.trim())
      setState('sent')
    } catch { setState('failed') }
  }
  return <Modal title={ui('投稿を通報','Report post')} onClose={close} closeDisabled={busy}>
    {state==='sent' ? <div className="modal-form">
      <p role="status">{ui('通報を受け付けました。','Report received.')}</p>
      <GlassButton className="primary-button full" onClick={close}>{ui('完了','Done')}</GlassButton>
    </div> : <form className="modal-form stage-form" onSubmit={submit}>
      <blockquote className="report-preview"><strong>{name}</strong><span>{excerpt(message)}</span></blockquote>
      <label>{ui('通報の理由','Reason for reporting')}
        <textarea name="body" rows={3} maxLength={400} required readOnly={busy} value={reason}
          onChange={event=>setReason(event.target.value)}/>
      </label>
      <small>{ui('対象の投稿と理由がルームの管理者に送られます。','The room moderator will receive this post and your reason.')}</small>
      {state==='failed' && <p role="alert">{ui('通報を送信できませんでした。もう一度お試しください。','Could not send the report. Please try again.')}</p>}
      <div className="dialog-actions">
        <button type="button" className="outline-button" disabled={busy} onClick={close}>{ui('キャンセル','Cancel')}</button>
        <GlassButton type="submit" className="primary-button" disabled={busy || !reason.trim()}>{ui('通報を送信','Send report')}</GlassButton>
      </div>
    </form>}
  </Modal>
}

export function PostMenu({message,name,translate,onReply,onReact,report,change}) {
  const [editing,setEditing] = useState(null)
  const [reporting,setReporting] = useState(false)
  const [open,setOpen] = useState(false)
  const trigger = useRef(null)
  const id = useId()
  const label = ui('投稿の操作','Post actions')+' #'+message.sequence
  return <>
    <button type="button" ref={trigger} className="post-more" aria-label={label}
      aria-expanded={open} aria-controls={open ? id : undefined} onClick={()=>setOpen(!open)}>
      <Ellipsis size={19}/>
    </button>
    {open && <PostActions id={id} label={label} trigger={trigger} message={message} translate={translate}
      onChange={change && (kind=>setEditing({kind,message}))}
      onReply={onReply} onReact={onReact} onReport={!change && report && (()=>setReporting(true))} close={()=>setOpen(false)}/>}
    {editing && change && createPortal(<ChangePost message={editing.message} deleting={editing.kind==='delete'}
      change={change} close={()=>{setEditing(null);trigger.current?.focus({preventScroll:true})}}/>,document.body)}
    {reporting && createPortal(<ReportPost message={message} name={name} report={report}
      close={()=>{setReporting(false);trigger.current?.focus({preventScroll:true})}}/>,document.body)}
  </>
}
