// Runs before either app resource, including when React never arrives.
const root = document.documentElement
function resourceFailed(event) {
  const resource = event.target
  if (resource instanceof HTMLScriptElement || resource instanceof HTMLLinkElement && resource.rel === 'stylesheet')
    root.classList.add('boot-error')
}
window.addEventListener('error', resourceFailed, true)
setTimeout(() => {
  window.removeEventListener('error', resourceFailed, true)
  if (document.querySelector('#root > .boot:not(.failed)')) root.classList.add('boot-slow')
}, 12000)
