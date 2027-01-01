import {useEffect,useRef,useState} from 'react'
import {HardDrive, FileUp, Download, Check} from 'lucide-react'
import {Modal} from './Modal'
import {GlassButton,GlassCheckbox} from './parity/GlassControls'
import {t} from './SignInMethods'

function Id({label,value}) {
  return <div><dt>{label}</dt><dd dir="ltr">{value.length>39 && !value.includes('\n') ? <>{value.slice(0,22)}<wbr/>{value.slice(22)}</> : value}</dd></div>
}

function StorageDialog({room,review,onClose,onPending}) {
  const file=useRef(null)
  const [identity,setIdentity]=useState(null)
  const identify=useRef(review)
  const [decision,setDecision]=useState(null)
  const [confirmed,confirm]=useState(false)
  const [output,setOutput]=useState(null)
  const [error,setError]=useState(false)
  const [busy,setBusy]=useState(false)
  const [expired,setExpired]=useState(false)
  const details=decision?.details
  useEffect(()=>{
    let active=true
    identify.current().then(value=>{if(active)setIdentity(value)},err=>{
      if(!active)return
      if(err?.discardLocalReceipt){onClose();onPending(err)}
      else setError(true)
    })
    return ()=>{active=false}
  },[])
  useEffect(()=>{
    if(!details)return
    const timer=setTimeout(()=>setExpired(true),Math.max(0,details.expires-Date.now()))
    return ()=>clearTimeout(timer)
  },[details])
  async function choose(event){
    const source=event.target.files?.[0]
    event.target.value=''
    if(!source || busy)return
    setBusy(true)
    setError(false)
    try{
      if(!source.size || source.size>24576)throw Error()
      const text=new TextDecoder('utf-8',{fatal:true}).decode(await source.arrayBuffer())
      setDecision(await review(JSON.parse(text)))
    }catch(err){
      if(err?.discardLocalReceipt){onClose();onPending(err)}
      else setError(true)
    }
    finally{setBusy(false)}
  }
  async function approve(){
    if(!confirmed || busy || expired || !decision || output)return
    setBusy(true)
    setError(false)
    try{setOutput(await decision.approve())}
    catch{setError(true)}
    finally{setBusy(false)}
  }
  function download(){
    const link=document.createElement('a')
    const blob=new Blob([JSON.stringify(output.proof)+'\n'],{type:'application/json'})
    link.href=URL.createObjectURL(blob)
    link.download='proof-'+output.actor+'.json'
    link.click()
    setTimeout(()=>URL.revokeObjectURL(link.href),30000)
  }
  return <Modal title={t('保管先の変更','Storage change','更换存储服务器')} subtitle={room.name}
      closeDisabled={busy} onClose={onClose}>
    <div className="modal-form stage-form storage-review" aria-busy={busy}>
      {output ? <>
        <strong role="status"><Check size={16} aria-hidden="true"/>{t('署名しました','Approval signed','已签名')}</strong>
        <p>{t('署名ファイルだけを元の運営者2人に安全な方法で渡してください。まだ変更は完了していません。',
          'Share only the signature file privately with the two remaining operators. The move is still pending.',
          '请仅将签名文件私下交给留任的两位运营方。更换尚未完成。')}</p>
        <GlassButton type="button" flat className="primary-button" data-storage-save="" onClick={download}>
          <Download size={17}/>{t('署名を保存','Save signature','保存签名')}</GlassButton>
      </> : !details ? <>
        <p>{t('運営者から受け取った自分用の確認ファイルを開きます。ファイルはこの端末で検証します。',
          'Open the review file prepared for you by the operators. It is verified on this device.',
          '打开运营方为你提供的确认文件。文件仅在本设备上验证。')}</p>
        {identity && <details><summary>{t('確認ファイルを依頼するには','Requesting your file','如何索取确认文件')}</summary>
          <p>{t('次の2つを運営者にだけ伝えてください。','Give only these two identifiers to the operators.','请仅向运营方提供以下两个标识。')}</p>
          <dl>
            <Id label={t('ルームID','Room ID','房间 ID')} value={identity.room}/>
            <Id label={t('自分の公開鍵','My public key','我的公钥')} value={identity.actor}/>
          </dl>
        </details>}
        <input ref={file} disabled={!identity} hidden type="file" accept=".json,application/json" onChange={choose}
          aria-label={t('確認ファイル','Review file','确认文件')}/>
        <GlassButton type="button" flat className="outline-button" disabled={busy || !identity} onClick={()=>file.current.click()}>
          <FileUp size={17}/>{t('ファイルを選択','Choose file','选择文件')}</GlassButton>
      </> : <>
        <dl>
          <Id label={t('外れるサーバー','Leaving','移除的服务器')} value={details.removed}/>
          <Id label={t('新しい保管先','New storage host','新存储服务器')} value={details.added}/>
          <Id label={t('継続する2台','Retained hosts','保留的服务器')} value={details.from.filter(h=>h!==details.removed).join('\n')}/>
          <Id label={t('履歴の照合値','Snapshot digest','历史记录摘要')} value={details.root}/>
        </dl>
        <details><summary>{t('照合用の詳細','Verification details','验证详情')}</summary>
          <dl>
            <Id label={t('ルームID','Room ID','房间 ID')} value={details.room}/>
            <Id label={t('開設記録','Opening digest','创建记录摘要')} value={details.opening}/>
            <Id label={t('自分の公開鍵','My public key','我的公钥')} value={details.subject}/>
          </dl>
        </details>
        <p>{t('新しい保管先に公開投稿、表示名、管理記録、削除済み操作の公開鍵とIDが渡ります。削除した本文、DM、秘密鍵、アカウント情報は含みません。',
          'The new host receives public posts, names, moderation records and public keys and IDs for deleted actions. Deleted text, DMs, private keys and accounts are excluded.',
          '新服务器将收到公开消息、显示名称、管理记录以及已删除操作的公钥和 ID。已删除的正文、私信、私钥和账号信息不包含在内。')}</p>
        <p>{t('旧保管先にコピーが残る場合があります。渡した署名は後から使えて、取り消せません。',
          'Old copies may remain. A shared signature can be used later and cannot be revoked.',
          '旧副本可能保留。已交付的签名以后仍可使用，且无法撤回。')}</p>
        <label className="storage-consent"><GlassCheckbox checked={confirmed} disabled={busy || expired}
          onChange={e=>confirm(e.target.checked)}/>
          {t('保管先と履歴の照合値を運営者双方に確認し、変更に同意します。',
            'I checked the hosts and digest with both remaining operators and agree to the move.',
            '我已与两位留任运营方核对服务器和摘要，同意更换。')}</label>
        <GlassButton type="button" flat data-storage-sign="" className="primary-button"
          disabled={!confirmed || busy || expired} onClick={approve}>{t('同意して署名','Approve and sign','同意并签名')}</GlassButton>
      </>}
      {!output && (error || expired) && <p role="alert">{expired
        ?t('確認期限が切れました。新しいファイルを受け取ってください。','Review expired. Request a new file.','确认已过期，请索取新文件。')
        :t('確認できません。ファイル、ログイン状態、未確認の投稿をご確認ください。',
          'Check the file, sign-in and any pending posts.','无法验证。请检查文件、登录状态和未确认的消息。')}</p>}
    </div>
  </Modal>
}

export function ReplicaStorage({room,review,onPending}) {
  const [open,setOpen]=useState(false)
  return <>
    <button type="button" className="toolbar-button" data-storage-review="" aria-haspopup="dialog"
      aria-label={t('保管先の変更を確認','Review storage change','确认更换存储服务器')} onClick={()=>setOpen(true)}>
      <HardDrive size={20} aria-hidden="true"/>
    </button>
    {open && <StorageDialog room={room} review={review} onPending={onPending} onClose={()=>setOpen(false)}/>}
  </>
}
