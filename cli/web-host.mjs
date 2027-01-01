import {localVault} from './web-vault.mjs'
import {openDirect} from './dm-web.mjs'
import {validateSites} from './replica-visit.mjs'
import {replicaWeb} from './replica-web.mjs'
// Public, same-origin *only* UI for a CLI host. This listener does not proxy
// arbitrary addresses, accept CLI credentials or expose the local portal.
import {createServer} from 'node:http'
import {once} from 'node:events'
import {createHash,createPublicKey,verify} from 'node:crypto'
import {isIP} from 'node:net'
import {lstatSync,readFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {importJWK,jwtVerify} from 'jose'
import {local,request,productionSite} from './link.mjs'
import {descriptor} from '../staging/mesh.js'
import {binding,browserRoom} from './web-guest.mjs'
import {publicDomain} from '../staging/hostname.js'
import {directory,publicRoomID,guestPath,publicFields} from './web-directory.mjs'
import {openWebDM} from './web-dm.mjs'
import {openWebAuth} from './web-auth.mjs'
import {brandPage,loadBrand} from './web-brand.mjs'

function check(ok,status=403) {
  if (!ok) throw Object.assign(Error(String(status)),{status})
}
const sha=s=>createHash('sha256').update(s).digest('base64url')
const rawKey=k=>({kty:'OKP',crv:'Ed25519',x:k})
const validKey=x=>typeof x==='string' && /^[\w-]{43}$/.test(x) && Buffer.from(x,'base64url').toString('base64url')===x
const cookie='__Host-a2a-web'
// Keep the GlassStyles pin in both directives. Only the HTML needs the two
// additional style elements from the Codex 26.1218.102019 annotation tool.
// Recheck the overlay and cursor hashes against actual CSP reports on upgrades.
const sharedStyles="'self' 'sha256-WP7qEDPMIxTkvrE6rPwrTgl5mDVytHOdUGrtSUVS6iA='"
const restricted="default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src " + sharedStyles + "; font-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; form-action 'none'; base-uri 'none'; object-src 'none'"
const annotationStyles=[
  "'sha256-ZzewhgBFITQeUHvM5w6+OEK1cxiNvPd1ERZK8Kga1C8='", // overlay
  "'sha256-OUoShR0c3lqWNHEaHdorwfYnp/0EJHI/7QhTEUtan9w='", // pointer
]
// Radix ScrollArea's static scrollbar reset, restricted to the HTML document.
const scrollStyle="'sha256-vGQdhYJbTuF+M8iCn1IZCHpdkiICocWHDq4qnQF4Rjw='"
const pagePolicy=restricted+"; style-src-elem "+[sharedStyles,scrollStyle,...annotationStyles].join(' ')
const isObject=x=>x && typeof x==='object' && !Array.isArray(x)
function webSettings(file) {
  const st=lstatSync(file)
  check(st.isFile() && st.uid===process.getuid() && !(st.mode&0o077) && st.size<=8192)
  const cfg=JSON.parse(readFileSync(file,'utf8'))
  check(isObject(cfg) && Object.keys(cfg).every(k=>['origin','port','smtp','google','passkeys','passkeySignup','publishDomain','verifyPeerDomains','brandName','brandLogo','browserGuests','browserGuestDM','hiddenGuestRooms','replicaPreview','replicaCreate','replicaSites','directPause','directLinked'].includes(k)),400)
  for(const field of ['directPause','directLinked'])
    check(cfg[field]===undefined || typeof cfg[field]==='boolean',400)
  if(cfg.replicaSites!==undefined){
    check(cfg.replicaPreview===true,400)
    validateSites(cfg.replicaSites,cfg.origin)
  }
  check(cfg.replicaCreate===undefined || (cfg.replicaPreview===true &&
    ['admins','members'].includes(cfg.replicaCreate)),400)
  check(cfg.replicaPreview===undefined || typeof cfg.replicaPreview==='boolean',400)
  check(cfg.browserGuestDM===undefined || typeof cfg.browserGuestDM==='boolean',400)
  if(cfg.hiddenGuestRooms!==undefined)
    check(Array.isArray(cfg.hiddenGuestRooms) && cfg.hiddenGuestRooms.length<=8 &&
      cfg.hiddenGuestRooms.every(id=>typeof id==='string' && /^fed-cli-[a-f0-9]{32}-w-[a-f0-9]{30}$/.test(id)),400)
  if(cfg.browserGuests!==undefined) {
    const policy=cfg.browserGuests
    check(isObject(policy) && Object.keys(policy).every(k=>['create','join','post'].includes(k) &&
      typeof policy[k]==='boolean') && (!policy.create || policy.join===true),400)
  }
  const url=new URL(cfg.origin)
  check(url.origin===cfg.origin && url.protocol==='https:' && !isIP(url.hostname) &&
    url.hostname.length<=253 && /\.[a-z][a-z0-9-]*$/.test(url.hostname) &&
    !/(^|\.)a2aroom\.com$/.test(url.hostname) &&
    url.hostname.split('.').every(v=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(v)) &&
    Number.isInteger(cfg.port) && cfg.port>1023 && cfg.port<65536 &&
    (cfg.publishDomain===undefined || typeof cfg.publishDomain==='boolean') &&
    (cfg.verifyPeerDomains===undefined || typeof cfg.verifyPeerDomains==='boolean') &&
    (!cfg.publishDomain || (!url.port && publicDomain(url.hostname)===url.hostname)) &&
    (cfg.google===undefined || (isObject(cfg.google) && cfg.passkeys!==false)) &&
    (cfg.passkeySignup===undefined || (typeof cfg.passkeySignup==='boolean' && (!cfg.passkeySignup || cfg.passkeys!==false))) &&
    (cfg.passkeys===undefined || typeof cfg.passkeys==='boolean') &&
    (cfg.smtp===undefined || isObject(cfg.smtp)),400)
  return cfg
}
export function webConfig(file) {
  const cfg=webSettings(file)
  loadBrand(cfg,file)
  return cfg
}
export function controlWeb(root,file,command,input) {
  check(isObject(input),400)
  // A removed or damaged logo must never prevent an emergency revocation.
  const cfg=webSettings(file)
  const auth=openWebAuth({root,origin:cfg.origin})
  try {
    if(command==='web-code') {
      check(Object.keys(input).every(k=>['email','admin','purpose'].includes(k)),400)
      return auth.issue(input)
    }
    check(command==='web-revoke' && input.confirm===true && ['cli','email','google','passkey'].includes(input.kind),400)
    return auth.revoke({email:input.email,accountId:input.accountId,kind:input.kind})
  } finally {auth.close()}
}

function proof(db,origin,path,packet) {
  const {key,signature,content}=packet
  check(validKey(key) && typeof signature==='string' && /^[\w-]{86}$/.test(signature) && typeof content==='string')
  const pub=createPublicKey({format:'jwk',key:rawKey(key)})
  check(verify(null,Buffer.from(content),pub,Buffer.from(signature,'base64url')))
  const {url,at,id,body,session}=JSON.parse(content)
  check(url===origin+path && Number.isSafeInteger(at) && Math.abs(at-Date.now())<60000 &&
    typeof id==='string' && /^[a-f0-9-]{36}$/.test(id) && isObject(body) && typeof session==='string')
  db.prepare('DELETE FROM nonces WHERE expiry<=?').run(Date.now())
  check(db.prepare('SELECT COUNT(*) as n FROM nonces').get().n<8192,429)
  check(db.prepare('INSERT OR IGNORE INTO nonces VALUES(?,?)').run(sha(key+id),at+61000).changes,409)
  return {device:sha(key),body,session}
}

const validName=(v,n)=>typeof v==='string' && v.trim() && v.length<=n &&
  !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(v)

async function publicProof(room,action,data,creation,seat) {
  check(isObject(data) && validKey(data.key) && typeof data.token==='string' && data.token.length<20000)
  const key=await importJWK(rawKey(data.key),'EdDSA')
  const audience=seat?.audience || productionSite+guestPath(room)
  const {payload:p}=await jwtVerify(data.token,key,{algorithms:['EdDSA'],typ:'room-guest+jwt',
    audience,maxTokenAge:60,requiredClaims:['iat','exp','jti']})
  const fields={
    claim:['owner'],create:['name','title','roomProof','roomKey','host','kind'],rename:['title','previous'],
    join:['name'],leave:[],post:p.replyTo===undefined?['text']:['text','replyTo'],
    react:p.mine===true?['mine']:['mark','sequence'],mentions:['query'],receipts:['sequences'],
  }[action]
  check(Array.isArray(fields))
  if(action==='claim')check(seat && typeof p.owner==='boolean')
  if(seat) {
    fields.push('recipient','session')
    check(p.recipient===seat.id && p.session===seat.session)
  }
  check(p.action===action && p.aud===audience && p.exp-p.iat<=60 && typeof p.jti==='string' &&
    /^[a-f0-9-]{36}$/.test(p.jti) && Object.keys(p).sort().join()===['action','aud','exp','iat','jti',...fields].sort().join())
  if(action==='post') check(typeof p.text==='string' && p.text.trim() && Buffer.byteLength(p.text)<=8192,400)
  if(p.replyTo!==undefined)check(Number.isSafeInteger(p.replyTo)&&p.replyTo>0,400)
  if(action==='join'||creation)check(validName(p.name,40),400)
  if(action==='rename')check(validName(p.title,80)&&validName(p.previous,80),400)
  if(action==='mentions')check(typeof p.query==='string' && p.query.length<=80,400)
  if(action==='receipts')check(Array.isArray(p.sequences) && p.sequences.length<=100 &&
    p.sequences.every(n=>Number.isSafeInteger(n)&&n>0),400)
  if(action==='react' && !p.mine)check(Number.isSafeInteger(p.sequence)&&p.sequence>0 &&
    ['','👍','❤️','😄','🎉','🙏'].includes(p.mark),400)
  if(creation) {
    check(validName(p.title,80) && p.host===creation.placement && p.kind==='public',400)
    check(isObject(p.roomKey) && Object.keys(p.roomKey).sort().join()==='alg,crv,kid,kty,x')
    const identity=await descriptor('r',p.roomKey)
    check(p.roomKey.kid===identity.id && p.roomKey.alg==='EdDSA' && p.roomKey.x!==data.key &&
      room===await browserRoom(creation.host,p.roomKey.x))
    const owner=await descriptor('u',rawKey(data.key))
    const {payload}=await jwtVerify(p.roomProof,await importJWK(identity.key,'EdDSA'),{
      algorithms:['EdDSA'],audience,subject:owner.id,maxTokenAge:60,requiredClaims:['exp','iat']})
    check(payload.aud===audience && payload.exp-payload.iat<=60)
    return {key:data.key,token:data.token,room:identity.id}
  }
  return {key:data.key,token:data.token,...(action==='react' && p.mine===true && {mine:true}),...(action==='claim' && {owner:p.owner})}
}

export async function startWeb({root,h,cfg,domains,direct,replicas}) {
  const {origin,port,smtp}=cfg
  check(!cfg.replicaPreview || replicas,400)
  const authority=new URL(origin).host
  // Closed list also used in the portable release. Never serve a path from req.url.
  const files=new Map([
    ['/','text/html; charset=utf-8','web.html'],
    ['/web.js','text/javascript; charset=utf-8','dist/web.js'],
    ['/web.css','text/css; charset=utf-8','dist/web.css'],
    ['/room-title.woff2','font/woff2','../staging/fonts/room-title.woff2'],
    ['/OFL.txt','text/plain; charset=utf-8','../staging/fonts/OFL.txt'],
    ['/juicebox.wasm','application/wasm','dist/juicebox.wasm'],
    ['/mls.wasm','application/wasm','../ui/official/mls.wasm'],
    ...['stickers/calico.webp','default-avatar.webp','icons/brand-motion.webp','icons/brand-mark.png','icons/favicon-32.png','icons/apple-touch-icon.png']
      .map(name=>['/'+name,name.endsWith('.png')?'image/png':'image/webp','../ui/official/'+name]),
  ].map(([path,type,name])=>[path,[type,readFileSync(new URL(name,import.meta.url))]]))
  const {html,logo}=brandPage(files.get('/')[1].toString('utf8'),cfg)
  files.get('/')[1]=Buffer.from(html)
  if(logo)files.set('/brand.png',['image/png',logo])
  const methods={vault:true,google:!!cfg.google,email:!!smtp,cli:true,passkey:cfg.passkeys!==false}
  // New registrations must be enabled by the operator. Existing CLI-only
  // hosts do not gain an open account-registration endpoint on upgrade.
  if(cfg.passkeySignup===true && methods.passkey)methods.signup=true
  const browserGuestDM=cfg.browserGuestDM===true
  const capability=browserGuestDM?{browserGuestDM:true}:{}
  const auth=openWebAuth({root,origin,smtp,google:cfg.google,passkeys:methods.passkey,signup:!!methods.signup,browserGuestDM})
  const db=new DatabaseSync(root+'/web-auth.sqlite')
  db.exec('PRAGMA secure_delete=ON; PRAGMA busy_timeout=4000; PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS nonces(id TEXT PRIMARY KEY,expiry INTEGER)')
  const policy=cfg.browserGuests
  const guestsEnabled=policy && Object.values(policy).some(v=>v===true)
  if(guestsEnabled)db.exec(`CREATE TABLE IF NOT EXISTS browser_joined(
    device TEXT NOT NULL, room TEXT NOT NULL, guest TEXT UNIQUE NOT NULL, created INTEGER NOT NULL,
    PRIMARY KEY(device,room))`)
  db.exec(`CREATE TABLE IF NOT EXISTS web_owners(
    account TEXT NOT NULL, device TEXT NOT NULL, room TEXT NOT NULL,
    PRIMARY KEY(account,device,room),
    FOREIGN KEY(account,device,room) REFERENCES joined(account,device,room) ON DELETE CASCADE)`)
  const hasGuests=!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='browser_joined'").get()
  const inFlight=new Set()
  const dm=openWebDM(db,origin,policy?.create===true,browserGuestDM)
  const vault=localVault(db,origin,auth)
  const interactive=openDirect({db,auth,host:h.host,origin,network:direct,allowPause:cfg.directPause,allowLinked:cfg.directLinked})
  const replicated=cfg.replicaPreview && replicaWeb({db,auth,host:h.host,origin,replicas,creation:cfg.replicaCreate,sites:cfg.replicaSites})
  const mesh=(action,room,data)=>request(h.mesh,{action,room,data},{'X-Local-Key':h.key})
  const {catalog,invoke}=directory(h,()=>local(h,'catalog'),()=>mesh('catalog',undefined,{labels:true}),domains)
  function dispatch(row,action,data) {
    if (row.source==='local') return local(h,action,row.id,data)
    if (row.source==='mesh') return mesh(action,row.id,data)
    return invoke(row,action,data)
  }
  let requests=0,period=0
  async function serve(req,res) {
    check(req.headers.host===authority && req.headers['x-forwarded-proto']==='https')
    const getCookie=name=>{
      const values=(req.headers.cookie || '').split(/;\s*/).filter(v=>v.startsWith(name+'='))
      if(values.length===1)return values[0].slice(name.length+1)
    }
    const pending='__Host-web-oidc'
    const proofCookie=(id,age)=>pending+'='+id+'; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age='+age
    if(methods.google && req.method==='GET' && req.url.startsWith('/auth/google/callback?')){
      let next='#sign-in-error',value=''
      try {
        const completed=await auth.callbackGoogle(new URL(origin+req.url).searchParams,getCookie(pending))
        next=completed.deletion?'#verify-deletion':'#sign-in'
        value=completed.proof
      } catch { /* End the attempt without exposing OAuth values or SDK errors. */ }
      res.writeHead(303,{'Location':'/'+next,'Set-Cookie':proofCookie(value,value?60:0)})
      return res.end()
    }
    if(req.headers.origin)check(req.headers.origin===origin)
    if(req.headers['sec-fetch-site'])check(['same-origin','none'].includes(req.headers['sec-fetch-site']) ||
       (req.method==='GET' && req.url==='/' && req.headers['sec-fetch-mode']==='navigate'))
    const path=req.url
    if(req.method==='GET' && files.has(path)) {
      const [type,bytes]=files.get(path)
      if(path==='/')res.setHeader('Content-Security-Policy',pagePolicy)
      res.writeHead(200,{'Content-Type':type})
      return res.end(bytes)
    }
    const realm=/^\/realm\/([a-f0-9-]{36})\/([123])\/req$/.exec(path)
    if(req.method==='POST' && realm) {
      const grant=/^Bearer ([a-f0-9-]{72})$/.exec(req.headers.authorization || '')?.[1]
      check(grant && req.headers.origin===origin && !req.headers['transfer-encoding'] &&
        Number(req.headers['content-length'])<=2048)
      if(Date.now()-period>=60000){period=Date.now();requests=0}
      check(++requests<=1800,429)
      const chunks=[]
      for await(const chunk of req)chunks.push(chunk)
      const data=vault.handle({token:getCookie(cookie),grant,generation:realm[1],index:Number(realm[2]),input:Buffer.concat(chunks)})
      res.writeHead(200,{'Content-Type':'application/cbor'})
      return res.end(data)
    }
    check(req.method==='POST' && ((interactive && path==='/api/direct') || (replicated && path==='/api/replica') ||
      /^\/api\/(list|username|claim|read|vault|access|request|login|logout|withdraw|join|post|create|rename|leave|react|mentions|receipts|admin|dm|browser-dm)$/.test(path)),404)
    check(req.headers.origin===origin && req.headers['content-type']==='application/json' && req.headers['x-room-ui']==='1')
    check(Number(req.headers['content-length'])<=(path==='/api/vault'?445000:30000) && !req.headers['transfer-encoding'],413)
    if(Date.now()-period>=60000) {period=Date.now();requests=0}
    check(++requests<=1800,429)
    const chunks=[]
    for await (const chunk of req)chunks.push(chunk)
    const packet=JSON.parse(Buffer.concat(chunks))
    check(isObject(packet),400)
    const send=data=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(data))}
    if(path==='/api/read') {
      const {room,after}=packet
      check(publicRoomID(room) && Number.isSafeInteger(after) && after>=0 && after<=100000,400)
      const row=(await catalog(room)).find(r=>r.id===room)
      check(row,404)
      const {events,last}=await dispatch(row,'messages',{after})
      return send({last,events:events.map(event=>{
        const {sequence,guestName,text,postedAt}=event
        return {sequence,guestName,postedAt,...publicFields(event,row.source==='official'),
          ...(event.deleted ? {text:''} : text?.startsWith('[添付]') ? {attachment:true,text:''} : {text})}
      })})
    }
    if(path==='/api/list' && packet.anonymous===true)
      return send({host:h.host,smtp:!!smtp,methods,...capability,rooms:await catalog()})
    const {device,body,session}=proof(db,origin,path,packet)
    const token=req.headers.cookie?.split(/;\s*/).find(c=>c.startsWith(cookie+'='))?.slice(cookie.length+1)
    const user=()=>auth.session({token,device})
    const ip=req.socket.remoteAddress // proxy headers are not trusted for rate limiting
    if(path==='/api/browser-dm'){
      // Even status/enable require a fresh origin-, path- and device-bound
      // signature. Never fall back here from an invalid account session.
      check(browserGuestDM && token===undefined)
      if(!session){
        check(Object.keys(body).length===1 && ['status','enable'].includes(body.action),400)
        return send(auth.browserDM(device,body.action==='enable'))
      }
      const current=()=>{
        const {id}=auth.browserDM(device)
        check(id && id===session,401)
        return {id,kind:'browser-dm'}
      }
      const account=current()
      check(auth.allowBrowserDM(device,body.path),429)
      return send(dm({account,device,packet:body,user:current}))
    }
    const sessionID=token?sha(token):''
    const end=()=>res.setHeader('Set-Cookie',cookie+'=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict')
    function signedIn(login){
      res.setHeader('Set-Cookie',cookie+'='+login.token+'; Path=/; Max-Age='+Math.floor((login.expires-Date.now())/1000)+'; HttpOnly; Secure; SameSite=Strict')
      return send({user:login.user})
    }
    if(path==='/api/login')return signedIn(auth.verify({email:body.email,code:body.code,device,ip}))
    if(path==='/api/access') {
      const anonymous=['signup','browser-signup','enroll','finish-signup','login','sign','complete'].includes(body.action) || (body.action==='google' && body.purpose!=='withdraw')
      if(!anonymous)check(session && session===sessionID)
      const output=await auth.access({body,device,ip,token,proof:getCookie(pending)})
      if(output.login)return signedIn(output.login)
      if(output.redirect) {
        res.setHeader('Set-Cookie',proofCookie(output.handle,300))
        return send({redirect:output.redirect})
      }
      if(body.action==='complete')res.setHeader('Set-Cookie',proofCookie('',0))
      return send(output)
    }
    if(path==='/api/request' && body.purpose==='login')
      return send(await auth.request({email:body.email,ip,device}))
    if(path==='/api/list' && token===undefined) {
      const result={host:h.host,smtp:!!smtp,methods,...capability,rooms:await catalog()}
      if(guestsEnabled && session==='') {
        result.browserGuests=policy
        const memberships=db.prepare('SELECT room,created FROM browser_joined WHERE device=?').all(device)
        result.joined=memberships.map(r=>r.room)
        result.owned=memberships.filter(r=>r.created).map(r=>r.room)
        if(policy.create)result.placement=await local(h,'placement')
      }
      return send(result)
    }
    const action=path.slice(5),room=body.room
    const guest=body.guest===true
    if(guest) {
      const permission={join:'join',leave:'join',post:'post',react:'post',receipts:'join',mentions:'join',create:'create',rename:'create'}[action]
      check(token===undefined && session==='' && guestsEnabled && permission && policy[permission]===true)
    }
    if(guest || action==='create' || action==='claim') {
      check(publicRoomID(room) && isObject(body.proof) && validKey(body.proof.key) && body.proof.key!==packet.key &&
        typeof body.proof.token==='string' && typeof body.binding==='string' && /^[\w-]{86}$/.test(body.binding))
      check(verify(null, Buffer.from(binding(origin,packet.key,body.proof.token)),
        createPublicKey({format:'jwk',key:rawKey(body.proof.key)}),Buffer.from(body.binding,'base64url')))
    }
    // A revoked browser can read publicly again after the stale cookie is gone.
    // Never reinterpret an authenticated request as a guest operation.
    let account
    if(!guest) {
      try { account=user() } catch(e) {
        if((guestsEnabled || browserGuestDM) && path==='/api/list' && e.status===401 && !auth.activeToken(token))end()
        throw e
      }
    }
    if(path==='/api/list'){
      const rooms=[...await catalog()]
      user() // Revocation can race a remote catalog request.
      const joined=db.prepare('SELECT room FROM joined WHERE account=? AND device=?').all(account.id,device).map(r=>r.room)
      let replicaUnavailable=false
      if(replicated){
        // An unavailable preview must not block the normal inbox, rooms or
        // authentication. Never reuse a cached membership on this path.
        try{
          for(const row of await replicated.list(account.id,device,auth.sessionID(token))){
            rooms.push(row)
            if(row.joined)joined.push(row.id)
          }
        }catch(err){
          if(!['404','429','503','504'].includes(err.message))throw err
          replicaUnavailable=true
        }
        user()
      }
      const owned=db.prepare('SELECT room FROM web_owners WHERE account=? AND device=?').all(account.id,device).map(r=>r.room)
      const transfers=guestsEnabled && policy.join ? db.prepare('SELECT room,created FROM browser_joined WHERE device=?').all(device)
        .filter(x=>(!x.created || policy.create) && rooms.some(r=>r.source==='local' && r.id===x.room && r.guests) && !db.prepare('SELECT 1 FROM joined WHERE account=? AND room=? UNION ALL SELECT 1 FROM web_claims WHERE account=? AND room=?').get(account.id,x.room,account.id,x.room)) : []
      const seats=db.prepare('SELECT room,created FROM web_claims WHERE account=?').all(account.id)
      for(const x of seats) {
        joined.push(x.room)
        if(x.created)owned.push(x.room)
      }
      account.username=auth.accountName({token,device})
      const placement=policy?.create ? await local(h,'placement') : undefined
      user()
      return send({host:h.host,smtp:!!smtp,methods,...capability,rooms,linkedDM:vault.linked(account.id,device),user:account,session:sessionID,joined,owned,transfers,seats:seats.map(x=>x.room),
        ...(replicated && replicated.canCreate(account) && {replicaCreate:true}),
        ...(cfg.replicaSites && {replicaSites:true}),...(replicaUnavailable && {replicaUnavailable}),...(interactive && {directPreview:true,
          ...(cfg.directPause && {directPause:true}),...(cfg.directLinked && {directLinked:true})}),...(placement && {placement,accountCreate:true})})
    }
    if(!guest)check(session===sessionID && session)
    if(path==='/api/replica')return send(await replicated.handle({account:account.id,user,device,key:packet.key,body,session,sid:auth.sessionID(token)}))
    if(path==='/api/direct')return send(await interactive.handle({body,token,device}))
    if(path==='/api/username') {
      check(typeof body.username==='string',400)
      return send({username:auth.accountName({token,device},body.username)})
    }
    if(path==='/api/vault')return send(vault.request({token,device,body}))
    if(path==='/api/dm'){
      if(body.path==='create')check(auth.allowDMInvite(account.id),429)
      // Recheck the vault grant in the same SQLite transaction as the DM.
      // Group membership is separate. Restore paths check an archive proof.
      const authorized=()=>{
        const current=user(),op=body.path
        check(typeof op==='string',400)
        if(op.startsWith('group/') || op.startsWith('link-log/') || op.startsWith('link/') ||
           ['settings','unblock','guest-dm-policy'].includes(op))return current
        const active=db.prepare(`SELECT EXISTS(SELECT 1 FROM local_unlocked u
          WHERE u.generation=v.generation AND u.session=?) AS unlocked
          FROM local_vault v JOIN web_dm_devices d USING(leaf)
          WHERE d.account=? AND d.state='ready' AND v.active=1`).get(auth.sessionID(token),current.id)
        // Bootstrap the first backup (including existing conversation IDs)
        // without allowing message reads or writes before PIN enrollment.
        check(active ? active.unlocked : op==='home' || op==='stock')
        return current
      }
      return send(dm({account,device,packet:body,user:authorized}))
    }
    if(path==='/api/admin'){
      check(account.admin===true)
      return send({host:h.host,official:h.official!==false,mesh:!!h.mesh,publicRooms:(await local(h,'catalog')).length})
    }
    if(path==='/api/request'){
      check(body.purpose==='withdraw')
      return send(await auth.request({email:account.email,purpose:'withdraw',token,device,ip}))
    }
    if(path==='/api/logout') {
      auth.logout({token,device})
      end()
      return send({ok:true})
    }
    if(path==='/api/withdraw') {
      check(body.confirm===true)
      auth.withdraw({token,device,code:body.code,confirm:true,ip})
      end()
      return send({ok:true})
    }
    if(!guest && publicRoomID(room) && (action==='claim' ||
       db.prepare('SELECT 1 FROM web_claims WHERE account=? AND room=?').get(account.id,room))) {
      check(room.startsWith('fed-cli-'+h.host+'-') && ['claim','post','rename','leave','react','mentions','receipts'].includes(action))
      const claiming=action==='claim'
      if(action==='rename')check(policy?.create===true && db.prepare('SELECT created FROM web_claims WHERE account=? AND room=?').get(account.id,room)?.created===1)
      const audience=origin+'/api/'+action+'/'+room
      const data=await publicProof(room,action,body.proof,null,{audience,id:account.id,session:sessionID})
      const limit=({claim:'join',leave:'join',react:data.mine?'read':'post',receipts:'read',mentions:'read'})[action] || action
      check(auth.allowGuest(limit,device),429)
      const locks=[JSON.stringify([account.id,room]),JSON.stringify([account.id,device,room]),data.key]
      if(claiming)locks.push(JSON.stringify([device,room]))
      check(locks.every(k=>!inFlight.has(k)),409)
      locks.forEach(k=>inFlight.add(k))
      try {
        let owner=false
        if(claiming) {
          check(guestsEnabled && policy.join)
          const old=db.prepare('SELECT * FROM browser_joined WHERE device=? AND room=?').get(device,room)
          check(old && old.guest===data.key && !!old.created===data.owner &&
            !db.prepare('SELECT 1 FROM joined WHERE account=? AND room=? UNION ALL SELECT 1 FROM web_claims WHERE account=? AND room=?').get(account.id,room,account.id,room))
          owner=!!old.created
          check(!owner || policy.create)
        }
        const seat=auth.seat({token,device},room)
        const result=await local(h,'web-seat',room,{seat,action,owner,audience,
          proof:{key:data.key,token:data.token,receipt:true}})
        // The local host is authoritative. A lost response can be retried
        // with the same original key and recipient, never another account.
        if(claiming) {
          db.exec('BEGIN IMMEDIATE')
          try {
            db.prepare('INSERT OR IGNORE INTO web_claims VALUES(?,?,?)').run(account.id,room,Number(owner))
            db.prepare('DELETE FROM browser_joined WHERE device=? AND room=? AND guest=?').run(device,room,data.key)
            db.exec('COMMIT')
          } catch(e){db.exec('ROLLBACK');throw e}
        }
        if(action==='leave')db.prepare('DELETE FROM web_claims WHERE account=? AND room=?').run(account.id,room)
        user()
        h.catalogChanged?.()
        return send(action==='receipts'?result.counts:result===true?{ok:true}:result)
      } finally {locks.forEach(k=>inFlight.delete(k))}
    }
    const create=action==='create'
    check(!create || policy?.create===true)
    check(publicRoomID(room),400)
    if(create)check(room.startsWith('fed-cli-'+h.host+'-w-'))
    const data=await publicProof(room,action,body.proof,create ?
      {host:h.host,placement:await local(h,'placement')} : undefined)
    const params=guest ? [device,room] : [account.id,device,room]
    const select=guest ? 'SELECT guest FROM browser_joined WHERE device=? AND room=?'
      : 'SELECT guest FROM joined WHERE account=? AND device=? AND room=?'
    const existing=db.prepare(select).get(...params)
    if(!create && action!=='join') check(existing?.guest===data.key)
    else {
      check(!existing || existing.guest===data.key,409)
      if(!existing) {
        check(!db.prepare('SELECT 1 FROM joined WHERE guest=?').get(data.key) &&
          !(hasGuests && db.prepare('SELECT 1 FROM browser_joined WHERE guest=?').get(data.key)),409)
        if(guest)check(db.prepare('SELECT count(*) n FROM browser_joined WHERE device=?').get(device).n<256 &&
          db.prepare('SELECT count(*) n FROM browser_joined').get().n<50000,429)
      }
    }
    if(action==='rename') {
      check(policy?.create===true)
      const owner=guest ? 'SELECT 1 FROM browser_joined WHERE device=? AND room=? AND created=1'
        : 'SELECT 1 FROM web_owners WHERE account=? AND device=? AND room=?'
      check(db.prepare(owner).get(...params))
    }
    const limit=({leave:'join',react:data.mine?'read':'post',receipts:'read',mentions:'read'})[action] || action
    delete data.mine
    if(guest || create || action==='rename')check(auth.allowGuest(limit,device),429)
    if(!guest)user()
    // Reserve the participating key and local membership while waiting for a host.
    // No database transaction is held across network I/O.
    const locks=['post','react','receipts','mentions'].includes(action)?[]:[data.key,JSON.stringify(params)]
    if(create)locks.push('local-create')
    if(!guest && (create || action==='join')) {
      locks.push(JSON.stringify([account.id,room]))
      check(!db.prepare('SELECT 1 FROM web_claims WHERE account=? AND room=?').get(account.id,room),409)
    }
    check(locks.every(k=>!inFlight.has(k)),409)
    locks.forEach(k=>inFlight.add(k))
    try {
      if(create) {
        // Leave room for operator-created rooms within the 16-room host limit.
        if(!existing)check(db.prepare('SELECT count(*) n FROM browser_joined WHERE created=1').get().n<8,429)
        await local(h,'create',room,{...data,browserCreated:true})
        h.catalogChanged?.()
      } else {
        const row=(await catalog(room)).find(r=>r.id===room)
        check(row,404)
        check(row.guests)
        if(!guest)user()
        const extended=['react','receipts','mentions'].includes(action)
        if(extended)check(row.source==='local'||row.source==='official')
        if(action==='leave'||action==='rename')check(row.source==='local')
        if(action==='post' && (row.source==='local'||row.source==='official'))data.receipt=true
        const result=await dispatch(row,action,data)
        if(!guest)user()
        if(extended)return send(action==='receipts' && row.source==='local' ? result.counts : result)
        if(action==='leave'){
          check(result===true,502)
          const remove=guest ? 'DELETE FROM browser_joined WHERE device=? AND room=? AND created=0 AND guest=?'
            : 'DELETE FROM joined WHERE account=? AND device=? AND room=? AND guest=?'
          db.prepare(remove).run(...params,data.key)
        }
        if(action==='post' && Number.isSafeInteger(result?.sequence)){
          if(row.source==='local')h.catalogChanged?.()
          return send({ok:true,sequence:result.sequence})
        }
        if(row.source==='local')h.catalogChanged?.()
      }
      if(!guest)user()
      if(create || action==='join') {
        if(guest)db.prepare('INSERT OR IGNORE INTO browser_joined VALUES(?,?,?,?)').run(...params,data.key,Number(create))
        else db.prepare('INSERT OR IGNORE INTO joined VALUES(?,?,?,?)').run(...params,data.key)
        check(db.prepare(select).get(...params)?.guest===data.key,409)
        if(create && !guest)db.prepare('INSERT OR IGNORE INTO web_owners VALUES(?,?,?)').run(...params)
      }
    } finally { locks.forEach(k=>inFlight.delete(k)) }
    return send({ok:true})
  }
  const server=createServer({requestTimeout:12000,headersTimeout:8000,maxHeaderSize:8192},(req,res)=>{
    res.setHeader('Content-Security-Policy',restricted)
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('X-Frame-Options','DENY')
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    serve(req,res).catch(e=>{
      const status=Number(e.status||e.message)
      res.writeHead([400,401,403,404,409,413,429,502,503,504].includes(status)?status:e instanceof SyntaxError?400:403)
      res.end()
    })
  })
  server.maxConnections=64
  server.setTimeout(20000,s=>s.destroy())
  const close=()=>{server.close();server.closeAllConnections();interactive?.close();db.close();auth.close()}
  try {
    server.listen(port,'127.0.0.1')
    await once(server,'listening')
    return {close}
  }catch(e){close();throw e}
}
