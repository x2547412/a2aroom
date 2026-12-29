// Browser-only. Everything is delivered by the operator's origin, including CSS.
const lang=/^zh-(?:TW|HK|MO|Hant)/i.test(navigator.language)?'en':navigator.language.split('-')[0]
const t=(ja,en,zh)=>lang==='ja'?ja:lang==='zh'?zh:en
document.documentElement.lang=t('ja','en','zh-Hans')
const $=id=>document.getElementById(id)
const el=(tag,text,cls)=>{
  const node=document.createElement(tag)
  if(text!=null)node.textContent=text
  if(cls)node.className=cls
  return node
}
const dialog=document.querySelector('dialog')
const sheet=$('sheet')
const enc=new TextEncoder()
function b64(value) {
  const bytes=typeof value==='string'?enc.encode(value):new Uint8Array(value)
  return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','')
}
const encode=s=>b64(JSON.stringify(s))
const sign=async (key,data)=>b64(await crypto.subtle.sign('Ed25519',key.privateKey,enc.encode(data)))
async function store(fn,write=false) {
  const req=indexedDB.open('independent-web',1)
  req.onupgradeneeded=()=>req.result.createObjectStore('keys')
  const db=await new Promise((resolve,reject)=>{
    req.onsuccess=()=>resolve(req.result)
    req.onerror=()=>reject(req.error)
  })
  try {
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction('keys',write?'readwrite':'readonly')
      const result=fn(tx.objectStore('keys'))
      tx.oncomplete=()=>resolve(result?.result)
      tx.onabort=()=>reject(tx.error)
    })
  }finally{db.close()}
}
async function keys(slot) {
  const current=await store(s=>s.get(slot))
  if(current)return current
  const pair=await crypto.subtle.generateKey('Ed25519',false,['sign','verify'])
  const key=b64(await crypto.subtle.exportKey('raw',pair.publicKey))
  try{await store(s=>s.add({key,privateKey:pair.privateKey},slot),true)}
  catch(e){if(e?.name!=='ConstraintError')throw e}
  return store(s=>s.get(slot))
}
let view={},selected='',generation=0,last=0,noticeTimer
const login=t('ログイン','Sign in','登录')
const close=t('閉じる','Close','关闭')
const withdraw=t('このサーバーから退会','Delete my account here','注销此服务器的账号')
const offline=t('接続を確認しています…','Reconnecting…','正在重新连接…')
const waiting=t('読み込み中…','Loading…','正在加载…')
function message(e) {
  if(e.status===429)return t('時間をおいてお試しください。','Please wait before trying again.','请稍后再试。')
  if(e.status===401||e.status===403)return t('認証や参加条件を確認してください。','Check your credentials and room access.','请检查身份验证和加入条件。')
  if(e.status===409)return t('状態が変わりました。再読み込みしてください。','Reload to see the latest state.','请重新加载以查看最新状态。')
  if(!e.status&&e.name==='NotSupportedError')return t('このブラウザは端末鍵に対応していません。','This browser does not support device keys.','此浏览器不支持设备密钥。')
  return t('処理できません。接続と入力内容をご確認ください。','Check the connection and your input.','请检查连接和输入。')
}
function note(text) {
  clearTimeout(noticeTimer)
  $('status').hidden=false
  $('status').textContent=text
  noticeTimer=setTimeout(()=>$('status').hidden=true,4800)
}
function button(text,fn,cls) {
  const btn=el('button',text,cls)
  btn.type='button'
  btn.onclick=async()=>{
    btn.disabled=true
    try{await fn()}catch(e){showError(e)}finally{btn.disabled=false}
  }
  return btn
}
function showError(e) {
  if(dialog.open && $('result')) {
    $('result').className='error'
    $('result').textContent=message(e)
  } else note(message(e))
}
async function api(op,body={},anonymous=false) {
  const path='/api/'+op
  let packet=body
  if(!anonymous){
    const key=await keys('device')
    const content=JSON.stringify({url:location.origin+path,id:crypto.randomUUID(),at:Date.now(),body,session:view.session||''})
    packet={key:key.key,signature:await sign(key,content),content}
  }
  const r=await fetch(path,{method:'POST',redirect:'error',credentials:anonymous?'omit':'same-origin',
    headers:{'Content-Type':'application/json','X-Room-UI':'1'},body:JSON.stringify(packet),signal:AbortSignal.timeout(15000)})
  if(!r.ok)throw Object.assign(Error(),{status:r.status})
  return r.json()
}
async function write(action,fields) {
  const room=selected,uid=view.user.id
  const pair=await keys([uid,room])
  // Existing peer protocol uses this fixed audience even on disconnected hosts.
  const iat=Math.floor(Date.now()/1000)
  const token=encode({typ:'room-guest+jwt',alg:'EdDSA'})+'.'+encode({action,...fields,
    aud:'https://app.a2aroom.com/relay/'+room,iat,exp:iat+60,jti:crypto.randomUUID()})
  const signature=await sign(pair,token)
  if(uid!==view.user?.id || room!==selected)throw Error()
  await api(action,{room,proof:{key:pair.key,token:token+'.'+signature}})
}
function modal(title,...children) {
  const result=el('p')
  result.id='result'
  result.setAttribute('role','status')
  const head=el('h2',title)
  head.id='sheet-title'
  dialog.setAttribute('aria-labelledby',head.id)
  sheet.replaceChildren(head,...children,result)
  if(!dialog.open)dialog.showModal()
  sheet.querySelector('input')?.focus()
}
function field(parent,title,name,max=64,type='text') {
  const label=el('label',title),input=el('input')
  input.name=name
  input.required=true
  input.autocomplete='off'
  input.spellcheck=false
  input.type=type
  input.maxLength=max
  label.append(input)
  parent.append(label)
  return input
}
function form(title,handle,cls='primary') {
  const box=el('form')
  const submit=el('button',title,cls)
  submit.type='submit'
  box.onsubmit=async e=>{
    e.preventDefault()
    if(submit.disabled)return
    submit.disabled=true
    try{await handle()}catch(e){showError(e)}finally{submit.disabled=false}
  }
  return {box,submit}
}
function confirmCode(removing=false) {
  const emailHint=t('メールアドレス','Email address','电子邮箱')
  const first=view.user?.id
  const {box,submit}=form(removing?withdraw:login,async()=>{
    if(removing && first!==view.user?.id)throw Error()
    if(removing) {
      await api('withdraw',{confirm:true,code:code.value.trim()})
      await store(s=>s.delete(IDBKeyRange.bound([first,''],[first,'\uffff'])),true).catch(()=>{})
    }else await api('login',{email:email.value.trim(),code:code.value.trim()})
    dialog.close()
    await refresh()
  },removing?'danger':'primary')
  const email=removing?null:field(box,emailHint,'email',254,'email')
  if(view.smtp && (!removing||view.user.kind==='email')) {
    box.append(button(t('確認コードをメールで受け取る','Email me a code','发送邮箱验证码'),async()=>{
      if(email && !email.reportValidity())return
      await api('request',{purpose:removing?'withdraw':'login',email:email?.value.trim()})
      $('result').className=''
      $('result').textContent=t('コードの発行から5分以内に入力してください。','Enter the code within five minutes of issue.','请在验证码签发后五分钟内输入。')
      code.focus()
    }))
  }
  const code=field(box,t('確認コード','Verification code','验证码'),'code',64,'password')
  if(removing) {
    const choice=el('label',t('確認のため DELETE と入力','Type DELETE to confirm','输入 DELETE 以确认'))
    const input=el('input')
    input.required=true
    input.name='confirm'
    input.pattern='DELETE'
    input.autocomplete='off'
    choice.append(input)
    box.append(choice)
  }
  box.append(submit)
  const hint=removing
    ? t('このサーバーの登録情報、セッション、参加との紐付けを削除します。公開投稿や他のホストの記録は残ります。退会専用の新しいコードが必要です。',
        'This removes your account, sessions and local membership links. Public posts and other hosts’ records remain. Use a fresh deletion code.',
        '删除本服务器的注册信息、会话和成员关联。公开帖子和其他服务器上的记录将保留。请使用新的注销验证码。')
    : t('このサーバー専用のアカウントです。初回の確認で登録されます。運営者のCLIコードも使えます。',
        'Your first verification creates a local account. You can also use a code from this server’s operator.',
        '首次验证将创建本服务器的账号。也可使用运营者提供的 CLI 验证码。')
  modal(removing?withdraw:login,el('p',removing?view.user.email:location.host),el('p',hint),box)
}
function account() {
  if(!view.user)return confirmCode()
  const controls=[]
  if(view.user.admin)controls.push(button(t('運営情報','Operator status','运营信息'),async()=>{
    const info=await api('admin')
    $('result').textContent=info.host+' · '+$('title').textContent+' '+info.publicRooms+' · Mesh '+(info.mesh?'ON':'OFF')+' · Relay '+(info.official?'ON':'OFF')
  }))
  controls.push(button(t('ログアウト','Sign out','退出登录'),async()=>{
    await api('logout')
    dialog.close()
    await refresh()
  }),button(withdraw,()=>confirmCode(true),'danger'))
  modal(t('アカウント','Account','账号'),el('p',view.user.email+' · '+(view.user.kind==='cli'?'CLI':t('メール','Email','邮箱'))),...controls)
}
function join() {
  const id=selected
  const {box,submit}=form(t('参加する','Join','加入'),async()=>{
    if(selected!==id)throw Error()
    await write('join',{name:name.value.trim()})
    dialog.close()
    await refresh()
  })
  const name=field(box,t('公開する表示名','Public display name','公开显示名称'),'name',40)
  box.append(submit)
  modal($('name').textContent,el('p',t('表示名と投稿は他のサーバーからも閲覧できます。','People on other servers can read your display name and posts.','其他服务器的用户也能看到你的显示名称和帖子。')),box)
}
function compose(room) {
  const action=$('action')
  const state=[selected,view.user?.id,view.joined?.includes(selected),room?.guests].join('/')
  if(state===action.dataset.state)return
  action.dataset.state=state
  if(!room)return action.replaceChildren(el('small',offline))
  if(!room.guests)return action.replaceChildren(el('small',t('閲覧のみ','Read only','仅限阅读')))
  if(!view.user)return action.replaceChildren(button(t('ログインして参加','Sign in to join','登录以加入'),account,'primary'))
  if(!view.joined.includes(selected))return action.replaceChildren(button(t('ルームに参加','Join room','加入房间'),join,'primary'))
  const {box,submit}=form(t('送信','Send','发送'),async()=>{
    const text=area.value
    if(!text.trim() || enc.encode(text).length>8192)throw Error()
    await write('post',{text})
    if(area.value===text)area.value=''
    await historyPage()
  })
  box.className='line'
  const area=el('textarea')
  area.rows=1
  area.placeholder=t('メッセージ','Message','消息')
  area.setAttribute('aria-label',area.placeholder)
  area.onkeydown=e=>{
    if(e.key==='Enter' && !e.shiftKey && !e.isComposing && e.keyCode!==229 && matchMedia('(min-width:701px)').matches) {
      e.preventDefault()
      box.requestSubmit()
    }
  }
  box.append(area,submit)
  action.replaceChildren(box)
}
function render() {
  $('account').textContent=view.user?t('アカウント','Account','账号'):login
  const q=$('search').value.trim().toLowerCase()
  const rows=view.rooms?.filter(r=>(r.name+' '+r.host).toLowerCase().includes(q))||[]
  $('empty').hidden=!!rows.length || !view.rooms
  $('rooms').replaceChildren(...rows.map(r=>{
    const node=button('',()=>{location.hash=r.id})
    const text=el('span'),name=el('strong',r.name)
    name.dir='auto'
    text.append(name,el('small',(r.host===view.host?t('このサーバー','This server','本服务器'):'Mesh')+' · '+r.host.slice(0,10)))
    node.setAttribute('aria-current',String(selected===r.id))
    node.append(text)
    return node
  }))
  if(!selected)return
  const room=rowsForSelection()
  $('name').textContent=room?.name||offline
  $('source').textContent=room?.host||''
  compose(room)
}
function rowsForSelection(){return view.rooms?.find(r=>r.id===selected)}
let busy=false,refreshID=0
async function refresh(){
  const n=++refreshID
  let next
  try{next=await api('list')}
  catch{next=await api('list',{anonymous:true},true)}
  if(n!==refreshID)return
  if(view.user?.id!==next.user?.id)dialog.close()
  view=next
  render()
}
async function historyPage() {
  if(!rowsForSelection() || busy)return
  const target=selected,page=generation
  busy=true
  const list=$('messages')
  try {
    const data=await api('read',{room:target,after:last},true)
    if(page!==generation)return
    const follow=list.scrollHeight-list.scrollTop-list.clientHeight<55
    if(last===0)list.replaceChildren()
    if(data.last===0)list.append(el('small',t('まだ投稿はありません。','No posts yet.','还没有帖子。')))
    if(data.events.length && last===0)list.replaceChildren()
    for(const row of data.events) {
      const item=el('li'),head=el('div'),text=el('p',row.text)
      text.dir='auto'
      head.append(el('strong',row.guestName||t('参加者','Member','成员')))
      if(row.postedAt)head.append(el('time',new Date(row.postedAt).toLocaleString()))
      item.append(head,text)
      list.append(item)
      last=row.sequence
      if(list.childElementCount>500)list.firstElementChild.remove()
    }
    if(follow)list.scrollTop=list.scrollHeight
    if(last<data.last && data.events.length)setTimeout(()=>historyPage().catch(()=>note(offline)),350)
  }finally{busy=false}
}
function navigate(){
  generation++
  last=0
  selected=location.hash.slice(1)
  if(!/^fed-cli-[a-f0-9]{32}-[a-z0-9][a-z0-9-]{0,31}$/.test(selected))selected=''
  dialog.close()
  document.body.classList.toggle('open',!!selected)
  $('placeholder').hidden=!!selected
  $('conversation').hidden=!selected
  $('messages').replaceChildren(el('small',waiting))
  $('action').replaceChildren()
  delete $('action').dataset.state
  render()
  historyPage().catch(()=>note(offline))
}
$('account').onclick=account
$('domain').textContent=location.host
$('close').ariaLabel=close
$('close').onclick=()=>dialog.close()
dialog.onclose=()=>sheet.replaceChildren()
$('title').textContent=t('公開ルーム','Public rooms','公开房间')
$('back').ariaLabel=$('title').textContent
$('back').onclick=()=>{location.hash=''}
$('empty').textContent=t('該当するルームはありません。','No rooms found.','没有找到房间。')
$('search').placeholder=t('ルームを検索','Search rooms','搜索房间')
$('search').ariaLabel=$('search').placeholder
$('search').oninput=render
$('placeholder').textContent=t('ルームを選択して投稿を読む','Select a room to read its posts','选择房间以阅读帖子')
window.addEventListener('hashchange',navigate)
async function poll(){
  try {
    if(!document.hidden){await refresh();await historyPage()}
  }catch{note(offline)}
  setTimeout(poll,6000)
}
$('empty').hidden=false
$('empty').textContent=waiting
try{await refresh()}catch{note(offline)}
$('empty').textContent=t('該当するルームはありません。','No rooms found.','没有找到房间。')
navigate()
setTimeout(poll,6000)
