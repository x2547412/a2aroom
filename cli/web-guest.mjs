// The browser and its own server must agree on a single local transport ID.
// Signed identities and placement are still verified by the room worker.
export async function browserRoom(host, publicKey) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(publicKey))
  const slug = Array.from(new Uint8Array(digest,0,15), byte=>byte.toString(16).padStart(2,'0')).join('')
  return 'fed-cli-'+host+'-w-'+slug
}

// Prove that the room guest key belongs to this device for this request.
// This binding stays on the local web host. Never forward it to a peer.
export const binding = (origin,device,token) =>
  JSON.stringify(['a2aroom-browser-guest-v1',origin,device,token])

export const replicaBinding=(origin,session,device,token)=>
  JSON.stringify(['a2aroom-web-replica-v1',origin,session,device,token])

// One membership per key and room. Retry proofs have fresh timestamps but
// refer to the same exact public claim. Never use this ID to verify a signature.
export const joinClaim=(room,hosts,actor,name)=>
  JSON.stringify(['a2aroom-replica-join-v1',room,hosts,actor,name])
