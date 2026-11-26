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
