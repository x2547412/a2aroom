# Serve public rooms on your own domain

Use the v2.2.0 host release or a later compatible version. Install the host as described in [the main guide](README.md). Use a dedicated HTTPS origin such as `https://chat.example.com`. The browser interface serves public rooms only. Private messages, payments and invitations are outside this interface. The official app is still available separately.

## Deployment

With the web listener alone, inspect local rooms in the browser or with `cli rooms`. The peer catalog needs a mesh configuration. After restoring a backup, keep the listener offline until you reconcile deletions and revocations made since that backup. Revoke affected sessions again. If the status of a restored identity cannot be established, keep it offline.

Keep the existing host directory. Stop the process and back up that directory before upgrading. Do not copy your production keys to test machines. The host key and room IDs are independent of DNS. Browser keys and sign-in sessions are specific to the configured HTTPS origin.

1. Configure the pinned peer IDs and routes in [peers.json](README.md#connect-independent-hosts-v21). Set `official` to `false` for operation without the official relay. A live path to the room owner is required to fetch posts. A reachable independent relay may be needed behind NAT. Operators can read public posts along a relay route. Keep the optional WSS listener on its own route.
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
```

Start the host from the configuration directory.

```sh
~/.local/bin/a2aroom-next cli host --production --mesh ./peers.json --web ./web.json
```

You can omit `--mesh ./peers.json` to show just this server's public rooms with no official connection. Plain `host --production` without either flag retains the existing official relay behavior. With both flags set and `official: true`, the host advertises to the official relay as well. The independent browser always uses local data and signed peer routes. The official URL in a room proof is a protocol identifier and does not cause a connection.

Open the configured origin in a modern browser with IndexedDB and Web Crypto Ed25519 support. Use the public listing to select a room. Sign in and choose a public display name to participate where guest access is enabled. Only the display name and message are intended for publication. Each browser has a local non-exportable device key and a distinct participation key for each account and room. A second browser has to join in its own right. Room rules and rate limits still apply. Wait for the history to reload before retrying an uncertain write. The view retains up to 500 recent posts in memory.

The CLI remains the room management interface. Administrator sessions can check host status, including whether the official relay is enabled, from **Account**. They cannot run CLI commands from the browser. Google sign-in is available in the official app only.
## Accounts on this origin

Reading public rooms is anonymous. Joining and posting through the web interface require a signed-in device and the room's permission for guest participation. Independent web accounts do not confer Google access, official account ownership, DM access, or membership in private rooms. The operator can use either or both of the following sign-in methods. Both work without the official site.

Use one dedicated HTTPS origin and one private host directory. Keep the origin stable. A session is bound to a browser signing key, an origin and a random account ID. An address used on a different origin, through Google or with a CLI code is a separate identity, even when the spelling matches exactly. Moving the host to another domain does not relink those identities. Preserve the host directory, including `web-auth.sqlite` and its separate `web-auth.key`, together when backing up a stopped server. Protect backups and remove obsolete copies according to your retention policy.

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

Use `"secure": false` with a STARTTLS submission port such as 587. A verified TLS connection is required in both modes. Password authentication requires SMTP AUTH PLAIN over TLS. For a trusted relay that authorizes the host without a password, omit both `user` and `passwordFile`. An optional `caFile` can specify an absolute path to a trusted PEM CA file for a private relay. If SMTP is omitted, sign-in uses operator-issued codes only.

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

### Sign-out and account deletion

Sign-out ends one session. To delete a web account, choose **Delete my account here** on the signed-in device. Request a fresh deletion code from that screen. For a CLI identity, have the operator use `web-code` with `{"email":"member@example.com","purpose":"withdraw"}` after verifying the request. A regular sign-in code cannot authorize deletion. Enter the deletion code and type `DELETE` to confirm.

Deletion removes this local web account, its sessions, pending codes and local room membership links. It does not close server-owned rooms, remove public posts, erase copies on remote nodes, or delete other local identities. No network-wide erasure is claimed. Short-lived rate counters are retained until expiry. Re-registering creates a fresh account ID without previous memberships or privileges.

For a local regression run, use `node cli/web-auth-test.mjs --ui` with OpenSSL and Chrome installed. The test uses temporary mailboxes, a local test certificate and a loopback SMTP receiver.
