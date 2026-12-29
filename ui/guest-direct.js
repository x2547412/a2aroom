import { SignJWT } from 'jose'

export function signedGuestDM(call,origin,user) {
  return async (path,body={})=>{
    const token = await new SignJWT({body})
      .setProtectedHeader({typ:'guest-dm+jwt',alg:'EdDSA'})
      .setAudience(origin+'/guest-dm/'+path).setIssuedAt().setExpirationTime('60s')
      .setJti(crypto.randomUUID()).sign(user.privateKey)
    return call('guest-dm/'+path,{key:user.key,token})
  }
}
