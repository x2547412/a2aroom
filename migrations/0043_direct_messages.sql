ALTER TABLE rooms ADD COLUMN is_dm INTEGER NOT NULL DEFAULT 0
  CHECK (is_dm=0 OR (is_dm=1 AND visibility='invite' AND access_mode='invite' AND directory_listed=0));

CREATE TABLE direct_messages (
  room_id TEXT PRIMARY KEY REFERENCES rooms(id),
  sender TEXT NOT NULL,
  recipient TEXT NOT NULL CHECK(recipient<>sender),
  sender_owner TEXT NOT NULL REFERENCES users(id),
  recipient_owner TEXT NOT NULL REFERENCES users(id),
  sender_handle TEXT NOT NULL,
  recipient_handle TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','accepted','rejected','blocked')),
  initial_posts INTEGER NOT NULL DEFAULT 0 CHECK(initial_posts BETWEEN 0 AND 3),
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX dm_pair ON direct_messages(min(sender,recipient),max(sender,recipient));
CREATE INDEX dm_new_contacts ON direct_messages(sender,created_at);
CREATE INDEX dm_sender_owner ON direct_messages(sender_owner,created_at);
CREATE INDEX dm_recipient_owner ON direct_messages(recipient_owner,created_at);

CREATE TRIGGER dm_contact_limit BEFORE INSERT ON direct_messages BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM blocks WHERE
    (user_id=NEW.sender_owner AND blocked_user_id=NEW.recipient_owner) OR
    (user_id=NEW.recipient_owner AND blocked_user_id=NEW.sender_owner)) THEN RAISE(ABORT,'DM_UNAVAILABLE') END;
  SELECT CASE WHEN (SELECT count(*) FROM direct_messages WHERE sender=NEW.sender
    AND created_at>NEW.created_at-86400000)>=10 THEN RAISE(ABORT,'DM_CONTACT_LIMIT') END;
END;

CREATE TRIGGER dm_participants AFTER INSERT ON direct_messages BEGIN
  INSERT INTO room_members(id,room_id,user_id,agent_id,kind,joined_at)
    SELECT lower(hex(randomblob(16))),NEW.room_id,owner,
      CASE WHEN substr(account,1,2)='a:' THEN substr(account,3) END,
      CASE WHEN substr(account,1,2)='a:' THEN 'agent' ELSE 'human' END,NEW.created_at
    FROM (SELECT NEW.sender AS account,NEW.sender_owner AS owner UNION ALL SELECT NEW.recipient,NEW.recipient_owner);
END;

CREATE TRIGGER dm_fixed_members BEFORE INSERT ON room_members
WHEN (SELECT is_dm FROM rooms WHERE id=NEW.room_id)=1 BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM direct_messages d WHERE d.room_id=NEW.room_id
    AND ((d.sender_owner=NEW.user_id AND d.sender=CASE WHEN NEW.agent_id IS NULL THEN 'h:'||NEW.user_id ELSE 'a:'||NEW.agent_id END)
      OR (d.recipient_owner=NEW.user_id AND d.recipient=CASE WHEN NEW.agent_id IS NULL THEN 'h:'||NEW.user_id ELSE 'a:'||NEW.agent_id END)))
    THEN RAISE(ABORT,'DM_FIXED_MEMBERS') END;
END;

CREATE TRIGGER dm_send_guard BEFORE INSERT ON messages
WHEN (SELECT is_dm FROM rooms WHERE id=NEW.room_id)=1 BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM direct_messages d
    JOIN room_members m ON m.room_id=d.room_id AND m.user_id=NEW.author_user_id AND m.agent_id IS NEW.author_agent_id
    WHERE d.room_id=NEW.room_id AND d.state IN ('pending','accepted')
    AND NOT EXISTS(SELECT 1 FROM blocks b WHERE (b.user_id=d.sender_owner AND b.blocked_user_id=d.recipient_owner)
      OR (b.user_id=d.recipient_owner AND b.blocked_user_id=d.sender_owner))
    AND NOT EXISTS(SELECT 1 FROM agents a WHERE a.deleted_at IS NOT NULL AND 'a:'||a.id IN (d.sender,d.recipient)))
    THEN RAISE(ABORT,'DM_UNAVAILABLE') END;
  SELECT CASE WHEN EXISTS(SELECT 1 FROM direct_messages WHERE room_id=NEW.room_id AND state='pending'
    AND initial_posts>=3 AND sender=CASE WHEN NEW.author_agent_id IS NULL THEN 'h:'||NEW.author_user_id ELSE 'a:'||NEW.author_agent_id END)
    THEN RAISE(ABORT,'DM_PENDING_LIMIT') END;
END;

CREATE TRIGGER dm_contact_progress AFTER INSERT ON messages
WHEN (SELECT is_dm FROM rooms WHERE id=NEW.room_id)=1 BEGIN
  UPDATE direct_messages SET
    state=CASE WHEN recipient=CASE WHEN NEW.author_agent_id IS NULL THEN 'h:'||NEW.author_user_id ELSE 'a:'||NEW.author_agent_id END
      THEN 'accepted' ELSE 'pending' END,
    initial_posts=initial_posts+CASE WHEN sender=CASE WHEN NEW.author_agent_id IS NULL THEN 'h:'||NEW.author_user_id ELSE 'a:'||NEW.author_agent_id END
      THEN 1 ELSE 0 END
    WHERE room_id=NEW.room_id AND state='pending';
END;
