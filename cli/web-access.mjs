// All methods are local to this web origin and its existing signing-key store.
// Never consume an official cookie or accept an IdP or callback from a request.
import {createHash} from 'node:crypto'
import {loadFile,mailbox} from './web-smtp.mjs'
import {loginChallenge,loginOptions,verifyPasskey,fresh,googleClaims,randomHandle} from '../staging/access-methods.js'

const requireValue=(ok,status=403)=>{if(!ok)throw Object.assign(Error('Access denied'),{status})}
const sha=v=>createHash('sha256').update(v).digest('base64url')
export function googleConfig(cfg) {
  if(cfg===undefined)return null
  requireValue(cfg && Object.keys(cfg).every(k=>['clientId','secretFile'].includes(k)) &&
    typeof cfg.clientId==='string' && /^[\w-]{3,180}\.apps\.googleusercontent\.com$/.test(cfg.clientId),400)
  const secret=loadFile(cfg.secretFile,true).trim()
  requireValue(/^[a-zA-Z0-9_-]{8,512}$/.test(secret),400)
  return {id:cfg.clientId,secret}
}
export function webAccess({db,one,run,transaction,mac,allowed,session,newSession,origin,google,passkeys,signup,browserGuestDM}) {
  const callback=origin+'/auth/google/callback'
  db.exec(`
    CREATE TABLE IF NOT EXISTS login_credentials(
      account TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
      id TEXT NOT NULL UNIQUE, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS login_pending(
      id TEXT PRIMARY KEY, expires INTEGER NOT NULL, value TEXT NOT NULL);
    -- v2.8.1 operators can still revoke CLI or email accounts during rollback.
    -- That command deletes all challenges for the owner even with no sessions.
    -- The inert marker is never accepted by either verification path.
    CREATE TRIGGER IF NOT EXISTS retire_login_marker AFTER DELETE ON challenges
      WHEN OLD.purpose='passkey-revocation' BEGIN
        DELETE FROM login_credentials WHERE account IN (SELECT id FROM accounts WHERE owner=OLD.owner);
        DELETE FROM login_pending WHERE json_extract(value,'$.account') IN (SELECT id FROM accounts WHERE owner=OLD.owner);
      END;
    CREATE TABLE IF NOT EXISTS login_issued(
      digest TEXT PRIMARY KEY REFERENCES sessions(digest) ON DELETE CASCADE,
      method TEXT NOT NULL, issued INTEGER NOT NULL);
  `)
  const slot=(mode,device,token='')=>mac('login',mode,device,token)
  function put(key,value) {
    run('INSERT OR REPLACE INTO login_pending VALUES(?,?,?)',key,value.until,JSON.stringify(value))
  }
  function consume(key) {
    const row=one('DELETE FROM login_pending WHERE id=? RETURNING value',key)
    const ticket=row && JSON.parse(row.value)
    requireValue(fresh(ticket) && ticket.origin===origin)
    return ticket
  }
  function account(input) {
    const user=session(input)
    const grant=one('SELECT * FROM login_issued WHERE digest=?',mac('session',input.token))
    return {...user,recent:grant && grant.method!=='passkey' && grant.issued>Date.now()-300000}
  }
  function passkey(id) {
    requireValue(typeof id==='string' && id.length<=1400)
    const row=one('SELECT * FROM login_credentials WHERE id=?',id)
    requireValue(row)
    return {account:row.account,credential:JSON.parse(row.value)}
  }
  function googleStart(device,token,purpose) {
    requireValue(google)
    const handle=randomHandle(),state=randomHandle(),nonce=randomHandle(),verifier=randomHandle()
    const link=new URL('https://accounts.google.com/o/oauth2/v2/auth')
    link.search=new URLSearchParams({client_id:google.id,redirect_uri:callback,response_type:'code',
      scope:'openid email',state,nonce,code_challenge:sha(verifier),code_challenge_method:'S256',prompt:'select_account'})
    const deletion=purpose==='withdraw'
    const user=deletion && account({device,token})
    if(deletion)requireValue(user.kind==='google')
    put(slot('google',handle),{state,nonce,device,verifier,origin,until:Date.now()+300000,
      account:deletion?user.id:null,session:deletion?mac('session',token):null,client:google.id})
    return {redirect:link.href,handle}
  }
  // The callback only stages an assertion. A second, signed request from
  // the original browser is required before a session can be minted.
  async function callbackGoogle(query,handle) {
    requireValue(google && handle && !query.has('error') && query.getAll('state').length===1 &&
      query.getAll('code').length===1 && query.get('code') && query.get('code').length<2048)
    const ticket=consume(slot('google',handle))
    requireValue(ticket.state===query.get('state') && ticket.client===google.id)
    const r=await fetch('https://oauth2.googleapis.com/token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
      body:new URLSearchParams({grant_type:'authorization_code',code:query.get('code'),redirect_uri:callback,
        client_id:google.id,client_secret:google.secret,code_verifier:ticket.verifier})})
    requireValue(r.ok)
    const claims=await googleClaims((await r.json()).id_token,google.id,ticket.nonce)
    const address=mailbox(claims.email)
    requireValue(address && claims.email_verified===true && fresh(ticket))
    const proof=randomHandle()
    put(slot('result',proof),{device:ticket.device,account:ticket.account,session:ticket.session,
      owner:mac('account','google',claims.sub),origin,address,until:Date.now()+60000,client:google.id})
    return {proof,deletion:!!ticket.account}
  }
  async function access(input) {
    const {token,device,ip,body,proof}=input
    const {action,credential}=body
    requireValue(transaction(()=>allowed(ip,device,'access')),429)
    // Only the very first, device-signed signup request may select a transfer.
    if(Object.hasOwn(body,'guestDM'))requireValue(action==='browser-signup')
    if(action==='google')return googleStart(device,token,body.purpose)
    if(action==='complete') {
      requireValue(google && proof)
      const result=consume(slot('result',proof))
      requireValue(result.device===device && result.client===google.id)
      if(result.account) {
        const user=account(input)
        requireValue(result.session===mac('session',token) && user.id===result.account && user.kind==='google' &&
          one('SELECT owner FROM accounts WHERE id=?',user.id)?.owner===result.owner)
        put(slot('withdraw',device,token),{origin,until:Date.now()+120000,account:user.id})
        return {review:true,until:Date.now()+120000}
      }
      return transaction(()=>({login:newSession(result.owner,'google',result.address,false,'google',device)}))
    }
    requireValue(passkeys)
    if(['signup','browser-signup','enroll','finish-signup'].includes(action)) {
      requireValue(signup && !token)
      if(action==='signup' || action==='browser-signup') {
        const ticket={...loginChallenge(origin,'register'),purpose:'enroll'}
        if(action==='browser-signup'){
          requireValue(browserGuestDM===true && token===undefined)
          const current=one("SELECT id FROM accounts WHERE kind='browser-dm' AND owner=?",mac('browser-dm',device))
          requireValue(current && current.id===body.guestDM)
          // An earlier binary must reject an in-flight promotion at any step.
          ticket.purpose='browser-enroll'
          ticket.guestDM=current.id
        }
        put(slot('signup',device),ticket)
        return loginOptions(ticket)
      }
      const ticket=consume(slot('signup',device))
      requireValue(ticket.purpose===(ticket.guestDM?'browser-'+action:action))
      if(ticket.guestDM)requireValue(browserGuestDM===true && token===undefined)
      const held=await verifyPasskey(ticket,credential,ticket.held)
      return transaction(()=>{
        requireValue(fresh(ticket) && !one('SELECT 1 FROM login_credentials WHERE id=?',held.id) &&
          !one('SELECT 1 FROM login_pending WHERE id=?',slot('signup',device)),409)
        if(action==='enroll'){
          const sign={...loginChallenge(origin,'login'),purpose:ticket.guestDM?'browser-finish-signup':'finish-signup',
            held,guestDM:ticket.guestDM}
          put(slot('signup',device),sign)
          return loginOptions(sign)
        }
        const owner=mac('account','passkey',held.handle)
        requireValue(!one('SELECT 1 FROM accounts WHERE owner=?',owner))
        if(ticket.guestDM){
          // Promote in place, atomically with credential and session creation.
          // The old device-only binding stops resolving on the same commit.
          requireValue(run("UPDATE accounts SET owner=?, kind='passkey' WHERE id=? AND owner=? AND kind='browser-dm'",
            owner,ticket.guestDM,mac('browser-dm',device)).changes===1,409)
        }
        const login=newSession(owner,'passkey','',false,'passkey',device)
        run('INSERT INTO login_credentials VALUES(?,?,?)',login.user.id,held.id,JSON.stringify(held))
        return {login}
      })
    }
    if(action==='login' || action==='register' || action==='delete') {
      const ticket=loginChallenge(origin,action)
      if(action!=='login') {
        const user=account(input)
        ticket.account=user.id
        const existing=one('SELECT value FROM login_credentials WHERE account=?',user.id)
        if(action==='register')requireValue(user.recent && !existing,409)
        else {
          const review=user.kind==='passkey'?{account:user.id}:consume(slot('withdraw',device,token))
          ticket.version=existing && JSON.parse(existing.value).version
          requireValue(review.account===user.id && ['passkey','google'].includes(user.kind) && existing &&
            JSON.parse(existing.value).created<=Date.now()-86400000)
        }
      }
      put(slot(action,device,action==='login'?'':token),ticket)
      return loginOptions(ticket)
    }
    if(action==='status' || action==='remove')return transaction(()=>{
      const user=account(input)
      if(action==='remove') {
        requireValue(user.recent)
        run("DELETE FROM challenges WHERE purpose='passkey-revocation' AND owner=(SELECT owner FROM accounts WHERE id=?)",user.id)
        run('DELETE FROM login_credentials WHERE account=?',user.id)
        run("DELETE FROM login_pending WHERE json_extract(value,'$.account')=?",user.id)
        run("DELETE FROM sessions WHERE user_id=? AND digest IN (SELECT digest FROM login_issued WHERE method='passkey')",user.id)
      }
      const current=one('SELECT value FROM login_credentials WHERE account=?',user.id)
      return {...(user.kind==='passkey' && {primary:true}),registered:!!current,recent:!!user.recent}
    })
    const mode={save:'register',sign:'login',authorize:'delete'}[action]
    requireValue(typeof mode==='string')
    const ticket=consume(slot(mode,device,mode==='login'?'':token))
    const old=mode!=='register' && passkey(credential?.id)
    const value=await verifyPasskey(ticket,credential,old?.credential)
    return transaction(()=>{
      requireValue(fresh(ticket))
      if(mode==='register') {
        const user=account(input)
        requireValue(user.id===ticket.account && user.recent)
        run(`INSERT OR IGNORE INTO challenges SELECT owner,'passkey-revocation','','',?,0,0,0
          FROM accounts WHERE id=?`,Number.MAX_SAFE_INTEGER,user.id)
        run('INSERT INTO login_credentials VALUES(?,?,?)',user.id,value.id,JSON.stringify(value))
        return {registered:true,recent:true}
      }
      const current=passkey(value.id)
      requireValue(current.account===old.account && current.credential.version===old.credential.version)
      run('UPDATE login_credentials SET value=? WHERE id=?',JSON.stringify(value),value.id)
      if(mode==='delete') {
        const user=account(input)
        requireValue(user.id===old.account && user.id===ticket.account && ['passkey','google'].includes(user.kind))
        requireValue(ticket.version===old.credential.version && value.created<=Date.now()-86400000)
        const code=randomHandle()
        put(slot('approved',device,token),{origin,until:Date.now()+60000,account:user.id,digest:sha(code),version:value.version})
        return {code}
      }
      const user=one('SELECT * FROM accounts WHERE id=?',old.account)
      requireValue(user)
      return {login:newSession(user.owner,user.kind,user.address,false,'passkey',device)}
    })
  }
  function googleRemoval({token,device,code,id,kind}) {
    const result=consume(slot('approved',device,token))
    const row=one('SELECT value FROM login_credentials WHERE account=?',id)
    const credential=row && JSON.parse(row.value)
    return (google || kind==='passkey') && passkeys && credential?.created<=Date.now()-86400000 && credential.version===result.version &&
      result.account===id && result.digest===sha(code)
  }
  return {access,callbackGoogle,googleRemoval}
}
