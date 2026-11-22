import { directoryAppOrigin, directoryOrigin } from '../shared/directory';
import type { Bindings } from './types';

// Public traffic stays unavailable in production until a separate, reviewed release.
export function publicAccessEnabled(env: Bindings): boolean {
  return env.ENVIRONMENT === 'development' && env.PRIVATE_BETA === 'false' && env.PUBLIC_ACCESS === 'true';
}

export function isDirectoryHost(url: URL, env: Bindings) {
  return env.DIRECTORY_ORIGIN === directoryOrigin && env.PUBLIC_ORIGIN === directoryAppOrigin && url.hostname === new URL(directoryOrigin).hostname;
}
