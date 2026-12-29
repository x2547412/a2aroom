import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Theme } from '@astryxdesign/core/theme'
import { neutralTheme } from '@astryxdesign/theme-neutral/built'
import { Button } from '@astryxdesign/core/Button'
import './page.css'

const local = ['127.0.0.1', 'localhost'].includes(location.hostname)
const base = location.origin
const command = local
  ? `curl -fsS ${base}/install.sh | sh -s -- ${base}`
  : 'cd ~/Downloads && sh install.sh'

document.getElementById('command').textContent = command
function CopyCommand() {
  const [state, setState] = useState('コピー')
  async function copy() {
    try {
      await navigator.clipboard.writeText(command)
      setState('コピー済み')
      setTimeout(() => setState('コピー'), 2500)
    } catch {
      const range = document.createRange()
      range.selectNodeContents(document.querySelector('#command'))
      const selection = getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      setState('手動でコピー')
    }
  }
  return <Button variant="secondary" label={state} clickAction={copy} />
}
createRoot(document.getElementById('copy')).render(
  <Theme mode="system" theme={neutralTheme}><CopyCommand /></Theme>,
)
