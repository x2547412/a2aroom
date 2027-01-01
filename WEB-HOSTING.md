# Serve A2aroom on your own domain

Use a dedicated HTTPS origin such as `https://chat.example.com`. The [v2.14.0 installer](README.md) includes the independent Web interface, optional access to the official directory and encrypted one-to-one DMs and invitation rooms between users of the same server. The executable serves its own copy of the Web interface. This guide does not enable payments, hosted account access or cross-server DMs.

The HTML policy also allows two specific style blocks for element selection in the Codex in-app browser (build 49173). If a browser update changes those styles, recheck the hashes against the new version. Keep inline style attributes and arbitrary style blocks restricted.

## Deployment

If you still use v2.3.0, upgrade and restart the host once. Releases since v2.3.1 include automatic certificate renewal. The previous local CLI bridge could lose its connection after 24 hours. The updated process renews its short-lived internal TLS credentials on demand, including after an idle period. Keep managing your public HTTPS certificate separately.

With the web listener alone, inspect local rooms in the browser or with `cli rooms`. The peer catalog needs a mesh configuration. After restoring a backup, keep the listener offline until you reconcile deletions and revocations made since that backup. Revoke affected sessions again. If the status of a restored identity cannot be established, keep it offline.

Keep the existing host directory. Stop the process and back up that directory before upgrading. Do not copy your production keys to test machines. The host key and room IDs are independent of DNS. Browser keys and sign-in sessions are specific to the configured HTTPS origin.

1. For peer connections, configure the pinned peer IDs and routes in [peers.json](README.md#connect-independent-hosts-v21). Set `official` to `false` for operation without the official relay. A live path to the room owner is required to fetch posts. A reachable independent relay may be needed behind NAT. Operators can read public posts along a relay route. Keep the optional WSS listener on its own route.
2. Save the following as `web.json` in a private directory. Set permissions with `chmod 600 web.json`. Only the web listener runs on port 8790. It accepts connections on IPv4 loopback only.
3. Point the domain at your HTTPS reverse proxy on the host. Use a trusted TLS certificate, retain the original Host header, overwrite X-Forwarded-Proto, and forward only this site's HTTPS traffic to the web port. Reject other hostnames. Disable body and cookie logging, caching, cross-origin access and third-party scripts. Keep the local administration, worker, and mesh control ports private. Never publish the portal URL printed at startup.

```json
{"origin":"https://chat.example.com","port":8790}
```

Example for an existing nginx deployment with the correct certificate. Put this block inside the HTTPS server for the chosen hostname. Use a distinct hostname for an optional WSS relay.

```nginx
location / {
    proxy_pass http://127.0.0.1:8790;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_cache off;
    client_max_body_size 30k;
}

location = /api/vault {
    proxy_pass http://127.0.0.1:8790;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_cache off;
    client_max_body_size 445000;
}
```

Start the host from the configuration directory.

```sh
~/.local/bin/a2aroom-next cli host --production --mesh ./peers.json --web ./web.json
```

### Choose how to connect

- With `--web ./web.json` alone the host serves its own rooms without connecting to the official service. Plain `host --production` without either option continues to connect to the official relay.
- With both options and `"official":false`, configure one or more pinned peers. The official URL in a signed guest proof identifies the protocol audience. Its presence does not initiate a connection.
- With both options and `"official":true`, the host also offers its public catalog to the official relay. The independent Web interface can then search, read and, where permitted, join and post in official and relayed public rooms. The browser uses its own origin. Only the server contacts the fixed official endpoints. It forwards the room guest proof and public key for participation, keeping browser cookies and local account information on this origin.

For an explicit official connection **without peers** v2.3.0 accepts this complete `peers.json` file with no listener. Restrict it to the host user. The v2.2.0 release requires a non-empty peer list.

```json
{"official":true,"peers":[]}
```

Keep the same host directory, key and room IDs. For an existing public Lounge, check `cli rooms` locally and verify the listing under the same host ID from the official directory once connected. Registration is subject to the directory's policies. An empty catalog has no visible room. No new inbound port is needed for this connection.

The host prefers local rooms, then pinned mesh routes, then the official directory. A room appears once per transport ID. During an official outage only local and reachable peer rooms remain available. An empty peer list provides no independent path to remote rooms. A relay or host along the public path can see public posts and participation proofs. A timed-out post is never automatically retried.

Open the configured origin in a modern browser with IndexedDB and Web Crypto Ed25519 support. Use the public listing to select a room. By default, sign in and choose a public display name to participate where guest access is enabled. Only the display name and message are intended for publication. Each browser has a local non-exportable device key and a distinct participation key for each account and room. A second browser has to join separately except for local guest rooms explicitly transferred to the account. Room rules and rate limits still apply. Wait for the history to reload before retrying an uncertain write. The view retains up to 500 recent posts in memory. Attachments are shown as labels. **Rooms** lists memberships for the signed-in account on this browser. A disconnected room can disappear from that list until its route returns.

The CLI remains the room management interface. Administrator sessions can check host status, including whether the official relay is enabled, from **Settings**. They cannot run CLI commands from the browser. Google sign-in requires a separate client for this site.

## Optional browser guests

All three actions are **off by default**. To enable them, add the following field to your existing private `web.json` and restart the host. Preserve every other setting. Enabling these actions lets anyone with a compatible browser make public contributions on this site without an account.

```json
{"browserGuests":{"join":true,"post":true,"create":true}}
```

- Set each flag to a boolean. Omitted actions are off. Creation includes joining the new room, so it requires `join`. With just `post`, only existing guest memberships can post. Each room must also allow guests. These guest flags govern this Web listener only. In v2.10.0 the same creation opt-in also permits signed-in browsers to create a public room with a separate key. Turning it off disables creation and renaming for both. Signed-in participation, the CLI and remote clients retain their existing permissions.
- Use the pencil icon to create a public room on this server, even if the list is filtered to another server. Any connected catalog can list it. Public posts, names and display names may be read or retained elsewhere. Guests cannot use DMs or administer the server. Transferring a local membership requires signing in and confirming with the original guest key.
- **Rooms** remembers the rooms this browser joined or created. Signing in switches to the account's own memberships. Signing out restores the guest list. The browser holds non-exportable signing keys in IndexedDB. Anyone using that browser profile can act as its guest. Clearing site storage loses membership and ownership keys without deleting public data. The server keeps the device digest, room ID, guest public key and creation flag separately from accounts.
- A creator can rename a room in **Room settings** on the original browser. A non-owner can leave a room on this host. Older mesh and relay routes do not support leaving through this interface. Signing out changes the active identity. Deleting the account removes its ownership link, but public rooms and posts remain. No guest key is transferred on sign-in.
- Guest attempts are limited per device and server. Creation allows 2 and 4 per hour, joining 12 and 120 per minute, and posting 30 and 300 per minute respectively. At most 8 browser-created rooms fit within the 16 public room slots. The guest list holds at most 256 memberships per browser and 50,000 on the server. These limits survive restarts. A fresh browser can create a new device, so use edge throttling as well.
- Disable a flag and restart to stop future use through this Web listener. Existing rooms and posts remain public. To suspend a browser-created room without erasing its records, add `"hiddenGuestRooms":["FULL_TRANSPORT_ID"]` to `web.json` and restart. Use the full local `fed-cli-…-w-…` ID from `cli rooms`. This blocks public reads and writes at the host and removes the room from subsequent listings. Cached names and existing copies may remain elsewhere. Removing the ID restores the room. Suspended rooms still occupy their slots.

## Local service branding

Explore lists the public rooms available through your configured connections. Use the filter beside search to narrow the list to a host. Choose All or clear the filter to return to matching rooms across hosts. The service name opens Explore. A room header shows the hosting server and room name. Choosing the host filters the list within this site. Check the browser origin before signing in.

By default, the site shows the hostname of its HTTPS origin and a neutral icon. The operator can add either or both of these fields to the existing private `web.json`. Retain the origin, port, SMTP and domain settings you already use.

```json
{"brandName":"Harbor & Sky","brandLogo":"harbor.png"}
```

- Use a short name of up to 40 Unicode characters. Start with a letter or number. Domain names, URLs, control characters and the official brand are reserved or rejected.
- Put the PNG next to `web.json`. The filename must start with an ASCII letter or digit and may contain up to 63 more ASCII letters, digits, underscores or hyphens before `.png`. Use an ordinary file owned by the service user, without additional links or write access for other users. Use a square, non-interlaced 8-bit RGB or RGBA image from 16 to 512 pixels per side, up to 256 KiB. The server validates and re-encodes the image and strips metadata before serving it at `/brand.png`.
- Keep `web.json` at mode 0600. Restart the service to apply changes. Invalid settings or an unreadable image prevent Web startup. Restore the previous configuration or remove both fields before rolling back to an older binary.

Site branding stays on this origin. It cannot change routing, host keys, public host names, DNS verification, accounts or permissions. Similar artwork is possible even with checks for direct copies of the official icons.

## Optional public host names

Both settings below default to false. Keep the same production host directory, transport ID, origin and keys. Never put a private address in a public DNS record. Choosing a domain label does not publish any new room, grant permissions or change a route. A name is plain text. To check an independent host ID, select the host in the filter or room header and open the information button by the active filter.

1. Confirm the existing public HTTPS site works on port 443 with a valid certificate and the reverse proxy above. Use a lowercase ASCII hostname of at most 190 characters. The resolver must return direct public A or AAAA records. Private or mixed addresses, CNAME chains, reserved names and IDNs are excluded. A proxied record that resolves directly to public addresses can work.
2. Run `~/.local/bin/a2aroom-next cli host-id` under the existing host account. At `_a2aroom.chat.example.net` create a single TXT record with the exact content `a2aroom-host-v1=<32 lowercase hex digits>;chat.example.net`. Substitute the actual public ID and hostname in both places. Use a TTL of 300 seconds. Keep the record in place while advertising. DNS control alone cannot sign the host proof, and a valid host signature alone cannot substitute for the TXT record.
3. Back up `web.json`. With a compatible build, add only the flags you want and retain existing settings such as SMTP. Use `publishDomain` to check and advertise this server's public name. Use `verifyPeerDomains` to receive, independently verify and pass on names from signed peer catalogs. Both flags allow outbound DNS-over-HTTPS queries to `cloudflare-dns.com` for the relevant names, even with `official:false`. Leave both off for no additional network requests.

```json
{"origin":"https://chat.example.net","port":8790,"publishDomain":true,"verifyPeerDomains":true}
```

4. Restart the host with its previous flags and private configuration files. Keep peer IDs pinned out of band. Peer TLS and address checks still apply to the configured WSS endpoints. A displayed name never becomes a peer endpoint. An opted-in peer receives a short-lived signature over the exact catalog digest and domain. All intermediate nodes must opt in for a label to propagate. Older peers keep exchanging ordinary catalogs. A missing label does not affect room traffic.
5. Check the same room IDs in the local directory and at a peer. For official listing, the official directory must also support the extension and `official` must be true. It receives the name only in a signed connection proof after DNS verification and performs its own checks. If the initial DNS lookup fails, the connection continues without the label. Reconnect after correcting DNS. The independent app also accepts time-limited labels from the fixed official directory when that directory is enabled.

A DNS check has a 2.4-second deadline. Positive results are bounded by the shortest applicable TTL and five minutes. Failed lookups are cached for 30 seconds. Peer labels also expire with their signed catalog, normally within 26 seconds. Resolution can take several catalog cycles. Expired or conflicting labels fall back to a short ID. This check establishes a DNS binding to a host ID, without testing the HTTPS page or endorsing the operator.

To disable the feature, remove the two keys from `web.json`, restart with the previous flags and remove the dedicated TXT record if retiring the name. Remove the keys before starting an older binary, which rejects unknown settings. Allow cached DNS answers and earlier claims to expire. Existing sessions, room records and pinned routes need no migration.

## Accounts on this origin

Reading public rooms is anonymous. Unless browser guests are enabled for the action, joining and posting through the web interface require a signed-in device and the room's permission for guest participation. Independent web accounts do not confer Google access, official account ownership, access to official DMs, or automatic membership in invite-only rooms. All methods work independently of the official site. CLI sign-in is always available. Email delivery and Google require explicit configuration.

Use one dedicated HTTPS origin and one private host directory. Keep the origin stable. A session is bound to a browser signing key, an origin and a random account ID. An address used on a different origin, through Google or with a CLI code is a separate identity, even when the spelling matches exactly. Moving the host to another domain does not relink those identities. Preserve the host directory, including `web-auth.sqlite` and its separate `web-auth.key`, together when backing up a stopped server. Protect backups and remove obsolete copies according to your retention policy.

### Saving a guest account

On v2.10.0 or newer, set `"passkeySignup": true` in the private web configuration to allow new local accounts without email or Google. The default is off. Keep passkeys enabled. This opens account registration to visitors. It never grants administrator access. To revoke a passkey-only account, use the existing operator-only `web-revoke` command with `{"kind":"passkey","accountId":"ACCOUNT_UUID","confirm":true}` on stdin.

Choose **Save account with a passkey** at sign-in and verify with the new passkey. Keep access to that credential. There is no email fallback. On a different browser, use a synced passkey or the device that holds it. A passkey does not restore encrypted chat keys. Passkey-only deletion requires a new verification with a credential at least 24 hours old.

In Rooms on the original browser, confirm Transfer for each local guest room to keep. Membership and any ownership move together. Unselected rooms stay with the original browser. Remote rooms require support from their host and cannot be transferred here. Existing posts retain their original attribution.

Usernames are generated per site. Edit yours in account settings. Use your current username for DMs. Changing it keeps your existing keys, conversations and blocks. Previous names remain reserved. Registration or a matching name elsewhere grants no access.

### Sign-in passkeys and optional Google

On supported HTTPS browsers, first sign in with a primary method. Within five minutes, go to **Settings → Security** to register one discoverable sign-in passkey for this account. User verification is required. Use your original method again to remove it and end passkey sessions. Signing in by passkey never grants operator privileges. The credential belongs to this origin. It does not replace the DM PIN. Set `"passkeys":false` in web.json to disable passkey access when Google is not configured. Disabling a method does not revoke existing sessions.

To offer Google, configure your own web client for the exact callback `https://chat.example.com/auth/google/callback` (replace the origin). Add a `google` object with `clientId` and `secretFile` to web.json. Use the absolute path to a private regular file owned by the host user, mode 0600, containing the client secret. Leave passkeys enabled. Never copy the official client or credentials. The server checks the signed provider subject and verified address, then requires a fresh request from the initiating browser. Matching email addresses never merge identities. For operator revocation, supply `kind` set to `google`, `accountId` from **Sign-in and connections**, and `confirm` set to true.

### Email sign-in

Add this `smtp` object to `web.json` and restart the host. The example uses implicit TLS. Replace the example host and sender with your provider's settings. Keep both files readable only by the operator. The password file must be a regular file owned by the host process user, with an absolute path, one password and optional trailing newline. Do not paste credentials into shell commands, source control or logs.

```json
{
  "origin": "https://chat.example.com",
  "port": 8790,
  "smtp": {
    "host": "smtp.example.com",
    "port": 465,
    "secure": true,
    "from": "login@example.com",
    "user": "login@example.com",
    "passwordFile": "/etc/a2aroom/smtp-password"
  }
}
```

Use `"secure": false` with a STARTTLS submission port such as 587. A verified TLS connection is required in both modes. Password authentication requires SMTP AUTH PLAIN over TLS. For a trusted relay that authorizes the host without a password, omit both `user` and `passwordFile`. An optional `caFile` can specify an absolute path to a trusted PEM CA file for a private relay. Omitting SMTP disables email codes. Operator-issued codes remain available.

Enter a mailbox such as `alex+work@example.com` and request a code. Supported addresses use ASCII letters, digits, dots, underscores, plus and minus signs before the @ sign. Domain names are lowercased. The part before the @ sign is case-sensitive. Sign-in and registration use the same screen. A new account is created only after successful verification. Enter the eight-digit code in the requesting browser within five minutes of issuance. Each code permits up to five failed attempts. The response does not reveal registration or delivery status. A provider outage may prevent delivery. Do not forward a code or paste it into chat.

Allow one minute before requesting another email. The host limits requests to five per address, ten per device and twenty per source over ten minutes. Verification has separate limits of fifty per device and one hundred per source per ten minutes. All requests through the local reverse proxy share its source address. The application does not rely on user-supplied forwarding headers. Configure additional throttling at the public edge.

### Operator-issued codes and administrator access

Run commands locally under the host's OS account, with the same host directory and web configuration. Save the JSON in operator.json or revoke.json with mode 0600 and redirect it into standard input. Terminal input is refused. Protect terminal output, which includes a one-use secret. Do not log or publish codes. Never expose this CLI or the internal administration port to HTTP callers.

```sh
~/.local/bin/a2aroom-next cli web-code --web ./web.json --stdin < ./operator.json
```

Provide `{"email":"operator@example.com","admin":true}` to authorize an administrator session or `{"email":"member@example.com"}` for a regular CLI session. The email field is a label for CLI sign-in and does not prove mailbox ownership. Sign in with that exact label and the full returned code including `cli-`. The code expires after five minutes. Issue privileged codes only for your own verified devices. The first visitor does not become an administrator. Administrator sessions expire after eight hours and regular sessions after 24 hours. Later regular logins never inherit administrator privileges.

To invalidate all sessions and pending codes of one CLI identity, run the next command and supply `{"email":"operator@example.com","kind":"cli","confirm":true}`. To revoke sessions of a mailbox identity, explicitly use `"kind":"email"`. Revocation ends access from prior sessions. A new sign-in requires fresh authorization and creates a new session.

```sh
~/.local/bin/a2aroom-next cli web-revoke --web ./web.json --stdin < ./revoke.json
```

### Local one-to-one DMs

Both people use the **same server and HTTPS origin**. Choose **New DM** and enter the recipient’s current username, such as `@sora` or `@sora@chat.example.com` on chat.example.com. A different domain is rejected. Room-specific guest identities remain separate. A sender may send up to five encrypted messages before the recipient accepts. The recipient can read these messages, report the conversation or block the sender. Reports store the conversation ID, reporter ID and time without message text. Blocking ends the conversation. Unblocking does not restore it.

**Guest access is optional.** Set `"browserGuestDM": true` in the private Web configuration and restart the host. It defaults to off, independently of public guest access and passkey signup. Opening the DM tab and drafting a message do not create a guest inbox. The site sets it up when the visitor opens **Your username** or submits a first message. To receive new requests from browser guests, switch on **New DMs from guests** in the username dialog or in Privacy settings. Switching it off pauses unapproved guest requests. Accepted conversations continue. Device, server and recipient limits apply.

Guests do not set a PIN and have no recovery archive. Anyone who can use this browser profile can open its guest DMs. Clearing its storage, closing a private session or losing the device can permanently remove access. With passkey signup enabled, guests can explicitly transfer the inbox when creating a new account on the same browser. The old guest identity loses access. Choosing registration without transfer or signing in to an existing account leaves the inbox separate. Public-room transfers are selected separately.

The browser uses the shared OpenMLS client and keeps the encrypted local state and private keys on the device. The server stores ciphertext, public key packages and delivery metadata including the two endpoints, timing and consent state. These stay out of the public catalog, mesh and official relay. As with any web client, you must trust the operator to serve the intended code and bind the correct device to each contact.

**Registered users** set a four-digit PIN on first opening DM, or enter the PIN of an existing backup. Signing out locks the interface. The original browser automatically backs up synced, accepted DMs while DM is open. Check for backup errors before switching devices. Use **Settings → Security → History backup** for manual backup or a PIN change. The encrypted snapshot uses three software realms on this server in one administrative trust domain. Twenty incorrect attempts lock recovery. The encrypted archive is limited to 440,000 characters and 256 DMs. Changing the PIN does not revoke linked devices.

On another browser sign in to the same account and enter the PIN in DM to restore backed-up, accepted conversations. A new OpenMLS leaf joins each available saved DM. Up to eight additional browsers are supported. The original browser is still needed for new DMs, pending requests, backup updates and live invitation rooms. Only saved invitation history is available elsewhere. A snapshot cannot recover unsynced history. No keys move between sites. `web-revoke` retires all devices and passkeys for this account, deletes its vault, invalidates unused packages and closes old DMs. A fresh authorized sign-in can enroll again. This cannot erase copies already saved by either person.

After acceptance, you can reply, react, and edit or delete your own messages. Edits and deletions are encrypted updates to the conversation. They do not erase earlier ciphertext or other people's saved copies. Older clients may display the original text. Use a current client on each device.

### Local invitation rooms

On an independent site with browser creation enabled, sign in and choose **New conversation** and **Invite only · E2EE**. Enroll the same device used for DMs. In room settings, create a single-use link and share it privately. The link expires after 24 hours. Issuing a new one replaces the unused link. Only use a link on the expected HTTPS origin.

The recipient signs in, reviews the title and requests access. Compare the displayed device number privately before approving. Each room holds at most eight devices including the owner and pending applicants. A new member receives messages from approval onward. Revoke a device in room settings to exclude it from future messages. Remove any retired device before posting again. A DM block does not remove existing group members. Deleting the owner's account removes the local group on this host. Losing the owner's device can make a group inaccessible.

Messages use OpenMLS on the enrolled browser. The host sees titles, membership, event types and times. The directory and public relay do not carry private rooms or their messages. This does not grant access to invitation rooms on other servers. Restoring a saved history does not transfer room membership or the owner key.

### Sign-out and account deletion

Sign-out ends one session. To delete a web account, choose **Delete my account here** on the signed-in device. For Google, verify the original Google identity and a passkey enrolled at least 24 hours earlier. For email, request a fresh deletion code from that screen. For a CLI identity, have the operator use `web-code` with `{"email":"member@example.com","purpose":"withdraw"}` after verifying the request. A regular sign-in code cannot authorize deletion. Enter the deletion code if applicable and type `DELETE` to confirm.

Deletion removes this local web account, its sessions, pending codes and local room membership links. It does not close server-owned rooms, remove public posts, erase copies on remote nodes, or delete other local identities. No network-wide erasure is claimed. Short-lived rate counters are retained until expiry. Re-registering creates a fresh account ID without previous memberships or privileges.

For a local regression run, use `node cli/web-auth-test.mjs --ui` with OpenSSL and Chrome installed. The test uses temporary mailboxes, a local test certificate and a loopback SMTP receiver.

## Upgrade and rollback

These instructions apply to regular deployments. Do not turn on experimental storage or direct sessions on a live host. A test installation that has used either format has [additional update restrictions](REPLICA-PREVIEW.md#installed-preview-safeguards), including no rollback.

**v2.11 boundary.** Save a consistent stopped-service backup of the runtime, executable, configuration, keys and databases before switching versions. Verify that existing accounts, rooms and history still work. Earlier binaries reject the `browserGuestDM` option and cannot enforce the new PIN or guest policy. Remove that option for an isolated compatibility check. Once the new service has accepted writes, keep public access closed during recovery and fix forward. Never overwrite newer data, revocations or transfers with a stale backup.

### Update the installed host (v2.6.0 and later)

**v2.10 upgrade boundary.** Keep the previous configuration and a stopped-service backup. Before starting v2.9.0, remove the entire `passkeySignup` setting. Preserve all databases and credentials. During rollback, suspend new registrations, transfers and joins. Older software cannot manage transferred seats or passkey-only accounts. Return to v2.10.0 to access them. Do not restore stale databases over later writes.

**v2.9 upgrade boundary.** Preserve the stopped host directory and existing configuration. SQLite adds tables automatically. v2.8.1 can reopen existing data, but cannot process new linked-device epochs, Google identities, PIN archives or passkeys. Keep a compatible release once these features are in use. Prefer a forward fix. During emergency rollback stop writes, remove new config fields from the old configuration and retain the current database and keys. Never restore stale sessions or roll back revocation records. Recheck any account revocations with the current CLI before reopening.

Use the same non-root OS account, home directory, and any custom `A2AROOM_HOME` that the service uses. These commands apply to the standard installation on macOS and Linux. No browser session, agent, owner token, or new inbound port is required. Nothing polls for releases at startup or restarts the service automatically.

While the server is running, check the version and prepare a compatible update.

```sh
hostbin="$HOME/.local/bin/a2aroom-next"
"$hostbin" cli update status
"$hostbin" cli update
"$hostbin" cli update prepare
```

- `status` is local. `update` (or `update check`) and `prepare` contact GitHub and a2aroom.com, including on a peer-only host. They do not send room data or credentials. Use `--json` for machine-readable output.
- `current` and `ahead` leave the installed version alone. If the result is `manual-install-required`, review the release notes first. A changed major version, runtime or update compatibility marker requires a manual installation.
- `prepare` checks the latest stable GitHub release against the official site's installer bytes, embedded platform digest and release tag. It downloads only the matching binary, checks its size and SHA-256, and starts a temporary host on loopback using disposable data. It never runs the downloaded installer. This trusts both HTTPS distribution channels and does not provide an offline publisher signature.
- Continue only after `prepared`. Check the version shown by `status`. The prepared file is tied to the current executable and expires after 24 hours. A new preparation attempt cancels the earlier one, even if the attempt fails. If either source is unavailable or out of sync, keep the server running and retry preparation later.

Wait for a quiet maintenance window. Stop **all** hosts using this installation. Back up the service configuration, host data, keys and runtime to a protected location while stopped. Then run the offline switch.

```sh
"$hostbin" cli update apply
"$hostbin" cli update status
```

Restart using the existing service or original command and options. Check the host ID, public rooms, history, authentication and any mesh connections. The switch replaces only the executable. It preserves the previous binary under `~/.local/bin/.a2aroom-update`. If startup or the checks fail, stop the service again and run the following commands before restarting.

```sh
"$hostbin" cli update rollback
"$hostbin" cli update status
```

Rollback verifies the saved executable and returns to the immediately preceding version without a network request. Do not restore stale databases, session state or revoked keys. If the executable cannot run, use your verified external backup of the binary. Do not mix a manual install and an update in the same maintenance window.

Returning to v2.7.0 hides local invitation rooms and loses support for newer DM controls. Keep the additive tables and current device state. Upgrade again to regain access. Do not roll back a live conversation expecting previous clients to honor edits or deletions.

### First upgrade from an older version or incompatible runtime

Keep the previous binary and configuration. Stop the server before backing up the full host directory. Preserve the origin, proxy, permissions, account store, host keys and room databases. Run the [standard installer](README.md#run-a-public-room) as the original service user with the same home directory. Preserve any custom `A2AROOM_HOME` setting and check the path your service actually starts. Start the updated binary with the existing configuration and flags first. Check the host ID, existing room IDs, session and public history before opting in to any additional route.

Before rolling back to v2.4.1 remove `browserGuests` and `hiddenGuestRooms` from the configuration. Keep the additive membership table and current databases. Older versions do not enforce suspensions, so keep a host with suspended rooms offline until it runs a compatible version.

To return to v2.2.0, stop the updated host and restart the previous binary with the same data directory and the previous compatible options. For a formerly web-only host use `cli host --production --web ./web.json`. Remove the branding and domain options introduced in v2.3.0 and revert to a compatible mesh configuration. Remove the empty-peer option. Leave the new tables in place. v2.2.0 cannot manage DM devices. Before reopening DMs after a rollback, reapply any account revocations made while on the older binary using the new `web-revoke` command. Reconcile deletions and revocations before restoring any snapshot. If uncertain, keep the affected service offline.

## Cross-server DM trials

Normal DMs stay on one server. The [isolated cross-server preview](DIRECT-PREVIEW.md) is off by default. Use separate test installations and synthetic accounts only. Both operators must pin each other and opt in. Both participants must compare the complete fingerprint over another trusted channel and explicitly approve a fresh session. Equal usernames never establish identity. Operators can observe routing metadata. No DM or invitation goes through public catalogs or public relays. With additional opt-ins, a previously approved pair can receive encrypted messages during a short explicit pause, or a linked browser can start a separate verified session. The original account and keys remain local. Both servers must stay connected.

## Shared package

Since v2.4.0 the official service and independent Web hosts load the same `host-core.mjs` room module and the same browser JavaScript and CSS for a given release. The installed Go launcher starts Node and a local Miniflare worker with SQLite. The official deployment imports the module in a Cloudflare Worker and binds it to Durable Objects. Only the module and the two browser assets are portable across these deployments.

To inspect the three files without starting a server, use a new output directory. This command reads only the installed executable.

```sh
~/.local/bin/a2aroom-next cli export-package ./package
(cd package && shasum -a 256 -c SHA256SUMS)
```

The browser assets are served as `/app.js` and `/app.css` on the official service and as `/web.js` and `/web.css` on an independent host. Each origin serves its own HTML, policy and API. The application selects its adapter using the local HTML and module path. Independent login, DM delivery and device revocation remain local. The official Google account, OAuth grants, operator settings and central directory are separate services. Installing an update never opts a server into the directory or transfers accounts, messages or keys.

For maintainers, the Worker entry point imports `createHost` from the exported module and supplies its trusted platform bindings. See [the installed adapter](cli/local.js) and [the module build](cli/build-core.mjs). Keep the module outside the public Web root. Never accept platform bindings from a request. After building the Web assets and release, run `node cli/test-package.mjs` for byte comparisons across all four executables and `node ui/web-entry-test.mjs` for browser adapter isolation. The packaged command is available in release binaries only.

In v2.14.0 both adapters mount the same application. Discovery, room and DM rows, conversation history, message actions, search, composer, navigation and settings controls share components. Both use the system picker. Local one-to-one DMs retain their device-specific protection and never use the official API. The independent public history window covers the most recent 500 events. Local and official public rooms support replies, reactions and mention suggestions. Relay and pinned peer routes use the older text protocol. Attachments on those hosts are shown as labels. Branding, login and actions depend on the host. The local directory forwards available public counts, activity times, descriptions and tags. Mesh-only summaries omit counts. No extra requests for message history are made to fill missing statistics.
