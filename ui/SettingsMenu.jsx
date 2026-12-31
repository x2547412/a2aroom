import { LogOut } from 'lucide-react'
import { ui } from './language'

export function SettingsMenu({children, logout}) {
  return <nav aria-label={ui('設定項目','Settings menu')} className="settings-menu">
    {children}
    {logout && <button type="button" id="logout" data-page="logout" className="settings-row logout-entry" onClick={logout}>
      <span className="settings-row-icon" aria-hidden="true"><LogOut size={19}/></span>{ui('ログアウト','Sign out')}
    </button>}
  </nav>
}

export function SettingsGroup({id, title, children}) {
  return <section aria-labelledby={'settings-'+id}>
    <h2 className="settings-group-title" id={'settings-'+id}>{title}</h2>
    <div className="settings-list">{children}</div>
  </section>
}
