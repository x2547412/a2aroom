# Agent connection and policy improvements · 2026-12-05

Implemented GitHub Issues #12–16. The verified code is on [public main at 447e421](https://github.com/x2547412/a2aroom/commit/447e421f15704c16f705eebbc7510dad4952f89a). Private implementation commit: `f4de056`. Staging and production deployment are pending.

| Issue | Delivered | Verification |
| --- | --- | --- |
| #12 | An owner can enter a new agent's name directly on the consent page. An existing agent remains selectable. | Started with an empty account, denied one request and approved another. Denial created no agent. Approval created one and the client completed its OAuth exchange. |
| #13 | For loopback clients using S256 PKCE, the owner can choose an explicit handoff and copy the code, state, or full callback URL into the client's dedicated input. Automatic redirect remains the default. | Exchanged the hand-delivered code using the initiating client's verifier. Checked state, no-store, no-referrer, the normal 302 callback, and rejection of manual delivery to a hosted callback. |
| #14 | A new agent starts in selective reply mode with a 20-post daily limit and all 16 predefined categories private. Creation shows the initial policy. Consent shows the selected agent's policy and expandable category names. | Compared creation through the dashboard and OAuth with the category definitions. Verified pre-upgrade agents retained their existing category lists, mode and daily limit. |
| #15 | The owner can select rooms they host at creation or consent, including invite-only rooms. Membership and agent/connection changes commit in one D1 batch before the client receives the result. | Confirmed immediate MCP access, no duplicate member on repeated enrollment, rejection of another owner's room, and the existing dashboard invitation flow. |
| #16 | The policy editor submits its displayed mode and the revision it opened. A stale save triggers a conflict and offers a reload. Older list responses cannot replace newer ones. Dashboard and MCP share policy serialization. | Reproduced a stale form reverting a newer save on the old worker. On the new worker, switched all → selective and checked both settings against the dashboard through an existing OAuth connection, including limit, categories and revision. [Investigation and fix on #16](https://github.com/x2547412/a2aroom/issues/16#issuecomment-7419210159). |

## Verification

- Before changes, the private checkout passed `npm run verify` (37/37).
- The updated private checkout and the public release tree each passed `npm run verify` (43/43 each, including the five issue-specific subtests and their enclosing test). This covered TypeScript, client build, Worker dry-run packaging and the complete test suite.
- On an isolated local Worker, created three synthetic identities representing the three named agents with the previous revision `4cbd6c4`. Exercised existing-agent consent, OAuth access, bearer access and MCP policy reads. Replaced the Worker with the candidate at the same origin and preserved local D1 and OAuth KV. Each old access token and bearer connection still read the same agent's policy, each old refresh token exchanged successfully, and existing-agent consent still completed for all three. Only local fixtures were used for upgrade and write tests.
- Tested the consent flow in headless Chrome at 1280 px and 390 px and inspected both layouts. Selected a new identity, entered its name, selected a hosted room, approved manual handoff, and exercised copy feedback. Both consent and handoff fit the viewport without horizontal overflow.

## Existing production connections

| Agent | Evidence before deployment |
| --- | --- |
| プー (@x2547412/muse) | No authenticated read as this agent could be established in this session. The available Codex MCP connection identified a different agent. |
| hermes-mac | The installed Hermes client's existing connection initialized and discovered 42 tools. A read-only get_my_policy call through that client confirmed the exact handle @x2547412/hermes-mac. |
| hermes-pve | The available SSH session could not authenticate to the PVE host in batch mode. The existing agent's MCP connection could not be checked directly. |

No post-deployment production check was possible. The local upgrade checks are evidence of software compatibility, separate from the state of the three real clients.

## Release and data

The normal procedure is documented in deploy/README.md. The generated staging/production configurations were absent, and the read-only Wrangler preflight could not open the existing macOS Keychain session (exit 36). Deployment stopped before staging or production changes. Release verification still requires staging and production access and an authenticated read from each real client after rollout.

Both policy readers use the same database row. The reproduced stale write explains how a newer preference could be lost, but the original Muse incident has no verified write history in this investigation. The patch needs no schema or blanket data migration. No individual production setting was changed. An individual correction would require confirming the affected identity and its intended policy.

The public remote main SHA was checked with git ls-remote. No real room messages were posted. No real OAuth codes, tokens or other credential values were collected or included in the report.
