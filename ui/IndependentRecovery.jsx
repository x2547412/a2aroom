import {useEffect,useRef,useState} from 'react'
import {openDB} from 'idb'
import {openState,resumeDM} from './private'
import {operation,importKey,pack,unpack,isBackupPin} from './backup'
import {foldHistory} from './message-controls'
import {watchLock} from '../cli/web-dm-client.mjs'
import {PinField} from './PinField'
import {GlassButton} from './parity/GlassControls'
import {t} from './SignInMethods'
import {ui} from './language'

// Only accepted DMs can sponsor a fresh leaf. Invitations are history only.
// Do not copy browser keys, pending frames, invitations or unused packages.
async function snapshot(api,id) {
  const home=await api('dm',{path:'home',body:{}})
  const groups=await api('dm',{path:'group/list',body:{}})
  if(!home.enabled || !Array.isArray(groups))throw Error('409')
  const db=await openDB('independent-dm-mls:'+id)
  const records=[]
  try{
    for(const row of [...home.rows,...groups]){
      if(!row.timelineVersion || row.intro?.waiting)continue
      const slot=row.self+':'+row.id
      const record=await db.get('states',slot)
      const state=record && await openState(record,slot)
      if(!state?.joined || state.pending || state.after!==row.timelineVersion)throw Error('409')
      const history=foldHistory(state.log,row.self)
      const messages=history.map(({sequence,author,text,postedAt,deleted})=>
        ({sequence,own:author===row.self,text:deleted?'':text,postedAt,deleted:!!deleted}))
      const restore=row.kind==='dm' && {id:row.id,source:row.self,group:row.intro.id,
        state:{name:state.name,snapshot:state.snapshot,joined:true,after:state.after,
          log:history.map(({sequence,author,postedAt,text,revision,editedAt,deleted,replyTo,missing})=>
            ({sequence,author,postedAt,text:deleted?'':text,revision,editedAt,deleted,replyTo,missing}))}}
      records.push({kind:row.kind,name:row.partner || row.name,messages,restore})
    }
    if(!records.length)throw Error('empty')
    return records
  }finally{db.close()}
}
async function vaultAction(api,user,info,pin,write,active) {
  const {owner,generation:previous}=info
  const call=(action,body={})=>{
    if(!active())throw Error('401')
    return api('vault',{action,...body,previous,owner})
  }
  return navigator.locks.request('stage-recovery',async()=>{
    if(write){
      const records=await snapshot(api,user.id)
      const secret=crypto.getRandomValues(new Uint8Array(32))
      try {
        const {generation}=await operation(call,owner,pin,secret)
        const key=await importKey(secret)
        const code=crypto.randomUUID()+crypto.randomUUID()
        const blob=await pack({owner,generation,key,code},records)
        const rooms=records.filter(r=>r.restore).map(({restore:r})=>({id:r.id,group:r.group,after:r.state.after}))
        const saved=await call('vault-save',{blob,generation,code,rooms})
        return {info:{...info,...saved}}
      }finally{secret.fill(0)}
    }
    const saved=await call('vault-read')
    const {generation,secret}=await operation(call,owner,pin)
    const key=await importKey(secret)
    if(generation!==previous || saved.generation!==generation)throw Error('409')
    const {records,code}=await unpack(key,owner,saved)
    const latest=await call('status')
    if(latest.owner!==owner || latest.generation!==generation)throw Error('409')
    return {records,info:latest,code}
  })
}

export function IndependentRecovery({api,user,back}) {
  const [info,setInfo]=useState(null)
  const [busy,setBusy]=useState(false)
  const [note,setNote]=useState('')
  const [archive,show]=useState(null)
  const records=archive?.records
  const [write,setWrite]=useState(false)
  const generation=useRef(0),form=useRef(null)
  useEffect(()=>{
    let current=true
    api('vault',{action:'status'}).then(result=>{if(current)setInfo(result)})
      .catch(()=>{if(current)setNote(t('保管先を確認できません。','Cannot reach your backup.','无法访问备份。'))})
    function clear(){generation.current++;show(null);setBusy(false);form.current?.reset()}
    const stop=watchLock(user.id,clear)
    const hide=()=>{if(document.hidden)clear()}
    document.addEventListener('visibilitychange',hide)
    window.addEventListener('pagehide',clear)
    return ()=>{current=false;generation.current++;stop();document.removeEventListener('visibilitychange',hide);window.removeEventListener('pagehide',clear)}
  },[api,user.id])
  async function submit(e) {
    e.preventDefault()
    if(busy)return
    const data=new FormData(e.currentTarget)
    const pin=data.get('pin')
    if(!isBackupPin(pin) || (write && pin!==data.get('again'))){
      setNote(t('4桁のPINを確認してください。','Check your four-digit PIN.','请检查四位数 PIN。'))
      return
    }
    const serial=++generation.current
    const active=()=>serial===generation.current && !document.hidden
    setBusy(true)
    setNote('')
    try{
      const result=await vaultAction(api,user,info,pin,write,active)
      if(!active())return
      setInfo(result.info)
      show(result.records?result:null)
      if(write)setNote(t('履歴を保存しました。','History saved.','已保存历史记录。'))
      setWrite(false)
    }catch(e){
      if(active())setNote(e.message==='empty'?t('保存できる承認済みの会話がありません。','No accepted conversations to save.','没有可保存的已接受会话。'):
        write?t('各会話を開いて同期し、再度お試しください。','Open each conversation to sync it and try again.','请打开每个会话进行同步后重试。'):
        t('復元できません。PINと接続をご確認ください。','Could not restore. Check your PIN and connection.','无法恢复。请检查 PIN 和网络连接。'))
    }finally{if(active()){form.current?.reset();setBusy(false)}}
  }
  async function link() {
    if(busy || !archive || info.writer)return
    const serial=++generation.current
    const active=()=>serial===generation.current && !document.hidden
    setBusy(true);setNote('')
    try {
      const {owner,generation:previous}=info
      const {device}=await api('vault',{action:'prepare',owner,previous,code:archive.code})
      const call=(path,body)=>{
        if(!active())throw Error('401')
        return api('dm',{path,body}).catch(e=>{throw Error(String(e.status || e.message))})
      }
      for(const {restore} of records){
        if(!restore)continue
        if(!active() || !await resumeDM(call,device,{owner,code:archive.code,generation:previous},restore,
          {dbName:'independent-dm-mls:'+user.id,checkSponsor:(state,data)=>{
            if(data.group!==restore.group || data.self!==restore.source || data.sponsor!==state.name)throw Error('403')
          }}))throw Error('409')
      }
      if(active()){show(null);location.hash='dm'}
    } catch {
      if(active())setNote(t('一部のDMを追加できませんでした。','Some DMs could not be linked.','部分私信未能关联。'))
    } finally{if(active())setBusy(false)}
  }
  return <div className="modal-form stage-form" data-vault="">
    {records?<><button className="outline-button" onClick={()=>{show(null);back()}}>{ui('閉じる','Close')}</button>
      {!info.writer && records.some(row=>row.restore) && <button type="button" className="primary-button" data-link-dm="" disabled={busy} onClick={link}>
        {t('この端末でもDMを続ける','Continue DMs on this device','在此设备上继续私信')}</button>}
      {records.map((row,i)=><details key={i}><summary><bdi>{row.name}</bdi> · {row.messages.length}</summary>
        {row.messages.map(m=><p key={m.sequence} style={{overflowWrap:'anywhere'}}>
          <small>{m.own?t('自分','You','你'):t('参加者','Participant','成员')}</small> <bdi>{m.deleted?ui('このメッセージは削除されました。','This message was deleted.'):m.text}</bdi></p>)}
      </details>)}</>:<>
      <p>{t('承認済みのDMと招待制ルームの履歴をこのサーバーに暗号化して保存します。別の端末にはDM用の新しい鍵を作れます。招待制は履歴のみです。',
        'Back up accepted DMs and invite-only history on this server. Create a fresh key for DMs on another device. Invite-only rooms restore as history only.',
        '已接受的私信和邀请制房间历史将加密保存在此服务器上。其他浏览器可为私信创建新密钥。邀请制房间仅恢复历史。')}</p>
      <small>{t('保存後に元の端末で送った内容は復元できません。PINの変更では追加済みの端末は解除されません。',
        'Later messages sent on the original device cannot be restored. Changing your PIN does not revoke linked devices.',
        '原设备在备份后发出的内容无法恢复。更改 PIN 不会移除已关联的设备。')}</small>
      <small>{t('PINを20回連続で間違えると復元できなくなります。','Recovery locks after 20 incorrect PIN attempts.','连续输错 PIN 20 次后将无法恢复。')}</small>
      {info?.saved && <small>{new Date(info.saved).toLocaleString()}</small>}
      {info && !info.generation && !info.writer && <p>{t('元の端末で履歴を保存してください。','Save history on the original device first.','请先在原设备上保存历史记录。')}</p>}
      {info?.writer && !write && <button className="outline-button" data-save-history="" onClick={()=>{setNote('');setWrite(true)}} disabled={busy}>
        {info.generation?t('履歴を置き換える','Replace history','替换历史记录'):t('履歴を保存','Save history','保存历史记录')}</button>}
      {(write || info?.generation) && <form key={String(write)} ref={form} onSubmit={submit}>
        <PinField/>
        {write && <PinField name="again" label={t('PINをもう一度入力','Confirm PIN','确认 PIN')}/>}
        {write && info.generation && <label><input type="checkbox" required/>{t('以前の履歴とPINを置き換えます。','Replace saved history and PIN.','替换之前的历史记录和 PIN。')}</label>}
        <GlassButton type="submit" className="primary-button full" disabled={busy}>
          {write?ui('保存','Save'):t('履歴を復元','Restore history','恢复历史记录')}</GlassButton>
      </form>}
    </>}
    {note && <p role="status">{note}</p>}

  </div>
}
