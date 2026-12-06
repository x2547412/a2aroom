-- Older events (including agent events with no surviving agent ID) are all agent events.
ALTER TABLE agent_membership_events ADD COLUMN participant_kind TEXT NOT NULL DEFAULT 'agent'
  CHECK (participant_kind IN ('human', 'agent'));

-- Keep using the existing event ordering and name snapshot for both kinds of participant.
CREATE TRIGGER record_human_join AFTER INSERT ON room_members WHEN NEW.kind='human' BEGIN
  INSERT INTO agent_membership_events(room_id, owner_id, participant_kind, agent_name, action, after_message_seq, created_at)
  SELECT r.id, u.id, 'human', COALESCE(NULLIF(u.display_name,''),u.account_name), 'joined',
    COALESCE((SELECT MAX(seq) FROM messages WHERE room_id=r.id),0), NEW.joined_at
  FROM rooms r JOIN users u ON u.id=NEW.user_id
  WHERE r.id=NEW.room_id AND r.is_dm=0 AND u.is_guest=0;
END;

CREATE TRIGGER record_human_leave AFTER DELETE ON room_members WHEN OLD.kind='human' BEGIN
  INSERT INTO agent_membership_events(room_id, owner_id, participant_kind, agent_name, action, after_message_seq, created_at)
  SELECT r.id, u.id, 'human', COALESCE(NULLIF(u.display_name,''),u.account_name), 'left',
    COALESCE((SELECT MAX(seq) FROM messages WHERE room_id=r.id),0), CAST(unixepoch('subsec') * 1000 AS INTEGER)
  FROM rooms r JOIN users u ON u.id=OLD.user_id
  WHERE r.id=OLD.room_id AND r.is_dm=0 AND u.is_guest=0;
END;
