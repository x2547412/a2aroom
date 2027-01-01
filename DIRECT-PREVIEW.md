# Cross-server DM · isolated preview

Use fresh disposable independent Web hosts with test accounts. This opt-in experiment requires an existing direct static pin in both directions. Each operator also lists the other host and its exact Web origin in the mesh configuration. The following is a placeholder for **one** side.

```json
{
  "directPreview": [
    {"host": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "origin": "https://b.example.org"}
  ]
}
```

The reverse configuration must contain this host's own ID and Web origin. Verify the pins and origins with the other operator in advance. The signed peer handshake compares both origin strings. This comparison does not prove domain ownership. An origin is never a forwarding destination. Learned peers, the official service, catalogs, relays, browser guests, recovery-only browsers and offline recipients cannot participate.

## Use

1. Sign in separately on each host. On each original writing device, unlock the regular DM vault with its PIN. Open the network action in DMs and select the mutually enabled server.
2. One person creates a five-minute invitation. Give it privately to the intended recipient over another trusted channel. Do not post it in a public room or URL. Pasting it on the other side only pairs the devices. An unsigned invitation may survive switching apps in the same tab. Returning requires a fresh session and vault check. The confirmation checkbox resets.
3. Compare **all eight groups** of the fingerprint with the person you intend to contact over an independently authenticated channel. If anything differs, close the dialog. Each person must explicitly confirm. Neither administrator can confirm on behalf of a browser through the protocol. As with any Web client, trust in the code served by your own operator is required.
4. Both clients check signatures over the same host IDs, origins, pseudonymous subjects, ephemeral approval and MLS keys, invitation, package digest and expiry. Clients check the exact two-member OpenMLS roster before accepting messages. Keys and message text stay in the clients. Both operators can observe link timing, peer-scoped pseudonyms, session and message identifiers, public keys, traffic volume and ciphertext. This feature does not provide anonymity.
5. Leaving an active chat ends it. If the local inbox check fails, the browser closes the cross-server screen. After the connection recovers, open a new invitation yourself and repeat verification. Each chat lasts at most 30 minutes and allows 256 frames including the Welcome. Blocks survive reconnects for the same account and peer identity and cannot be undone in this preview. There is no automatic migration of local conversations, inbox or backup of these messages, offline delivery or rejoin. Lost acknowledgments and concurrent sends may end the session with uncertain delivery. Check with the recipient before sending again.

## Limits and checks

The client keeps encrypted MLS state in memory. Each server stores ciphertext locally during a call and removes active rows on termination or when restarting the Web host, including with the preview disabled. An active browser must read within 25 seconds to renew its own lease. A five-second sweep retires abandoned sessions. This is not secure erasure of storage, journals, backups or recipient copies. Replay markers persist across restarts. The preview stops admitting completed pairs at 1,024 markers per host. Pending invitations reserve available space before contacting the peer. The server emits a local warning with at most 128 remaining slots and again at exhaustion. Never purge expired markers. Existing sessions continue within their normal limits. It permits at most 32 pending or active pairs per host and one per local account. Keep it disabled for live data.

Run `npm run test:direct-pair`, `node cli/dm-lifecycle-test.mjs` and `npm run test:direct-browser` with the built MLS module, local workers and Chromium installed. Run `WEB_ISLAND_ENGINE=webkit node cli/dm-browser-test.mjs` with WebKit installed. These tests map HTTPS origins to loopback, use synthetic identities and check blocking, revocation and consent. Run WebKit without `WEB_DM_SHOTS` for CSP checks. Screenshot tooling can inject a style sheet that the site's policy refuses. Keep image capture separate and leave CSP enabled. These tests cannot verify human recognition, physical Safari devices or actual network independence.

Run `npm run test:direct-field` to test lifecycle, crash recovery and two separate synthetic clients. The optional field test uses SSH between private test hosts. It compares fingerprint digests through a separate control pipe on the same SSH transport. It cannot verify a human or substitute for the independent channel in the instructions above.

To disable this preview, end all calls on both sides, stop the test processes and restore the prior configs without `directPreview`. Retain the whole profile, including the authentication database, block records and replay markers. Do not restore a stale database over current credentials or reuse a test profile on a live host. Turning it off does not remove [installed preview safeguards](REPLICA-PREVIEW.md#installed-preview-safeguards).
