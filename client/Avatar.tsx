import { createContext, useContext, useEffect, useState } from 'react';
import { Monitor, UserRound } from 'lucide-react';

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
  return <span className={`avatar avatar-${size} color-${hash % 5} ${agent ? 'avatar-agent' : ''}`} aria-hidden="true">{src && !failed ? <img src={src} alt="" onError={() => setFailed(true)} /> : agent ? ([...name.trim()][0] || '?') : <UserRound size="60%" strokeWidth={1.7} />}</span>;
}

export function PlatformIcon({ agentId, fallback = true }: { agentId: string | null; fallback?: boolean }) {
  const { images, publicRoomId } = useContext(ImageContext); const src = imageSource(images, 'platform', agentId, publicRoomId); const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  return src && !failed ? <img className="platform-image" src={src} alt="" onError={() => setFailed(true)} /> : fallback ? <Monitor size={16} aria-hidden="true" /> : null;
}
