# Performance results — Timed Blindness work

All measurements use the local Node VM benchmark harness (`node scripts/benchmark.js <section>`) on Node `v26.15.1`, Windows x64, with mocked timers/game objects. They are not live Bondage Club browser measurements.

## Stage 1 — Startup and deferred UI bundle

Changes:
- Moved `Core/Branding.js` and the control workspaces from `runtime-1`/`runtime-3` startup loading into deferred `runtime-3`.
- Moved shared Speech rules, Text Overlay shared helpers and essential executors (`Speech-Controls`, `Words`, `Text-Overlay`) into `runtime-2` so Puppet-side execution and safety features are available immediately after the core startup bundles.
- Kept the manifest shape and allow-list unchanged. The new loader validates manifests as before, downloads only required bundles before startup, and exposes `PuppetClientRuntime.loadOptionalBundles()` for the manifest-listed optional bundle. The deferred download uses the same pinned commit, exact byte size, UTF-8 SHA-256, HTML check and isolated execution check as required bundles.
- Opening the full panel or the Control workspace requests the optional bundle once. Concurrent requests share one operation. Network failures can be retried; integrity/manifest/compatibility/execution failures fail closed and prompt a page reload instead of executing the bundle twice.
- Without branding loaded, the header and bubble show the `P` placeholder; when Branding executes, it fills the existing logo elements.

| Metric | Baseline | Stage 1 | Change |
|---|---:|---:|---:|
| Initial downloaded bytes | 2,048,349 | 623,004 | -1,425,345 (-69.6%) |
| Deferred bundle bytes | 0 | 1,428,559 | +1,428,559 (loaded on demand) |
| Total bundle bytes | 2,048,349 | 2,051,563 | +3,214 (+0.16%) |
| Required bundle cold parse worst | 28.96 ms | 0.11 ms | -28.85 ms |
| All-bundle cold parse worst (after optional load) | 28.96 ms | 28.66 ms | effectively unchanged |
| Required bundle warm parse median | 0.02 ms (all) | 0.01 ms (required) | measurement floor |

Bundle sizes after Stage 1:
- `dist/Puppet-Client.bootstrap.js`: 10,984 bytes
- `dist/Puppet-Client.runtime-1.js`: 299,293 bytes (no Branding asset)
- `dist/Puppet-Client.runtime-2.js`: 312,727 bytes (essential executors and shared rules)
- `dist/Puppet-Client.runtime-3.js`: 1,428,559 bytes (optional; Branding + control UIs)

Verification:
- Full test suite: 215 tests pass, 0 fail (including loader deferred-load, concurrent request, missing optional bundle, hash failure, execution failure and UI activation/branding tests).
- Production build succeeds and manifest hashes match generated bundles.
- Live Bondage Club/browser network timing remains unmeasured in this environment.
