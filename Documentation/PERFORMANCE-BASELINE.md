# Performance and reliability baseline — Timed Blindness work

## Starting point

- Branch created from `main` SHA: `5fa4d45c163dd019638a895b0217099744807092`.
- Application/userscript version: `0.18.0`.
- Loader version: `0.16.0`.
- Manifest version: `1`; build ID `f7fc35d6b0d16270`; minimum loader `0.10.1`; protocol `PUPPET/1`; runtime contract `1`.
- Environment for measurements: Node `v26.15.1`, Windows x64, local VM mocks. These are not real Bondage Club browser measurements.

## Bundle composition before optimisation

| Bundle | Bytes | Contents and notes |
|---|---:|---|
| `dist/Puppet-Client.bootstrap.js` | 10,984 | Mod SDK bootstrap only |
| `dist/Puppet-Client.runtime-1.js` | 1,566,686 | Core modules; **1,269,070 bytes are `Core/Branding.js` embedded logo data** |
| `dist/Puppet-Client.runtime-2.js` | 231,946 | Session, Tethering/Control/Logs UI, feature composers, four executors |
| `dist/Puppet-Client.runtime-3.js` | 238,733 | Speech rules/executor, Words/Text Overlay executors, all control UI modules |

Initial downloaded bytes: `2,048,349` (all bundles are currently required and downloaded before execution).

## Baseline measurements

Measured with `node scripts/benchmark.js` (multiple runs; median and worst recorded where useful):

| Metric | Baseline | Notes |
|---|---:|---|
| Initial downloaded bytes | 2,048,349 | From manifest, before any optimisation |
| Total bundle bytes | 2,048,349 | All four bundles |
| Cold bundle parse worst | 28.96 ms | First full parse; warm median 0.02 ms due V8 caching |
| Idle room-array reads per 120 s | 434 | Includes all `ChatRoomCharacter` reads during scans/name refresh |
| Room detection latency (saved peer joins) | median 800 ms, worst 1,760 ms | 2-second polling phase; saved peer discovery |
| Storage sync writes per 100 rapid UI setting updates | 100 | Each `setControlSettings` call serialises and syncs |
| Storage workload time (100 updates) | 14.83 ms | Local mock sync, includes clone/serialize/verify |
| Speech evaluation, 100 blocked + 100 replacements, 120 messages | median 3,082.83 ms, worst 3,170.21 ms | All matching and replacement work included |
| Speech result hash | `c57f65ac4462340058f0a81744bb3b50edb82dbfecade4f5b04a16f5a9de2330` | Must stay identical after optimisation |

## What cannot be measured reliably here

- Real Bondage Club browser time-to-core-UI-ready, real network download time, real browser memory and CPU profiling.
- Real room transport / account-beep latency and delivery under the live game server.
- Automated evidence uses Node VM mocks and deterministic timers. No live-game claim is made.

## Known bottlenecks found in the audit

1. `Core/Branding.js` embeds a 1.27 MB PNG data URI inside `runtime-1`; it is only used to build logo images in the Puppeteer panel and bubble.
2. All control UI modules in `runtime-3` load at startup even though they are not needed until the Control workspace is opened.
3. `Core/Session.js` runs `scanRoomPresence` every 2 seconds forever, even when the tab is hidden or the room is stable.
4. `Core/Storage.js` clones the entire account record, serialises it twice for change comparison, and performs a full clone/sync/read-back for every tiny UI preference change.
5. `Features/Speech-Rules.js` scans every compiled rule against every token segment/window and runs fuzzy Levenshtein checks repeatedly on every message.

## Audit decisions

- Preserve all loader integrity checks, atomic all-required-bundle loading, pinned-commit URLs, size/SHA-256 validation and runtime health gate.
- Any deferred bundle must stay in the manifest allow-list, be fetched from the same pinned commit, and pass size/hash/execution checks before use.
- Preserve session communication safeguards and benchmark command delivery, recovery and state consistency before changing polling or storage behaviour.
- See `Documentation/COMMUNICATION-LIFECYCLE.md` for the full networking and persistence lifecycle and the mandatory reliability gate.
