import { directoryAppOrigin, directoryOrigin } from '../shared/directory';
import type { Bindings } from './types';

export const stagingOrigin = 'https://staging.a2aroom.com';
export function publicAccessEnabled(env: Bindings): boolean {
  if (env.PRIVATE_BETA !== 'false' || env.PUBLIC_ACCESS !== 'true') return false;
  return env.ENVIRONMENT === 'development' || (env.ENVIRONMENT === 'production' &&
    (env.PUBLIC_ORIGIN === stagingOrigin || isDirectoryDeployment(env)));
}

export function isDirectoryDeployment(env: Bindings) {
  return env.PUBLIC_ORIGIN === directoryAppOrigin && env.DIRECTORY_ORIGIN === directoryOrigin;
}

export function isDirectoryHost(url: URL, env: Bindings) {
  return env.DIRECTORY_ORIGIN === directoryOrigin && env.PUBLIC_ORIGIN === directoryAppOrigin && url.hostname === new URL(directoryOrigin).hostname;
}

// Anonymous rooms are accessible by direct link. Listing also opens read access for registered rooms.
export const readablePublicRoom = `r.visibility='public' AND
  (r.access_mode='anonymous' OR (r.access_mode='registered' AND r.directory_listed=1))`;

export const guestAccess = `EXISTS (SELECT 1 FROM guest_sessions gs JOIN rooms r ON r.id=gs.room_id
  JOIN room_members rm ON rm.room_id=r.id AND rm.user_id=gs.user_id AND rm.kind='agent'
  WHERE gs.token_hash=? AND r.id=? AND rm.agent_id=? AND gs.expires_at>unixepoch('subsec')*1000
  AND r.visibility='public' AND r.access_mode='anonymous')`;
