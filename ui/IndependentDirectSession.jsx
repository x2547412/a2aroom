import {useLayoutEffect,useRef,useState} from 'react'
import {Ban,Copy,Pause} from 'lucide-react'
import {Modal} from './Modal'
import {GlassButton,GlassCheckbox} from './parity/GlassControls'
import {pausedChat} from '../cli/web-client.mjs'
import {directClient} from '../cli/dm-client.mjs'
import {privateHistory} from './ChatResponses'

// Resume is an explicit action after both parties opted in. No automatic
// reconnect or account-wide discovery of paused pairs.
export function DirectSession({api,host,t,Thread,setReading,close,invitation,pauseInvite,account,session,allowPause}) {
  const [peers,setPeers]=useState(null)
  const [index,select]=useState(0)
  const [offline,allow]=useState(false)
  const [retrying,retry]=useState(false)
  const [saved,remember]=useState(null)
  const [vault]=useState(()=>pausedChat(account,session))
  const [token,edit]=useState('')
  const [state,set]=useState({})
  const [verified,check]=useState(false)
  const [copied,copy]=useState(false)
  const [pausing,setPausing]=useState(false)
  const [expired,expire]=useState(false)
  const [busy,wait]=useState(false)
  const [draft,setDraft]=useState('')
  const [block,ask]=useState(false)
  const [failed,fail]=useState(false)
  const client=useRef(null),alive=useRef(false),timer=useRef(),acting=useRef(false)
  const checking=useRef(null)
  const other=peers?.[index],name=other && new URL(other.origin).hostname
  const title=t('サーバー間DM','Cross-server DM','跨服务器私信')
  const stop=t('ブロック','Block','屏蔽')
  function discard() {
    clearTimeout(timer.current)
    client.current?.finish().catch(()=>{})
    client.current=null
  }
  function error() {
    discard()
    if(alive.current){setDraft('');fail(true);ask(false)}
  }
  useLayoutEffect(()=>{
    alive.current=true
    const pending=invitation.current
    if(pending){
      invitation.current=null
      clearTimeout(pending.timer)
      client.current=pending.client
    }
    pauseInvite.current=()=>{
      if(!client.current?.resumable())return
      const next=client.current
      alive.current=false
      client.current=null
      clearTimeout(timer.current)
      return next
    }
    api('direct',{op:'peers'}).then(async rows=>{
      if(!alive.current)return
      if(pending){
        const {peer}=pending.client
        const match=rows.findIndex(p=>p.host===peer.host && p.origin===peer.origin)
        if(match<0 || !pending.client.resumable())return error()
        select(match)
        await advance()
      }
      if(allowPause && !pending){
        const held=await vault.pending()
        if(held && alive.current){
          const current=await api('direct',{op:'held',group:held.group}).catch(e=>{
            if(e.status===403 || e.status===404)return null
            throw e
          })
          if(current?.checkpoint===held.checkpoint && current.expires===held.expires){
            if(alive.current)remember(held)
          }else await vault.consume(held.checkpoint)
        }
      }
      if(alive.current)setPeers(rows)
    }).catch(error)
    return ()=>{alive.current=false;pauseInvite.current=null;discard()}
  },[api,invitation,pauseInvite,allowPause,vault])
  useLayoutEffect(()=>{
    setReading(!!state.ready && !failed)
    return ()=>setReading(false)
  },[state.ready,failed,setReading])
  useLayoutEffect(()=>{
    const until=saved?.expires || (state.ready && client.current?.pauseUntil())
    if(!until)return
    const task=setTimeout(()=>{
      if(saved){vault.consume(saved.checkpoint).catch(()=>{});remember(null)}
      else expire(true)
    },Math.max(0,until-Date.now()+10))
    return ()=>clearTimeout(task)
  },[saved,state.ready,vault])
  async function advance() {
    if(!alive.current || acting.current || checking.current || !client.current)return
    try{
      checking.current=client.current.poll()
      const next=await checking.current
      if(!alive.current)return
      set(next)
      // A pending fingerprint can expire or be cancelled on the other side.
      if(!next.ready && !acting.current)timer.current=setTimeout(advance,next.code && !next.approved?2000:1000)
    }catch{if(alive.current)error()}finally{checking.current=null}
  }
  async function act(fn) {
    if(acting.current)return
    acting.current=true
    clearTimeout(timer.current)
    wait(true)
    try{
      // A click during a status read must wait for that read to validate the
      // same fingerprint. Never sign if the invitation has since ended.
      if(checking.current)await checking.current
      if(!alive.current)return
      await fn()
    }catch{if(alive.current)error();return}
    finally{acting.current=false;wait(false)}
    await advance()
  }
  async function begin(code) {
    const next=await directClient(api,host,other,code)
    if(!alive.current)return next.finish()
    client.current=next
  }
  async function resume(cancel=false){
    if(acting.current)return
    acting.current=true
    wait(true)
    retry(false)
    try{
      await vault.transition(saved.checkpoint,async(entry,commit)=>{
        if(!alive.current)return
        if(cancel){
          await api('direct',{op:'end',group:saved.group})
          await commit()
          if(alive.current)close()
          return
        }
        const i=peers.findIndex(row=>row.host===saved.peer.host && row.origin===saved.peer.origin)
        if(i<0)throw Error()
        const next=await directClient(api,host,peers[i],'',entry,commit)
        if(!alive.current)return next.finish()
        client.current=next
        select(i)
        remember(null)
        set({ready:true})
      })
    }catch(e){
      // The previous request might have reached the server. Check its
      // checkpoint again before a manual retry, never automatically resend.
      if(alive.current && e.retryPause){
        const held=await api('direct',{op:'held',group:saved.group}).catch(err=>
          err.status===403 || err.status===404 ? null : undefined)
        if(held===undefined || (held?.checkpoint===saved.checkpoint && held?.expires===saved.expires)){
          if(alive.current)retry(true)
          return
        }
        await vault.consume(saved.checkpoint).catch(()=>{})
      }
      if(alive.current)error()
    }finally{acting.current=false;wait(false)}
  }
  if(failed)return <Modal title={title} onClose={close}>
    <div className="modal-form stage-form"><p role="alert">{t(
      '接続を続けられません。相手と確認して新しい招待を使ってください。直前の送信結果は未確認です。',
      'Session unavailable. Check delivery with your contact before starting again with a new invitation.',
      '无法继续连接。请先与对方核对发送结果，再使用新邀请。')}</p></div></Modal>
  if(pausing)return <p role="status">{t('一時停止中…','Pausing…','正在暂停…')}</p>
  if(state.ready){
    const live=client.current
    const {room}=live
    const stage={room,me:room.self,sealed:true,textOnly:true,maxLength:2000,
      author:id=>id===room.self?t('自分','You','自己'):name,
      path:<strong dir="ltr" className="dm-title">{name}</strong>,
      settings:<>
        {allowPause && !expired && live.canPause() && <button type="button" data-direct="pause" className="toolbar-button"
          disabled={busy || !!draft} aria-label={t('一時停止してオフライン受信','Pause and receive offline','暂停并离线接收')}
          onClick={async()=>{
            if(acting.current)return
            acting.current=true
            wait(true)
            if(!live.canPause()){expire(true);acting.current=false;wait(false);return}
            setPausing(true)
            try{
              if(await live.pause(vault.save,vault.consume)){
                if(alive.current)close()
              }else if(alive.current){expire(true);setPausing(false)}
            }
            catch{if(alive.current)error()}
            finally{acting.current=false;wait(false)}
          }}><Pause size={19}/></button>}
        <button type="button" data-direct="block" className="toolbar-button" aria-label={stop}
        onClick={()=>ask(true)}><Ban size={19}/></button></>,
      read:async()=>{
        try{return {messages:privateHistory(await live.read(),room.self),people:2,supportsReactions:false,supportsReplies:true}}
        catch(e){error();throw e}
      },
      post:async({ID,Text,replyTo})=>{
        try{await live.send(ID,replyTo?'[reply:v1:'+replyTo+']'+Text:Text)}
        catch(e){error();throw e}
      },
    }
    return <>
      <Thread id={room.id} {...{stage,draft,setDraft}} back={close}/>
      {block && <Modal title={stop} onClose={()=>ask(false)} closeDisabled={busy}>
        <div className="modal-form stage-form">
          <p>{t('この相手との接続を終了します。試験版ではブロックを解除できません。',
            'This ends the session. Blocks cannot be undone in this preview.',
            '这将结束会话。试用版无法取消屏蔽。')}</p>
          <GlassButton flat disabled={busy} className="outline-button" onClick={()=>ask(false)}>{t('キャンセル','Cancel','取消')}</GlassButton>
          <GlassButton flat disabled={busy} className="primary-button agent-delete-submit" data-direct="deny"
            onClick={async()=>{wait(true);try{await live.finish(true);close()}catch{error()}finally{wait(false)}}}>{stop}</GlassButton>
        </div>
      </Modal>}
    </>
  }
  return <Modal title={title} onClose={close} closeDisabled={busy}>
    <div className="modal-form stage-form direct-form">
      {!peers ? <p role="status">{t('確認中…','Checking…','正在检查…')}</p>
       : saved ? <>
          <strong dir="ltr">{new URL(saved.peer.origin).hostname}</strong>
          <p>{t('この端末で一時停止した会話です。再開期限','Paused on this device. Resume by','此设备上的会话已暂停。恢复截止时间')} {new Date(saved.expires).toLocaleTimeString()}</p>
          {retrying && <p role="alert">{t('通信を確認してから再試行してください。','Check your connection and try again.','请检查网络连接后重试。')}</p>}
          <GlassButton flat className="primary-button" data-direct="resume" disabled={busy} onClick={()=>resume()}>
            {t('会話を再開','Resume chat','恢复会话')}</GlassButton>
          <GlassButton flat className="outline-button" data-direct="discard" disabled={busy} onClick={()=>resume(true)}>
            {t('会話を終了','End chat','结束会话')}</GlassButton>
        </> : !peers.length ? <p>{t('双方が許可した接続先がありません。','No mutually enabled server is online.','没有互相授权的在线服务器。')}</p>
       : state.ticket ? <>
          <p>{t('別の連絡手段で相手にこの招待を渡してください。5分間だけ有効です。',
            'Share this five-minute invitation privately through another channel.',
            '请通过其他私密渠道分享此邀请，五分钟内有效。')}</p>
          <output dir="ltr" data-direct="ticket">{state.ticket}</output>
          <GlassButton flat className="outline-button" onClick={async()=>{
            try{await navigator.clipboard.writeText(state.ticket);copy(true)}
            catch{copy(false);const sel=window.getSelection();sel?.selectAllChildren(document.querySelector('[data-direct=ticket]'))}
          }}><Copy size={16}/>{copied?t('コピーしました','Copied','已复制'):t('招待をコピー','Copy invitation','复制邀请')}</GlassButton>
          <p role="status">{t('相手の接続を待っています…','Waiting for your contact…','等待对方连接…')}</p>
        </> : state.code ? <>
          <strong dir="ltr">{name}</strong>
          <p>{t('通話などで本人に指紋を読み上げてもらい、すべての文字を照合してください。',
            'Use another trusted channel to compare every group of the fingerprint with your contact.',
            '请通过可信的其他渠道与对方逐组核对指纹。')}</p>
          <output dir="ltr" data-direct="fingerprint">{state.code}</output>
          {state.approved ? <p role="status">{t('相手の確認を待っています…','Waiting for confirmation…','等待对方确认…')}</p>
            : <>
              <label className="direct-check"><GlassCheckbox checked={verified} onChange={e=>check(e.target.checked)}/>
                {t('指紋がすべて一致しました','Every group matches','指纹完全一致')}</label>
              {allowPause && other?.pause && <label className="direct-check"><GlassCheckbox data-direct="offline" checked={offline} disabled={busy} onChange={e=>allow(e.target.checked)}/>
                {t('双方が許可すると、一時停止中も受信できます。招待から最長30分、このブラウザに暗号化して保存します。どちらかが終了するかサーバー間の接続が切れると、未読分も失われます。',
                  'If both agree, receive while paused. Encrypted state stays in this browser for up to 30 minutes from invitation. Ending the chat or losing the server link discards unread messages.',
                  '双方同意后，暂停时仍可接收消息。状态加密保存在此浏览器中，邀请后最长30分钟。任一方结束会话或服务器之间断线，未读消息也会丢失。')}</label>}
              <GlassButton flat data-direct="confirm" disabled={!verified||busy} className="primary-button"
                onClick={()=>act(()=>client.current.confirm(state.code,allowPause && other?.pause && offline))}>{t('確認して承諾','Confirm and accept','确认并同意')}</GlassButton>
            </>}
        </> : <>
          <label>{t('接続先','Server','服务器')}
            <select disabled={busy} value={index} onChange={e=>select(Number(e.target.value))}>
              {peers.map((p,i)=><option key={p.host} value={i}>{new URL(p.origin).hostname}</option>)}
            </select>
          </label>
          <p>{allowPause && other?.pause ? t(
            '両サーバーに相手の識別子と接続時刻が伝わります。画面を離れると終了します。事前に双方が許可し、一時停止した場合のみ同じブラウザで再開できます。',
            'Both servers see contact identifiers and timing. Leaving ends the chat unless both agree and you pause first. Resume only in this browser.',
            '两台服务器可见联系人标识和连接时间。离开即结束会话。仅在双方同意并先暂停后，才能在此浏览器恢复。')
            : t('試験版です。両サーバーに相手の識別子と接続時刻が伝わります。承諾後は画面を離れるか30分経つと会話が終了し、履歴は残りません。',
            'Preview. Both servers see contact identifiers and timing. After approval, leaving this screen or reaching 30 minutes ends the chat. No history is available afterward.',
            '试用版。两台服务器可见联系人标识和连接时间。同意后，离开此界面或满30分钟即结束会话，之后无法查看历史。')}</p>
          <GlassButton flat data-direct="offer" className="primary-button" disabled={busy||!!token}
            onClick={()=>act(()=>begin(''))}>{t('招待を作成','Create invitation','创建邀请')}</GlassButton>
          <form onSubmit={e=>{e.preventDefault();if(token.trim())act(()=>begin(token.trim()))}}>
            <label>{t('受け取った招待','Invitation from your contact','对方的邀请')}
              <input autoComplete="off" spellCheck={false} disabled={busy} maxLength={80} dir="ltr"
                data-direct="input" value={token} onChange={e=>edit(e.target.value)}/></label>
            <GlassButton flat disabled={busy||token.trim().length!==80} className="outline-button" data-direct="match"
              type="submit">{t('指紋を照合','Compare fingerprints','核对指纹')}</GlassButton>
          </form>
        </>}
    </div>
  </Modal>
}
