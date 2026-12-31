import {isAccount} from './account-kind.js'
// For the account's device list only. Do not persist raw client headers, include
// them in public room names, or use a display label as a credential.
export function platformName(headers) {
  const ua=(headers.get('user-agent') || '').slice(0,1024)
  const os=/iPad|Macintosh.*Mobile\//i.test(ua) ? 'iPadOS'
    : /iPhone|iPod/i.test(ua) ? 'iOS'
    : /Android/i.test(ua) ? 'Android'
    : /CrOS/i.test(ua) ? 'ChromeOS'
    : /Windows/i.test(ua) ? 'Windows'
    : /Macintosh|Mac OS X/i.test(ua) ? 'macOS'
    : /Linux/i.test(ua) ? 'Linux' : ''
  const browser=/Edg(?:A|iOS|e)?\//i.test(ua) ? 'Edge'
    : /(?:Firefox|FxiOS)\//i.test(ua) ? 'Firefox'
    : /OPR\//i.test(ua) ? 'Opera'
    : /SamsungBrowser\//i.test(ua) ? 'Samsung Internet'
    : /(?:Chrome|CriOS)\//i.test(ua) ? 'Chrome'
    : /Safari\//i.test(ua) ? 'Safari' : ''
  return [os,browser].filter(Boolean).join(' · ')
}

export function verifyDevice(host, device, headers) {
  if (device.verified && device.label) return
  const base=platformName(headers)
  if(base) {
    const taken=new Set(host.all('device:').map(d=>d.label))
    let label=base, n=1
    while(taken.has(label)) label=base+' ('+(++n)+')'
    device.label=label
  }
  if(device.verified && !base) return
  device.verified=true
  host.put('device:'+device.id,device)
  host.notify()
}

export async function revokeDevice(host, principal, owner, current, target, sid) {
  if(!isAccount(principal) || !current.verified || current.disabled ||
    !owner || typeof target!=='string' || !/^[a-f0-9-]{36}$/.test(target) || current.id===target)
    return 403
  return host.ctx.blockConcurrencyWhile(async()=>{
    // Recheck the caller inside the same gate that retires the target.
    const active=host.get('session:'+sid)
    const caller=host.get('device:'+current.id)
    if(active?.id!==current.id || active.until<=Date.now() || active.resume ||
       !caller?.verified || caller.disabled || host.get('withdrawal-pending') || host.get('withdrawn')) return 403
    const d=host.get('device:'+target)
    const access=host.get('dm-access:'+current.id)
    const unlocked=access?.generation && host.get('archive:'+access.owner)?.generation===access.generation
    if(!d?.verified || d.disabled || (!unlocked && host.all('archive:').length)) return 403
    try {
      await host.env.HOST.getByName('private:dm').retireViewerDevice(owner,target)
      await host.env.HOST.getByName('central:google').endDeviceSessions(principal,target)
    } catch { return 503 }
    host.ctx.storage.transactionSync(()=>{
      host.put('device:'+target,{...d,disabled:true})
      host.put('device-invalidated',Date.now())
      host.put('notice-sub:'+target,null)
      host.put('dm-access:'+target,null)
      host.sql.exec("DELETE FROM records WHERE k GLOB 'session:*' AND json_extract(v,'$.id')=?",target)
    })
    for(const ws of host.ctx.getWebSockets(target)) ws.close(1008)
    host.notify()
    return 200
  })
}
