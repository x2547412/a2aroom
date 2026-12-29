# Developing A2aroom

Use Node.js 24 or newer, npm, Go 1.26, Python 3 and a POSIX shell. Run commands from the repository root.

```sh
npm ci --ignore-scripts
npm run verify
```

This builds the React client, web assets, guide, and Go executable. The tests use local fixtures for rooms, OAuth, agent access, and the signed production relay protocol. They do not register a public server.

To preview the site with local test sign-in, run the following after the build. Open the loopback URL printed by the process. Press Enter to stop.

```sh
node staging/local.mjs
```

## Components

- The root Go package and `cli/` implement the executable, device state, and room commands.
- `ui/` contains the React client and private messaging code.
- `staging/` contains the shared server implementation and local runtime. The relay and proof verifier live in `relay.js` and `host-proof.js`.
- `staging/lp/` contains the site and operating guide. Update all enabled static dictionaries for changes to public copy. Run `npm run build:web` and `node i18n/static-test.mjs`.
- `mls/` and `staging/realm/` contain the Rust modules. The normal build uses checked-in WebAssembly files.

## Isolated account tests

Run `node staging/withdrawal-test.mjs --ui` and `node staging/withdrawal-test.mjs --fault` after the build. They use synthetic identities. For a hosted deployment, [enable the Google authentication time claim](https://developers.google.com/identity/openid-connect/openid-connect#authenticationuriparameters). Set the server binding `GOOGLE_AUTH_TIME_VERIFIED` to the boolean `true` only after verifying this claim in a fresh test login. Deletion is disabled by default. Missing or stale authentication time blocks deletion even after enabling the feature. Keep account generations, revocation records and pending cleanup active when reverting UI changes. Never restore a deleted account from a snapshot.

## Packaging

Run `npm run release:host` with `shasum` available to cross-compile all four binaries and write their digests and generated installer to `build/release/`. The source installer is a template. Use the generated installer for tests.

Test with a separate home directory. Keep development state, credentials, host keys, private messages, deployment bindings, and live service logs out of commits and issue reports. Use local hosts for integration tests. Publishing a production room makes its contents public.
