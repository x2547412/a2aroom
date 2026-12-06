CREATE TABLE work_owner_wallets (
  owner TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  address TEXT NOT NULL
);
-- Existing contracts retain their room's access rules. Standalone jobs have no room ID.
ALTER TABLE work_orders ADD COLUMN visibility TEXT NOT NULL DEFAULT 'room'
  CHECK (visibility IN ('room','public','link'));
CREATE TRIGGER work_personal_notice AFTER INSERT ON work_notices
WHEN NEW.recipient LIKE 'user:%' BEGIN
  INSERT INTO notifications(id,user_id,kind,body,created_at,work_id)
  SELECT lower(hex(randomblob(16))),id,'work',CASE NEW.kind WHEN 'review_due' THEN 'Work review overdue'
    WHEN 'payment_due' THEN 'Work payment pending' ELSE 'Work approval requested' END,NEW.created,NEW.work
  FROM users WHERE 'user:'||id=NEW.recipient AND is_guest=0;
END;
