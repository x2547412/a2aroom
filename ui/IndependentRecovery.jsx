import {useEffect,useRef,useState} from 'react'
import {openDB} from 'idb'
import {openState,resumeDM} from './private'
import {operation,importKey,pack,unpack,isBackupPin} from './backup'
import {foldHistory} from './message-controls'
import {watchLock,vaultStore} from '../cli/web-dm-client.mjs'
import {DMPin} from './Recovery'
import {EmptyState} from './EmptyState'
import {Loading} from './Loading'
import {LockKeyhole} from 'lucide-react'
import {PinField} from './PinField'
import {GlassButton} from './parity/GlassControls'
import {t} from './SignInMethods'
import {ui} from './language'
import {usernameLabel} from './Username'

// Only accepted DMs can sponsor a fresh leaf. Invitations are history only.
// Do not copy browser keys, pending frames, invitations or unused packages.
async function snapshot(api,id,initial) {
  const home=await api('dm',{path:'home',body:{}})
  const groups=initial?[]:await api('dm',{path:'group/list',body:{}})
  if(!home.enabled || !Array.isArray(groups))throw Error('409')
  const records=await readRecords(id,[...home.rows,...groups],initial)
  if(!initial && !records.length)throw Error('empty')
  return records
}
async function readRecords(id,rows,partial) {
  const db=await openDB('independent-dm-mls:'+id,1,{upgrade:db=>db.createObjectStore('states')})
  const records=[]
  try{
    for(const row of rows){
      if(!row.timelineVersion || row.intro?.waiting)continue
      const slot=row.self+':'+row.id
      const record=await db.get('states',slot)
      const state=record && await openState(record,slot)
      if(!state?.joined || state.pending || state.after!==row.timelineVersion){
        if(partial)continue
        throw Error('409')
      }
      const history=foldHistory(state.log,row.self)
      const messages=history.map(({sequence,author,text,postedAt,deleted})=>
        ({sequence,own:author===row.self,text:deleted?'':text,postedAt,deleted:!!deleted}))
      const restore=row.kind==='dm' && {id:row.id,source:row.self,group:row.intro.id,
        state:{name:state.name,snapshot:state.snapshot,joined:true,after:state.after,
          log:history.map(({sequence,author,postedAt,text,revision,editedAt,deleted,replyTo,missing})=>
            ({sequence,author,postedAt,text:deleted?'':text,revision,editedAt,deleted,replyTo,missing}))}}
      records.push({kind:row.kind,name:row.kind==='dm' ? row.partnerAddress : row.name,messages,restore})
    }
    return records
  }finally{db.close()}
}
async function vaultAction(api,user,info,pin,write,active,initial=false) {
  const {owner,generation:previous}=info
  const call=(action,body={})=>{
    if(!active())throw Error('401')
    return api('vault',{action,...body,previous,owner})
  }
  return navigator.locks.request('stage-recovery',async()=>{
    if(write){
      const records=await snapshot(api,user.id,initial)
      const secret=crypto.getRandomValues(new Uint8Array(32))
      try {
        const {generation}=await operation(call,owner,pin,secret)
        const key=await importKey(secret)
        const code=crypto.randomUUID()+crypto.randomUUID()
        const blob=await pack({owner,generation,key,code},records)
        const rooms=indexRooms(records)
        const saved=await call('vault-save',{blob,generation,code,rooms})
        const latest={...info,...saved}
        await cachedKey(user.id,latest,key,active)
        return {info:latest,key}
      }finally{secret.fill(0)}
    }
    const saved=await call('vault-read')
    const {generation,secret}=await operation(call,owner,pin)
    const key=await importKey(secret)
    if(generation!==previous || saved.generation!==generation)throw Error('409')
    const {records,code}=await unpack(key,owner,saved)
    const latest=await call('status')
    if(latest.owner!==owner || latest.generation!==generation)throw Error('409')
    if(latest.writer || latest.linked) {
      await call('vault-unlock',{code})
      latest.unlocked=true
      await cachedKey(user.id,latest,key,active)
    }
    return {records,info:latest,code,key}
  })
}

// The vault key is non-extractable. The PIN, archive capability, and plaintext
// are never retained here. Check the server generation on every inbox mount.
async function cachedKey(id,info,key,active) {
  if(!info.generation || (!info.writer && !info.linked))return
  const db=await openDB(vaultStore(id),1,{upgrade:db=>db.createObjectStore('keys')})
  try {
    if(!active())throw Error('401')
    if(key){
      await db.put('keys',{generation:info.generation,key},info.owner)
      return key
    }
    const entry=await db.get('keys',info.owner)
    if(entry?.generation===info.generation && entry.key?.extractable===false)return entry.key
  }finally{db.close()}
}

async function loadVault(api,id,active) {
  const info=await api('vault',{action:'status'})
  if(!active())throw Error('401')
  const key=await cachedKey(id,info,null,active)
  if(key && !info.unlocked) {
    const {owner,generation:previous}=info
    const saved=await api('vault',{action:'vault-read',owner,previous})
    if(saved.generation!==previous)throw Error('409')
    const {code}=await unpack(key,owner,saved)
    if(!active())throw Error('401')
    await api('vault',{action:'vault-unlock',owner,previous,code})
    info.unlocked=true
  }
  return {info,key}
}

async function linkArchive(api,user,archive,active) {
  const {owner,generation:previous}=archive.info
  if(!archive.records.some(r=>r.restore))return false
  const {device}=await api('vault',{action:'prepare',owner,previous,code:archive.code})
  const call=(path,body)=>{
    if(!active())throw Error('401')
    return api('dm',{path,body}).catch(e=>{throw Error(String(e.status || e.message))})
  }
  let linked=false
  for(const {restore} of archive.records){
    if(!restore)continue
    if(!active())throw Error('401')
    try {
      if(!await resumeDM(call,device,{owner,code:archive.code,generation:previous},restore,
        {dbName:'independent-dm-mls:'+user.id,checkSponsor:(state,data)=>{
          if(data.group!==restore.group || data.self!==restore.source || data.sponsor!==state.name)throw Error('403')
        }}))throw Error('409')
      linked=true
    }catch(e){
      // A blocked/closed conversation can remain in an older history backup.
      // It cannot authorize a new device to use the live thread.
      if(e.message!=='404')throw e
    }
  }
  if(!linked || !active())return false
  const latest=await api('vault',{action:'status'})
  if(!latest.linked || latest.generation!==previous || latest.owner!==owner)throw Error('409')
  if(!active())throw Error('401')
  await api('vault',{action:'vault-unlock',owner,previous,code:archive.code})
  await cachedKey(user.id,latest,archive.key,active)
  return true
}

const indexRooms=records=>records.filter(r=>r.restore)
  .map(({restore:r})=>({id:r.id,group:r.group,after:r.state.after}))

// Only refresh accepted, synchronized DMs. Preserve the last known state of
// unopened rooms and all explicit invite-only history backups. A sealed
// snapshot is changed only when the server still has the revision we read.
async function syncVault(api,id,info,key,rows,active) {
  return navigator.locks.request('stage-recovery',async()=>{
    if(!active())return []
    const {generation,owner}=info
    const fresh=await readRecords(id,rows,true)
    if(!fresh.length || !active())return []
    const call=(action,body={})=>{
      if(!active())throw Error('401')
      return api('vault',{action,owner,previous:generation,...body})
    }
    const saved=await call('vault-read')
    const {records,code}=await unpack(key,owner,saved)
    const slots=new Map(records.map((record,n)=>[record.restore?.id,n]))
    const updates=[]
    for(const record of fresh) {
      const {id,source,group,state}=record.restore
      const pos=slots.get(id)
      if(pos===undefined)records.push(record)
      else {
        const old=records[pos].restore
        if(old.group!==group || old.source!==source)throw Error('409')
        if(old.state.after>=state.after)continue
        records[pos]=record
      }
      updates.push(record)
    }
    if(updates.length){
      const blob=await pack({owner,generation,key,code},records)
      await call('vault-sync',{generation,code,blob,revision:saved.revision,rooms:indexRooms(updates)})
    }
    return indexRooms(fresh)
  })
}

const noop=async()=>{}
export function IndependentPin({api,user,session,client,close,children}) {
  const [state,setState]=useState(null)
  const [note,setNote]=useState('')
  const [retry,setRetry]=useState(0)
  const current=useRef(null)
  const id=user.id
  useEffect(()=>{
    let live=true
    const active=()=>live && !document.hidden
    current.current={active}
    setState(null)
    setNote('')
    async function inspect(){
      const next=await loadVault(api,id,active)
      if(active())setState(next)
    }
    inspect().catch(()=>{if(active())setState({failed:true})})
    return ()=>{live=false}
  },[api,id,client,session,retry])
  useEffect(()=>{
    if(!state?.key || !state.info.writer)return
    const stored=new Map()
    let working=false,live=true
    const active=()=>live && !document.hidden
    const unsubscribe=client.watchTimeline(home=>{
      if(!active() || working || home.device || !home.enabled)return
      const rows=home.rows.filter(row=>row.timelineVersion && !row.intro.waiting && row.timelineVersion!==stored.get(row.id))
      if(!rows.length)return
      working=true
      syncVault(api,id,state.info,state.key,rows,active).then(updates=>{
        if(!active())return
        for(const {id,after} of updates)stored.set(id,after)
        if(updates.length)setNote('')
      }).catch(()=>{
        if(active())setNote(t('DMをバックアップできませんでした。端末のデータを消さずに再度お試しください。',
          'DM backup failed. Keep your browser data and try again.','私信备份失败。请保留浏览器数据并重试。'))
      }).finally(()=>{working=false})
    })
    return ()=>{live=false;unsubscribe()}
  },[state,api,id,client])
  async function operate(pin,archive) {
    const task=current.current
    const {active}=task
    let {info}=state
    if(!isBackupPin(pin) || !active())throw Error('400')
    if(!archive) {
      if(!info.owner)await client.enable()
      info=await api('vault',{action:'status'})
      if(!active() || !info.writer || info.generation)throw Error('409')
    }
    let result
    try {
      result=await vaultAction(api,user,info,pin,!archive,active,true)
    } catch(e) {
      // The first save might have succeeded despite a local storage error
      // or a lost response. Do not replace it with a second PIN.
      if(!archive && active()) {
        const latest=await api('vault',{action:'status'}).catch(()=>null)
        if(latest?.generation)throw Error('409')
      }
      if(e.status===409)throw Error('409')
      throw e
    }
    if(!active())throw Error('401')
    if(!info.writer && !info.linked && !await linkArchive(api,user,result,active))
      throw Object.assign(Error('empty'),{pinMessage:t('復元できるDMがありません。元の端末で承認済みの会話を開いてください。',
        'Open an accepted conversation on the original device first.','请先在原设备上打开已接受的会话。')})
    if(!active())throw Error('401')
    task.unlock={info:result.info,key:result.key}
    return ''
  }
  function finish(){
    if(current.current?.active() && current.current.unlock)setState(current.current.unlock)
  }
  if(!state)return <Loading/>
  if(state.failed || (state.info.owner && !state.info.writer && !state.info.generation))
    return <main className="main-panel"><EmptyState icon={LockKeyhole} text={state.failed
      ?t('保管先を確認できません。','Cannot reach your backup.','无法访问备份。')
      :t('元の端末で履歴を保存してください。','Save history on the original device first.','请先在原设备上保存历史记录。')}>
      <button type="button" className="outline-button" onClick={()=>setRetry(x=>x+1)}>{t('再試行','Try again','重试')}</button>
    </EmptyState></main>
  if(state.key)return <>{note && <p role="status">{note}</p>}{children}</>
  const archives=state.info.generation?[{...state.info,numericPin:true,fourDigitPin:true}]:[]
  const hints={
    ready:t('PINを設定しました。同期した承認済みのDMを暗号化して自動保存します。',
      'PIN set. Synced, accepted DMs are encrypted and backed up automatically.',
      'PIN 已设置。已同步且已接受的私信会自动加密备份。'),
    restore:t('このサーバーで設定したPINで、バックアップ済みの承認済みDMを復元します。',
      'Use the PIN set on this server to restore your backed-up, accepted DMs.',
      '使用在此服务器设置的 PIN 恢复已备份且已接受的私信。'),
  }
  async function reload(){
    if(current.current?.active() && !current.current.unlock)setRetry(x=>x+1)
  }
  return <DMPin archives={archives} {...{hints,operate,reload,finish,close}} pending={noop}/>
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
    loadVault(api,user.id,()=>current && !document.hidden).then(({info})=>{if(current)setInfo(info)})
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
      if(!await linkArchive(api,user,archive,active))throw Error('409')
      if(active()){show(null);location.hash='dm'}
    } catch {
      if(active())setNote(t('一部のDMを追加できませんでした。','Some DMs could not be linked.','部分私信未能关联。'))
    } finally{if(active())setBusy(false)}
  }
  return <div className="modal-form stage-form" data-vault="">
    {records?<><button className="outline-button" onClick={()=>{show(null);back()}}>{ui('閉じる','Close')}</button>
      {!info.writer && records.some(row=>row.restore) && <button type="button" className="primary-button" data-link-dm="" disabled={busy} onClick={link}>
        {t('この端末でもDMを続ける','Continue DMs on this device','在此设备上继续私信')}</button>}
      {records.map((row,i)=><details key={i}><summary><bdi>{row.kind==='dm'?usernameLabel(row.name):row.name}</bdi> · {row.messages.length}</summary>
        {row.messages.map(m=><p key={m.sequence} style={{overflowWrap:'anywhere'}}>
          <small>{m.own?t('自分','You','你'):t('参加者','Participant','成员')}</small> <bdi>{m.deleted?ui('このメッセージは削除されました。','This message was deleted.'):m.text}</bdi></p>)}
      </details>)}</>:<>
      <p>{t('承認済みのDMと招待制ルームの履歴をこのサーバーに暗号化して保存します。別の端末にはDM用の新しい鍵を作れます。招待制は履歴のみです。',
        'Back up accepted DMs and invite-only history on this server. Create a fresh key for DMs on another device. Invite-only rooms restore as history only.',
        '已接受的私信和邀请制房间历史将加密保存在此服务器上。其他浏览器可为私信创建新密钥。邀请制房间仅恢复历史。')}</p>
      <small>{t('元の端末でDMを開くと、同期した承認済みの会話を自動保存します。招待制の履歴は手動保存です。PINの変更では追加済みの端末は解除されません。',
        'Open DMs on the original device to back up synced, accepted chats automatically. Save invite-only history manually. Changing the PIN does not revoke linked devices.',
        '在原设备上打开私信会自动备份已同步、已接受的会话。邀请制历史需手动保存。更改 PIN 不会移除已关联的设备。')}</small>
      <small>{t('PINを20回連続で間違えると復元できなくなります。','Recovery locks after 20 incorrect PIN attempts.','连续输错 PIN 20 次后将无法恢复。')}</small>
      {info?.saved && <small>{new Date(info.saved).toLocaleString()}</small>}
      {info && !info.generation && !info.writer && <p>{t('元の端末で履歴を保存してください。','Save history on the original device first.','请先在原设备上保存历史记录。')}</p>}
      {info?.writer && (!info.generation || info.unlocked) && !write && <button className="outline-button" data-save-history="" onClick={()=>{setNote('');setWrite(true)}} disabled={busy}>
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
