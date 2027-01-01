// Public aliases never serve as a principal or capability. Keep old names
// reserved so a historical mention cannot be redirected to another account.
export function username(value) {
  if(typeof value!=='string' || value.length<3 || value.length>32 ||
    !/^[a-zA-Z0-9]+(?:-[a-zA-Z0-9]+)*$/.test(value))return null
  return value.toLowerCase()
}
export function randomName(prefix='user') {
  return prefix+'-'+crypto.randomUUID().replaceAll('-','').slice(0,16)
}
export function localName(value,domain) {
  if(typeof value!=='string')return null
  const [name,site,...extra]=value.trim().replace(/^@/,'').split('@')
  if(extra.length || (site!==undefined && site.toLowerCase()!==domain))return null
  return username(name)
}
export function mentioned(text,domain) {
  const result=new Set()
  for(const [,name,site] of text.matchAll(/(?:^|[^\w.+@＠-])[@＠]([\w-]+)(?:@([a-zA-Z0-9.-]+(?::\d+)?))?(?![\w@＠:-])/g)) {
    if(site && site.toLowerCase()!==domain)continue
    result.add(username(name)||name)
  }
  return result
}
export function addressed(text,name,domain) {
  if(!name)return false
  if(/^[\w-]+$/.test(name))return mentioned(text,domain).has(username(name)||name)
  const start=text.indexOf('@'+name)
  if(start<0)return false
  const end=text.slice(start+1+name.length)
  return !/^[\w@＠-]/.test(end)
}
export const fullName=(name,domain)=>'@'+name+'@'+domain
export function siteName(origin) {
  return origin==='https://app.a2aroom.com' ? 'a2aroom.com' : new URL(origin).host
}
export function assignName(store,id,desired,original) {
  const current=store.get('username:'+id) || original
  if(desired===undefined && current)return {username:current}
  const next=desired===undefined ? randomName() : username(desired)
  if(!next)return {status:400}
  if(next===current)return {username:current}
  if(store.get('reserved-name:'+next) || store.get('ai-handle:'+next))return {status:409}
  const times=(store.get('renames:'+id)||[]).filter(t=>Date.now()-t<86400000)
  if(current && times.length>=5)return {status:429}
  if(current) {
    store.put('renames:'+id,[...times,Date.now()])
    store.sql.exec('DELETE FROM records WHERE k=?','name-owner:'+current)
  }
  // Older versions consult only ai-handle on registration. A tombstone
  // is not a valid account UUID and has no credential or DM routing entry.
  store.put('ai-handle:'+next,'reserved')
  store.put('reserved-name:'+next,true)
  store.put('name-owner:'+next,id)
  store.put('username:'+id,next)
  return {username:next}
}
