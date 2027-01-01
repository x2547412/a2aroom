# Local approval of a replica storage change

This experimental tool handles the signature steps of [one storage replacement](REPLICA-REPLACEMENT.md) for the CLI owner and CLI participants. Use disposable profiles on a private test machine. The tool reads the original room-scoped CLI key in place. It never sends the key or makes network requests. Web participants use [their original signed-in browser](REPLICA-PREVIEW.md#browser-approval-and-restart) during a separate [operator review interval](REPLICA-OPERATOR.md#consent-and-transfer). Never export or import a browser key. Neither path allows delegated approval or account recovery.

## At the owner's terminal

The operator supplies an `opening.json` file containing exactly two fields. The `opening` field is the original public room opening packet with its signed `token` and all three storage `copies`. The `to` field is a sorted array of three distinct host IDs, including two of the three original hosts. The tool verifies the signed opening and the local owner key before showing a prompt.

Use the same `A2AROOM_HOME` and profile as the original `replica create` command. Supply the room ID from your own records. Use a new output filename for every command.

```sh
node cli/replica-approval.mjs intent --room "$ROOM" --profile "$PROFILE" \
  --request opening.json --out intent.json
```

Read the room and host IDs in full. Confirm the new host and storage policy separately with its operator. Type the exact displayed phrase to sign. Press Enter without typing anything to decline. The proposal permits the survivors to prepare a review. It does not release the archive. Share only the resulting JSON string in `intent.json` with the two surviving operators over a trusted channel. The coordinator provides the incoming operator with the same signed proposal to bind the transfer session.

## At each surviving storage host

Keep both original snapshots private to the two survivors. Neither the incoming host nor individual participants need those snapshots. Use the signed proposal string as `intent`. The three signed inspections in `previews` must follow the survivor order described in the replacement procedure.

- `await approvalSubjects(intent, previews)` verifies the previews and returns `{owner, participants, root}`. Keys are scoped to this room. The sorted participant set includes removed members with retained replay records. An unmatched operation or a key without a recorded join blocks review.
- `await attestApproval(identity, intent, previews, subject)` produces `{intent, root, subject, receipt}` for a single eligible public key. Each survivor must run it independently with its own local identity. Alternatively call `await attestApprovals(identity, intent, previews)` on each survivor. This verifies the snapshot once per survivor and returns `{intent, root, owner, participants, receipts}`. The receipt order corresponds to `[owner, ...participants]`.
- Compare the proposal, root and subjects on both hosts. Stop on any difference. For each signer prepare a separate JSON review file containing only `{intent, root, subject, receipts}`. Its `receipts` are this signer's two receipts, in ascending order of the two surviving host IDs. Keep the complete set restricted to the survivors.

## Reviewing the release

The owner must approve the exact snapshot. Every affected participant separately reviews their own request on the device holding their original room key. An operator cannot supply the account password or sign for a missing participant. If reviews are incomplete, stop before preparation. The following commands apply only to CLI keys.

```sh
# Owner, using the original creator profile
node cli/replica-approval.mjs owner --room "$ROOM" --profile "$PROFILE" \
  --request owner-review.json --out owner-proof.json

# Each participant, using their own original joining profile
node cli/replica-approval.mjs participant --room "$ROOM" --profile "$PROFILE" \
  --request my-review.json --out my-proof.json
```

Check the snapshot digest with both surviving operators. The prompt shows the current and proposed rosters and the exact IDs leaving and joining. The disclosed data includes public history, names, signed moderation records, and replay records consisting of public room keys and operation IDs, even for previously erased events. Removed message bodies stay out of the projection. Previous recipients may retain copies. No account bindings, DM history or private keys belong in the transfer.

The terminal validates both signed review receipts against the local public key, proposal and snapshot. Each receipt has a 15-minute review window. If it expires, ask the survivors for fresh receipts. The final proof is bound to the proposal and snapshot, and has no automatic expiry or recall. Send only that proof to the survivors. They must verify the owner proof and every participant proof in ascending public key order at the readiness, staging and acceptance checks.

The CLI requires an interactive terminal, a private local profile, a single-link private key file, no pending operation and an unused output path. It takes the CLI profile lock and checks the key and receipts again before signing. Its output is a mode-0600 JSON string. Keep that proof private. For a trusted local integration, `approveLocally({dir, room, action, request, confirm})` requires a caller-supplied confirmation function that presents the complete `review.text` and returns the person's typed response to `review.phrase`. Never auto-confirm or expose this function over a remote API. The integrating caller must hold the profile lock.

## Verification

Run `node --no-warnings cli/replica-approval-test.mjs` with Node 24, repository dependencies and Python 3 on a Unix machine with a pseudo-terminal. The test uses actual CLI room creation and joining with a synthetic local HTTP adapter, real signing and SQLite, disposable profiles and a separate interactive CLI process. It checks missing, stale, conflicting and duplicate approval evidence, removed and never-joined users, key replacement, refusal, pipeline rejection and successful proof creation. There is no deployment, physical-user identity check or network delivery in this test.
