# Cross-server DM · isolated preview

Use fresh disposable independent Web hosts with test accounts. This opt-in experiment requires an existing direct static pin in both directions. Each operator also lists the other host and its exact Web origin in the mesh configuration. The following is a placeholder for **one** side.

```json
{
  "directPreview": [
    {"host": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "origin": "https://b.example.org"}
  ]
}
```

The reverse configuration must contain this host's own ID and Web origin. Verify the pins and origins with the other operator in advance. The signed peer handshake compares both origin strings. This comparison does not prove domain ownership. An origin is never a forwarding destination. Learned peers, the official service, catalogs, relays, browser guests and recovery-only browsers cannot participate. Both people must be online to establish a chat.

The v2.15 independent **Web configuration** has two optional switches. Omit both for the original online-only, primary-device behavior.

- `"directPause": true` on **both** hosts offers a separate choice to receive encrypted messages during an explicit pause.
- `"directLinked": true` on a host lets a fully linked writing device on that host start a **new** pairing. Sign in to the same local account, unlock its vault with the PIN and complete device linking through an accepted local DM. Merely restoring a read-only archive is insufficient. End the earlier chat first. Repeat the invitation, fingerprint comparison and consent on the new device. It cannot take over another device's chat or recover its cross-server history.

## Use

1. Sign in separately on each host. On each authorized writing device, unlock the regular DM vault with its PIN. Open **Cross-server DM** in DMs and select the mutually enabled server.
2. One person creates a five-minute invitation. Give it privately to the intended recipient over another trusted channel. Do not post it in a public room or URL. Pasting it on the other side only pairs the devices. An unsigned invitation may survive switching apps in the same tab. Returning requires a fresh session and vault check. The confirmation checkbox resets.
3. Compare **all eight groups** of the fingerprint with the person you intend to contact over an independently authenticated channel. If anything differs, close the dialog. Each person must explicitly confirm. Neither administrator can confirm on behalf of a browser through the protocol. As with any Web client, trust in the code served by your own operator is required.
4. Both clients check signatures over the same host IDs, origins, pseudonymous subjects, ephemeral approval and MLS keys, invitation, package digest and expiry. Clients check the exact two-member OpenMLS roster before accepting messages. Private keys and message text stay in the clients. Both operators can observe link timing, peer-scoped pseudonyms, session and message identifiers, public keys, traffic volume and ciphertext. This feature does not provide anonymity.
5. Leaving or hiding an active chat without pausing ends it. If the local inbox check fails, the browser closes the cross-server screen. After a session ends, use a new invitation and repeat verification. Each chat lasts at most 30 minutes after activation and allows 256 frames including the Welcome. Blocks survive reconnects for the same account and peer identity and cannot be undone in this preview. Lost acknowledgments and concurrent sends may end the session with uncertain delivery. Check with the recipient before sending again.

## Pause and resume

Both people must opt in **before** confirming the fingerprint. With an empty draft, select **Pause and receive offline** and wait for the inbox before going offline. The other person can keep sending while the receiving browser is offline. Each person must keep the chat active or explicitly pause it. **Both servers and their direct link must remain up.** Ending the chat, losing the link, restarting a server or revoking access can discard unread messages. A successful send does not prove that anyone read it.

Open **Cross-server DM** in the same browser profile, on the same origin and login session. Choose **Resume chat** before the displayed deadline, at most **30 minutes from invitation creation**. The browser proves it holds the original key and uses a single-use checkpoint. Reloading after a successful pause is supported. There is no automatic resume, offline sending, cross-device handoff or DM backup of this chat. **End chat** discards the paused session.

## Limits and checks

While active, the client keeps MLS state in memory and must read within 25 seconds to renew its lease. A five-second sweep retires abandoned sessions. An explicit pause stores encrypted state and non-exportable keys in browser storage, without writing plaintext messages there. A closed browser may retain that data beyond the server deadline. Each server stores ciphertext locally and removes active rows on termination or Web host restart, including with the preview disabled. Cleanup cannot guarantee physical erasure of storage, journals, backups or recipient copies.

Replay markers persist across restarts. Each host admits at most 32 pending or active pairs, one per local account, and 1,024 completed pairings over its lifetime. Pending invitations reserve available space. The server warns locally at 128 remaining slots and again at exhaustion. Never purge expired markers. Existing sessions continue within their normal limits. Keep this feature disabled for live data.

Run `npm run test:direct-pair`, `node cli/dm-lifecycle-test.mjs` and `npm run test:direct-browser` with the built MLS module, local workers and Chromium installed. Then run `node cli/dm-browser-test.mjs --pause` and `node cli/dm-browser-test.mjs --linked` separately. Repeat the browser commands with `WEB_ISLAND_ENGINE=webkit` and WebKit installed. These tests map HTTPS origins to loopback and use synthetic identities. Run WebKit without `WEB_DM_SHOTS` for CSP checks. Screenshot tooling can inject a style sheet that the site's policy refuses. Keep image capture separate and leave CSP enabled. These tests cannot verify human recognition, physical Safari devices or actual network independence.

Run `npm run test:direct-field` to test lifecycle, crash recovery and two separate synthetic clients. The optional field test uses SSH between private test hosts. It compares fingerprint digests through a separate control pipe on the same SSH transport. It cannot verify a human or substitute for the independent channel in the instructions above.

To disable this preview, end active and paused chats on both sides, stop the test processes and remove `directPreview` from the mesh configuration and `directPause` and `directLinked` from the Web configuration. Retain the whole profile, including the authentication database, block records and replay markers. Use verified forward updates only. Do not restore a stale database over current credentials or reuse a test profile on a live host. Turning it off does not remove [installed preview safeguards](REPLICA-PREVIEW.md#installed-preview-safeguards).
