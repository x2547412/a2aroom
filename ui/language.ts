import { ui, setting, locale, chooseLanguage, displayOptions } from '../i18n/browser'
export {ui, setting, locale, chooseLanguage}
export const languageOptions = { system: ui('自動（地域に合わせる）','Automatic (region)'), ...displayOptions }
