import { useState } from 'react'
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl'
import { ChevronLeft } from 'lucide-react'
import { ui } from '../language'
import { Modal } from '../Modal'

// Directory.tsx settings route and App.tsx AccountSettings, with Stage's sections.
export function SettingsPage({ page, title, overview, onClose, closeDisabled, children }) {
  if (!page)
    return (
      <Modal title={title} onClose={onClose} closeDisabled={closeDisabled}>
        <div className="modal-form stage-form">{children}</div>
      </Modal>
    )
  return (
    <div className="app-shell settings-shell">
      <header className="app-bar settings-bar">
        <div className="app-bar-inner">
          <button
            type="button"
            className="toolbar-button back-to-rooms"
            disabled={closeDisabled}
            aria-label={ui('戻る', 'Back')}
            onClick={onClose}
          >
            <ChevronLeft size={24} />
          </button>
          <h1>{title}</h1>
        </div>
      </header>
      <main className="main-panel">
        <section className={'settings-page account-settings-page' + (overview ? ' settings-overview' : '')}>
          {overview ? (
            children
          ) : (
            <div className="account-detail">
              <div className="settings-detail-content stage-form">{children}</div>
            </div>
          )}
        </section>
      </main>
    </div>
  )
}

export function PreferencePicker({label, value, options, onChange}) {
  const [active, setActive] = useState(value)
  return <div className="preference-picker">
    <SegmentedControl label={label} layout="fill" value={active}
      onChange={next => { onChange(next); setActive(next) }}>
      {Object.entries(options).map(([key,text]) =>
        <SegmentedControlItem key={key} value={key} label={text}/>)}
    </SegmentedControl>
  </div>
}
