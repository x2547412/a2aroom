import type { Bindings } from './types';

// Public traffic stays unavailable in production until a separate, reviewed release.
export function publicAccessEnabled(env: Bindings): boolean {
  return env.ENVIRONMENT === 'development' && env.PRIVATE_BETA === 'false' && env.PUBLIC_ACCESS === 'true';
}
