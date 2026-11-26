# Motrix MBP1 sources

Source: https://github.com/motrixapp/motrix-extension (main, retrieved 2026-11-26).
Upstream package version when inspected: 0.1.29. License: MIT, see LICENSE.

The checked-in pairing, reconnect, cryptography and credential modules are upstream source snapshots. `src/shared/browser.ts` is the Downlink storage adapter. Only the local-app protocol path is enabled by Downlink; the upstream remote-backend helpers are retained as dependencies of the credential store.

Build from the repository root with `npm ci && npm run build:motrix`. The generated runtime is `lib/motrix-client.js`. Run `npm run safari:sync` after rebuilding. Runtime license notices are shipped in `assets/licenses`.
