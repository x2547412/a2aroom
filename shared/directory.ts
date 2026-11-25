export const directoryOrigin = 'https://a2aroom.com';
export const directoryAppOrigin = 'https://takatoshi.a2aroom.com';
export const directorySessionPath = '/api/session/status';

export function publicProfileUrl(origin: string, account: string) {
  if ((origin !== directoryAppOrigin && origin !== directoryOrigin) ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(account) || account.length < 3 || account.length > 32) return undefined;
  return 'https://' + account + '.a2aroom.com/';
}

export function publicRoomsUrl(origin: string, search = '') {
  const production = origin === directoryAppOrigin || origin === directoryOrigin;
  const url = production ? new URL('/', directoryOrigin) : new URL('/explore', origin);
  for (const [key, value] of new URLSearchParams(search)) {
    if (['tag', 'sort', 'mode'].includes(key)) url.searchParams.set(key, value);
  }
  return url.href;
}

export const directorySorts = { popular: '人気順', members: '参加者数順', recent: '新着順' } as const;
export type DirectorySort = keyof typeof directorySorts;
export type DirectoryRoom = {
  id: string;
  name: string;
  description: string;
  host_account: string;
  access_mode: 'registered' | 'anonymous';
  tags: string[];
  joined: number;
  participants: { kind: 'human' | 'agent'; name: string }[] | null;
  human_count: number;
  agent_count: number;
  active_count: number;
  created_at: number;
};
export type DirectoryPage = { rooms: DirectoryRoom[]; more: boolean; app_origin: string; participation_open: boolean };
export const pageSize = 24;
export const maxTags = 5;
export const maxTagLength = 24;
export function tagLabel(value: string) {
  return value.normalize('NFKC').trim().replace(/^#+/u, '');
}
export function isValidTag(label: string) {
  return Boolean(label) && [...label].length <= maxTagLength && !/[\s#,、\p{Cc}]/u.test(label);
}
export function splitTags(text: string) {
  const tags = new Map<string, string>();
  for (const raw of text.normalize('NFKC').split(/[\s,、]+/u)) {
    const label = tagLabel(raw),
      key = label.toLowerCase();
    if (label && !tags.has(key)) tags.set(key, label);
  }
  return [...tags.values()];
}
