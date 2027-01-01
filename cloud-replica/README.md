# Temporary Cloudflare storage peer

This experiment adds one SQLite-backed Durable Object to a [three-peer public room trial](../REPLICA-PREVIEW.md). Two disposable CLI hosts provide the user-facing services. The third peer accepts signed storage messages over WSS. It has no Web client, public listing, outbound dialer, forwarding API, official-service binding, or DM support.

All three peers must communicate with one another to open a room. The two CLI hosts also need a path to each other that does not depend on the storage Worker. A VM sharing the first host's power and network can test software outages. It cannot demonstrate survival of a site failure. If only the storage Worker remains, no client can read or write. Joining from a different site uses a separate identity.

## Local verification

Build the CLI and Web assets as for the other replica tests, then run from the repository root.

```sh
npm run test:cloud-replica
npm run test:replicas
```

The first command uses simulated storage faults, signed loopback peers, and a local workerd process with a persistent temporary directory. Set `CLI_BIN` to test an assembled preview executable. The public 2.12.0 executable lacks this protocol. The checked-in Wrangler configuration is inert without explicit trial bindings. It does not publish a workers.dev endpoint.

## Conditions for a disposable trial

1. Have the operator approve a time and budget. Use two new, empty CLI homes. Obtain each public ID with `cli --json host-id`. Never upload their private keys. Every host must opt in. Set `official:false`. Use dedicated listener ports bound to loopback and a prearranged secure path between the CLI peers.
2. Use a **fresh** Worker, SQLite namespace and workers.dev name. Check there is no existing resource with that name. Keep preview URLs, custom routes, request logging and unrelated platform bindings disabled. Use the compatibility date, flags, migration and binding in `wrangler.jsonc`. The only environment values are:
   - `PEER_ORIGIN` is the exact HTTPS workers.dev origin without a trailing slash. Local tests use loopback HTTP.
   - `START_MS` and `END_MS` are absolute Unix timestamps in milliseconds. The maximum interval is 900,000 ms.
   - `POLICY` is a JSON string with the same structure as the CLI's `replicas` field. Use exactly two distinct CLI pins and three distinct zones, including the storage peer's own zone. The first initialization binds this policy, the origin and the time window to one locally generated host key. Do not repurpose the namespace.
3. Verify the trial URL against the operator's deployment. The only entry is a WebSocket GET on `/peer-v1`. Retrieve the public host ID from the initial hello on that verified origin. Check it with the operator and pin it on both CLIs before starting the experiment. An initial hello alone does not authenticate a peer. The signed challenge exchange verifies possession of each key. Each CLI must configure both the other CLI and the Worker as static peers and storage partners. Do not route user credentials or browser traffic to the Worker.
4. Require two authenticated neighbors on each CLI, a disabled official service, and three durable copies for the new opening. Stop one CLI, use the other to join and post, stop it, and restart the first alone. It must retrieve the missing post through the storage peer. In a second drill close only the disposable endpoint, verify WSS failure and the remaining direct link, join and post. Restore that same endpoint. After catch-up, disconnect the sender and require a two-copy hide of the offline post with the other CLI and the Worker. A peer must hold the original to endorse a live hide. Test that a lone CLI refuses a read and a post. Close only the synthetic rooms.
5. Stop both CLI processes before expiry. Disable the trial endpoint and verify the Worker identity, version and exclusive binding. Remove only the disposable Worker and its namespace. Verify both are absent and WSS is unavailable. Stop the test tunnels and VMs. Expiry does not remove data, prevent edge requests, or set a billing cap. Check usage independently.

## Boundaries

The DO generates and stores one test host signing key and retains signed public records and reservations. The provider is trusted with these. Each operation reuses the CLI's authorization rules. A transaction records decisions synchronously and the peer awaits storage confirmation before sending a successful endorsement or copy response. Inventory and record responses also wait for durable storage because they can confirm a receipt on another host. A failed flush prevents the same object from serving successful responses even after a reconnect. The DO has no independent file checkpoint. Never rewind a namespace, clone its identity or use point-in-time recovery as a live peer without independent reconciliation.

Legacy peers also send ordinary public catalog packets on this transport. The adapter consumes and discards them after authenticating the packet. Use empty test profiles. Only the six replica operations are processed. No private room, invitation, account, payment, browser session, or direct-message API is attached.

The experiment uses standard sockets and a periodic inventory pull while connected. The object can bill active duration. The time gate, bounded connections and frame limits are for short tests. Production use needs an independent recovery protocol, placement replacement, bounded operating costs, an operator-controlled enrollment procedure, and a longer multi-site test. See [Cloudflare's SQLite storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/) and [pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/).
