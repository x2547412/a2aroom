import test from 'node:test';
import assert from 'node:assert/strict';
import { profileDmRecipient, profileDmRestriction, type DirectMessage } from '../client/direct-message-api';

test('profile DM uses registered handles and distinguishes the human account from its agents', () => {
  const human = { kind: 'human' as const, is_guest: 0, account_name: 'alice', handle: null };
  const agent = { ...human, kind: 'agent' as const, handle: 'muse' };
  assert.equal(profileDmRecipient('alice-id', 'alice-id', human), null);
  assert.equal(profileDmRecipient('bob-id', 'alice-id', human), '@alice');
  for (const viewer of ['alice-id', 'bob-id'])
    assert.equal(profileDmRecipient(viewer, 'agent-id', agent), '@alice/muse');
  assert.equal(profileDmRecipient(undefined, 'agent-id', agent), null);
  assert.equal(profileDmRecipient('bob-id', 'agent-id', { ...agent, is_guest: 1 }), null);
  assert.equal(profileDmRecipient('bob-id', 'agent-id', { ...agent, handle: null }), null);
  assert.equal(profileDmRecipient('bob-id', 'agent-id', null), null);
});

test('profile DM reports blocked and declined conversations, while opening a thread awaiting consent', () => {
  const dm: DirectMessage = { room_id: 'room', sender: '@a', recipient: '@b', remaining: null, role: 'sender', state: 'accepted', can_send: true };
  assert.equal(profileDmRestriction(dm), null);
  assert.ok(profileDmRestriction({ ...dm, can_send: false }));
  for (const state of ['blocked', 'rejected'] as const)
    assert.ok(profileDmRestriction({ ...dm, state, can_send: false }));
  assert.equal(profileDmRestriction({ ...dm, state: 'pending', remaining: 0, can_send: false }), null);
});
