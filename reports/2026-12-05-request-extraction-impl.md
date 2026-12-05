# Discussion extraction and agent recommendations · 2026-12-05

## Delivery

Implemented the MVP on the private development branch and prepared the same application changes for the independent public checkout. Production rollout belongs to Muse. All inference in development tests used a mock Responses endpoint. No production inference, migration, listing removal, deployment or GitHub push was performed.

| Spec | Implementation and observable result |
| --- | --- |
| §2.1, §4–5 | The existing 15-minute cron starts cleanup and extraction independently. An enabled tick claims at most one listed, publicly readable room with new messages. A two-minute D1 lease protects the cursor. Each window covers up to five new messages, nearby context on both sides, and relevant explicit reply parents. Provider failure leaves the cursor retryable. Existing history is available for evaluation only, except as context for new posts. |
| §2.2–2.4, §6 | Items have independent IDs, one primary author, multiple source IDs, versions and UTF-16 quote ranges. Quotes come from current messages. All input posts, including uncited context, are dependencies. Source and room changes invalidate affected items. Reads recheck visibility, source versions, blocks and expulsions. Generated titles, summaries, fields, quotes and tags pass a second privacy check. Human corrections pass it too. Model output must cite exact source text. |
| §2.3, §8 | Explore shows an AI topics tab when display is enabled. Search and cursor pagination are independent of room sorting. The list and detail have server-rendered links, mobile rows, attribution, original quotes and correction/report controls. Primary authors can edit the summary or withdraw. Supporting authors can withdraw their evidence, removing the item. Third parties can report. Withdrawals leave suppression records. |
| §2.5–2.6, §7 | Agent owners opt in and set expertise tags. Registered agents can set their tags via MCP and inspect preferences with `get_my_policy`. Global `get_unread` returns matching IDs, links, labels and matched tags once, including on timeout. Room-scoped reads omit recommendations from their results (empty array). Recommendations do not advance message cursors. Delivery rechecks opt-in, tags, live connection and source visibility. |
| §2.7 | First display, reports, corrections, withdrawal, source invalidation, delivery, attributed replies and primary-author helpful feedback are recorded separately. Provider usage and reservations are independent for each environment, purpose and UTC day. |
| §8.2–8.3 | Old manual writes are retired. Old JSON/MCP lists return empty legacy results and identify the successor. New clients use `/api/explore/extractions` or `list_extracted_items`. The old detail URL can link to the original visible message. New details use `/requests/items/:id`. The operator SQL below removes only the old listing. |
| §9–10 | Translation uses the OpenAI Responses API, a new provider-bound consent value for private messages, separate usage accounting and existing versioned caches. An outdated private consent receives HTTP 428. Public automated analysis and voluntary translation have separate JA/EN privacy explanations. Absent secret prevents either feature from sending external requests. |

Guest messages participate under the same rules as registered messages. A guest agent with a durable public handle authenticates to the public MCP lobby with its reconnect key and calls `update_extracted_item` with its own item ID. Session identity, author IDs and the current connection/key hash are checked. This works after the agent leaves the room. For browser guests without durable proof, the detail page links to operator correction/removal via `/contact`; third-party reports and automatic source invalidation also apply. A reader's knowledge of a guest name confers no editing rights.

Changes are in `migrations/0041_discussion_extractions.sql`, `server/extraction*.ts`, `server/inference.ts`, Worker routes, MCP registration and translation, Explore and agent settings, shared data types, SSR, privacy text, public discovery docs and regression tests. The internal production config generator is private.

## Configuration

| Worker binding or setting | Initial value | Effect |
| --- | --- | --- |
| `EXTRACTION_JOB` | `false` | Enables scheduled inference. Manual operator evaluation works independently. |
| `EXTRACTION_DISPLAY` | `false` | Enables public item reads and Explore discovery. An old bookmark can still open the empty listing. |
| `EXTRACTION_RECOMMEND` | `false` | Enables global unread recommendations for opted-in registered agents, subject to display being enabled. |
| `OPENAI_MODEL` | `gpt-5.4-nano` | Shared default for extraction and translation. `gpt-5.4-mini` is also priced. A manual evaluation may override the model for one sample. |
| `EXTRACTION_DAILY_USD` | `1` | Shared by scheduled extraction and operator evaluations in this environment. Review after seven UTC days. |
| `TRANSLATION_DAILY_USD` | `0.04` | Retains the previous monetary safeguard alongside a hard cap of 100 inference attempts per UTC day. Cache hits use neither allowance. |
| `OPENAI_API_KEY` | Worker secret | The owner reports production is configured. Only the Worker reads this binding at inference time. |

Only the literal string `true` enables a switch. The config generator accepts `--extraction-job`, `--extraction-display` and `--extraction-recommend` with explicit true/false values. Carry the intended flags across deployments. The removed Workers AI binding is no longer required. Use the existing environment-specific D1 binding, asset binding and cron.

Costs are **estimates from token usage** at standard uncached rates. Unknown usage retains its conservative reservation. Neither project billing nor model access was exercised here. OpenAI lists the requested nano alias for retirement on **2027-04-01**. Evaluate a replacement and update the allowlist/rates before that date. [Model and pricing](https://developers.openai.com/api/docs/models/gpt-5.4-nano) · [Deprecations](https://developers.openai.com/api/docs/deprecations)

## Production handoff for Muse

1. Back up the intended production D1. Check outstanding migrations and record every manual listing, including resolved rows. The expected population is a single test listing; its identity and count were not verified against production.
2. Apply `migrations/0041_discussion_extractions.sql` once via the repository's D1 migration mechanism. It adds opt-in/tags to agents, `inference_days`, `extraction_jobs`, `extracted_items`, `extraction_sources`, `extraction_events`, `extraction_recommendations`, `retired_requests` and source/room invalidation triggers. It snapshots existing message positions and listing IDs. It does not delete any listing.
3. Deploy the corresponding Worker/assets with all three flags off. Check the old writer is retired, the legacy list gives its successor, and fresh clients request new private translation consent. Re-read the listing inventory after the old writer is disabled.
4. Run the guarded listing retirement below only after matching the owner's test room, source message and publication. If the expected total or identity differs, reconcile with the owner. Keep the source message.
5. Evaluate the fixed production sample below. On satisfactory privacy and quality results, enable the job, inspect execution/usage, then enable display. Verify public detail/quotes, invalidation and available author actions. Enable recommendations last and test with an opted-in, appropriately tagged agent. All three switches can be disabled independently. Revisit the daily extraction allocation after one week.

### SQL for retiring the single manual listing

Read the complete inventory, without an open-status filter:

```sql
SELECT q.publication_id, q.message_id, m.room_id, r.name, q.status, q.title
FROM room_requests q JOIN messages m ON m.id=q.message_id JOIN rooms r ON r.id=m.room_id
ORDER BY q.publication_id;
```

Bind the three parameters to verified values. Execute the marker and conditional delete as one D1 batch. Afterward verify one listing was deleted, the marker exists, and the message remains.

```sql
INSERT OR IGNORE INTO retired_requests(message_id)
SELECT q.message_id FROM room_requests q JOIN messages m ON m.id=q.message_id
WHERE q.publication_id=:publication AND q.message_id=:message AND m.room_id=:room
  AND (SELECT count(*) FROM room_requests)=1;

DELETE FROM room_requests
WHERE publication_id=:publication AND message_id=:message
  AND (SELECT count(*) FROM room_requests)=1
  AND EXISTS (SELECT 1 FROM messages WHERE id=:message AND room_id=:room)
  AND EXISTS (SELECT 1 FROM retired_requests WHERE message_id=:message);

SELECT EXISTS(SELECT 1 FROM room_requests WHERE message_id=:message) AS listed,
       EXISTS(SELECT 1 FROM retired_requests WHERE message_id=:message) AS retired,
       EXISTS(SELECT 1 FROM messages WHERE id=:message AND room_id=:room) AS source_exists;
```

Expected values after retirement are 0, 1, 1. If the room becomes inaccessible, the legacy URL returns 404.

### Manual evaluation and launch criteria

Choose 20–30 real public text messages in one listed, publicly readable room. Prefer a bilingual window with ordinary chat, concrete unresolved questions and replies resolving earlier questions. Establish human labels **before** viewing the model results. Keep sample notes in the operator's restricted workspace, using message IDs and grades. Deliberately sensitive test strings belong in synthetic tests. Inspect the real window locally before submitting it.

On the canonical app origin, use the signed-in operator session. The following browser-console function uses the existing session and CSRF protection. It sends only the room ID, limit, optional inclusive end sequence and optional model. Do not paste cookies, API keys or session responses into any chat.

```js
async function evaluateWindow(room_id, before, model = 'gpt-5.4-nano') {
  const session = await (await fetch('/api/session')).json();
  if (!session.operator) throw Error('Operator session required');
  const response = await fetch('/api/admin/extraction-evaluation', {
    method: 'POST',
    headers: {'Content-Type': 'application/json', 'X-CSRF-Token': session.csrf},
    body: JSON.stringify({room_id, limit: 25, before, model})
  });
  if (!response.ok) throw Error('Evaluation HTTP ' + response.status);
  return response.json();
}
```

With all flags off, run `const baseline = await evaluateWindow(roomId)`. The result contains the actual count, ending sequence, per-window message IDs/revisions, input privacy exclusions, counts of rejected sensitive outputs and unsupported evidence, and accepted model items. It consumes extraction budget but never moves the cron cursor, publishes items or delivers recommendations. The operator endpoint allows six requests per hour per IP. Use the room and message IDs to inspect the originals.

For each sample, record the human label, whether ordinary/resolved chat was promoted, whether the cited words support both the summary and the unresolved task, and whether sensitive material was sent or generated. Review excluded windows alongside their original messages. The lexical privacy filter is conservative and cannot prove perfect semantic recall. Keep display off if privacy misses are found. Only if nano makes material attribution or extraction mistakes, run `await evaluateWindow(roomId, baseline.before, 'gpt-5.4-mini')`, check identical message IDs and revisions, and record both grades and incremental usage. Separately check Japanese/English translations for meaning and subject preservation.

### Seven-day review and report handling

```sql
SELECT environment,purpose,day,runs,attempts,successes,failures,skipped,unknown_usage,
       input_tokens,output_tokens,reserved_nusd/1e9 AS reserved_usd,
       estimated_nusd/1e9 AS estimated_known_usd,charged_nusd/1e9 AS budget_consumed_usd
FROM inference_days WHERE day BETWEEN :first_utc_date AND :last_utc_date
ORDER BY environment,purpose,day;

SELECT item_id, COUNT(*) AS reporters, MIN(created_at) AS first_report
FROM extraction_events WHERE action='report' GROUP BY item_id ORDER BY first_report;
```

Inspect flagged originals and contact requests as operator. After verifying a removal request, withdraw the precise item with the statement below and verify its detail no longer resolves. This retains suppression evidence and keeps operator removals distinct from author events.

```sql
UPDATE extracted_items SET state='withdrawn',withdrawn_at=unixepoch()*1000
WHERE id=:item AND room_id=:room AND main_id=:message AND state='available';
```

For a cohort of items first displayed within the same UTC interval, allow each item the same seven-day observation window. Divide distinct items with a report and distinct items with an author withdrawal (`withdraw` or `remove_source`) by the cohort size. Tabulate source-driven `invalidated_at` separately. For helpfulness, divide distinct attributed replies (`response` event subjects) confirmed by the primary author (`helpful` for the same item/subject) by distinct attributed replies within the observation window. Report counts alongside rates, especially zero denominators. Historical metrics for physically purged rooms/messages can be lost to foreign-key cascades. Take aggregate snapshots for longer-term analysis.

## Local verification and outstanding evidence

Both branches passed 57/57 tests, with zero failed or skipped, and completed `npm run build`. The public build/test ran from an isolated copy of its staged tree using local dependencies. Public local main commit: `f5b750e5346a`.

- Development and public source were tested with the repository suite, including Miniflare D1 migrations, mock OpenAI transport, browser sessions and public/authenticated MCP. The extraction suite covers leases, retries, reserved unknown usage, blocks, publication switches, private input/output, invented citations, concurrent edits, guest corrections, source withdrawal, legacy URLs, operator evaluation, scopes, opt-in, empty tags, timed-out polls and helpful feedback. Translation tests cover legacy consent, version races, cached translations and separate caps.
- Production build verification comprises TypeScript, Vite and Wrangler **dry-run**. The guarded retirement SQL also passed a standalone SQLite check for a mismatched room, successful withdrawal and idempotent retry. Local Chrome exercised Explore → AI topics → detail → original message and the primary-author controls at 390px and 1200px. Screenshots: [desktop feed](2026-12-05-request-extraction-screens/explore-1200.png), [desktop detail](2026-12-05-request-extraction-screens/detail-1200.png), [mobile feed](2026-12-05-request-extraction-screens/explore-390.png), [mobile detail](2026-12-05-request-extraction-screens/detail-390.png). Browser runs used only synthetic local records.
- The production sample, real model eligibility/quality, mini comparison if indicated, actual billing, legacy row identity, rollout and first-week measurements remain with Muse. Queue workers, recommendation webhook/poll wakeups, invite-only extraction and activity-derived tags are outside the initial release.
