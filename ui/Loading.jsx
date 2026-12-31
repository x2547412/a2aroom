import { createContext, useContext, useEffect, useState } from 'react'
import { ui } from './language'

export function StartupFailure({ message }) {
  return (
    <main className="stage-loading boot failed">
      <LoadingMark />
      <div className="stage-loading-note">
        <p role="alert">{message}</p>
        <button className="primary-button" type="button" onClick={() => location.reload()}>
          {ui('再読み込み', 'Reload')}
        </button>
      </div>
    </main>
  )
}

export const LoadingLogo = createContext(<img src="/icons/brand-mark.png" alt="" width="40" height="40" />)

function LoadingMark() {
  return (
    <div className="stage-loading-mark" aria-hidden="true">
      {useContext(LoadingLogo)}
    </div>
  )
}

export function Loading({ label = ui('読み込み中', 'Loading'), note }) {
  const [slow,setSlow] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 12000)
    return () => clearTimeout(timer)
  }, [])
  if (slow) return <StartupFailure message={ui('読み込みが完了しませんでした。', 'Loading timed out.')} />
  return (
    <div className="stage-loading"  role="status" aria-busy="true" aria-label={label}>
      <LoadingMark />
      <span className="stage-loading-note">{note || label}</span>
    </div>
  )
}
