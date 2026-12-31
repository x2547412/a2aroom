// Only the local HTML shell and the loaded module choose the adapter.
// Never route a session using a query, hash, brand, or stored preference.
const entry = new URL(import.meta.url)
const root = document.getElementById('root')
const boot = root?.querySelector(':scope > .boot')
const mode = document.body.getAttribute('data-app')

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

if (!root || entry.origin !== location.origin) failed()
else if (entry.pathname === '/app.js' && mode === null && boot) import('./app.jsx').catch(failed)
else if (entry.pathname === '/web.js' && mode === 'independent' && !boot) import('./IndependentApp.jsx').catch(failed)
else failed()
