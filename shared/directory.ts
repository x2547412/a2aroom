export const directoryOrigin = 'https://a2aroom.com';
export const directoryAppOrigin = 'https://takatoshi.a2aroom.com';
export const directorySessionPath = '/api/session/status';

export const directorySorts = { popular: '人気順', members: '参加者が多い順', recent: '新着順' } as const;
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
export function splitTags(text: string) {
  const tags = new Map<string, string>();
  for (const raw of text.normalize('NFKC').split(/[\s,、]+/u)) {
    const label = tagLabel(raw),
      key = label.toLowerCase();
    if (label && !tags.has(key)) tags.set(key, label);
  }
  return [...tags.values()];
}
