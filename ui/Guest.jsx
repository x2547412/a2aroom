import { useEffect, useState } from 'react'
import { openDB } from 'idb'
import { SignJWT, base64url, generateKeyPair, exportJWK, calculateJwkThumbprint } from 'jose'
import {t as authText} from './SignInMethods'
import { ReplicaRoute } from './ReplicaRoute'
import { ReplicaClose } from './ReplicaCreate'
import { ReplicaStorage } from './ReplicaStorage'
import { RoomActions } from './RoomActions'
import { JoinActions } from './parity/Join'
import { ui } from './language'
import { RoomKind } from './ConversationFields'
import { PublicGuestForm } from './PublicGuestForm'
import { Modal } from './Modal'
import { GlassButton } from './parity/GlassControls'

async function database() {
  return openDB('public-guests', 1, {
    upgrade(db) {
      db.createObjectStore('members')
    },
  })
}

// A different device key for each room. No vault integration.
export async function identity(audience, name, ownerId) {
  const db = await database()
  try {
    // Pending keys are retries, not memberships. They must not auto-join.
    const pending = await db.getKey('members', 'pending:'+audience)
    // A listed room with our generated ID can recover after a lost create response.
    if (pending && !name && !(ownerId && await db.getKey('members', 'created:'+ownerId))) return
    const existing = await db.get('members', audience)
    if (existing && pending && name && existing.name !== name) {
      existing.name = name
      await db.put('members', existing, audience)
    }
    if (existing?.pkcs8)
      return {
        ...existing,
        privateKey: await crypto.subtle.importKey('pkcs8', existing.pkcs8, 'Ed25519', false, ['sign']),
      }
    if (existing || !name) return existing
    const pair = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify'])
    const key = base64url.encode(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)))
    const member = { key, privateKey: pair.privateKey, name }
    await db.put('members', true, 'pending:'+audience)
    try {
      await db.put('members', member, audience)
      return member
    } catch (e) {
      if (e.name !== 'DataCloneError') throw e
      // Some WebKit builds cannot persist CryptoKey objects. Keep PKCS#8 local to this DB.
      const fallback = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])
      const encoded = {
        name,
        key: base64url.encode(new Uint8Array(await crypto.subtle.exportKey('raw', fallback.publicKey))),
        pkcs8: await crypto.subtle.exportKey('pkcs8', fallback.privateKey),
      }
      await db.put('members', encoded, audience)
      return { ...encoded, privateKey: fallback.privateKey }
    }
  } finally {
    db.close()
  }
}

const guestPath = room => (room.relay ? 'relay/' : 'browse/') + (room.transportId || room.id)
const guestAudience = room => room.origin && !room.relay
  ? room.origin + '/federation/' + room.remoteId
  : location.origin + '/' + guestPath(room)

// Older guests have an audience key only. Read the index without loading names,
// room secrets or private keys. An open room still has to verify the signature.
export async function browserRooms() {
  const db = await database()
  try {
    const keys = new Set(await db.getAllKeys('members'))
    return room => {
      const audience = guestAudience(room)
      if (!keys.has(audience)) return null
      if (!room.origin && keys.has('created:'+room.id)) return room.guestOwned ? 'owner' : null
      return keys.has('pending:'+audience) ? null : 'member'
    }
  } finally { db.close() }
}

async function acknowledge(audience, claimedId) {
  const db = await database()
  try {
    const tx = db.transaction('members','readwrite')
    if (claimedId) {
      await tx.store.delete('created:'+claimedId)
      await tx.store.put(true, 'pending:'+audience)
    } else {
      await tx.store.delete('pending:'+audience)
    }
    await tx.done
  } finally { db.close() }
}

export function GuestThread({ room, api, Thread, stage, back }) {
  const [member, setMember] = useState(null)
  const [restored, setRestored] = useState(false)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState('')
  const path = guestPath(room)
  const audience = guestAudience(room)
  async function send(user, action, post, signal) {
    const payload = ['react','mentions','receipts'].includes(action) ? post : post ? { text:post.Text, replyTo:post.replyTo } : {name:user.name}
    const token = await new SignJWT({ action, ...payload })
      .setProtectedHeader({ typ: 'room-guest+jwt', alg: 'EdDSA' })
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime('60s')
      .setJti(post?.ID || crypto.randomUUID())
      .sign(user.privateKey)
    const data = { key: user.key, token }
    if (!room.origin && !room.relay && action==='post') data.receipt = true
    if (!room.origin || room.relay) return api(path + '/' + action, data, signal)
    const res = await fetch(audience + '/guest-' + action, {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(10000),
    })
    if (!res.ok) throw Error(String(res.status))
    return res.json()
  }
  async function join(name) {
    if (stage.joinDisabled) return
    setBusy(true)
    setError('')
    try {
      const user = await navigator.locks.request(audience, () => identity(audience, name, room.owned && room.id))
      if (!user) return
      if ((await send(user, 'join')) !== true) throw Error()
      if (name || room.owned) await acknowledge(audience)
      setMember(user)
      setOpen(false)
    } catch {
      setError('ゲスト参加ができません。公開設定とブラウザの保存設定を確認してください。')
    } finally {
      setBusy(false)
      setRestored(true)
    }
  }
  useEffect(() => {
    if (!stage.joinDisabled && !member) join()
  }, [stage.joinDisabled])
  const denied = !!stage.denyGuests
  const active = {
    ...stage,
    guest: true,
    checkingMembership: !stage.joinDisabled && !restored,
    label: member ? (room.owned ? 'ゲスト所有者 · ' : 'ゲスト参加中 · ') + member.name : stage.label,
    readOnly: member && !denied ? null : <Participation
      enter={!denied && (()=>setOpen(true))} status={stage.joinStatus} disabled={busy || stage.joinDisabled}/>,
    react: !room.relay && member ? async selection => {
      if ((await identity(audience))?.key !== member.key) throw Error('403')
      return send(member,'react',selection)
    } : null,
    receipts: member && !room.origin && !room.relay
      ? sequences=>send(member,'receipts',{sequences}) : null,
    suggest: member && !room.origin && !room.relay
      ? (query,signal)=>send(member,'mentions',{query},signal) : null,
    anonymousHistory: true,
    async post(post) {
      if ((await identity(audience))?.key !== member.key) throw Error('403')
      const result = await send(member, 'post', post)
      if (!result) throw Error()
      if (!room.origin && !room.relay) return result
    },
  }
  return (
    <>
      <Thread
        key={member?.key || 'read'}
        id={room.id}
        stage={active}
        back={back}
        draft={draft}
        setDraft={setDraft}
        warning={!open && error && <p role="alert">{error}</p>}
      />
      {open && !denied && <JoinDialog {...{join,error,busy}} subtitle={room.host?.name}
        login={!room.relay && stage.members} disabled={stage.joinDisabled} status={stage.joinStatus} close={()=>setOpen(false)}/>}
    </>
  )
}

// Owner keys use the same per-room identity as joining and posting.
// The local index only identifies candidates. Authority is checked on the host.
export async function localCreations() {
  const db = await database()
  try {
    const keys = await db.getAllKeys('members', IDBKeyRange.bound('created:', 'created:~'))
    return new Set(keys.map(key => key.slice(8)))
  } finally {
    db.close()
  }
}

async function ownerAction(api, id, action, fields) {
  const audience = location.origin + '/browse/' + id
  const path = action.startsWith('claim') ? action+'/' + id : 'guest-rooms/' + id + '/' + action
  const user = await navigator.locks.request(audience, () => identity(audience, fields.name, id))
  if (!user) throw Error('missing key')
  if(action==='create') {
    const db=await database()
    try {
      const key=await db.get('members','room:'+id)
      const {kty,crv,x}=key
      fields.roomKey={kty,crv,x}
      const uid='u_'+await calculateJwkThumbprint({kty,crv,x:user.key})
      fields.roomProof=await new SignJWT({}).setProtectedHeader({alg:'EdDSA'}).setSubject(uid)
        .setAudience(location.origin+'/'+path).setIssuedAt().setExpirationTime('60s').sign(key)
    } finally {db.close()}
  }
  const token = await new SignJWT({ action, ...fields })
    .setProtectedHeader({ typ: 'room-guest+jwt', alg: 'EdDSA' })
    .setAudience(location.origin + '/' + path)
    .setIssuedAt()
    .setExpirationTime('60s')
    .setJti(crypto.randomUUID())
    .sign(user.privateKey)
  if (action === 'create') {
    const db = await database()
    try {
      await db.put('members', true, 'created:' + id)
    } finally {
      db.close()
    }
  }
  const result = await api(path, { key: user.key, token })
  if (action === 'create') await acknowledge(audience)
  if (action.startsWith('claim')) await acknowledge(audience,id)
  return result
}

export function GuestEditor({ api, room, host, hosts, close, saved, login, join, create, rename, signedIn, choose, kinds }) {
  const [draft] = useState(()=>({id:room?.id}))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit({ title, name }) {
    setBusy(true)
    try {
      if(room && rename) {
        await rename(room,title)
        await saved(room.id)
        return
      }
      if(create) {
        draft.id ??= crypto.randomUUID()
        await saved(await create(draft.id,{title,name}))
        return
      }
      if(!draft.id){
        const pair=await generateKeyPair('EdDSA',{extractable:true})
        const key=await exportJWK(pair.privateKey)
        const rid='r_'+await calculateJwkThumbprint(key)
        const db=await database()
        try {await db.put('members',key,'room:'+rid)} finally {db.close()}
        draft.id=rid
      }
      const id=draft.id
      if (room) await ownerAction(api, id, 'rename', { title, previous: room.name })
      else await ownerAction(api, id, 'create', { title, name, kind: 'public', host:host.id })
      await saved(room ? room.address : host.path+'/r/'+id)
    } catch (err) {
      setError(err.message === '403'
        ? 'ホストのゲスト設定または所有権を確認してください。'
        : '保存できませんでした。接続とブラウザの保存設定を確認してください。')
      setBusy(false)
    }
  }
  return (
    <Modal title={room ? 'ルーム設定' : choose ? ui('新しい会話','New conversation') : '公開ルームを作成'} onClose={close} closeDisabled={busy}>
      <PublicGuestForm {...{ room, host, hosts, busy, error, signedIn }} onSubmit={submit}
        kindField={choose && <RoomKind kind="public" kinds={kinds} choose={busy?()=>{}:choose}/>}>
        {!room && !signedIn && join && (
          <div className="guest-invite">
            <button type="button" className="link-button" aria-describedby="invite-login" disabled={busy} onClick={join}>招待から参加</button>
            <small id="invite-login">{ui('招待からの参加にはログインが必要です。', 'Sign in to join by invitation.')}</small>
          </div>
        )}
        {login && <button type="button" className="link-button" disabled={busy} onClick={login}>
          {room ? 'Google でログインして所有権を引き継ぐ' : 'ログインしてルームを作成'}
        </button>}
      </PublicGuestForm>
    </Modal>
  )
}

export function GuestTransfers({ api, rooms, account, name, onClaim, transfers, transfer }) {
  const [local, setLocal] = useState(null)
  const [room, select] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if(transfers)return
    let live=true
    browserRooms().then(role=>{if(live)setLocal(()=>role)}).catch(()=>{if(live)setLocal(null)})
    return ()=>{live=false}
  }, [transfers,rooms])
  const pending = rooms.flatMap(r=>{
    if(r.kind!=='public' || r.origin || r.relay || (r.source && r.source!=='local'))return []
    const match=transfers?.find(x=>x.room===r.id)
    const role=transfers ? (match ? (match.created?'owner':'member') : null) : r.guestCreated && local?.(r)
    return role ? [{...r,transferOwner:role==='owner'}] : []
  })
  if (!pending.length) return null
  async function claim() {
    setBusy(true)
    try {
      if(transfer)await transfer(room,room.transferOwner)
      else await ownerAction(api,room.id,room.transferOwner?'claim':'claim-member',{recipient:account})
      select(null)
      setBusy(false)
      await onClaim(room.id)
    } catch {
      setError(authText('元のブラウザとログイン先を確認してください。','Check the original browser and account.','请检查原浏览器和账号。'))
      setBusy(false)
    }
  }
  return <>
    {pending.map(r => (
      <div className="stage-line guest-transfer" key={r.id}>
        <div><small>{r.transferOwner ? authText('ゲスト所有','Guest owner','访客所有') : authText('ゲスト参加中','Joined as guest','访客已加入')}</small><strong>{r.name}</strong></div>
        <GlassButton className="outline-button compact" onClick={() => { setError(''); select(r) }}>
          {authText('引き継ぐ','Transfer','转移')}
        </GlassButton>
      </div>
    ))}
    {room && <Modal title={authText('ルームを引き継ぐ','Transfer room','转移房间')} closeDisabled={busy} onClose={() => select(null)}>
      <div className="detail-section confirmation-body">
        <p>{authText('次のルームの参加権を移します。所有者の場合は所有権も移ります。投稿は残り、元には戻せません。',
          'Transfer membership and any ownership. Posts remain. This cannot be undone.',
          '转移成员资格及拥有的管理权。帖子保留，此操作无法撤销。')}</p>
        <strong>{room.name}</strong><p dir="ltr">{name}</p>
        {error && <p role="alert">{error}</p>}
        <div className="dialog-actions">
          <GlassButton className="outline-button" disabled={busy} onClick={() => select(null)}>キャンセル</GlassButton>
          <GlassButton className="primary-button" disabled={busy} data-transfer={room.id} onClick={claim}>{authText('引き継ぐ','Transfer','转移')}</GlassButton>
        </div>
      </div>
    </Modal>}
  </>
}


// A room has one primary action. The form offers an account only when
// the server can actually bind membership to that account.
function Participation({enter,login,status,disabled,account}) {
  const label = !enter ? ui('ログインして参加','Sign in to join') :
    account ? ui('ルームに参加','Join room') : ui('ゲストとして参加','Join as guest')
  return <div className="guest-join">
    {enter || login ? <JoinActions label={status || label} onJoin={enter || login} disabled={disabled}/>
      : <small>{ui('閲覧のみ','Read only')}</small>}
  </div>
}

function JoinDialog({login,account,title=ui('ゲストとして参加','Join as guest'),subtitle,join,error,busy,disabled,status,close,replicas}) {
  return <Modal title={title} subtitle={subtitle} closeDisabled={busy} onClose={close}>
          <form
            className="modal-form"
            onSubmit={(e) => {
              e.preventDefault()
              const name = new FormData(e.currentTarget).get('name').trim()
              if (name) join(name)
            }}
          >
            <label>
              表示名
              <input name="name" required maxLength={40} pattern={'.*\\S.*'} autoComplete="off" />
            </label>
            {replicas ? <small>{authText('表示名と投稿は公開され、次の3台に保存されます。参加にはこのブラウザを使います。',
              'Your name and posts are public and stored by these three hosts. Membership is tied to this browser.',
              '显示名称和消息将公开并保存在以下三台服务器上。参与身份与此浏览器绑定。')}
              {replicas.map(id=><span key={id} className="replica-pin" dir="ltr">{id}</span>)}</small>
            : account ? <small>{ui('誰でも閲覧できる公開ルームです。', 'Anyone can read posts in this public room.')}</small>
              : <small>投稿は公開されます。このブラウザのデータを消すと、同じゲストには戻れません。</small>}
            {error && <p role="alert">{error}</p>}
            <GlassButton disabled={busy || disabled} className="primary-button">
              {status || '参加する'}
            </GlassButton>
            {login && <button type="button" className="link-button" disabled={busy || disabled}
              onClick={()=>{close();login()}}>{ui('ログインして参加','Sign in to join')}</button>}
          </form>
        </Modal>
}

// A membership is already bound to a device. Never manufacture a guest
// identity, replay a join on mount, or inherit a different session's draft.
export function MemberThread({Thread,room,path,actions,drafts,login,edit,back}) {
  // A transport timeout can unmount this thread. Keep the uncertain receipt
  // with the public text, bounded by the same session and room as the draft.
  const draftKey=room.permit ? room.id+'/'+room.permit : room.id
  const [outbox]=useState(()=>drafts.get(draftKey) || {text:'',current:null})
  const [draft,update]=useState(outbox.text)
  const [unconfirmed,pendingReceipt]=useState(null)
  const [open,setOpen]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  function setDraft(value) {
    outbox.text=value
    if(value) drafts.set(draftKey,outbox)
    else if(drafts.get(draftKey)===outbox) {
      outbox.current=null
      drafts.delete(draftKey)
    }
    update(value)
  }
  async function join(name) {
    if(busy || !actions.join)return
    setBusy(true)
    try {await actions.join(name); setOpen(false)}
    catch (e){
      if(e.discardLocalReceipt)pendingReceipt(e)
      setError(actions.replica ? authText('参加を確認できません。ルームの状態を確認してください。',
      'Could not confirm membership. Check room availability.','无法确认是否加入。请检查房间状态。')
      : 'ゲスト参加ができません。公開設定とブラウザの保存設定を確認してください。')}
    finally {setBusy(false)}
  }
  const label = !actions.join ? ui('ログインして参加','Sign in to join') :
    login ? ui('ゲストとして参加','Join as guest') : ui('ルームに参加','Join room')
  const leave=actions.leave && (async()=>{await actions.leave();setDraft('');back()})
  const stage={...actions,room,path,outbox,connection:()=>{},
    post:actions.replica && actions.post ? async input=>{
      try{return await actions.post(input)}
      catch(e){if(e.discardLocalReceipt)pendingReceipt(e);throw e}
    }:actions.post,
    settings:actions.replica && (actions.finish || actions.reviewStorage || actions.route) ? <>
      {actions.route && <ReplicaRoute route={actions.route}/>}
      {actions.finish && <ReplicaClose finish={actions.finish} back={back}/>}
      {actions.reviewStorage && <ReplicaStorage room={room} review={actions.reviewStorage} onPending={pendingReceipt}/>}
    </> :
      (actions.edit || leave) && <RoomActions room={room} onSettings={actions.edit && edit} onLeave={leave}/>,
    readOnly:actions.post ? null : <Participation disabled={busy} account={!login}
      enter={actions.join && (()=>setOpen(true))} login={room.guests && !room.savedGuest && login}/>}
  return <>
    <Thread id={room.id} {...{stage,draft,setDraft,back}}/>
    {open && !unconfirmed && <JoinDialog {...{join,busy,error}} title={label} subtitle={room.host.name} login={login} account={!login}
      replicas={actions.replica && room.hosts}
      disabled={!actions.join} close={()=>{setOpen(false);setError('')}}/>}
    {unconfirmed && <Modal title={authText('保存結果が未確認です','Delivery is uncertain','保存结果尚未确认')}
      closeDisabled={busy} onClose={()=>pendingReceipt(null)}>
      <div className="modal-form stage-form">
        <p>{authText('照会をやめても参加や投稿は取り消されません。重複を避けるため、履歴を確認してから操作してください。',
          'Forgetting this receipt cannot undo a join or post. Check the room before trying again to avoid duplicates.',
          '停止查询不会撤销加入或发帖。请先查看房间记录，以免重复提交。')}</p>
        <GlassButton flat disabled={busy} className="primary-button" onClick={()=>pendingReceipt(null)}>
          {authText('保留を続ける','Keep receipt','保留回执')}</GlassButton>
        <GlassButton flat disabled={busy} data-forget-replica="" className="outline-button" onClick={async()=>{
          setBusy(true)
          try{await unconfirmed.discardLocalReceipt();pendingReceipt(null);setError('')}
          catch{setError(authText('照会を終了できません。','Could not forget the receipt.','无法停止查询。'))}
          finally{setBusy(false)}
        }}>{authText('この端末の照会をやめる','Forget on this device','在此设备停止查询')}</GlassButton>
      </div>
    </Modal>}
  </>
}
