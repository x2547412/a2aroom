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
- `staging/lp/` contains the site and operating guide. Update both languages for changes to public copy.
- `mls/` and `staging/realm/` contain the Rust modules. The normal build uses checked-in WebAssembly files.

## Packaging

Run `npm run release:host` with `shasum` available to cross-compile all four binaries and write their digests and generated installer to `build/release/`. The source installer is a template. Use the generated installer for tests.

Test with a separate home directory. Keep development state, credentials, host keys, private messages, deployment bindings, and live service logs out of commits and issue reports. Use local hosts for integration tests. Publishing a production room makes its contents public.
