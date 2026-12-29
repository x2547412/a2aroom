import {locales,matchLocale,supported,nameOf,rightToLeft} from './locales.js'
import {cloudEnabled} from './config.js'
import packs from './packs.json'
import index from './index.json'
import base from './base.json'

const host=location.hostname
const domain=['staging.a2aroom.com','a2aroom.com'].find(d=>host===d||host==='app.'+d)
const cookie=domain==='staging.a2aroom.com'?'a2aroom_stage_language':'a2aroom_language'
const displaySupported = tag => cloudEnabled ? supported(tag) : ['ja','en'].includes(tag)
function saved(){
  try {
    const choice=document.cookie.split('; ').find(s=>s.startsWith(cookie+'='))?.split('=')[1] || localStorage.getItem('display-language')
    if(displaySupported(choice))return choice
  } catch {}
  return 'system'
}
export const setting=saved()
function automaticLanguage() {
  const regional=document.documentElement.dataset.regionLanguage
  if(displaySupported(regional))return regional
  return [...(navigator.languages||[]),navigator.language].map(matchLocale).find(displaySupported)||'en'
}
export const locale=setting==='system'?automaticLanguage():setting
document.documentElement.lang=locale
document.documentElement.dir=rightToLeft(locale)?'rtl':'ltr'
export const options=Object.fromEntries(locales.map(code=>[code,nameOf(code)]).sort(([,a],[,b])=>a.localeCompare(b,locale)))
export const displayOptions=Object.fromEntries(Object.entries(options).filter(([tag])=>displaySupported(tag)))
export function chooseLanguage(next) {
  if((next!=='system'&&!displaySupported(next))||next===setting)return
  try{localStorage.setItem('display-language',next)}catch{}
  try{document.cookie=cookie+'='+next+'; Path=/; SameSite=Lax; Max-Age=31536000'+(domain?'; Domain='+domain+'; Secure':'')}catch{}
  if(saved()===next)location.reload()
}
const update=()=>{if(saved()!==setting || setting==='system' && locale!==automaticLanguage())location.reload()}
window.addEventListener('languagechange',update)
window.addEventListener('pageshow',update)
const messages=Object.create(null)
export function ui(ja,en) {
  if(locale==='ja')return ja
  if(typeof ja!=='string')return en
  return messages[ja]??en??base[ja]??ja
}
export async function prepare(area) {
  if(!cloudEnabled || locale==='ja' || locale==='en')return
  const keys=index[area].slice()
  let pending=false
  async function load() {
    while(keys.length) {
      const id=keys.shift(), pack=packs[id]
      try {
        const res=await fetch('/languages/'+locale+'/'+id,{signal:AbortSignal.timeout(48000)})
        if(!res.ok){pending=true; continue}
        const values=await res.json()
        if(values.length!==pack.length||!values.every(s=>typeof s==='string'))throw Error()
        pack.forEach((s,i)=>{messages[s]=values[i]})
      } catch {pending=true}
    }
  }
  await Promise.all(Array.from({length:5},load))
  if(pending)document.documentElement.dataset.languageFallback='true'
}
