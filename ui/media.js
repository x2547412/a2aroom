import { base64url } from 'jose'
import { maxMediaBytes, maxMediaItems, mediaChunkBytes } from './media-limits.js'

export const fileHint = '4件・合計25 MBまで'
const mediaToken = /^[a-zA-Z0-9_-]{43}$/
const encoder = new TextEncoder()
const images = new Set(['image/png','image/jpeg','image/webp','image/gif'])
const videos = new Set(['video/mp4','video/webm','video/quicktime'])
export const previewType = type => images.has(type) ? 'image' : videos.has(type) ? 'video' : ''
function cleanName(name) {
  return typeof name === 'string'
    ? Array.from(name.replace(/[\\/\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g,'_').trim()).slice(0,120).join('')
    : ''
}

export function checkMedia(files) {
  if (!Array.isArray(files) || !files.length || files.length > maxMediaItems ||
      files.some(f => !Number.isSafeInteger(f?.size) || f.size < 1) ||
      files.reduce((sum,f) => sum + f.size,0) > maxMediaBytes)
    throw Error('空のファイルは添付できません。添付は' + fileHint + 'です。')
}

function validateRef(f) {
  if (!f || typeof f !== 'object' || typeof f.id !== 'string' || !mediaToken.test(f.id) ||
      typeof f.key !== 'string' || !mediaToken.test(f.key) || !f.name || cleanName(f.name) !== f.name ||
      f.name === '.' || f.name === '..' || (f.type !== 'file' && !previewType(f.type)))
    throw Error('添付の形式が正しくありません。')
}

export function encodeMedia(files,caption = '') {
  checkMedia(files)
  files.forEach(validateRef)
  const label = files.length === 1 ? files[0].name : files[0].name + ' ほか' + (files.length-1) + '件'
  return '[添付]' + JSON.stringify([label, 'v2', files, caption])
}

export function parseMedia(text) {
  if (typeof text !== 'string' || !text.startsWith('[添付]') || text.length > 10000) return null
  try {
    const [,version,files,caption] = JSON.parse(text.slice(4))
    if (version !== 'v2' || typeof caption !== 'string') return null
    checkMedia(files)
    files.forEach(validateRef)
    return {files,caption}
  } catch { return null }
}

// Each file has its own randomly generated key. Every chunk uses a unique
// index under that key. Authenticate the metadata together with the bytes.
function params(file,index) {
  const iv = new Uint8Array(12)
  new DataView(iv.buffer).setUint32(8,index)
  const additionalData = encoder.encode(JSON.stringify(['a2aroom.media.v2',file.id,file.name,file.type,file.size,index]))
  return {name:'AES-GCM',iv,additionalData}
}

async function chunks(size,handle) {
  let next = 0
  const parts = Math.ceil(size / mediaChunkBytes)
  let failed
  await Promise.all(Array.from({length: Math.min(parts,4)},async () => {
    while (next < parts && !failed) {
      const i = next++
      const start = i * mediaChunkBytes
      try { await handle(i,start,Math.min(size,start + mediaChunkBytes)) }
      catch (e) { failed = e }
    }
  }))
  if (failed) throw failed
}

export async function uploadMedia(call,files,progress) {
  checkMedia(files)
  const total = files.reduce((sum,f) => sum + f.size,0)
  const refs = []
  let sent = 0
  for (const file of files) {
    const {id} = await call('media_begin',{size:file.size})
    const raw = crypto.getRandomValues(new Uint8Array(32))
    const key = await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt'])
    const type = previewType(file.type) ? file.type : 'file'
    const name = cleanName(file.name)
    const ref = {id,key:base64url.encode(raw),size:file.size,type,name:name && !/^\.{1,2}$/.test(name) ? name : 'file'}
    validateRef(ref)
    await chunks(ref.size,async (index,start,end) => {
      const bytes = await file.slice(start,end).arrayBuffer()
      if (bytes.byteLength !== end-start) throw Error('ファイルを読み込めません。')
      const encrypted = await crypto.subtle.encrypt(params(ref,index),key,bytes)
      await call('media_put',{id,index,data:base64url.encode(new Uint8Array(encrypted))})
      sent += end-start
      progress?.(sent,total)
    })
    refs.push(ref)
  }
  return refs
}

export async function downloadMedia(call,file) {
  checkMedia([file])
  validateRef(file)
  const key = await crypto.subtle.importKey('raw',base64url.decode(file.key),'AES-GCM',false,['decrypt'])
  const out = new Uint8Array(file.size)
  await chunks(file.size,async (index,start,end) => {
    const {data} = await call('media_get',{id:file.id,index})
    if (typeof data !== 'string' || data.length !== Math.ceil((end-start+16)*4/3)) throw Error('添付の長さが一致しません。')
    const plain = await crypto.subtle.decrypt(params(file,index),key,base64url.decode(data))
    out.set(new Uint8Array(plain),start)
  })
  return out
}
