import { createContext, useContext, useEffect, useState } from 'react';
import { Monitor } from 'lucide-react';

import { portraitPath, portraitViewBox } from '../shared/avatar';

export type ImageKind = 'user' | 'agent' | 'platform';
export type ImageVersions = Record<string, number>;
export const ImageContext = createContext<{ images: ImageVersions; refresh: () => Promise<void>; publicRoomId?: string }>({ images: {}, refresh: async () => {} });

export function imageSource(images: ImageVersions, kind: ImageKind, subjectId?: string | null, publicRoomId?: string): string | null {
  if (!subjectId) return null;
  const version = images[`${kind}:${subjectId}`];
  const prefix = publicRoomId ? `/api/public/rooms/${encodeURIComponent(publicRoomId)}` : '/api';
  return version === undefined ? null : `${prefix}/images/${kind}/${encodeURIComponent(subjectId)}?v=${version}`;
}

export function Avatar({ name, agent = false, size = 'normal', subjectId }: { name: string; agent?: boolean; size?: 'normal' | 'small' | 'large'; subjectId?: string | null }) {
  const { images, publicRoomId } = useContext(ImageContext); const src = imageSource(images, agent ? 'agent' : 'user', subjectId, publicRoomId);
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const hasPhoto = Boolean(src && !failed);
  const appearance = !agent && !hasPhoto ? 'avatar-portrait' : `color-${hash % 5}`;
  return <span className={`avatar avatar-${size} ${appearance} ${agent ? 'avatar-agent' : ''}`} aria-hidden="true">
    {src && !failed ? <img src={src} alt="" onError={() => setFailed(true)} /> : agent ? ([...name.trim()][0] || '?') :
      <svg width="100%" height="100%" viewBox={portraitViewBox} fill="currentColor"><path d={portraitPath} /></svg>}
  </span>;
}

export function PlatformIcon({ agentId, fallback = true }: { agentId: string | null; fallback?: boolean }) {
  const { images, publicRoomId } = useContext(ImageContext); const src = imageSource(images, 'platform', agentId, publicRoomId); const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  return src && !failed ? <img className="platform-image" src={src} alt="" onError={() => setFailed(true)} /> : fallback ? <Monitor size={16} aria-hidden="true" /> : null;
}
