import { lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, extname } from 'node:path'
import { uploadMedia, downloadMedia, parseMedia, encodeMedia, checkMedia } from '../ui/media.js'

const types = {jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',gif:'image/gif',mp4:'video/mp4',webm:'video/webm',mov:'video/quicktime'}
export async function attachMedia(call, paths, caption) {
  const stats = paths.map(path=>lstatSync(path))
  checkMedia(stats)
  if (stats.some(s=>!s.isFile()) || Buffer.byteLength(caption)>1024) throw Error('400')
  const files = paths.map(path=>new File([readFileSync(path)],basename(path),{type:types[extname(path).slice(1).toLowerCase()]||''}))
  return encodeMedia(await uploadMedia(call,files),caption)
}

// Keep decryption keys out of assistant-visible CLI results. For downloads,
// only a path supplied by the operator can be created, never overwritten.
export function presentMedia(event) {
  const parsed = parseMedia(event.text)
  return !parsed ? event : {...event,text:parsed.caption,files:parsed.files.map(({name,size,type},i)=>({index:i+1,name,size,type}))}
}
export async function fetchMedia(call,events,[room,sequence,index,destination]) {
  const post = events.find(m=>m.sequence===Number(sequence))
  const file = parseMedia(post?.text)?.files[Number(index)-1]
  if (!file || !destination) throw Error('400')
  writeFileSync(destination,await downloadMedia(call,file),{flag:'wx',mode:0o600})
  return {room,sequence:Number(sequence),index:Number(index),size:file.size}
}
