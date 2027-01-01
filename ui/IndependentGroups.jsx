import {useState} from 'react'
import {GlassButton} from './parity/GlassControls'
import {Modal} from './Modal'
import {RoomActions} from './RoomActions'
import {RoomDestination} from './HostPath'
import {InvitationFields,RoomKind} from './ConversationFields'
import {privateHistory} from './ChatResponses'
import {changeControl} from './message-controls'
import {ui} from './language'

const failure=t=>t('操作できません。端末の鍵と参加条件を確認してください。',
  'Check this device’s keys and room access.','操作失败，请检查设备密钥和加入条件。')
const title=ui('招待から参加','Join by invitation')
const alias=id=>id?.slice(2,12)

export function InvitationDialog({groups,t,initial,close,ready,enable}) {
  const [preview,setPreview]=useState(null)
  const [busy,setBusy]=useState(false)
  const [sent,setSent]=useState(false)
  const [error,setError]=useState('')
  async function submit(e){
    e.preventDefault()
    if(busy)return
    const value=e.currentTarget.elements.invite.value
    setBusy(true)
    setError('')
    try{
      if(!preview)setPreview(await groups.preview(value,location.origin))
      else {
        await groups.request(preview)
        setSent(true)
      }
    }catch{setPreview(null);setError(failure(t))}
    finally{setBusy(false)}
  }
  return <Modal title={title} subtitle={location.host} onClose={close} closeDisabled={busy}>
    {!ready ? <Unlock {...{enable,t}}/> : sent ?
      <div className="modal-form stage-form" role="status">
        <p>{t('申請しました。承認後にルーム一覧に表示されます。','Requested. The room will appear in Rooms after approval.','已申请。批准后将显示在房间列表中。')}</p>
        <strong dir="ltr">{alias(preview.self)}</strong>
      </div> :
      <form className="modal-form stage-form" onSubmit={submit}>
        <InvitationFields {...{busy,preview,initial}} reset={()=>{setPreview(null);setError('')}}>
          {preview && <><strong>{preview.name}</strong><bdi>{alias(preview.self)}</bdi></>}
          <small>{t('申請後、表示された端末番号を作成者に伝えてください。','After requesting access, share the device number with the owner.','申请后请将设备编号告知房主。')}</small>
          {error && <p role="alert">{error}</p>}
        </InvitationFields>
      </form>}
  </Modal>
}

function Unlock({t,enable}) {
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  async function register(){
    setBusy(true)
    try {await enable()}
    catch {setError(failure(t))}
    finally {setBusy(false)}
  }
  return <div className="modal-form stage-form">
    <p>{t('招待制ルームには、このサイトでDMに使う端末の登録が必要です。',
      'Use the device registered for DMs on this site to access private rooms.',
      '请使用在本站注册私信的设备进入邀请制房间。')}</p>
    <small>{t('ブラウザのデータを消すと鍵と履歴は復元できません。','Clearing browser data permanently removes your keys and history.','清除浏览器数据后，密钥和记录将无法恢复。')}</small>
    {error && <p role="alert">{error}</p>}
    <GlassButton type="button" className="primary-button" disabled={busy} onClick={register}>
      {t('この端末でDMを使う','Enable DMs on this device','在此设备上启用私信')}
    </GlassButton>
  </div>
}

export function CreatePrivate({kinds,groups,host,hosts,close,saved,choose,t,ready,enable}) {
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  async function submit(e) {
    e.preventDefault()
    if(busy)return
    const name=e.currentTarget.elements.name.value.trim()
    if(!name)return
    setBusy(true)
    try{await saved((await groups.create(name)).id)}
    catch{setError(failure(t));setBusy(false)}
  }
  return <Modal title={ui('新しい会話','New conversation')} onClose={close} closeDisabled={busy}>
    <form className="modal-form conversation-create" onSubmit={submit}>
      <RoomDestination {...{host,hosts}}/>
      <RoomKind kind="invite" kinds={kinds} choose={busy?()=>{}:choose}/>
      {ready ? <>
        <label>{ui('ルーム名','Room name')}<input name="name" maxLength={80} required readOnly={busy}/></label>
        {error && <p role="alert">{error}</p>}
        <GlassButton className="primary-button full" disabled={busy}>{ui('ルームを作成','Create room')}</GlassButton>
      </> : <Unlock {...{enable,t}}/>}
    </form>
  </Modal>
}

function Manage({room,groups,t,close,refresh}) {
  const [link,setLink]=useState('')
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [confirm,setConfirm]=useState('')
  async function run(action) {
    if(busy)return
    setBusy(true)
    setError('')
    try{await action();setConfirm('');await refresh(true)}
    catch{setError(failure(t))}
    finally{setBusy(false)}
  }
  return <Modal title={ui('ルーム設定','Room settings')} subtitle={room.name} onClose={close} closeDisabled={busy}>
    <div className="modal-form stage-form">
      {room.owner && <>
        <GlassButton className="outline-button" disabled={busy} onClick={()=>run(async()=>{
          setLink(location.origin+'/#join='+await groups.issue(room))
        })}>招待リンクを発行（24時間・1回限り）</GlassButton>
        {link && <textarea readOnly dir="ltr" aria-label={title} value={link} onFocus={e=>e.target.select()}/>}
        <button className="text-button" disabled={busy} onClick={()=>run(async()=>{
          await groups.cancel(room);setLink('')
        })}>すべての招待を失効</button>
        {!!room.pending.length && <small>{t('申請者の端末番号を照合して承認してください。','Confirm the applicant’s device number before approving.','请核对申请人的设备编号再批准。')}</small>}
        {room.pending.map(device=><div key={device} className="stage-line">
          <bdi>{alias(device)}</bdi>
          <button className="outline-button" disabled={busy} onClick={()=>run(async()=>{
            await groups.manage(room,'approve',device);setLink('')
          })}>{ui('承認','Approve')}</button>
        </div>)}
      </>}
      {room.members.map((device,i)=><div key={device} className="stage-line">
        <span><bdi>{alias(device)}</bdi> {i===0?ui('所有者','Owner'):device===room.self?ui('自分','You'):''}
          {room.retired.includes(device) && t('失効済み','Revoked','已撤销')}</span>
        {room.owner && i>0 && <button className="text-button" disabled={busy}
          onClick={()=>confirm===device?run(async()=>{await groups.manage(room,'revoke',device);setLink('')}):setConfirm(device)}>
          {confirm===device?t('失効を確定','Confirm revocation','确认撤销'):ui('端末を失効','Revoke device')}</button>}
      </div>)}
      {error && <p role="alert">{error}</p>}
    </div>
  </Modal>
}

export function PrivateThread({groups,room,t,Thread,path,refresh,back}) {
  const [draft,setDraft]=useState('')
  const [settings,show]=useState(false)
  const frozen=room.retired.length>0
  const control=async text=>{await groups.send(room,text,crypto.randomUUID(),true);await refresh(true)}
  const stage={room,me:room.self,author:alias,sealed:true,textOnly:true,path,
    revision:room.timelineVersion,pushHistory:true,
    readOnly:frozen ? <p role="status">{t('所有者による失効端末の削除が必要です。','The owner must remove revoked devices.','房主必须移除已撤销的设备。')}</p>:null,
    settings:<RoomActions room={room} onSettings={()=>show(true)}/>,
    read:async()=>({messages:privateHistory(await groups.read(room),room.self),people:room.members.length}),
    react:!frozen && (({sequence,mark})=>control('[reaction:v1:'+sequence+':'+mark+']')),
    change:!frozen && ((m,text)=>control(changeControl(m.sequence,text,m.revision||0))),
    post:async({Text,ID,replyTo})=>{
      await groups.send(room,replyTo?'[reply:v1:'+replyTo+']'+Text:Text,ID)
      await refresh(true)
    }}
  return <>
    <Thread id={room.id} {...{back,draft,setDraft,stage}}/>
    {settings && <Manage {...{room,groups,refresh,t}} close={()=>show(false)}/>}
  </>
}
