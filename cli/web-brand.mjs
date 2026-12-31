// Local display only. No names, paths or images enter directory or identity data.
import {createHash} from 'node:crypto'
import {closeSync,constants,fstatSync,openSync,readSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {crc32,deflateSync,inflateSync} from 'node:zlib'

const logos=new WeakMap()
const signature=Buffer.from('89504e470d0a1a0a','hex')
const limit=256*1024
function requireValid(ok) {
  if(!ok)throw Object.assign(Error('400'),{status:400})
}

function displayName(cfg) {
  const name=cfg.brandName
  if(name===undefined)return new URL(cfg.origin).hostname
  requireValid(typeof name==='string' && name===name.trim() && [...name].length<=40 &&
    /^[\p{L}\p{N}][\p{L}\p{M}\p{N} &'’+()・_-]*$/u.test(name) &&
    !/\p{Default_Ignorable_Code_Point}/u.test(name))
  // Reserve the official mark, including common lookalikes. The actual origin
  // is always independent of this label, even for a visually similar logo.
  const folded=name.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'')
    .replace(/[αаɑ]/g,'a').replace(/[οоօ0]/g,'o').replace(/[мμ]/g,'m').replace(/[гɾ]/g,'r')
  requireValid(!/a[2z]aroo(m|rn)/.test(folded))
  return name
}

function chunk(type,data) {
  const out=Buffer.alloc(12+data.length)
  out.writeUInt32BE(data.length)
  out.write(type,4,'ascii')
  data.copy(out,8)
  out.writeUInt32BE(crc32(out.subarray(4,-4)),out.length-4)
  return out
}

function cleanPNG(input) {
  requireValid(input.subarray(0,8).equals(signature))
  let header,side,stride,ended=false,done=false,count=0
  const parts=[]
  for(let i=8;i<input.length;) {
    requireValid(!done && i+12<=input.length && ++count<=1024)
    const size=input.readUInt32BE(i)
    const type=input.toString('latin1',i+4,i+8)
    const end=i+8+size
    requireValid(end+4<=input.length && /^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(type) &&
      crc32(input.subarray(i+4,end))===input.readUInt32BE(end))
    const data=input.subarray(i+8,end)
    if(!header) {
      requireValid(type==='IHDR' && size===13)
      header=data
      side=data.readUInt32BE(0)
      requireValid(side>=16 && side<=512 && side===data.readUInt32BE(4) &&
        data[8]===8 && [2,6].includes(data[9]) && !(data[10]|data[11]|data[12]))
      stride=1+side*(data[9]===2?3:4)
    } else if(type==='IDAT') {
      requireValid(!ended)
      parts.push(data)
    } else if(type==='IEND') {
      requireValid(size===0 && parts.length)
      done=true
    } else {
      // Discard metadata and reject unknown critical chunks, transparency
      // keys (use RGBA instead) and animated PNGs.
      requireValid(/^[a-z]/.test(type) && !['acTL','fcTL','fdAT','tRNS'].includes(type))
      if(parts.length)ended=true
    }
    i=end+4
  }
  requireValid(done)
  const packed=Buffer.concat(parts)
  const {buffer:rows,engine}=inflateSync(packed,{maxOutputLength:side*stride,info:true})
  requireValid(rows.length===side*stride && engine.bytesWritten===packed.length)
  for(let i=0;i<rows.length;i+=stride)requireValid(rows[i]<=4)
  // Reject direct copies of the five bundled official PNGs, independent
  // of metadata or zlib compression. This is not proof of visual identity.
  const fingerprint=createHash('sha256').update(header).update(rows).digest('base64url')
  requireValid(![
    '3QVQx7pS51H-i7_KYhlpfs0Yp54xXuLeCDHZSMbJxs4',
    'dQL3-Zjj3Mk07ENKaHJDOhcxkbO9JEQb5DsHSZrqehg',
    'o1euiR4LZtgnlbqYnhmcPwBykMU0uqe8E62di1Zz-5M',
    'SV9Zs3l_4aTAw6egnhPwnDTeHpvK--OPmHJyRHUXB2w',
    'j4hE_VQbv845CENcFcFEaGFsWU7ypaR1MUCxtG7xEe0',
  ].includes(fingerprint))
  return Buffer.concat([signature,chunk('IHDR',header),chunk('IDAT',deflateSync(rows)),chunk('IEND',Buffer.alloc(0))])
}

// Read once before the CLI changes its working directory. Never expose a
// filesystem error, the original file, or a user-supplied asset path.
export function loadBrand(cfg,file) {
  displayName(cfg)
  if(cfg.brandLogo===undefined)return
  requireValid(typeof cfg.brandLogo==='string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}\.png$/i.test(cfg.brandLogo))
  try {
    const fd=openSync(join(dirname(file),cfg.brandLogo),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    try {
      const st=fstatSync(fd)
      requireValid(st.isFile() && st.uid===process.getuid() && st.nlink===1 && !(st.mode&0o022) && st.size<=limit)
      const bytes=Buffer.alloc(st.size)
      requireValid(readSync(fd,bytes)===st.size)
      logos.set(cfg,cleanPNG(bytes))
    } finally {closeSync(fd)}
  } catch {requireValid(false)}
}

const escape=s=>s.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;')
export function brandPage(template,cfg) {
  const name=escape(displayName(cfg))
  const host=escape(new URL(cfg.origin).host)
  const logo=logos.get(cfg)
  requireValid(cfg.brandLogo===undefined || logo)
  const icons=logo?'<link rel="icon" href="/brand.png"><link rel="apple-touch-icon" href="/brand.png">':''
  const html=template.replace('<html lang="en">',()=>'<html lang="en" data-brand-name="'+name+'"'+
    (logo?' data-brand-logo="/brand.png"':'')+'>')
    .replace('<title>Rooms</title>',()=>icons+'<title>'+(name===host?'':name+' · ')+host+'</title>')
  return {html,logo}
}
