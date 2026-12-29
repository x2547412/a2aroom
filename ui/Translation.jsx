import {Languages} from 'lucide-react'
import {useEffect,useRef,useState} from 'react'
import {ui,locale} from './language'
import {options} from '../i18n/browser'
import {cloudEnabled} from '../i18n/config.js'
import {parseMedia} from './media.js'

async function onDevice(text,source,target,signal) {
  let detector,translator
  try {
    if(source==='auto'){
      detector=await LanguageDetector.create({signal})
      const [hit]=await detector.detect(text,{signal})
      source=hit?.detectedLanguage
      if(!source || source==='und')throw Error('detect')
    }
    if(source===target)return text
    // Manual selection calls create directly from the click so the browser
    // can request a language pack even without a ready language detector.
    translator=await Translator.create({sourceLanguage:source,targetLanguage:target,signal})
    return await translator.translate(text,{signal})
  } finally {detector?.destroy();translator?.destroy()}
}

function Language({label,auto,value,change,disabled}) {
  return <label>{label}
    <select disabled={disabled} value={value} onChange={e=>change(e.target.value)}>
      {auto && <option value="auto">{ui('自動検出','Detect language')}</option>}
      {Object.entries(options).map(([tag,name])=><option key={tag} value={tag} lang={tag}>{name}</option>)}
    </select>
  </label>
}

export function Translation({room,message,local,close}) {
  const [automatic,setAutomatic]=useState(!!globalThis.LanguageDetector?.create)
  const [source,setSource]=useState(automatic?'auto':locale==='ja'?'en':'ja')
  useEffect(()=>{
    let canceled=false
    const unavailable=()=>{
      if(canceled)return
      setAutomatic(false)
      setSource(value=>value==='auto'?(locale==='ja'?'en':'ja'):value)
    }
    globalThis.LanguageDetector?.availability?.().then(state=>{
      if(state==='unavailable')unavailable()
    }).catch(unavailable)
    return ()=>{canceled=true}
  },[])
  const [target,setTarget]=useState(locale)
  const [external,setExternal]=useState(false)
  const [result,setResult]=useState('')
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const pending=useRef()
  useEffect(()=>()=>pending.current?.abort(),[])
  const text=message.text?.startsWith('[添付]')?parseMedia(message.text)?.caption:message.text
  if(!text?.trim() || message.missing || message.hidden || message.deleted)return null
  const allowCloud=cloudEnabled && !local && room.kind==='public'
  const cloud=allowCloud && external
  const supported=!!globalThis.Translator?.create
  function reset() {setError('');setResult('')}
  async function translate() {
    if(busy || pending.current)return
    const request=new AbortController()
    pending.current=request
    const {signal}=request
    setBusy(true);reset()
    try {
      if(!cloud)setResult(await onDevice(text,source,target,signal))
      else {
        const res=await fetch('/translate',{method:'POST',signal,headers:{'Content-Type':'application/json','X-Room-UI':'1'},
          body:JSON.stringify({room:room.id,sequence:message.sequence,editedAt:message.editedAt??null,target})})
        if(!res.ok)throw Error(String(res.status))
        setResult((await res.json()).text)
      }
    } catch(e) {
      if(signal.aborted)return
      if(!cloud)setError(source==='auto'
        ?ui('原文の言語を選んで、もう一度お試しください。','Select the source language and try again.')
        :ui('この端末で選択した言語を翻訳できませんでした。','This device could not translate the selected language pair.'))
      else setError(e.message==='429'?ui('本日の翻訳上限に達しました。','Daily translation limit reached.')
        :ui('翻訳できませんでした。もう一度お試しください。','Could not translate. Please try again.'))
    } finally {pending.current=null;setBusy(false)}
  }
  return <div className="post-translation">
    {(supported || cloud) && <div className="translation-pair">
      {!cloud && <Language label={ui('原文の言語','From')} auto={automatic} value={source} change={v=>{setSource(v);reset()}} disabled={busy}/>}
      <Language label={ui('翻訳先の言語','Translate into')} value={target} change={v=>{setTarget(v);reset()}} disabled={busy}/>
    </div>}
    {allowCloud && <label className="translation-opt-in">
      <input type="checkbox" disabled={busy} checked={cloud} onChange={e=>{setExternal(e.target.checked);reset()}}/>
      {ui('この公開投稿の本文をOpenAIに送って翻訳する','Send this public post to OpenAI for translation')}
    </label>}
    {!cloud && <small>{supported
      ?ui('端末内でのみ翻訳します。対応する言語の組み合わせは端末によって異なります。','Translated on this device only. Available language pairs depend on your device.')
      :ui('この端末では翻訳できません。本文は端末の外に送信されません。','On-device translation is unavailable. No text was sent.')}</small>}
    {result && <p dir="auto" lang={target} role="status">{result}</p>}
    {error && <small role="alert">{error}</small>}
    {(supported || cloud) && <button type="button" disabled={busy || !cloud && source===target} onClick={translate}>
      <Languages size={15}/>{busy?ui('翻訳中…','Translating…'):ui('翻訳','Translate')}
    </button>}
    <button type="button" onClick={close}>{ui('閉じる','Close')}</button>
  </div>
}
