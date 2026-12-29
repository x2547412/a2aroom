import { useEffect, useRef, useState } from 'react'

// A single password control preserves native editing, autofill and form semantics.
// The visual slots only receive the length and selection, never the digits.
export function PinField({ name = 'pin', archive, label, onEdit, onComplete }) {
  const input = useRef(null)
  const [{ length, start, end }, setSlots] = useState({ length: 0, start: 0, end: 0 })
  const oldPin = archive?.numericPin && !archive.fourDigitPin
  const max = oldPin ? 6 : 4
  const count = Math.max(4, length)
  const hint = oldPin ? '半角数字4〜6桁で入力してください。' : '半角数字4桁で入力してください。'

  useEffect(() => {
    const el = input.current
    const reset = () => {
      el.setCustomValidity('')
      setSlots({ length: 0, start: 0, end: 0 })
    }
    const form = el.form
    form.addEventListener('reset', reset)
    return () => form.removeEventListener('reset', reset)
  }, [])

  function update(el) {
    setSlots({ length: el.value.length, start: el.selectionStart, end: el.selectionEnd })
  }
  function selectSlot(e) {
    const el = e.currentTarget
    if (e.detail !== 1 || e.shiftKey) return
    const rect = el.getBoundingClientRect()
    const index = Math.max(0, Math.floor(((e.clientX - rect.left) / rect.width) * count))
    el.setSelectionRange(index, index + 1)
    update(el)
  }
  return (
    <label className="pin-field">
      {label || (oldPin ? 'PIN（4〜6桁）' : 'PIN（4桁）')}
      <span className="pin-boxes">
        <input
          type="password"
          inputMode="numeric"
          required
          name={name}
          ref={input}
          maxLength={max}
          pattern={oldPin ? '[0-9]{4,6}' : '[0-9]{4}'}
          aria-description={hint}
          autoComplete={archive ? 'off' : 'new-password'}
          onClick={selectSlot}
          onSelect={(e) => update(e.currentTarget)}
          onBeforeInput={(e) => {
            if (e.data && /[^0-9]/.test(e.data)) e.preventDefault()
          }}
          onInput={(e) => {
            const el = e.currentTarget
            el.setCustomValidity('')
            if (/[^0-9]/.test(el.value)) {
              el.value = ''
              el.setCustomValidity(hint)
            }
            update(el)
            onEdit?.(el.validity.customError ? hint : '')
            if (el.value.length === max && el.validity.valid) onComplete?.(el)
          }}
          onPaste={(e) => {
            const el = e.currentTarget
            const text = e.clipboardData.getData('text')
            const retained = el.value.length - (el.selectionEnd - el.selectionStart)
            if (/[^0-9]/.test(text) || retained + text.length > max) {
              e.preventDefault()
              el.setCustomValidity(hint)
              if (onEdit) onEdit(hint)
              else el.reportValidity()
            }
          }}
        />
        {Array.from({ length: count }, (_, i) => (
          <span
            key={i}
            aria-hidden="true"
            className="pin-box"
            data-filled={i < length || undefined}
            data-active={
              (start === end ? i === Math.min(start, count - 1) : i >= start && i < end) || undefined
            }
          />
        ))}
      </span>
    </label>
  )
}

export function RestoreField({ archive, onEdit }) {
  return archive.numericPin ? (
    <PinField archive={archive} onEdit={onEdit} />
  ) : (
    <label>
      以前のパスコード
      <input
        name="pin"
        type="password"
        maxLength={80}
        required
        autoComplete="off"
        onInput={() => onEdit?.('')}
      />
    </label>
  )
}
