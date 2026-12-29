// Only reviewed languages belong here. Candidates for on-device message
// translation are independent of the UI languages shipped with the app.
import {matchLocale, rightToLeft} from './locales.js'
import enabled from './verified.json' with {type:'json'}

export const displaySupported = tag => enabled.includes(tag)
export const direction = tag => rightToLeft(tag) ? 'rtl' : 'ltr'
export function regionTag(country) {
  if (!country || country === 'XX' || country === 'T1' || !/^[A-Z]{2}$/.test(country)) return ''
  if (country === 'JP') return 'ja'
  if (country === 'CN' && displaySupported('zh-Hans')) return 'zh-Hans'
  return 'en'
}
export function firstSupported(tags) {
  return tags.map(matchLocale).find(displaySupported) || 'en'
}

const variables = /\{([a-zA-Z][a-zA-Z0-9_]*)\}/g
const names = value => (value.match(variables) || []).sort().join()
const rules = new Map()
function pluralRules(tag) {
  if (!rules.has(tag)) rules.set(tag,new Intl.PluralRules(tag))
  return rules.get(tag)
}
export function validCopy(key, value, tag) {
  function valid(form) {
    return typeof form==='string' && !!form.trim() && names(form)===names(key) &&
      !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u202A-\u202E\u2066-\u2069\uFFFD]/.test(form)
  }
  if (typeof value==='string') return valid(value)
  return !!value && typeof value==='object' && key.includes('{count}') &&
    pluralRules(tag).resolvedOptions().pluralCategories.every(k=>valid(value[k]))
}
export function formatCopy(value, tag, params) {
  const text=typeof value==='string' ? value : value[pluralRules(tag).select(params.count)]
  if (!params) return text
  // Interpolate exactly once. User text never becomes a dictionary key.
  return text.replace(variables,(original,name)=>Object.hasOwn(params,name) ? String(params[name]) : original)
}
