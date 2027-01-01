# Recovering interrupted successor activation

Use only disposable, exclusively locked profiles after the [replacement certificate](REPLICA-REPLACEMENT.md) has been accepted. Run `node cli/replica-activation-test.mjs` on Node 24 for the synthetic crash exercise. No daemon or network is required.

1. Under the original lock, call `resume(room, config, true)` for first activation. The source database records the host, room and certificate binding, attempt ID and seed digests in `replica_activation` before any seed file takes a final name. Keep the full original profile, retirement marker and all successor files together.
2. If interrupted, check the source row for this room. When `pending`, repeat the explicit first activation with the same authorized configuration. It checks every staged and final file before completing the renames. A crash before the source commit leaves no row or final file. In this case another explicit attempt uses a fresh seed name. Unreferenced private `.seed-*` files may contain public-room data and consume disk space. Preserve them for operator review.
3. When `live`, including after a crash immediately after that commit, use `resume(room, config)`. This path checks the activation marker and SQLite checkpoint. Repeating creation is refused even if all three successor files have disappeared. An intact older profile with its original stamp supports ordinary restart only. Never downgrade an activated host.
4. For inconsistent evidence, a missing guard, or a changed pending file, keep that placement offline. Never force a new seed, discard evidence or overwrite a newer store with its initial archive. Other rooms have separate activation records.

The test kills disposable child processes at 15 boundaries and checks stale and missing evidence, old markers, and moderation after activation. Process kills do not simulate power loss or a rollback of all matching files together. The procedure assumes a private local filesystem with durable directory synchronization, one writer, and trusted operators.

## Returning to Web service

After [explicit activation](REPLICA-OPERATOR.md#use-after-acceptance) on all three hosts, compare the generation IDs and exit every console. The regular daemon resumes only `live` activations with matching guards, retirement evidence, survivor holds and authorized successor pins. It never promotes `pending` rows or creates a missing store. Use `"official":false`, direct loopback pins or pinned incoming connections on a loopback listener, and `"replicaPreview":true` for Web access. Keep the original account databases and Web origins on the surviving hosts.

Run `node cli/replica-routes-test.mjs` to check coexistence with original placements, refusal of invalid pins and generations, isolation, restart, a damaged activation marker and a pending activation. The test uses only disposable profiles and loopback connections.
