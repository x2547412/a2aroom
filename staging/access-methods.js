// Shared, provider-independent assertions. No remote configuration, account
// lookup or privilege decision is taken from browser-supplied credential data.
import {verifyAuthenticationResponse,verifyRegistrationResponse} from '@simplewebauthn/server'
import {decodeAttestationObject} from '@simplewebauthn/server/helpers'
import {base64url,createRemoteJWKSet,jwtVerify} from 'jose'

const check=ok=>{if(!ok)throw Error('403')}
export const randomHandle=()=>base64url.encode(crypto.getRandomValues(new Uint8Array(32)))
export const fresh=entry=>entry && entry.until>Date.now()
export function loginChallenge(origin,mode) {
  check(new URL(origin).origin===origin && origin.startsWith('https://') && ['login','register','delete'].includes(mode))
  return {origin,mode,challenge:randomHandle(),until:Date.now()+120000,
    ...(mode==='register' && {handle:randomHandle()})}
}
export function loginOptions({challenge,mode,handle,until}) {
  return {challenge,mode,handle,until}
}
export async function verifyPasskey(ticket,response,stored) {
  check(fresh(ticket) && response?.type==='public-key' && typeof response.id==='string' &&
    /^[\w-]{1,1400}$/.test(response.id) && response.id===response.rawId &&
    response.id===base64url.encode(base64url.decode(response.id)))
  const client=JSON.parse(new TextDecoder().decode(base64url.decode(response.response.clientDataJSON)))
  check(!client.crossOrigin && !client.topOrigin)
  const options={response,expectedOrigin:ticket.origin,expectedChallenge:ticket.challenge,
    expectedRPID:new URL(ticket.origin).hostname,requireUserVerification:true}
  if(ticket.mode==='register') {
    check(decodeAttestationObject(base64url.decode(response.response.attestationObject)).get('fmt')==='none')
    const result=await verifyRegistrationResponse({...options,supportedAlgorithmIDs:[-7],requireUserPresence:true})
    const info=result.registrationInfo
    check(result.verified && info?.userVerified && info.fmt==='none' && info.credential.id===response.id && fresh(ticket))
    return {origin:ticket.origin,id:response.id,handle:ticket.handle,created:Date.now(),version:randomHandle(),
      publicKey:base64url.encode(info.credential.publicKey),counter:info.credential.counter}
  }
  check(stored && stored.origin===ticket.origin && stored.id===response.id &&
    stored.handle===response.response.userHandle && ['login','delete'].includes(ticket.mode))
  const result=await verifyAuthenticationResponse({...options,credential:{
    id:stored.id,publicKey:base64url.decode(stored.publicKey),counter:stored.counter}})
  check(result.verified && result.authenticationInfo.userVerified && fresh(ticket))
  return {...stored,version:randomHandle(),counter:result.authenticationInfo.newCounter}
}
const keys=createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'))
export async function googleClaims(idToken,clientID,nonce) {
  const {payload:p}=await jwtVerify(idToken,keys,{
    algorithms:['RS256'],issuer:['https://accounts.google.com','accounts.google.com'],
    audience:clientID,requiredClaims:['sub','exp','iat','nonce'],maxTokenAge:'5m',
  })
  check(p.nonce===nonce && typeof p.sub==='string' && p.sub && p.sub.length<=255 &&
    (p.azp===undefined || p.azp===clientID) && (!Array.isArray(p.aud) || p.aud.length===1 || p.azp===clientID))
  return p
}
