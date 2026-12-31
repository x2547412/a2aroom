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
