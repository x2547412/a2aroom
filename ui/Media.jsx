import { useEffect, useRef, useState } from 'react'
import { Download, FileText, Video, X } from 'lucide-react'
import { GlassButton } from './parity/GlassControls'
import { downloadMedia, previewType } from './media.js'
import './media.css'

const sizeText = bytes => bytes < 1024 * 1024
  ? Math.ceil(bytes / 1024) + ' KB'
  : (bytes / (1024 * 1024)).toFixed(1) + ' MB'

function useObjectUrl(blob) {
  const [url,setUrl] = useState(null)
  useEffect(() => {
    if (!blob) return
    const href = URL.createObjectURL(blob)
    setUrl(href)
    return () => URL.revokeObjectURL(href)
  }, [blob])
  return url
}

function DraftItem({file,remove,disabled}) {
  const kind = previewType(file.type)
  const url = useObjectUrl(kind === 'image' ? file : null)
  return <li className="chat-file media-item">
    {url ? <img src={url} alt="" /> : kind === 'video' ? <Video size={24} /> : <FileText size={24} />}
    <span><span dir="auto">{file.name}</span><small>{sizeText(file.size)}</small></span>
    <GlassButton flat type="button" className="icon-button" disabled={disabled} onClick={remove}
      aria-label={file.name+' の添付を外す'}>
      <X size={18} /><span className="media-sr">添付を外す</span>
    </GlassButton>
  </li>
}

export function MediaDraft({files,remove,disabled,progress}) {
  return <div className="chat-terms media-draft">
    <ul>{files.map((file,i) => <DraftItem file={file} key={file.name+':'+file.size+':'+i}
      disabled={disabled} remove={() => remove(i)} />)}</ul>
    {progress != null && <small role="status">{progress < 100 ? '添付を送信中 '+progress+'%' : '投稿を送信中…'}</small>}
  </div>
}

function Receiver({file,api}) {
  const host = useRef(null)
  const [requested, setRequested] = useState(false)
  const [blob,setBlob] = useState(null)
  const [failed,setFailed] = useState(false)
  const url = useObjectUrl(blob)
  const kind = previewType(file.type)
  const {id,type,key,name,size} = file

  useEffect(() => {
    if (!api || requested || size > 1024 * 1024 || kind === 'video') return
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setRequested(true)
    })
    observer.observe(host.current)
    return () => observer.disconnect()
  }, [requested,api,size,kind])
  useEffect(() => {
    if (!api || !requested || failed) return
    let active = true
    const controller = new AbortController()
    const read = (_,args) => api('media/get',args,controller.signal)
    downloadMedia(read,{id,type,key,name,size}).then(bytes => {
      if (active) setBlob(new Blob([bytes],{type:kind ? type : 'application/octet-stream'}))
    },() => {
      if (active) setFailed(true)
    })
    return () => { active = false; controller.abort() }
  }, [requested,api,id,type,key,name,size,kind,failed])
  const label = <><span dir="auto">{name}</span><small>{sizeText(size)}</small></>
  return <div ref={host} className="chat-file media-received">
    {url && kind === 'image' && <img src={url} alt={name} />}
    {url && kind === 'video' && <video controls playsInline preload="metadata" src={url} aria-label={name} />}
    {url ? <a download={name} href={url} aria-label={name+' を保存'}><Download size={16} />{label}</a>
      : <button type="button" disabled={!api || (requested && !failed)}
          onClick={() => { setFailed(false); setRequested(true) }}>
          {kind === 'video' ? <Video size={16} /> : <FileText size={16} />}
          {label}
          <span>{!api ? 'ログインが必要です' : failed ? '再試行' : requested ? '取得中…' : '開く'}</span>
        </button>}
  </div>
}

export function MediaMessage({media,api}) {
  return <div className="media-message">
    {media.files.map((file,i) => <Receiver key={i+':'+file.id} file={file} api={api} />)}
    {media.caption && <span className="message-body">{media.caption}</span>}
  </div>
}
