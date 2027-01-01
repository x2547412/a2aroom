import {useState,useEffect,useRef} from 'react'
import {OctagonX} from 'lucide-react'
import {Modal} from './Modal'
import {RoomKind} from './ConversationFields'
import {GlassButton,GlassCheckbox} from './parity/GlassControls'
import {t} from './SignInMethods'

export function ReplicaCreate({choose,kinds,close,creator,saved}){
  const client=useRef(creator)
  const [data,show]=useState(null)
  const [round,retry]=useState(0)
  const [busy,setBusy]=useState(false)
  const [failed,fail]=useState(false)
  const [agreed,consent]=useState(false)
  useEffect(()=>{
    let current=true
    client.current.preview().then(value=>{if(current)show(value)},()=>{if(current)fail(true)})
    return ()=>{current=false}
  },[round])
  function reload(){
    show(null)
    fail(false)
    consent(false)
    retry(n=>n+1)
  }
  async function submit(event){
    event.preventDefault()
    if(busy || !data)return
    const value=new FormData(event.currentTarget).get('title')?.trim()
    if(!data.pending && (!value || !agreed))return
    setBusy(true)
    try{
      const id=data.pending ? await client.current.check(data.pending) : await client.current.open(data.hosts,value)
      await saved(id)
    }catch{
      setBusy(false)
      if(data.pending)fail(true)
      else reload()
    }
  }
  return <Modal title={t('新しい会話','New conversation','新对话')} onClose={close} closeDisabled={busy}>
    <form className="modal-form storage-review" onSubmit={submit} data-replica-create="">
      <RoomKind kind="replica" kinds={kinds} choose={busy?()=>{}:choose}/>
      {!data && (!failed ? <small role="status">{t('保管先を確認中…','Checking storage…','正在检查服务器…')}</small> :
        <><p role="alert">{t('保管先を3台確保できません。','Three storage hosts are unavailable.','无法连接三台存储服务器。')}</p>
          <GlassButton type="button" flat className="outline-button" onClick={reload}>{t('再確認','Check again','重新检查')}</GlassButton></>)}
      {data?.pending && <>
        <p role="status">{t('前の作成結果が未確認です。再送せずに確認できます。','A previous creation is unconfirmed. Check without resending.','上次创建结果待确认。查询不会重新提交。')}</p>
        <small><span dir="ltr" className="replica-pin">{data.pending.room}</span></small>
        {failed && <p role="alert">{t('まだ確認できません。照会をやめても作成は取り消せません。','Still unconfirmed. Forgetting the receipt cannot undo creation.','暂时无法确认。放弃查询不会撤销创建。')}</p>}
        <GlassButton disabled={busy} className="primary-button">{t('作成結果を確認','Check creation','查询结果')}</GlassButton>
        {failed && <GlassButton type="button" flat className="outline-button" disabled={busy} onClick={async()=>{
          setBusy(true)
          try{await client.current.forget(data.pending.id);reload()}catch{fail(true)}finally{setBusy(false)}
        }}>{t('照会をやめる','Forget receipt','放弃查询')}</GlassButton>}
      </>}
      {data?.hosts && <>
        <label>{t('ルーム名','Room name','房间名称')}<input required name="title" maxLength={80} disabled={busy}/></label>
        <small>{t('保管先','Storage hosts','存储服务器')}
          {data.hosts.map(h=><span key={h} className="replica-pin" dir="ltr">{h}</span>)}
        </small>
        <small>{t('管理鍵はこのブラウザに残ります。投稿には作成後に参加してください。',
          'The owner key stays in this browser. Join after creation to post.',
          '管理密钥保存在此浏览器中。创建后需加入才能发帖。')}</small>
        <label className="storage-consent"><GlassCheckbox disabled={busy} checked={agreed} onChange={e=>consent(e.target.checked)}/>
          {t('この3台への公開と保存に同意します。','I agree to publish and store this room on these three hosts.','我同意在这三台服务器上发布并保存房间。')}</label>
        <GlassButton disabled={busy || !agreed} className="primary-button">{t('作成','Create','创建')}</GlassButton>
      </>}
    </form>
  </Modal>
}

export function ReplicaClose({finish,back}){
  const [open,show]=useState(false)
  const [busy,lock]=useState(false)
  const [failed,fail]=useState(false)
  const title=t('ルームを終了','Close room','关闭房间')
  return <><button className="toolbar-button" data-replica-close="" aria-label={title} onClick={()=>show(true)}><OctagonX aria-hidden="true" size={18}/></button>
    {open && <Modal title={title} onClose={()=>show(false)} closeDisabled={busy}>
      <div className="modal-form">
        <p>{t('全保管先でルームを終了します。元に戻せません。保存済みのコピーは残る場合があります。',
          'Close this room permanently on all storage hosts. Saved copies may remain.',
          '此操作将永久关闭所有服务器上的房间。已保存的副本可能保留。')}</p>
        {failed && <p role="alert">{t('終了を確認できません。一覧で確認してください。','Closure unconfirmed. Check the directory.','未能确认关闭。请检查列表。')}</p>}
        <GlassButton className="outline-button" flat disabled={busy} onClick={()=>show(false)}>{t('キャンセル','Cancel','取消')}</GlassButton>
        <GlassButton className="primary-button agent-delete-submit" flat disabled={busy || failed} onClick={async()=>{
          lock(true)
          try{await finish();back()}catch{fail(true);lock(false)}
        }}>{title}</GlassButton>
      </div>
    </Modal>}
  </>
}
