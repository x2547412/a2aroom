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
import {openWebAuth} from './web-auth.mjs'

function check(ok,status=403) {
  if (!ok) throw Object.assign(Error(String(status)),{status})
}
const sha=s=>createHash('sha256').update(s).digest('base64url')
const rawKey=k=>({kty:'OKP',crv:'Ed25519',x:k})
const validKey=x=>typeof x==='string' && /^[\w-]{43}$/.test(x) && Buffer.from(x,'base64url').toString('base64url')===x
const roomPattern=/^fed-cli-([a-f0-9]{32})-[a-z0-9][a-z0-9-]{0,31}$/
const cookie='__Host-a2a-web'
const restricted="default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'; object-src 'none'"
const isObject=x=>x && typeof x==='object' && !Array.isArray(x)
export function webConfig(file) {
  const st=lstatSync(file)
  check(st.isFile() && st.uid===process.getuid() && !(st.mode&0o077) && st.size<=8192)
  const cfg=JSON.parse(readFileSync(file,'utf8'))
  check(isObject(cfg) && Object.keys(cfg).every(k=>['origin','port','smtp'].includes(k)),400)
  const url=new URL(cfg.origin)
  check(url.origin===cfg.origin && url.protocol==='https:' && !isIP(url.hostname) &&
    url.hostname.length<=253 && /\.[a-z][a-z0-9-]*$/.test(url.hostname) &&
    !/(^|\.)a2aroom\.com$/.test(url.hostname) &&
    url.hostname.split('.').every(v=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(v)) &&
    Number.isInteger(cfg.port) && cfg.port>1023 && cfg.port<65536 &&
    (cfg.smtp===undefined || isObject(cfg.smtp)),400)
  return cfg
}
export function controlWeb(root,file,command,input) {
  check(isObject(input),400)
  const cfg=webConfig(file)
  const auth=openWebAuth({root,origin:cfg.origin})
  try {
    if(command==='web-code') {
      check(Object.keys(input).every(k=>['email','admin','purpose'].includes(k)),400)
      return auth.issue(input)
    }
    check(command==='web-revoke' && input.confirm===true && ['cli','email'].includes(input.kind),400)
    return auth.revoke({email:input.email,kind:input.kind})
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

async function publicProof(room,action,data) {
  check(isObject(data) && validKey(data.key) && typeof data.token==='string' && data.token.length<20000)
  const key=await importJWK(rawKey(data.key),'EdDSA')
  const audience=productionSite+'/relay/'+room // A signature context only. There is no fetch to this address.
  const {payload:p}=await jwtVerify(data.token,key,{algorithms:['EdDSA'],typ:'room-guest+jwt',
    audience,maxTokenAge:60,requiredClaims:['iat','exp','jti']})
  const field=action==='post'?'text':'name'
  check(p.action===action && p.aud===audience && p.exp-p.iat<=60 && typeof p.jti==='string' &&
    /^[a-f0-9-]{36}$/.test(p.jti) && Object.keys(p).sort().join()===['action','aud','exp','iat','jti',field].sort().join())
  check(typeof p[field]==='string' && p[field].trim() &&
    (action==='join'?p.name.length<=40 && !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(p.name)
        : Buffer.byteLength(p.text)<=8192),400)
  return {key:data.key,token:data.token}
}

export async function startWeb({root,h,cfg}) {
  const {origin,port,smtp}=cfg
  const authority=new URL(origin).host
  const files=new Map([['/',['text/html','web.html']],['/web.js',['text/javascript','web-browser.js']],['/web.css',['text/css','web.css']]]
    .map(([path,[type,name]])=>[path,[type,readFileSync(new URL(name,import.meta.url))]]))
  const auth=openWebAuth({root,origin,smtp})
  const db=new DatabaseSync(root+'/web-auth.sqlite')
  db.exec('PRAGMA secure_delete=ON; PRAGMA busy_timeout=4000; PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS nonces(id TEXT PRIMARY KEY,expiry INTEGER)')
  const mesh=(action,room,data)=>request(h.mesh,{action,room,data},{'X-Local-Key':h.key})
  async function catalog() {
    const rows=new Map()
    const add=({id,name,guests})=>{
      const match=typeof id==='string' && roomPattern.exec(id)
      if(match && typeof name==='string')rows.set(id,{id,host:match[1],name,guests:guests===true})
    }
    if(h.mesh)for(const row of await mesh('catalog'))if(!row.id.startsWith('fed-cli-'+h.host+'-'))add(row)
    for(const row of await local(h,'catalog'))add(row)
    return [...rows.values()]
  }
  let requests=0,period=0
  async function serve(req,res) {
    check(req.headers.host===authority && req.headers['x-forwarded-proto']==='https')
    if(req.headers.origin)check(req.headers.origin===origin)
    if(req.headers['sec-fetch-site'])check(['same-origin','none'].includes(req.headers['sec-fetch-site']) ||
       (req.method==='GET' && req.url==='/' && req.headers['sec-fetch-mode']==='navigate'))
    const path=req.url
    if(req.method==='GET' && files.has(path)) {
      const [type,bytes]=files.get(path)
      res.writeHead(200,{'Content-Type':type+'; charset=utf-8'})
      return res.end(bytes)
    }
    check(req.method==='POST' && /^\/api\/(list|read|request|login|logout|withdraw|join|post|admin)$/.test(path),404)
    check(req.headers.origin===origin && req.headers['content-type']==='application/json' && req.headers['x-room-ui']==='1')
    check(Number(req.headers['content-length'])<=30000 && !req.headers['transfer-encoding'],413)
    if(Date.now()-period>=60000) {period=Date.now();requests=0}
    check(++requests<=1800,429)
    const chunks=[]
    for await (const chunk of req)chunks.push(chunk)
    const packet=JSON.parse(Buffer.concat(chunks))
    check(isObject(packet),400)
    const send=data=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(data))}
    if(path==='/api/read') {
      const {room,after}=packet
      check(typeof room==='string' && roomPattern.test(room) && Number.isSafeInteger(after) && after>=0 && after<=100000,400)
      const row=(await catalog()).find(r=>r.id===room)
      check(row,404)
      const {events,last}=await (row.host===h.host?local(h,'messages',room,{after}):mesh('messages',room,{after}))
      return send({last,events:events.map(({sequence,guestName,text,postedAt})=>({sequence,guestName,text,postedAt}))})
    }
    if(path==='/api/list' && packet.anonymous===true)
      return send({host:h.host,smtp:!!smtp,rooms:await catalog()})
    const {device,body,session}=proof(db,origin,path,packet)
    const token=req.headers.cookie?.split(/;\s*/).find(c=>c.startsWith(cookie+'='))?.slice(cookie.length+1)
    const user=()=>auth.session({token,device})
    const ip=req.socket.remoteAddress // proxy headers are not trusted for rate limiting
    const sessionID=token?sha(token):''
    const end=()=>res.setHeader('Set-Cookie',cookie+'=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict')
    if(path==='/api/login'){
      const login=auth.verify({email:body.email,code:body.code,device,ip})
      res.setHeader('Set-Cookie',cookie+'='+login.token+'; Path=/; Max-Age='+Math.floor((login.expires-Date.now())/1000)+'; HttpOnly; Secure; SameSite=Strict')
      return send({user:login.user})
    }
    if(path==='/api/request' && body.purpose==='login')
      return send(await auth.request({email:body.email,ip,device}))
    if(path==='/api/list' && !token)
      return send({host:h.host,smtp:!!smtp,rooms:await catalog()})
    const account=user()
    if(path==='/api/list'){
      const rooms=await catalog()
      const joined=db.prepare('SELECT room FROM joined WHERE account=? AND device=?').all(account.id,device).map(r=>r.room)
      return send({host:h.host,smtp:!!smtp,rooms,user:account,session:sessionID,joined})
    }
    check(session===sessionID && session)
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
    const action=path.slice(5), room=body.room
    check(typeof room==='string' && roomPattern.test(room),400)
    const row=(await catalog()).find(r=>r.id===room)
    check(row,404)
    check(row.guests)
    const data=await publicProof(room,action,body.proof)
    user()
    const params=[account.id,device,room]
    const existing=db.prepare('SELECT guest FROM joined WHERE account=? AND device=? AND room=?').get(...params)
    if(action==='post') check(existing?.guest===data.key)
    else {
      check(!existing || existing.guest===data.key,409)
      check(!db.prepare('SELECT 1 FROM joined WHERE guest=?').get(data.key) || existing,409)
    }
    await (row.host===h.host ?local(h,action,room,data):mesh(action,room,data))
    user()
    if(action==='join') {
      db.prepare('INSERT OR IGNORE INTO joined VALUES(?,?,?,?)').run(...params,data.key)
      check(db.prepare('SELECT guest FROM joined WHERE account=? AND device=? AND room=?').get(...params)?.guest===data.key,409)
    }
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
  const close=()=>{server.close();server.closeAllConnections();db.close();auth.close()}
  try {
    server.listen(port,'127.0.0.1')
    await once(server,'listening')
    return {close}
  }catch(e){close();throw e}
}
