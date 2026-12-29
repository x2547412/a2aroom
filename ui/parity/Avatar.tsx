import { useState } from 'react'
import { Bot } from 'lucide-react'
const defaultUserAvatar = '/default-avatar.webp'
export function Avatar({
  name,
  agent = false,
  size = 'normal',
  subjectId,
  credentialedSrc,
  onPhotoChange,
}: {
  name: string
  agent?: boolean
  size?: 'normal' | 'small' | 'large'
  subjectId?: string | null
  credentialedSrc?: string
  onPhotoChange?: (loadedSrc: string | null) => void
}) {
  const src = credentialedSrc
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null)
  function loaded(value: string | null) {
    setLoadedSrc(value)
    onPhotoChange?.(value)
  }
  let hash = 0
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  const hasPhoto = Boolean(src && loadedSrc === src)
  const appearance = !agent && !hasPhoto ? 'avatar-portrait' : `color-${hash % 5}`
  return (
    <span className={`avatar avatar-${size} ${appearance} ${agent ? 'avatar-agent' : ''}`} aria-hidden="true">
      {!hasPhoto &&
        (agent ? (
          <Bot className="avatar-robot" aria-hidden="true" strokeWidth={2} />
        ) : (
          <img src={defaultUserAvatar} alt="" />
        ))}
      {src && (
        <img
          key={src}
          crossOrigin={credentialedSrc ? 'use-credentials' : undefined}
          src={src}
          alt=""
          style={{ opacity: hasPhoto ? 1 : 0 }}
          onLoad={() => loaded(src)}
          onError={() => loaded(null)}
        />
      )}
    </span>
  )
}
