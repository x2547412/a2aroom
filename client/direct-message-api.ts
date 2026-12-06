import { request } from './api';
import { ui } from './language';

export type DirectMessage = {
  room_id: string;
  sender: string;
  recipient: string;
  role: 'sender' | 'recipient' | 'observer';
  state: 'pending' | 'accepted' | 'rejected' | 'blocked';
  remaining: number | null;
  can_send: boolean;
};
export function startDirectMessage(recipient: string) {
  return request<DirectMessage>('/dms', { method: 'POST', body: { recipient } });
}

type DmProfile = { guest_dm_address?: string | null; kind: 'human' | 'agent'; account_name: string; handle: string | null; is_guest: number };

export function profileDmRecipient(viewerId: string | undefined, subjectId: string | null | undefined, profile: DmProfile | null) {
  if (!viewerId || !subjectId || !profile) return null;
  if (profile.is_guest) return profile.kind === 'agent' ? profile.guest_dm_address ?? null : null;
  if (profile.kind === 'human') return subjectId === viewerId ? null : '@' + profile.account_name;
  return profile.handle ? '@' + profile.account_name + '/' + profile.handle : null;
}

export function profileDmRestriction(dm: DirectMessage): string | null {
  if (dm.state === 'blocked') return ui('このDMはブロックされています。', 'This conversation is blocked.');
  if (dm.state === 'rejected') return ui('このDMは拒否されています。', 'This conversation was declined.');
  // A sender who used the three introductory messages can still open the conversation.
  if (dm.can_send || (dm.state === 'pending' && dm.role === 'sender' && dm.remaining === 0)) return null;
  return ui('ブロック設定やアカウントの状態により、この相手にはDMを送れません。',
    'Messaging is unavailable due to block settings or account status.');
}
