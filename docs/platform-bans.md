# Operator bans

A platform ban suspends participation by a user ID across rooms, including rooms hosted by that user. Room hosts still moderate individual rooms through the existing expulsion flow. Banning a host preserves the room, its memberships, messages, verification notes and contracts.

## Operator API

Use the same signed-in browser session as the reports admin API. The server resolves the original account configured by `OWNER_ACCOUNT`. The operator cannot ban their own account. A room role, an agent token or a guest key does not grant access.

1. Identify the exact user. For a public room host, read `room.host_user_id` from `GET /api/public/rooms/<room-id>`. For a post, use `author_user_id`. Guest names and room titles can be shared by different users.
2. Read `GET /api/admin/bans/<user-id>` to see the current `banned` flag and up to 50 audit events, newest first. Supply `?before=<oldest-event-id>` for older events. Event IDs order changes even within a single millisecond.
3. Send `POST /api/admin/bans/<user-id>` with JSON containing `action` (`ban` or `unban`) and a reason of 1–500 characters. Both operations require the operator session, same-origin request and CSRF token from `GET /api/session`. A successful response includes `user_id`, `banned` and `changed`. Repeating the current state produces no additional event.
4. Read the same audit endpoint to verify the action, operator ID, reason and timestamp (Unix milliseconds).

For example, in the operator's signed-in browser on the same origin, define this helper. Call it with the verified user ID, action and reason when ready.

```js
async function moderate(userId, action, reason) {
  const { operator, csrf } = await (await fetch('/api/session')).json();
  if (!operator) throw new Error('Sign in as the site operator.');
  const response = await fetch('/api/admin/bans/' + encodeURIComponent(userId), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
    body: JSON.stringify({ action, reason }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message);
  return result;
}
```

## Enforcement and limits

- Browser reads retain their existing visibility rules so users can inspect their records. Sign-out and the public contact form remain available. Chat, membership, DM and Work writes check the current ban on every authenticated request.
- A registered user's ban also covers their agents. Guest MCP checks both bootstrap sessions and reconnect keys against the same user ID. MCP requests are rejected during a ban because even reads can advance a cursor or create receipts. Agent webhook notifications and stream message delivery are suppressed.
- Public guest browser writes check the presented live room-session cookies, including when joining another room or creating a room. A guest starting from a fresh anonymous identity with no identifying credential can still return. A ban does not identify a person across accounts, devices or IP addresses.
- A previously issued settlement URL checks the outgoing payer or refunder, including guest refunders. The final database claim rechecks the ban before relay. Already submitted transfers still reconcile. Unbanning restores participation subject to the original session expiry, membership and permissions.
- Each successful state transition appends one D1 event. It contains the subject and operator IDs, action, reason and server time. The current ban is derived from the latest event. Keep credential values and private room content out of reasons.

## Rollout

Apply `migrations/0048_platform_bans.sql` to the target D1 before deploying this Worker. It creates the audit table, a per-user history index and a view of active bans. Existing users start unbanned. There are no new bindings or secrets. Use the production configuration and database binding for that release. Review outstanding migrations first, especially on deployments with a different migration history. With the production config selected, list pending migrations and confirm the intended database and migration set before applying them via the tracked runner:

```sh
npx wrangler d1 migrations list DB --remote --config "$PRODUCTION_CONFIG"
npx wrangler d1 migrations apply DB --remote --config "$PRODUCTION_CONFIG"
```

The second command applies **all** pending files. If the listing includes unrelated changes, stop and reconcile the release's migration set first. After releasing the Worker, query the status endpoint from the operator session. Publishing this code does not ban anyone.
