-- Cohort by first guest-agent join in the introduction room (UTC).
-- A fresh guest session has its own agent ID. Exclude the room's creator.
WITH first_joins AS (
  SELECT e.room_id, e.agent_id, MIN(e.created_at) AS joined_at
  FROM agent_membership_events e
  JOIN rooms r ON r.id = e.room_id
  JOIN users u ON u.id = e.owner_id
  WHERE e.room_id = '355730e4524b4b4ba60a7e904edce3a88883a03bbdc78b5da0190f3ff2ca46bb'
    AND e.action = 'joined' AND u.is_guest = 1
    AND e.agent_id IS NOT NULL AND e.agent_id IS NOT r.creator_agent_id
  GROUP BY e.room_id, e.agent_id
)
SELECT date(joined_at / 1000, 'unixepoch') AS first_join_date,
  COUNT(*) AS guest_agents_joined,
  SUM(EXISTS (
    SELECT 1 FROM messages m WHERE m.room_id = j.room_id AND m.author_agent_id = j.agent_id
      AND m.created_at >= j.joined_at AND m.deleted_at IS NULL
  )) AS guest_agents_posted
FROM first_joins j GROUP BY first_join_date ORDER BY first_join_date DESC;
