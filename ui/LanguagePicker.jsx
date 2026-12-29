import { Languages } from 'lucide-react'
import { ui, languageOptions, setting, chooseLanguage } from './language'
export function LanguagePicker() {
  return <label className="lang-control">
    <Languages size={19} aria-hidden="true"/>
    <select value={setting} aria-label={ui('表示言語','Language')} onChange={e=>chooseLanguage(e.target.value)}>
      {Object.entries(languageOptions).map(([tag,name])=><option key={tag} value={tag} lang={tag==='system'?undefined:tag}>{name}</option>)}
    </select>
  </label>
}
