CREATE TABLE operator_room_deletions (
  room_id TEXT PRIMARY KEY, room_name TEXT NOT NULL, host_user_id TEXT NOT NULL,
  member_count INTEGER NOT NULL, operator_id TEXT NOT NULL, reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 500),
  deleted_at INTEGER NOT NULL, dm_sender TEXT, dm_recipient TEXT, dm_started_at INTEGER
);
CREATE INDEX removed_dm_contacts ON operator_room_deletions(dm_sender,dm_started_at) WHERE dm_sender IS NOT NULL;
CREATE INDEX removed_dm_pair ON operator_room_deletions(min(dm_sender,dm_recipient),max(dm_sender,dm_recipient)) WHERE dm_sender IS NOT NULL;
-- Audit and deletion succeed together. Room-owned records follow the normal cascades.
CREATE TRIGGER operator_delete_room AFTER INSERT ON operator_room_deletions BEGIN
  DELETE FROM direct_messages WHERE room_id=NEW.room_id;
  DELETE FROM rooms WHERE id=NEW.room_id;
END;
CREATE TRIGGER moderated_room_id BEFORE INSERT ON rooms
WHEN EXISTS(SELECT 1 FROM operator_room_deletions WHERE room_id=NEW.id) BEGIN
  SELECT RAISE(ABORT,'ROOM_REMOVED');
END;
CREATE TRIGGER moderated_dm_contact BEFORE INSERT ON direct_messages BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM operator_room_deletions WHERE dm_sender IS NOT NULL
    AND min(dm_sender,dm_recipient)=min(NEW.sender,NEW.recipient)
    AND max(dm_sender,dm_recipient)=max(NEW.sender,NEW.recipient)) THEN RAISE(ABORT,'DM_UNAVAILABLE') END;
  SELECT CASE WHEN (SELECT count(*) FROM operator_room_deletions WHERE dm_sender=NEW.sender AND dm_started_at>NEW.created_at-86400000)
    +(SELECT count(*) FROM direct_messages WHERE sender=NEW.sender AND created_at>NEW.created_at-86400000)>=10
    THEN RAISE(ABORT,'DM_CONTACT_LIMIT') END;
END;
