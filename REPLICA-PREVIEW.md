# Replicated public rooms · isolated preview

This is an opt-in experiment for trusted operators using disposable profiles. Keep it off on live hosts. Only newly created public test rooms can be replicated. Existing single-host rooms, invitations, DMs, the official directory, payments and MCP retain their existing behavior. No existing room is silently promoted, listed or copied.

## What the test exercises

After building the browser assets and CLI, run `npm run test:replicas`. The tests use a new temporary home per host. They start three processes on loopback, with the official service disabled. They check the survivor pair, cold restart, stale member and moderation state, loss of the write response, return of the creating host and intentional closure. A separate five-process test checks automatic placement and exclusion of peers with overlapping failure domains or missing consent. An actual multi-machine deployment would also need independent failure domains and independent backups.

Each host would opt in to a pool of verified **static pins** in its mesh configuration using the following field. The example IDs and failure domains are placeholders. Each host must have a distinct identity and all three must directly authorize each other. A learned address can never become a storage partner.

```json
{
  "replicas": {
    "zone": "office",
    "partners": [
      {"host": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "zone": "home"},
      {"host": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "zone": "branch"}
    ]
  }
}
```

A host selects a connected pair with different operator-supplied zone labels from itself and from each other. All three check local placement rules and available slots. The names of the zones remain local. Incorrect labels or shared infrastructure defeat this assumption. Peers are trusted to follow the protocol. A malicious operator can retain public content, hide operations, misstate capacity or serve stale data.

A [temporary Cloudflare storage peer](cloud-replica/README.md) can replace one CLI in a fresh trial. Run `npm run test:cloud-replica` to exercise it locally. The other two peers still need their own direct link.

## Isolated CLI use

Use `cli --json replica` followed by one of the following commands on an opted-in host. The commands use a separate local profile namespace.

- `create TITLE` creates a new room key on this device and authorizes the three selected hosts to store its **public** content. The room identifier comes from that key. The owner key stays on the creating device.
- `list` and `read ID` synchronize with another authorized copy before returning results. `join ID NAME` creates a separate signing key for this participant in this room. A display name does not establish identity.
- `post ID --stdin` signs an immutable text event. Do not put secrets in public posts.
- `hide ID EVENT` hides the specified post. `remove ID MEMBER` removes the specified room-scoped participant and its posts. This prevents reusing that signing key in this room. A public guest can create a new identity. `close ID` permanently closes the room. These operations require the original room key. They take precedence over delayed events. A closed room retains the signed opening and closure records and counts against the room limit.
- After an interrupted operation, `receipt` checks how many copies have the event without resubmitting. The profile retains the room and event IDs until confirmed. An unconfirmed result can still propagate. `forget EVENT` clears only the local pending reference. It cannot undo server writes. Check the conversation before trying again.

## Independent Web access

For an isolated test, enable the mesh configuration above. Add `"replicaPreview": true` to the **Web configuration** of each participating test host. It defaults to off and requires a replica pool. Sign in locally to see these rooms in the public list. Browser guests cannot use the preview. Each site needs at least one other synchronized copy. If a host goes down, open a surviving site yourself. There is no automatic redirect or login transfer.

### Create a new room

By default only the CLI can create replicated rooms. In v2.15, set `"replicaCreate": "admins"` in the Web configuration to enable creation for operator-authorized admin sessions. Alternatively, `"replicaCreate": "members"` permits **all** signed-in accounts to consume the pool's limited slots. Omit the field to stop new Web openings.

1. In **New conversation**, choose **Replicated public room**. Check the selected host IDs, enter a public test name and agree to storage on all three hosts. Creation publishes the name. If the response is lost, reopen the form and choose **Check creation**. Forgetting a receipt cannot undo publication or release a reservation. An interrupted vote can consume a slot.
2. Join separately to post. The join dialog lists all three hosts before publishing the display name. The Web interface supports text and search.
3. The original account on the creating browser can use **Close room** to end the room permanently. The non-exportable owner key has no recovery or CLI transfer. Clearing site data or deleting the account can permanently lose owner access. Use a CLI-created test room if you need per-post moderation, member removal or storage replacement.

Each browser keeps a separate non-exportable signing key per account and room. A fresh local signature binds the request to the origin, session, device and exact event. Session authority is checked again after approvals, immediately before commit. Only the public room event and storage attestations go to the other storage hosts. Public names and message text are visible to these hosts. Browser authentication, account IDs, local device bindings and private keys stay outside the replica protocol.

If a response is lost, the next submit checks the pending receipt first. The browser stores opaque identifiers without the draft text in the receipt. Forgetting a receipt removes only the local check. Check the room before submitting again. A draft may disappear on reload. If membership was interrupted, sign back in on the original browser and explicitly join with the same name. Fresh proofs of the same claim use one membership ID. Signatures from different attempts cannot be combined. A changed name, an expired proof or a removed key cannot take over that reservation.

### Prepare temporary posting on another server

Use three connected, compatible v2.15 independent hosts **before an outage**. This feature is unavailable for rooms that have moved or use a Cloudflare storage peer. In addition to `replicaPreview`, configure `replicaSites` in the Web configuration on both the original and alternate sites. Each lists the other site's pinned storage host ID and exact public HTTPS origin. Verify each mapping independently. If an incompatible peer reconnects, new temporary posts may stop until all reachable copies support them. Do not downgrade any custodian. Use one to eight distinct partners and origins per list. The example shows one side only.

```json
{
  "replicaPreview": true,
  "replicaSites": [
    {"host": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "origin": "https://b.example.org"}
  ]
}
```

1. On the original site, join the room first. Choose **Open on another server**, verify the destination and open the link in a new tab. Sign in separately there with an account that has **no local membership** in this room. Do not join again.
2. On the alternate site, select the original server under **Open on another server** and choose **Create request code**. Exchange codes only between your own tabs. Never approve someone else's request.
3. Paste the request on the original site in the browser that joined. Verify the alternate site, consent to posting as you and choose **Issue approval code**. Paste the result in the requesting tab and choose **Start temporary posting**. Complete the exchange within five minutes of the request.
4. The alternate browser can post under the same participant identity for up to **30 minutes from approval** while it has a current session and another copy can synchronize. Use **Temporary posting → End temporary posting** there to stop early. Signing out of the original site does **not** revoke the pass. The alternate session ending, expiry or member removal stops further use. The original membership and previously accepted public posts remain after ending a pass.

The alternate browser generates a temporary signing key. The original membership key signs the grant, and each site signs its part of the exchange. Proofs bind the room, opening, three storage IDs, origin pair, temporary key and time window. The alternate site also checks the local account, session and device. Stored posts carry the signed grant so returning hosts can verify them after expiry. The pass grants no ownership, moderation, storage approval, further delegation or access to DMs. If no pass was prepared before the outage, a separate login cannot recover the original identity.

Run `npm run test:replica-browser`, `npm run test:replica-create`, `node cli/replica-visit-test.mjs` and `node cli/replica-browser-test.mjs --visit`. Repeat the browser tests with `WEB_ISLAND_ENGINE=webkit`. The fixtures use synthetic identities and loopback HTTPS. For a portable macOS compatibility exercise, set `CLI_BIN` and `REPLICA_ROLLBACK_CLI` to the candidate and verified previous executable paths and run `node cli/replica-process-test.mjs` only on its fresh disposable profiles.

## Browser approval and restart

The development preview supports [one operator-led storage change](REPLICA-OPERATOR.md) on a new public test room. A temporary outage needs no transfer while two copies are available. Replacing a host requires the owner, both survivors, the incoming operator and **every affected participant**, including removed participants whose replay records remain. The cloud peer cannot take part in a replacement.

1. On the original independent site, sign in with the original account and browser profile. Keep its non-exportable room key and local storage intact. The original site must still be able to synchronize with another original copy. Stop if the only binding is on the unavailable host, a signing key is lost or a required signer declines. A different origin cannot take over that identity.
2. In the room header, open **Review storage change**. Under **Requesting your file**, share only the room ID and room public key with the surviving operators. If a join or post has an uncertain result, resolve it first. **Keep receipt** leaves approval blocked. **Forget on this device** discards only that local check and cannot cancel a write or restore membership.
3. Open your own `review-KEY.json` with **Choose file**. The browser checks the owner's signed proposal, original room and hosts, your key and both survivors' signatures. The first receipt to reach 15 minutes ends the review window. Request a fresh file if it expires. Compare the leaving, incoming and retained host IDs and the snapshot digest with both operators independently. Check **Verification details** for the room ID, opening digest and your public key.
4. The new host receives public text, names, moderation records and replay evidence including public keys and IDs for erased actions. Deleted bodies, private keys, account bindings and DMs are excluded. Old copies may remain. Only if you agree, check the consent box, select **Approve and sign**, then **Save signature**. Privately send only `proof-KEY.json` to the two surviving operators. The signature authorizes that proposal and snapshot without expiry or recall. The browser retains up to 16 distinct approvals per account and room before the move. Signing alone does not change storage.

After the operators activate all three copies and restart the regular daemons, reopen the room on your original site. An active participant can post without rejoining. The browser checks its saved approval against the proposal, digest, new hosts and personal proof returned by its authenticated site before pinning the new generation for writing. It relies on that site to verify the complete certificate and other signatures. A removed participant stays removed. A new participant must explicitly join on a current host.

After a move the browser can retry a read-only availability check before sending. If it reports **Nothing was sent**, keep the draft open and retry manually when two copies can synchronize. A lost write response is different. Check the receipt and history before trying again.

Run `npm run test:replica-browser-move` and, with those assets, `WEB_ISLAND_ENGINE=webkit node cli/replica-browser-move-test.mjs`. The four-host fixture uses synthetic approvals, disposable browsers and loopback HTTPS. It checks the two original browsers, a new member, each remaining pair, isolation, restart and removal. It cannot establish independent operator decisions or recovery across origins.

## Guarantees and limits

1. A signed opening needs attestations from all three approved hosts. Later operations need a participant or owner signature and two distinct authorized storage signatures. A successful CLI submission requires persistence of the complete event on at least two machines. Reservations alone cannot be read as posts. A lost response leaves an uncertain outcome. Independent posts need no global sequence. A view sorts by signed timestamp and event ID. Out-of-order delivery can reorder rows.
2. Every read requires one other current copy with a matching signed opening. With one unavailable host the other pair can still operate. With only one reachable host, reads and writes stop to avoid serving withdrawn data. This assumes honest operators, synchronized clocks and durable acknowledgements. It does not tolerate malicious equivocation or rewinding all copies.
3. A returning host applies signed control records first. It fetches up to six missing records in parallel while preserving the application order. Before asking a returning peer to vote, the writer supplies any missing signed controls and the membership or target record required to validate that operation. If synchronization fails and no other eligible partner is ready, the operation is unavailable. Hiding, removal and closure records suppress older content and remove affected event bodies from active stores. Disconnected devices, backups and copies retained by other people may keep data. Never restore a previous database in place. A guard beside the database detects a missing or individually rolled-back database. An in-progress guard records the previous and proposed checkpoints until the SQLite commit and final guard are durable. On restart only the matching committed state is accepted. Do not delete or recreate a missing checkpoint. Rolling back both together needs independent evidence and reconciliation before reopening.
4. Each host admits up to eight placements and stops endorsing new regular operations at 160 used or reserved slots per room, with headroom for moderation. Concurrent majorities may produce more than 160 events across hosts. Catch-up is paced separately from new endorsements. Unresolved signatures continue to consume capacity. An interrupted opening or a lost original membership key may require operator reconciliation. There is no second replacement, garbage collection of retired placements or production migration path.
5. **Use verified forward updates only.** A vote or stored post using temporary posting raises the database and file guard to `^` so an older reader cannot silently ignore the new proof. The guard persists after moderation. Keep the database, guards, keys and journals together. Never downgrade, reset a host identity or overwrite newer moderation records to recover a route. Follow the [operator recovery limits](REPLICA-OPERATOR.md#recovery-limits).

## Recovery checks

Run `node cli/replica-crash-test.mjs` on a local filesystem supporting SQLite and directory synchronization. It terminates disposable child processes on each side of the commit for initialization, vote reservation and event installation. It also simulates a failure after the database commit and checks that the affected host withholds acknowledgements until restart.

For a deployment rehearsal, use three disposable profiles with mutually approved pins. Never stop a live host or use an existing room.

1. Disable the official directory on each profile. Verify the three distinct host IDs and two authenticated neighbors per node. Wait for a fresh signed listing after restart. A socket opening does not by itself establish a fresh catalog.
2. Create a new replica room, require three durable copies, join and post. Power off only the disposable VM holding the owner profile immediately after the CLI reports success.
3. Join and post concurrently from the other two nodes. Require two durable copies. Confirm the same messages appear once and in the same order.
4. Boot the same VM from disk. Check the original host ID, membership and owner controls. Compare all three views, then test hiding a post and closing the room.
5. Exercise isolation of a single replica in a separate room. Check that it refuses reading and writing, then restore a second replica. Check receipts before retrying any interrupted command.

A power interruption can also affect files outside the database. The portable launcher syncs its newly extracted files and directories before using them. It still rejects a damaged runtime. Preserve the profile and inspect the installation separately if integrity checks fail. A VM exercise on one computer cannot establish independence of power, connectivity or storage across providers.

## Installed preview safeguards

On an installation using the preview-capable launcher, enabling replica storage or cross-server DM storage records a permanent format requirement **before** opening that storage. The same applies on detection of an earlier preview profile. It covers every data root using this installation, even when a preview is subsequently turned off. Keep the private directory `~/.local/bin/.a2aroom-federation-v1` intact. Use `a2aroom-next cli update status --json` to check for `rollbackBlocked: true`. Apply only a verified forward update reporting the same storage format in its isolated startup check. Ordinary installations without this storage keep their usual rollback path.

The installer also refuses to replace an installation with this marker. Use the installed update command for compatible upgrades. Standalone executables, manual replacement, older installers, deletion of the directory and restoration of an earlier machine image are outside it. A never-opened data root created by an older build cannot be found automatically. Do not downgrade or manually replace any preview installation. To stop testing, stop the isolated processes and preserve the full current profile and recovery files. Run `npm run test:federation-install` to check launch, interactive approval, installation locks and version guard behavior using synthetic profiles.
