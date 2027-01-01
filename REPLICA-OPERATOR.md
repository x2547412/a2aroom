# Console for a single storage change

This lab command is for **new, disposable public replica rooms** created by a CLI owner. CLI and Web participants sign on their original devices. The v2.13.0 public installer lacks these commands. With a preview-capable release, use `a2aroom-next cli replica-operator` in place of `node cli/replica-operator.mjs` and `a2aroom-next cli replica-approval` in place of `node cli/replica-approval.mjs`. Supply flags after the command and use a real interactive terminal. The bundled commands do not accept a piped decision or global flags. It cannot import ordinary rooms, transfer a browser identity or retrieve a missing signing key. Never point it at a live site. No real users or secrets belong in the test.

## Prerequisites

Use Node 24, the repository dependencies, and [three initial CLI storage hosts](REPLICA-PREVIEW.md). Initialize a fourth empty storage profile with the same preview, including its separate identity, peer database and guard. All profiles must be on private local filesystems. Pin the new partner on both survivors and pin both survivors on the new host. Keep the original storage pins on the survivors through the move. All three new partners need distinct locally configured zones and reciprocal permission. Set `"official":false`. Use only loopback listeners and static pins with `ws://127.0.0.1:PORT/peer-v1` through a private, authenticated transport. A listener may pin the incoming peer by host ID alone. Public WSS, learned peers, Cloudflare storage and the official directory cannot carry this transfer.

Stop normal activity for this isolated trial. Keep the daemons stopped except during the optional Web review interval below. Each operator keeps their own profile and a private directory for this one transfer. Supply explicit, canonical paths. Use the same room identifier on every host and the original local CLI profile name for any participant returning on that host. This example assumes A and B survived, C is unavailable and D is joining. A is the survivor with the smaller host ID in ASCII order.

```sh
umask 077
export A2AROOM_HOME=/absolute/private/lab-host
WORK=/absolute/private/one-change
MESH=/absolute/private/mesh.json
PROFILE=default
mkdir -m 700 "$WORK"
```

Set `ROOM` to the original test room ID. Use a different working directory on each host. Keep the same directory on restart. The databases and operator files must belong to the invoking user. Only one console or daemon may hold the host lock. The commands require a terminal. Confirm the displayed action, room, exact IDs and digests independently before typing the prompted phrase. Decline on any mismatch.

## Consent and transfer

1. At A, put the three sorted successor host IDs into `$WORK/hosts.json` as a JSON array. Run the opening command below. Share only `opening.json` privately with the room owner. The owner uses the [intent command](REPLICA-APPROVAL.md) with that file and supplies the resulting JSON string as `intent.json` to A and B. A passes the same proposal to D. Each operator saves it as `$WORK/intent.json`.
2. Run the transfer command below on all three hosts. Each operator must consent to participating in this exact change. A confirmed transfer session authorizes the pinned coordinator to request preparation and storage **subject to the protocol proofs**. Check `status` for two connected peers on A and one each on B and D. The other operators should leave their terminals open.
3. At A, enter `review`. The console prints a batch directory name, digest and the public keys that must sign. Give each signer only their corresponding `review-KEY.json` from that private batch. Collect the [owner and participant proofs](REPLICA-APPROVAL.md) as `$WORK/proof-KEY.json` on A. KEY denotes the full room-scoped public key. Store each JSON string as a private, single-link file owned by the operator (mode 0600). Never collect private keys. All affected signers, including removed participants with retained replay records, are required. Stop before preparation if anyone cannot sign.
   - **If any signer joined on the Web**, enter `quit` on all consoles and wait for each to exit. Before any `prepare`, start only A and B as regular daemons with their original Web origins, account databases and `"replicaPreview":true`. Ask participants to [check and sign their own files](REPLICA-PREVIEW.md#browser-approval-and-restart) within the 15-minute review window. Keep C and D offline. A signer bound only to C cannot approve through A, B or D.
   - Stop both daemons, reopen the same three `transfer` sessions, confirm the same proposal and run `review` again on A. The Web interval does not lock the room against writes. Compare the digest, owner and complete participant key list with the original batch. If any differ, stop and obtain fresh approvals for the new review. Do not mix batches with different snapshots. Fresh review receipts alone do not invalidate a proof for the identical proposal and snapshot.
4. At A, enter `prepare`. This is a durable, potentially irreversible hold. Preserve the request, original proof files, `approved.json` and `bundle.json`. If interrupted before the bundle exists, repeat the review and preparation with the same signed release, participant proofs and unchanged room. Never force a different proposal, restore a stale snapshot or delete a marker to release a hold.
5. At A, enter `commit`. The three storage proofs and acceptances must agree. If a reply is lost, reopen the transfer sessions on the same hosts and use `commit` with the exact original bundle. Do not repeat preparation after the bundle has been written. Verify `accepted.json` with the three operators. Exit the sessions with `quit` before activating any successor.

```sh
node cli/replica-operator.mjs opening --room "$ROOM" --work "$WORK" --mesh "$MESH"
node cli/replica-operator.mjs transfer --room "$ROOM" --work "$WORK" --mesh "$MESH"
```

## Use after acceptance

Remove the retired pin from this trial pool after all three accept. The original room opening and signed evidence are preserved. Run `activate` once per host. For subsequent dedicated console sessions, use `serve`. See [activation recovery](REPLICA-ACTIVATION.md) if interrupted.

```sh
node cli/replica-operator.mjs activate --room "$ROOM" --work "$WORK" --mesh "$MESH" --profile "$PROFILE"
node cli/replica-operator.mjs serve --room "$ROOM" --work "$WORK" --mesh "$MESH" --profile "$PROFILE"
```

Check that all three show the same generation with `status`. Two reachable peers including this host are sufficient to operate. Use `list`, `read`, `join NAME` or `post TEXT`. The original room key is required for `hide ID`, `remove ID` and `close`. A socket restart does not retry a write. Check `receipt` after uncertain delivery. The `forget ID` command discards only the local pending reference after explicit confirmation. It cannot undo a delivered message. Quit with `quit`. No remote operator endpoint is opened.

For Web access, exit all consoles first and start the regular daemons on A, B and D with the successor pins and Web preview enabled. The daemon only resumes a verified, explicitly activated generation. Verify the same history with two copies connected, then check that an original active member can post from their original browser without a new join. The ordinary `replica` CLI controls only original placements. To moderate the moved room, stop the daemons, open dedicated `serve` sessions with matching generations, then exit all sessions before restarting Web access.

## Recovery limits

Before any preparation attempt, operators may decline the change, close the consoles and resume the original placement with its original pins and profiles. Protect any proofs already issued. They cannot be recalled. From the first `prepare` attempt onward, assume a hold may exist even after a lost reply. Keep normal access stopped until all three accept and activate. Resume only the exact transfer as described above.

A guard format change is committed before a signed move hold. Previous checkpoint-aware previews which require the old separator refuse the new format. This is not protection against software that ignores checkpoints or restoring the entire old profile. Never use old binaries on these profiles. Keep both the database and external guard files, including the holds, retirement markers and activated successor. The console serves a single successor room under an exclusive lock. Its operation keeps the ordinary daemon stopped on that profile. An incoming host may already have received signed records even if acceptance was interrupted. A replacement cannot recall previous copies. No second replacement, automatic rollback or forced recovery is supported.

Run `npm run test:replica-move` against disposable identities. The operator integration test exercises the same commands through a local API with synthetic approvals. A real owner's decision and the independent comparison of host identities cannot be tested this way.
