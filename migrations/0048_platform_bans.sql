-- Keep audit IDs even if an expired guest identity is later cleaned up.
CREATE TABLE platform_ban_events (
  id INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL,
  operator_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('ban','unban')),
  reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 500),
  created_at INTEGER NOT NULL
);
CREATE INDEX platform_ban_history ON platform_ban_events(user_id, id DESC);

-- A single append both changes enforcement and records who made the change.
CREATE VIEW platform_bans AS
  SELECT e.user_id FROM platform_ban_events e WHERE e.action='ban'
    AND e.id=(SELECT MAX(last.id) FROM platform_ban_events last WHERE last.user_id=e.user_id);
