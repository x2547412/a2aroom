// Validate the delivery contract before touching any storage or credentials.
// The shell binds transport only. Both paths mount the same application.
const entry = new URL(import.meta.url)
const root = document.getElementById('root')
const boot = root?.querySelector(':scope > .boot')
import { mode } from './web-shell'
function failed() {
  if (boot) {
    document.documentElement.classList.add('boot-error')
    return
  }
  const retry = document.createElement('button')
  retry.type = 'button'
  const lang = navigator.language || ''
  retry.textContent = lang.startsWith('ja') ? '再読み込み' : lang.startsWith('zh') ? '重新加载' : 'Reload'
  retry.addEventListener('click', () => location.reload())
  ;(root || document.body).replaceChildren(retry)
}
const valid = root && entry.origin === location.origin && (
  (entry.pathname === '/app.js' && mode === null && boot) ||
  (entry.pathname === '/web.js' && mode === 'independent' && !boot))
if (!valid) failed()
else import('./app.jsx').catch(failed)
