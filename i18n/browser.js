import {locales,nameOf} from './locales.js'
import {direction,displaySupported,firstSupported,formatCopy} from './static.js'
import base from './base.json' with {type:'json'}
import chinese from './zh-Hans.json' with {type:'json'}

const host=location.hostname
const domain=['staging.a2aroom.com','a2aroom.com'].find(d=>host===d||host==='app.'+d)
const cookie=domain==='staging.a2aroom.com'?'a2aroom_stage_language':'a2aroom_language'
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
  return firstSupported([...(navigator.languages||[]),navigator.language])
}
export const locale=setting==='system'?automaticLanguage():setting
document.documentElement.lang=locale
document.documentElement.dir=direction(locale)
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
const messages=locale==='zh-Hans' ? chinese : null
export function ui(ja,en,params) {
  if(locale==='ja')return formatCopy(ja,'ja',params)
  if(messages && Object.hasOwn(messages,ja))return formatCopy(messages[ja],locale,params)
  return formatCopy(en ?? (Object.hasOwn(base,ja) ? base[ja] : ja),'en',params)
}
