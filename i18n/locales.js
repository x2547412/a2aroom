// Candidate BCP 47 tags for on-device message translation. Availability
// depends on the device and requested pair. UI coverage is checked separately.
export const locales = ('ja en zh-Hans zh-Hant ko es fr de pt it ar hi bn ru id tr vi th '+
  'af am az be bg bs ca ceb co cs cy da el eo et eu fa fi fil ga gd gl gu ha haw he hr ht hu hy ig is '+
  'jv ka kk km kn ku ky la lb lo lt lv mg mi mk ml mn mr ms mt my ne nl no ny or pa pl ps ro sd si sk sl sm '+
  'sn so sq sr st su sv sw ta te tg tk tn tt ug uk ur uz xh yi yo zu as bho br dv fo fy gn kmr mai '+
  'om qu sa sc se ti ts wo').split(' ').filter((v,i,a)=>a.indexOf(v)===i)
export const supported = tag => locales.includes(tag)
export function matchLocale(tag) {
  try {
    const loc = new Intl.Locale(tag)
    const code = loc.language === 'zh' ? 'zh-'+loc.maximize().script :
      ['nb','nn'].includes(loc.language) ? 'no' : loc.language
    return supported(code) ? code : null
  } catch { return null }
}
export function nameOf(tag, display=tag) {
  try { return new Intl.DisplayNames([display],{type:'language'}).of(tag) || tag } catch {return tag}
}
export const rightToLeft = tag => /^(ar|dv|fa|he|ps|sd|ug|ur|yi)$/.test(tag)
