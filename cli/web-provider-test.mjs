// Offline identity-provider and downgrade fixtures. No real provider or mail.
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {randomBytes,createHash} from 'node:crypto'
import {SignJWT,exportJWK,generateKeyPair} from 'jose'
import {openWebAuth} from './web-auth.mjs'

const root=mkdtempSync(join(tmpdir(),'local-sign-in-'))
const origin='https://test.example.test', ip='127.0.0.1'
const key=()=>randomBytes(32).toString('base64url')
const device=key(),secretFile=join(root,'test-provider'),clientId='synthetic.apps.googleusercontent.com'
writeFileSync(secretFile,key(),{mode:0o600})
const pair=await generateKeyPair('RS256')
const mail='member@example.test'
let pending, address=mail
const net=globalThis.fetch
globalThis.fetch=async(url,opts)=>{
  if(String(url)==='https://www.googleapis.com/oauth2/v3/certs')
    return Response.json({keys:[await exportJWK(pair.publicKey)]})
  assert.equal(String(url),'https://oauth2.googleapis.com/token')
  assert.equal(opts.redirect,'error')
  assert.equal(opts.body.get('redirect_uri'),origin+'/auth/google/callback')
  assert.equal(createHash('sha256').update(opts.body.get('code_verifier')).digest('base64url'),pending.get('code_challenge'))
  const token=await new SignJWT({email:address,email_verified:true,nonce:pending.get('nonce')})
    .setProtectedHeader({alg:'RS256'}).setIssuer('https://accounts.google.com').setSubject('fixture')
    .setAudience(clientId).setIssuedAt().setExpirationTime('2m').sign(pair.privateKey)
  return Response.json({id_token:token})
}
const auth=openWebAuth({origin,root,google:{clientId,secretFile}})
const db=new DatabaseSync(join(root,'web-auth.sqlite'))
async function attempt(token){
  const data=await auth.access({ip,device,token,body:{action:'google',purpose:token?'withdraw':'login'}})
  pending=new URL(data.redirect).searchParams
  const query=new URLSearchParams({state:pending.get('state'),code:key()})
  const {proof}=await auth.callbackGoogle(query,data.handle)
  await assert.rejects(auth.callbackGoogle(query,data.handle))
  return (browser=device)=>auth.access({ip,device:browser,token,proof,body:{action:'complete'}})
}
try {
  const local=auth.verify({email:mail,device,ip,code:auth.issue({email:mail}).code})
  const wrong=await attempt()
  await assert.rejects(wrong(key()))
  await assert.rejects(wrong())
  const complete=await attempt()
  const {login}=await complete()
  assert.notEqual(login.user.id,local.user.id)
  assert(!login.user.admin)
  await assert.rejects(complete())
  address='new@example.test'
  const {login:again}=await (await attempt())()
  assert.equal(again.user.id,login.user.id)
  assert.equal(auth.session({device,token:again.token}).email,address)
  const token=again.token
  assert((await (await attempt(token))()).review)
  await assert.rejects(auth.access({ip,device,token,body:{action:'delete'}}))
  assert.throws(()=>auth.withdraw({device,token,ip,confirm:true,code:key()}))
  auth.revoke({kind:'google',accountId:login.user.id})
  assert.throws(()=>auth.session({device,token}))
  assert.equal(auth.session({device,token:local.token}).id,local.user.id)
  console.log('PASS local Google callback and PKCE, binding, replay, stable subject, distinct CLI, no deletion without enrolled key, revoke')
  const owner=db.prepare('SELECT owner FROM accounts WHERE id=?').get(local.user.id).owner
  db.prepare('INSERT INTO login_credentials VALUES(?,?,?)').run(local.user.id,key(),'{}')
  db.prepare("INSERT INTO challenges VALUES(?,'passkey-revocation','','',?,0,0,0)").run(owner,Number.MAX_SAFE_INTEGER)
  // Prior version's revoke operation, also when the account has no DM device.
  db.prepare('DELETE FROM challenges WHERE owner=?').run(owner)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM login_credentials').get().n,0)
  console.log('PASS legacy revocation invalidates stored sign-in credential')
}finally{db.close();auth.close();globalThis.fetch=net;rmSync(root,{recursive:true,force:true})}
