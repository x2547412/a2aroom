import {useLayoutEffect,useRef,useState} from 'react'
import {Check,Copy,ExternalLink,Waypoints} from 'lucide-react'
import {Modal} from './Modal'
import {GlassButton,GlassCheckbox} from './parity/GlassControls'
import {t} from './SignInMethods'

function Code({value,reply}){
  const field=useRef(null)
  const [copied,setCopied]=useState(false)
  async function copy(){
    try{
      await navigator.clipboard.writeText(value)
      setCopied(true)
    }catch{
      field.current?.focus()
      field.current?.select()
    }
  }
  return <>
    <label>{reply?t('承認コード','Approval code','授权码'):t('申請コード','Request code','申请码')}
      <textarea ref={field} data-route="output" readOnly dir="ltr" rows={2} translate="no" spellCheck={false}
        value={value} onFocus={e=>e.target.select()}/>
    </label>
    <GlassButton type="button" flat className={reply?'primary-button':'outline-button'} data-route="copy" onClick={copy}>
      {copied?<Check size={16} aria-hidden="true"/>:<Copy size={16} aria-hidden="true"/>}
      <span aria-live="polite">{copied?t('コピーしました','Copied','已复制'):t('コードをコピー','Copy code','复制代码')}</span>
    </GlassButton>
  </>
}

function RouteDialog({route,title,close}){
  const {sites=[],joined,visiting,until}=route
  const [host,select]=useState(sites[0]?.host)
  const site=sites.find(s=>s.host===host)
  const [input,edit]=useState('')
  const [output,show]=useState('')
  const [consent,agree]=useState(false)
  const [confirm,ask]=useState(false)
  const [busy,wait]=useState(false)
  const [failed,fail]=useState(false)
  const cancel=useRef(null)
  const pending=useRef(null)
  useLayoutEffect(()=>()=>{pending.current=null},[])
  useLayoutEffect(()=>{if(confirm)cancel.current?.focus()},[confirm])
  function choose(next){
    if(pending.current)return
    select(next)
    edit('')
    agree(false)
    show('')
    fail(false)
  }
  async function act(op){
    if(pending.current)return
    const token=input.trim()
    if(op==='end' && (!visiting || !confirm))return
    if(op!=='end' && (!site || visiting))return
    if(op==='grant' && (!joined || !consent || !token || output))return
    if(op==='request' && (joined || output))return
    if(op==='accept' && (joined || !output || !token))return
    const request={}
    pending.current=request
    wait(true)
    fail(false)
    try{
      const result=op==='end'?await route.end()
        :op==='request'?await route.request(site):await route[op](site,token)
      if(pending.current!==request)return
      if(op==='end' || op==='accept')close()
      else show(result)
    }catch{
      if(pending.current===request){fail(true);agree(false)}
    }finally{
      if(pending.current===request){pending.current=null;wait(false)}
    }
  }

  return <Modal title={title} subtitle={route.name} onClose={close} closeDisabled={busy}>
    <div className="modal-form stage-form storage-review direct-form" aria-busy={busy}>
      {visiting ? <>
        {Number.isFinite(until) && <p>{t('このサーバーでの一時投稿の期限','Temporary posting here expires at','此服务器的临时发帖权限截止于')}{' '}
          <time dateTime={new Date(until).toISOString()}>{new Date(until).toLocaleTimeString()}</time></p>}
        {confirm ? <>
          <p>{t('一時投稿を終了しますか？ 元のサーバーでは引き続き参加できます。',
            'End temporary posting? You will stay a member on the original server.',
            '结束临时发帖？你仍是原服务器上的成员。')}</p>
          <GlassButton ref={cancel} type="button" flat className="outline-button" disabled={busy}
            onClick={()=>{ask(false);fail(false)}}>{t('キャンセル','Cancel','取消')}</GlassButton>
          <GlassButton type="button" flat className="primary-button agent-delete-submit" disabled={busy}
            data-route="confirm-end" onClick={()=>act('end')}>{t('終了する','End posting','结束发帖')}</GlassButton>
        </> : <GlassButton type="button" flat className="outline-button" data-route="end" onClick={()=>ask(true)}>
          {t('一時投稿を終了','End temporary posting','结束临时发帖')}</GlassButton>}
      </> : site && <>
        <label className="select-field">{joined?t('別の保管先','Alternate server','备用服务器'):t('参加したサーバー','Original server','原服务器')}
          <select dir="ltr" data-route="site" value={host} disabled={busy} onChange={e=>choose(e.target.value)}>
            {sites.map(s=><option key={s.host} value={s.host}>{new URL(s.origin).host}</option>)}
          </select>
        </label>
        <p><a href={site.origin+'/#'+route.id} data-route="link" target="_blank" rel="noopener noreferrer">
          <bdi dir="ltr">{new URL(site.origin).host}</bdi>{' '}{t('で開く（別タブ）','Open in new tab','在新标签页打开')} <ExternalLink size={14} aria-hidden="true"/>
        </a></p>
        {joined && output ? <>
          <p role="status">{t('5分以内に、申請したタブに承認コードを貼り付けてください。',
            'Paste the approval code in the requesting tab within five minutes.',
            '请在五分钟内将授权码粘贴到申请时使用的标签页。')}</p>
          <Code value={output} reply/>
        </> : <>
          {!output && <small>{joined
            ?t('別の保管先で自分のアカウントにログインし、そこで作った申請コードだけを使ってください。',
              'Sign in separately on the other server. Only use a request code you created there yourself.',
              '请在备用服务器单独登录。只使用自己在该处生成的申请码。')
            :t('元のサーバーにもログインし、自分のタブ間でのみコードをやり取りしてください。',
              'Sign in separately on the original server. Exchange codes only between your own tabs.',
              '请另行登录原服务器。仅在自己的标签页之间传递代码。')}</small>}
          {output && <>
            <small>{t('元のサーバーで申請コードを承認し、5分以内にここで完了してください。',
              'Approve this request on the original server and finish here within five minutes.',
              '请在原服务器批准申请，并在五分钟内回到这里完成操作。')}</small>
            <Code value={output}/>
          </>}
          {!joined && !output ? <GlassButton type="button" flat className="primary-button" data-route="request"
            disabled={busy} onClick={()=>act('request')}>{t('申請コードを作成','Create request code','生成申请码')}</GlassButton> : <>
            <label>{joined?t('申請コード','Request code','申请码'):t('承認コード','Approval code','授权码')}
              <textarea rows={2} data-route="input" autoComplete="off" dir="ltr" translate="no" spellCheck={false}
                autoCapitalize="none" disabled={busy} value={input} maxLength={18000}
                onChange={e=>{edit(e.target.value);agree(false);fail(false)}}/>
            </label>
            {joined && <>
              <small>{t('鍵は端末に残ります。ここでログアウトしても権限は続き、移動先での終了、期限切れ、メンバー削除で失効します。',
                'Keys stay on this device. Signing out here does not revoke access. It ends on the other server, at expiry or on member removal.',
                '密钥留在本设备上。在此退出登录不会撤销权限。在备用服务器结束、到期或成员被移除时权限失效。')}</small>
              <label className="storage-consent"><GlassCheckbox data-route="consent" checked={consent} disabled={busy}
                onChange={e=>agree(e.target.checked)}/>
                {t('このルームで、移動先から私として最長30分間投稿することを許可します。',
                  'Allow posting as me in this room from the other server for up to 30 minutes.',
                  '允许备用服务器在此房间以我的身份发帖，最长 30 分钟。')}</label>
            </>}
            <GlassButton type="button" flat className="primary-button" data-route={joined?'grant':'accept'}
              disabled={busy || !input.trim() || (joined && !consent)} onClick={()=>act(joined?'grant':'accept')}>
              {joined?t('承認コードを発行','Issue approval code','生成授权码'):t('一時投稿を開始','Start temporary posting','开始临时发帖')}
            </GlassButton>
          </>}
        </>}
      </>}
      {failed && <p role="alert">{visiting
        ?t('終了を確認できません。参加状態をご確認ください。','Could not confirm the change. Check your access.','无法确认是否已结束，请检查权限。')
        :t('サーバー、コードの期限、ログイン状態をご確認ください。','Check both servers, code expiry and sign-in status.','请检查服务器、代码有效期和登录状态。')}</p>}
    </div>
  </Modal>
}

export function ReplicaRoute({route}){
  const [open,setOpen]=useState(false)
  const title=route.visiting?t('一時投稿','Temporary posting','临时发帖'):t('別のサーバーで開く','Open on another server','在其他服务器上打开')
  // A directory poll may replace the route object. Keep drafts only while the
  // room, access and pinned destinations are unchanged.
  const key=JSON.stringify([route.id,route.joined,route.visiting,route.until,
    route.sites?.map(site=>[site.host,site.origin]).sort()])
  useLayoutEffect(()=>{setOpen(false)},[key])
  if(!route.visiting && !route.sites?.length)return null
  return <>
    <button type="button" className="toolbar-button" data-replica-route="" aria-haspopup="dialog"
      aria-label={title} onClick={()=>setOpen(key)}><Waypoints size={19} aria-hidden="true"/></button>
    {open===key && <RouteDialog route={route} title={title} close={()=>setOpen(false)}/>}
  </>
}
