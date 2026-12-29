import {translatePost} from '../i18n/translate'
import {aiMcp} from './ai-mcp'
import {guestDirect} from './guest-direct'
import { signedEvent } from './payment-rails'
import {visitorService} from './visitor-service'
import {discovery} from './federation'
// Only the Access-protected Worker and the local OIDC test entry call this gateway.
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { origin as workersOrigin, isStageOrigin } from './access'
import { serve } from './gateway'

const callback = env => env.PRODUCTION ? '/api/external/google/callback' : '/auth/google/callback'
const redirect = (origin,env) => origin + callback(env)
async function operatorEmail(env,claims) {
  if(claims.email_verified!==true || typeof claims.email!=='string')return false
  if(!env.PRODUCTION)return !!env.OWNER && claims.email===env.OWNER
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(claims.email.trim().toLowerCase()))
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')===env.OWNER_GOOGLE_EMAIL_HASH
}
const keys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'))
const pendingCookie = '__Host-oidc'
const accountCookie = '__Host-account'
const lifetime = 30 * 86400
const random = () => crypto.randomUUID() + crypto.randomUUID()
const cookie = (name, value, seconds) =>
  name + '=' + value + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + seconds
function read(req, name) {
  const values = (req.headers.get('Cookie') || '').split(/;\s*/).filter((v) => v.startsWith(name + '='))
  const value = values[0]?.slice(name.length + 1)
  return values.length === 1 && /^[a-f0-9-]{72}$/.test(value) ? value : ''
}
async function digest(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
}
const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }
const reject = (status) => new Response(null, { status, headers })
function back(origin, success) {
  return new Response(null, {
    status: 303,
    headers: {
      ...headers,
      Location: origin + '/' + (success ? '' : '?auth=failed'),
      'Set-Cookie': cookie(pendingCookie, '', 0),
    },
  })
}
async function start(env, store, origin, withdrawal) {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return reject(503)
  const handle = random(),
    state = crypto.randomUUID(),
    nonce = crypto.randomUUID(),
    verifier = random()
  await store.issueLogin(await digest(handle), { state, nonce, verifier, origin, started:Date.now(), withdrawal })
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth')
  url.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: redirect(origin,env),
    response_type: 'code',
    scope: 'openid profile email',
    state,
    nonce,
    code_challenge: await digest(verifier),
    code_challenge_method: 'S256',
    prompt: 'select_account',
    ...(withdrawal && {
      max_age: '0',
      claims: JSON.stringify({id_token:{auth_time:{essential:true}}}),
    }),
  })
  return Response.json(url.href, {
    headers: { ...headers, 'Set-Cookie': cookie(pendingCookie, handle, 300) },
  })
}
async function profilePhoto(src) {
  // Keep the profile self-contained and retain the existing image CSP.
  if (!src) return ''
  try {
    const url = new URL(src)
    if (url.origin !== 'https://lh3.googleusercontent.com' || url.username || url.password) return ''
    const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(4000) })
    const mime = r.headers.get('content-type')?.split(';')[0]
    if (!r.ok || !/^image\/(jpeg|png|webp)$/.test(mime)) return ''
    let data = ''
    for await (const bytes of r.body) {
      if (data.length + bytes.length > 180000) return ''
      for (let i = 0; i < bytes.length; i += 8192) data += String.fromCharCode(...bytes.subarray(i, i + 8192))
    }
    return data ? 'data:' + mime + ';base64,' + btoa(data) : ''
  } catch {
    return ''
  }
}
async function complete(req, env, store, url, origin) {
  const handle = read(req, pendingCookie),
    q = url.searchParams
  if (
    !handle ||
    !env.GOOGLE_CLIENT_ID ||
    !env.GOOGLE_CLIENT_SECRET ||
    q.has('error') ||
    q.getAll('state').length !== 1 ||
    q.getAll('code').length !== 1 ||
    !q.get('code')
  )
    return back(origin, false)
  const pending = await store.consumeLogin(await digest(handle), q.get('state'))
  if (!pending || (pending.origin ?? workersOrigin) !== origin) return back(origin, false)
  const token = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(10000),
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: q.get('code'),
      redirect_uri: redirect(origin,env),
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      code_verifier: pending.verifier,
    }),
  })
  if (!token.ok) return back(origin, false)
  const { id_token, access_token } = await token.json()
  const { payload: p } = await jwtVerify(id_token, keys, {
    algorithms: ['RS256'],
    issuer: ['https://accounts.google.com', 'accounts.google.com'],
    audience: env.GOOGLE_CLIENT_ID,
    requiredClaims: ['sub', 'exp', 'iat', 'nonce'],
    maxTokenAge: '5m',
  })
  if (
    p.nonce !== pending.nonce ||
    typeof p.sub !== 'string' ||
    !p.sub ||
    p.sub.length > 255 ||
    (p.azp !== undefined && p.azp !== env.GOOGLE_CLIENT_ID) ||
    (Array.isArray(p.aud) && p.aud.length > 1 && p.azp !== env.GOOGLE_CLIENT_ID)
  )
    return back(origin, false)
  const subject = 'google:' + (await digest(p.sub))
  const principal = await store.googlePrincipal(subject,pending.started || 0)
  if (pending.withdrawal) {
    const {id,account,principal:expected}=pending.withdrawal
    const token=read(req,accountCookie)
    // max_age=0 requires auth_time. A newly minted ID token alone is not
    // evidence that Google recently authenticated this account.
    const now=Date.now()
    const recent=Number.isSafeInteger(p.auth_time) && p.auth_time*1000>=pending.started-5000 &&
      p.auth_time*1000<=now && p.iat*1000>=pending.started-5000 && p.iat*1000<=now &&
      p.auth_time<=p.iat
    const ok=recent && principal && principal===expected && token && await digest(token)===account &&
      (await store.accountSession(account))?.principal===principal &&
      await env.HOST.getByName(principal).verifyWithdrawal(id)
    const response=back(origin,true)
    response.headers.set('Location',origin+'/?withdrawal='+(ok?'review':'failed')+'#settings')
    return response
  }
  if(!principal)return back(origin,false)
  let profile = p
  if ((!p.name || !p.picture) && access_token) {
    const info = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: 'Bearer ' + access_token },
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    })
    if (info.ok) {
      const claims = await info.json()
      if (claims.sub !== p.sub) return back(origin, false)
      profile = { ...p, ...claims }
    }
  }
  const name =
    typeof profile.name === 'string' && profile.name.trim() ? profile.name.trim().slice(0, 60) : 'ユーザー'
  await env.HOST.getByName(principal).registerGoogle(name, await profilePhoto(profile.picture), p.email_verified === true ? p.email : null)
  const key = random(),
    previous = read(req, accountCookie)
  // Only the signed ID token can establish the operator role. Keep sub as the account identity.
  const operator = principal===subject && await operatorEmail(env,p)
  if(await store.replaceAccount(previous ? await digest(previous) : '', await digest(key), principal, lifetime, operator)===false)return back(origin,false)
  const response = back(origin, true)
  response.headers.append('Set-Cookie', cookie(accountCookie, key, lifetime))
  return response
}

// Room references are globally key-derived.
async function publicEntries(env, store) {
  const sources = env.LOCAL_GUEST ? ['local-integration'] : await store.publicSources()
  const lists = await Promise.all(sources.map(async principal => {
    const host = env.HOST.getByName(principal)
    const rooms = await host.publicRooms()
    return Promise.all(rooms.map(async room => ({
      host, room, id: room.id
    })))
  }))
  const shared = env.HOST.getByName('mesh:shared')
  const entries = lists.flat()
  for (const room of await shared.publicRooms()) entries.push({ host: shared, room, id: room.id })
  return entries
}
async function browse(env, store, handle, cursor, request) {
  const entries=await publicEntries(env, store)
  if (!handle) return Response.json(entries.map(({room,id}) => ({...room,id})), {headers})
  const entry = entries.find(item => item.id === handle)
  if (!entry) return reject(404)
  if(request){
    if(Number(request.headers.get('content-length'))>24000)return reject(413)
    let body
    try{body=await request.json()}catch{return reject(400)}
    const status=await entry.host.participate(entry.room.id,new URL(request.url).origin+'/browse/'+handle,cursor,body)
    if (cursor === 'receipts' && status?.counts) return Response.json(status.counts,{headers})
    if (cursor === 'mentions' && Array.isArray(status?.rows)) return Response.json(status,{headers})
    if (cursor === 'react' && (status === true || typeof status === 'object')) return Response.json(status,{headers})
    if (cursor === 'post' && Number.isSafeInteger(status?.sequence)) return Response.json(status,{headers})
    return status===200?Response.json(true,{headers}):reject(status)
  }
  const after = Number(cursor || 0)
  if (!Number.isSafeInteger(after) || after < 0) return reject(400)
  const result = await entry.host.publicHistory(entry.room.id, after)
  return result ? Response.json(result, {headers}) : reject(404)
}

export async function googleGateway(req, env, exp, origin = new URL(req.url).origin) {
  if (!isStageOrigin(origin)) return reject(403)
  const url = new URL(req.url),
    path = url.pathname
  // The operator must first confirm support for fresh, signed authentication
  // times on this Google project. A client-supplied capability is never trusted.
  const accountClosure = env.GOOGLE_AUTH_TIME_VERIFIED === true
  if (path.startsWith('/withdrawal/') && !accountClosure) return reject(503)
  if (path==='/payments/stripe-webhook') {
    if(req.method!=='POST') return reject(405)
    let event
    try { event=await signedEvent(req,env.STRIPE_TEST_WEBHOOK_SECRET) } catch {return reject(400)}
    try { await env.HOST.getByName('private:dm').stripeEvent(event) } catch {return reject(502)}
    return Response.json({received:true},{headers})
  }
  if (path.startsWith('/federation/')) {
    const response=await discovery(req,env)
    if(response)return response
  }
  const store = env.HOST.getByName('central:google')
  if (path === callback(env)) {
    if (req.method !== 'GET') return reject(405)
    try {
      return await complete(req, env, store, url, origin)
    } catch {
      return back(origin, false)
    }
  }
  const uiPost =
    req.method === 'POST' && req.headers.get('origin') === url.origin && req.headers.get('X-Room-UI') === '1'
  if(path==='/translate')return uiPost && Number(req.headers.get('content-length'))<=1024
    ? translatePost(req,env,()=>publicEntries(env,store)) : reject(403)
  const agentDM = /^\/agent-dm\/([a-z0-9][a-z0-9-]{2,31})$/.exec(path)
  if (agentDM) {
    if (!uiPost) return reject(403)
    const ready = await env.HOST.getByName('private:dm').agentDMReady(agentDM[1])
    return Response.json({ready}, {headers})
  }
  // Only the signed, non-browser guest CLI uses this legacy transport.
  // Browser fetch cannot supply Sec-* headers. Registered agents use /mcp.
  if (path.startsWith('/guest-dm/')) return uiPost && req.headers.get('Sec-A2aroom-Client') === 'agent'
    ? guestDirect(req,env,path.slice(10)) : reject(403)
  if (path === '/auth/google') return uiPost ? start(env, store, origin) : reject(403)
  if (path === '/status' && uiPost)
    return Response.json({ web: true, online: true, staging: true, google: true, accountClosure }, { headers })
  if (path==='/ai/mcp') return reject(410)
  // Pre-existing connection keys continue through the account gateway below.
  if (path==='/mcp' && (!req.headers.has('authorization') || /^Bearer agk_/i.test(req.headers.get('authorization'))))
    return aiMcp(req,env,()=>publicEntries(env,store))
  if(path==='/guest/mcp') {
    if(!uiPost)return reject(403)
    return visitorService(req,env,()=>publicEntries(env,store))
  }
  const creation = /^\/guest-rooms\/(r_[\w-]{43})\/(create|rename)$/.exec(path)
  if (path === '/guest-rooms' || creation) {
    if (!uiPost) return reject(403)
    const host = env.HOST.getByName('mesh:shared')
    if (!creation) return Response.json({ enabled: await host.guestEnabled(), host:await host.ensureHost() }, { headers })
    const raw = await req.text()
    if (raw.length > 24000) return reject(413)
    let data
    try { data = JSON.parse(raw) } catch { return reject(400) }
    const status = await host.participate(creation[1], url.origin + path, creation[2], data)
    return status === 200 ? Response.json(true, {headers}) : reject(status)
  }
  const guest = /^\/browse\/(r_[\w-]{43})\/(join|post|react|mentions|receipts)$/.exec(path)
  if(guest)return uiPost ? browse(env,store,guest[1],guest[2],req) : reject(403)
  const listing = /^\/browse(?:\/(r_[\w-]{43})(?:\/(\d+))?)?$/.exec(path)
  if (listing) return uiPost ? browse(env, store, listing[1], listing[2]) : reject(403)
  // Static assets contain no account data. Only the account gateway can route a session.
  if (req.method === 'GET' && path !== '/link/callback' && req.headers.get('Upgrade') !== 'websocket')
    return serve(req, env, '', exp)
  if (/^\/(?:mcp|rooms\/r_[\w-]{43}\/mcp)$/.test(path)) {
    const id = /^Bearer ([a-f0-9-]{36})\./.exec(req.headers.get('authorization') || '')?.[1]
    const principal = id && (await store.lookupCredential(id))
    return principal ? serve(req, env, principal, exp) : reject(403)
  }
  const key = read(req, accountCookie)
  const sid = key && (await digest(key))
  const account = sid && (await store.accountSession(sid))
  if (!account) return reject(401)
  const withdrawal=path.startsWith('/withdrawal/')
  if (withdrawal && (!uiPost || req.headers.has('X-Room-Check') || req.headers.get('X-Room-Client')==='second'))return reject(403)
  const result = await serve(req, env, account.principal, Math.min(exp, account.until / 1000), account.operator === true, account.issued || 0,withdrawal ? sid : '')
  if(result.ok && path==='/withdrawal/start'){
    const {id}=await result.json()
    return start(env,store,origin,{id,principal:account.principal,account:sid})
  }
  if(result.ok && path==='/withdrawal/confirm' && (await result.clone().json()).accepted===true){
    const response=new Response(result.body,result)
    for(const name of [accountCookie,pendingCookie,'__Host-device','__Host-second'])
      response.headers.append('Set-Cookie',cookie(name,'',0))
    return response
  }
  if (result.ok && path==='/login' && !req.headers.has('X-Room-Check') && req.headers.get('X-Room-Client')!=='second') {
    const device=await result.clone().json()
    if(!await store.bindDeviceSession(sid,account.principal,device))return reject(401)
  }
  if (result.ok && /^\/(connection|guest)\//.test(path)) {
    const id = await result.clone().json()
    if (typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id))
      await store.routeCredential(id, account.principal)
  }
  if (path === '/logout' && result.ok) {
    await store.endAccount(sid)
    const response = new Response(result.body, result)
    response.headers.append('Set-Cookie', cookie(accountCookie, '', 0))
    response.headers.append('Set-Cookie', cookie(pendingCookie, '', 0))
    return response
  }
  return result
}
