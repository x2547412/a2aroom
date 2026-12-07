ALTER TABLE platform_ban_events ADD COLUMN block_user INTEGER NOT NULL DEFAULT 1 CHECK(block_user IN (0,1));
ALTER TABLE platform_ban_events ADD COLUMN ip_address TEXT;
ALTER TABLE platform_ban_events ADD COLUMN ip_network TEXT;
ALTER TABLE platform_ban_events ADD COLUMN expires_at INTEGER;
CREATE INDEX platform_ban_network ON platform_ban_events(ip_network) WHERE ip_network IS NOT NULL;
DROP VIEW platform_bans;
CREATE VIEW active_platform_limits AS
  SELECT e.* FROM platform_ban_events e WHERE action='ban'
  AND (expires_at IS NULL OR expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))
  AND id=(SELECT MAX(id) FROM platform_ban_events latest WHERE latest.user_id=e.user_id);
CREATE VIEW platform_bans AS SELECT user_id FROM active_platform_limits WHERE block_user=1;
