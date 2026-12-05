import assert from 'node:assert/strict';
import test from 'node:test';
import { directoryOrigin, directoryRoomPath, hostListUrl, legacyInboxDestination, roomDirectoryReturn } from '../shared/directory';

test('legacy inbox aliases wait for identity and replace only directory entries', () => {
  for (const base of [directoryOrigin + '/', 'https://staging.a2aroom.com/explore', 'http://localhost:5173/explore']) {
    for (const alias of ['screen=inbox', 'view=rooms']) {
      const url = new URL(base + '?' + alias + '&tag=art&sort=recent');
      assert.equal(legacyInboxDestination(url, 'authenticated'), '/inbox');
      assert.equal(legacyInboxDestination(url, 'anonymous'), base + '?tag=art&sort=recent');
      for (const status of ['checking','unavailable'] as const) assert.equal(legacyInboxDestination(url,status),null);
      url.searchParams.set('compose','1');
      assert.equal(legacyInboxDestination(url,'authenticated'),'/inbox?compose=1');
    }
  }
  for (const path of ['/embed/rooms?screen=inbox','/rooms/id?message=m&view=rooms','/inbox?compose=1','/?screen=chat-id&view=rooms','/notifications?screen=inbox']) {
    assert.equal(legacyInboxDestination(new URL(path, directoryOrigin), 'authenticated'),null);
  }
});

test('conversation fallbacks distinguish joined rooms, public discovery and host lists', () => {
  const host = 'https://alice.a2aroom.com';
  assert.equal(directoryRoomPath('id','my-rooms'),'/rooms/id?from=my-rooms');
  for (const origin of [host, directoryOrigin, 'http://localhost:5173']) {
    assert.equal(roomDirectoryReturn(origin,'?from=my-rooms&tag=old'), origin+'/inbox');
  }
  assert.equal(roomDirectoryReturn(host,'?from=public&tag=art'),directoryOrigin+'/?tag=art');
  assert.equal(roomDirectoryReturn(host,'?from=host-inbox&host_list=alice'),null);
  for (const origin of [host, directoryOrigin]) {
    assert.equal(hostListUrl(origin,'?from=host-inbox&host_list=alice'),host+'/inbox');
    assert.equal(hostListUrl(origin,'?host_list=alice'),host+'/');
    assert.equal(hostListUrl(origin,'?from=host-inbox&host_list=bad.example'),null);
  }
  assert.equal(roomDirectoryReturn(host,'?message=m'),null);
});

test('returning from a room preserves the selected Explore sort and tag', () => {
  const path = directoryRoomPath('id', 'public', 'art', 'recent');
  assert.equal(roomDirectoryReturn(directoryOrigin, new URL(path, directoryOrigin).search),
    directoryOrigin + '/?tag=art&sort=recent');
});
