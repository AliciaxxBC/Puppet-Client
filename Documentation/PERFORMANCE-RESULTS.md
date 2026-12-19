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
- Full test suite at Stage 1: 215 tests pass, 0 fail (including loader deferred-load, concurrent request, missing optional bundle, hash failure, execution failure and UI activation/branding tests).
- Production build succeeds and manifest hashes match generated bundles.
- Live Bondage Club/browser network timing remains unmeasured in this environment.

## Stage 2 — Adaptive room reconciliation

Changes:
- Each room scan reads `ChatRoomCharacter` once and caches the room identities/names for reconciliation priority, UI names and routing helpers. Repeated room reads per scan and per name lookup are removed.
- Polling remains the reliable fallback at 2 s when no game update hook is available.
- When the game exposes `ChatRoomCharacterUpdate`, it is wrapped once per active session (original arguments/return value preserved; duplicate event bursts debounce to one scan). While that hook is active, the stable polling fallback slows to 5 s because room updates arrive on the event.
- Hidden tabs reduce the fallback room scan to 15 s while keeping maintenance, journal retries and connection recovery timers unchanged. Returning to a visible tab runs an immediate safe scan/reconciliation and resets peer backoff.
- Session stop removes the timer and listeners and restores the original game hook only if it is still the active wrapper. A hook that another script later replaced cannot receive scans after stop.
- Online recovery, peer verification, request cooldown, retry/backoff, journal retry and all authenticated message handling are unchanged.

| Metric | Baseline | Stage 2 fallback (no hook) | Stage 2 with hook | Stage 2 hidden tab |
|---|---:|---:|---:|---:|
| Idle room-array reads per 120 s | 434 | 128 (-70.5%) | 56 (-87.1%) | 24 (-94.5%) |
| Saved-peer detection latency median | 800 ms | 800 ms (unchanged) | 40 ms | not measured |
| Saved-peer detection latency worst | 1,760 ms | 1,760 ms (unchanged) | 40 ms | not measured |

Verification at Stage 2:
- Full test suite: 218 tests pass, 0 fail, including new tests for hook forwarding/debouncing/restore, hidden-tab throttling and immediate visible-return reconciliation.
- Existing reconnect, out-of-order/duplicate message, multi-Puppet isolation, Safemode and journal tests remain green.
- Live Bondage Club testing remains unavailable; the hook is optional and fallback polling preserves baseline detection latency.

## Stage 3 — Storage synchronisation optimisation

Changes:
- Only harmless presentation preferences are coalesced: `setControlSettings` (UI preference objects) and `setPanelPositions` (panel/bubble drag positions). Their API now returns a promise that resolves to `true` only after the existing verified sync/read-back succeeds; callers that ignore the promise still work, and rejections are handled without unhandled noise.
- Pending preference writes update local desired state immediately but are persisted together in one verified snapshot on a bounded 250 ms timer from the first write. Identical writes are skipped.
- Every critical write (relationship/world records, peer records, features, control libraries, imposed/requested controls, control history, activity log, journal, acknowledgements, last-controlled-peer) remains immediately and synchronously verified. If a preference write is pending, its changes are merged into that critical snapshot and its timer is cancelled, so no older pending write can overwrite a newer critical write.
- Coalesced writes use the same bounded retries, read-back verification, `ExtensionSettings` rollback and revision ordering as before. On permanent failure the promise rejects and in-memory/persisted state rolls back to the last confirmed snapshot; later writes remain usable.
- Hidden/pagehide flushes pending preferences without waiting for the timer. If a timer API is unavailable, the write flushes immediately.
- Change detection now uses cached comparable serialisation instead of cloning the whole record twice per update.

| Metric | Baseline | Stage 3 | Change |
|---|---:|---:|---:|
| Storage sync writes per 100 rapid UI settings | 100 | 1 | -99 (-99%) |
| Storage workload time (100 updates) | 14.83 ms | 4.43 ms | -10.40 ms (-70.1%) |

Verification at Stage 3:
- Full test suite: 225 tests pass, 0 fail. New `Tests/StorageCoalesce.test.js` covers rapid bursts, latest-wins, identical-write skip, critical writes during pending, bounded retries, rollback, corrupted read-back, interrupted critical write, hidden/pagehide flush, multiple accounts and immediate journal acks.
- Existing persistence, migration, control-state, control-sync, connectivity and activity-log suites remain green.
- Real Bondage Club `ExtensionSettings` server latency and page-unload timing remain unmeasured in this environment.
