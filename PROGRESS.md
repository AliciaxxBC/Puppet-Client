# Puppet Client — progress record

Chronological implementation record for the in-GUI tethering rebuild.
Release branch: `main`. Development branches: `tethering-gui-persistence` (previous release), `tethering-gui-fixes` (current).

| Stage | Status | Commit | Tests | Notes |
|---|---|---|---|---|
| 0 — Audit and branch | Complete | base `48499f3` | baseline `npm test`: 62 pass | Created `tethering-gui-persistence` from latest `main`; confirmed push access; inspected engine, session, storage, transport, panel, profile menu, dialogs, features and bundles. |
| 1 — Engine and Dom Client blocking | Complete | see feature commit | `npm test`: 70 pass, 0 fail | Added `domBlocked` to account records; `setDomBlock`, `canBlockDom`, `isDomBlocked`, `revalidateDomBlocks`; engine rejects blocking a Puppet with own Puppets (`TARGET_HAS_PUPPETS`) and blocks outgoing requests/swap/release/commands while Dom Client is blocked (`DOM_BLOCKED`); release/Safeword clear blocks; reconciliation clears invalid blocks without deleting relationships; `dom-block`/`dom-unblock` receive cases use envelope sender. |
| 2 — Durable storage and recovery | Complete | see feature commit | `npm test`: 70 pass, 0 fail | Storage schema 2 with additive migration from schema 1; `domBlocked` default; durable idempotent journal with append/ack; write read-back verification, 3 retries and rollback; Session journal retry, `event-ack`, notices, `getUiSnapshot`, `canBlockDom`, `isDomBlocked`. |
| 3 — In-panel GUI integration | Complete | see feature commit | `npm test`: 70 pass, 0 fail | Created `UI/Tethering-Panel.js` registered as the "Tethering" tab in the existing Puppet Client panel. Status, Tethered By, Your Puppets, room player selector, request, incoming No/Yes gate, separate Confirm screen with own gate, Swap Control, Release, Block/Unblock Dom Client, Allow Tether Requests, Safeword, pending transactions, journal/recovery, Reconcile Now. Reuses `pc-*` styling. |
| 4 — Remove profile integration | Complete | see feature commit | `npm test`: 70 pass, 0 fail | Deleted `UI/Profile-Menu.js` and `UI/Bond-Dialogs.js`; removed profile readiness check and all dialog wiring from loader/runtime; updated bundles; tests assert no profile hook or popup remnants in Core/UI/dist. |
| 5 — Tests and red-team checks | Complete (automation only) | see feature commit | `npm test`: 70 pass, 0 fail; `node --check` pass | Added engine tests for Dom Client default/eligibility/crafted packets/authorization/reconciliation/swap preservation; new `Tests/Persistence.test.js` for migration, journal, write failure rollback, reload/offline Safeword reconciliation, dom block invalidation; rewrote `Tests/UI.test.js` for the Tethering tab and lifecycle cleanup. |
| 6 — Release preparation | Complete | feature `ce608ee`, docs `b2cf3df`, merge `cd64ee3` | PR #2 checks pass; `npm test`: 70 pass, 0 fail; main CI 50387411746 | Pushed `tethering-gui-persistence`, opened PR #2, checks passed, merged into `main` as `cd64ee31883876bcfe6704e01a176048b3ed09e9`. Raw main loader and all four dist bundles matched the merge commit byte-for-byte. |

## Stage details

### Stage 1 — Engine and Dom Client blocking

Files: `Core/Bond-Engine.js`, `Tests/Bond-Engine.test.js`.

- Account record gained `domBlocked: null | { by, at }`; hydrate validates/defaults it.
- `setDomBlock(puppeteer, puppet, enabled, now)` enforces active tether and `TARGET_HAS_PUPPETS`; unblock allowed for blocking Puppeteer or the Puppet; removes block on Release and Safeword.
- `authorizeCommand`, `requestBond`, `requestSwap`, `releaseBond` reject `DOM_BLOCKED`.
- `reconcileAll`/`reconcilePair` clear invalid blocks and preserve relationships.
- `receive` handles `dom-block` / `dom-unblock` using envelope sender only.
- Nested chain and Swap Control tests preserve unrelated Puppets.

### Stage 2 — Storage, journal and Session

Files: `Core/Storage.js`, `Core/Session.js`, `Tests/Persistence.test.js`.

- Schema 2 additive migration; repeat-safe; features/control settings/positions kept.
- Sync verifies read-back, retries 3 times, rolls back on failure.
- Journal append is idempotent by event ID; `ackJournal` removes acknowledged IDs.
- Session appends journal entries for Release, Safeword, Dom block/unblock; retries unacknowledged events; acknowledges received events; exposes UI snapshot and helpers.
- Removed all dialog/popup callbacks from Session.

### Stage 3 — Tethering tab

Files: `UI/Tethering-Panel.js`, `Core/Puppeteer-Core.js`, `Puppet-Client.user.js`, `Tests/UI.test.js`.

- Tab registered as feature `tethering`, title `Tethering`.
- Full tether management and safety UI inside the panel; no floating UI.
- Panel `setDomBlocked` disables Dom actions and keeps the panel; dashboard wording points to the Tethering tab.
- Runtime binds tab refresh on session creation and resets state on account detach/error.

### Stage 4 — Profile removal

Files: deleted `UI/Profile-Menu.js`, `UI/Bond-Dialogs.js`; updated `scripts/build-bundles.js`, `Puppet-Client.user.js`, `dist/*`, `Tests/Loader.test.js`.

- No `DialogMenuButtonBuild`, `DialogMenuButtonClick`, `PuppetProfileMenu`, `PuppetBondDialogs`, profile overlay or safety dock remains in Core/UI/dist.
- `Features/Executors/Sedate.js` keeps its existing game item-menu restriction hooks; these are not profile integration.

### Stage 5 — Verification

- `npm run build:bundles`: four bundles generated.
- `npm test`: 70 tests, 70 pass, 0 fail.
- `node --check` on loader, changed sources and all four bundles: pass.
- Live Bondage Club, real browser view, live delivery and server sync: NOT TESTED.

### Stage 6 — Release

- Push: `tethering-gui-persistence` pushed to `origin`.
- PR: https://github.com/AliciaxxBC/Puppet-Client/pull/2 (checks passed).
- Merge into `main`: `cd64ee31883876bcfe6704e01a176048b3ed09e9`.
- Raw main artifacts matched the merge commit: loader `593d4b7b...`, bootstrap `f8370e09...`, runtime-1 `150b30c7...`, runtime-2 `647cb0ee...`, runtime-3 `1825fc71...`.
- Remaining: manual live-game verification (G1).

## Task 2 — Tethering GUI, permissions and automatic reconciliation (version 0.9.0)

Branch `tethering-gui-fixes`, created from `main` at `12901f7`.

| Stage | Status | Commit | Tests | Notes |
|---|---|---|---|---|
| 1 — Storage/session reliability and automatic reconciliation | Complete | `de4e4e6` | `npm test` pass | Removed manual reconcile dependency; added 2s room scan and room-aware record requests with duplicate-handshake prevention and bounded batches; removed 24-peer truncation; journal never truncates unacknowledged events; added acknowledged-ID replay memory and journal health. |
| 2 — Core/UI permissions, popup and menu cleanup | Complete | `be19bfc` | `npm test` pass | Dom Client block now immediately hides Dashboard/Control nav and workspaces, clears Dom dashboard rows, rejects stale navigation and commands, and restores on unblock. Simplified Tethering sections; removed Reconcile Now; hidden Allow Requests while tethered; added accurate statuses; added independent centered request popup with request and confirm five-second gates. |
| 3 — Focused tests and version | Complete | `ffe49b0` | `npm test`: 76 pass, 0 fail | Added Core-DomBlock, Session-Reconcile tests and new UI/Persistence coverage; version bumped to 0.9.0. |
| 4 — Distribution build | Complete | `ac0a436` | `npm run build:bundles` pass | Rebuilt four dist bundles. |
| 5 — Docs and release | Complete | `3315c8d`, merge `4399193` | `npm test`: 76 pass, 0 fail; PR #3 checks pass | Updated AI_STATE, PROGRESS, TETHERING_SPEC, PROJECT_SPEC, README, FILE_INVENTORY. Pushed `tethering-gui-fixes`, opened PR #3, checks passed, merged into `main` as `4399193`. |

### Task 2 changes

- `Core/Storage.js`: journal preservation on load/append, `journalAcked` bounded replay memory, `getJournalHealth`, all peer records persisted.
- `Core/Session.js`: room-triggered automatic reconciliation, bounded request/journal batches, no peer truncation, snapshot fields `syncingPeers`, `names`, `journalHealth`.
- `Core/Puppeteer-Core.js`: `applyDomBlockVisibility`, stale navigation guard, Dom command rejection, immediate unblock restore.
- `UI/Tethering-Panel.js`: section redesign, no manual reconcile, Preferences hidden while tethered, accurate relationship labels, clear Block Requests vs Block Dom Client (Block Puppeteer) wording, independent central request popup with both five-second gates and cleanup.
- `Tests/Core-DomBlock.test.js`, `Tests/Session-Reconcile.test.js` added; `Tests/UI.test.js` rewritten; `Tests/Persistence.test.js` extended.
- `Puppet-Client.user.js` and `package.json`: version `0.9.0`.
- PR #3 checks passed; merge into `main`: `43991937c03b4acfbba2df2f7086c738db7994bc` (CI run 50391670749 passed).
- Docs commit `87c4527f60ad64868f99d64f19a429bc3894eca9`; main CI run 50391704070 passed. Raw main loader and all four dist bundles matched the commit byte-for-byte.
- Remaining: live Bondage Club verification (G1).

## Task 3 — Permanent loader, Safemode, layering and reconnection (version 0.10.0)

Branch `permanent-loader-safemode`, created from `main` at `6e7a252`.

| Stage | Status | Commit | Tests | Notes |
|---|---|---|---|---|
| 1 — Permanent manifest loader and deployment check | Complete | see feature commit | `npm test` pass | Rewrote `Puppet-Client.user.js` v0.10.0 as stable bootstrap: pin commit, fetch/validate `dist/manifest.json`, path allow-list/order, size, HTML/IIFE checks and SHA-256 for all bundles before executing any code; bounded retries; duplicate guard; startup error badge. Build script now emits deterministic manifest; workflow verifies committed dist matches source and runs tests. |
| 2 — Tether acceptance and Transfer Control | Complete | see feature commit | `npm test` pass | Engine Accept gate is 0 ms (Yes immediate); separate Confirm has 3 s gate. Transfer Control uses same-button 3 s initiation gate and receiver immediate Accept/Decline with no second confirmation; atomic swap/prepare/finalize and nested/cycle rules preserved. |
| 3 — Safemode | Complete | see feature commit | `npm test` pass | Added separate persisted Safemode state with temporary (absolute expiry + high-water) and permanent override, manual restore, automatic expiry restore, monotonic session clock, rollback resistance; blocks new requests/accepts/transfers but never Release or Safeword. Safeword regression check added. |
| 4 — Layering, GUI and Synchronisation removal | Complete | see feature commit | `npm test` pass | Added `Core/Layers.js`; Blindness/Words below menu, active Text Overlay above menu, popups above overlays. Release same-button 3 s gate in dashboard/panel/engine. Safemode UI with remaining/expiry; removed bottom Synchronisation section while keeping journal/sync engine and status error info. |
| 5 — Automatic reconnection | Complete | see feature commit | `npm test` pass | Persisted `lastControlledPeer`, restored only when verified/bonded/authorized/unblocked/not sealed; dashboard auto-selects without manual reselection; release/block/unauthorized clear target; remembered peer prioritised in reconciliation; duplicate-handshake prevention kept. |
| 6 — Integration, docs and release | Complete | `bc6fc60`, `47780f5`, `10b24ff`, merge `6cb425d` | `npm test`: 85 pass, 0 fail; PR #4 checks pass; main CI 50402383760 | Normalized build line endings for deterministic Windows/Linux dist. Pushed `permanent-loader-safemode`, opened PR #4, checks passed, merged into `main` as `6cb425d` (build `50a9fa3e6aa20cac`). Raw main loader, manifest and all four bundles matched the merge commit byte-for-byte. |

### Task 3 changes

- `Core/Layers.js` (new): centralized BLINDNESS, WORDS, PANEL, TEXT_OVERLAY, POPUP, TYPE_OVERLAY, ERROR_BADGE priorities.
- `Puppet-Client.user.js`: v0.10.0 manifest-driven permanent loader; no eval/new Function; validates every bundle before execution; bounded exponential backoff; startup error badge; startup retry wrapper; Mod SDK and pre-login preserved.
- `scripts/build-bundles.js`: Layers in runtime-1; deterministic `dist/manifest.json` with version, build ID, minLoaderVersion and per-bundle size/SHA-256.
- `.github/workflows/bond-engine.yml`: builds bundles, fails on `git diff --exit-code -- dist`, runs tests.
- `Core/Bond-Engine.js`: ACCEPT_DELAY_MS=0, CONFIRM_DELAY_MS=3000, TRANSFER/RELEASE confirm 3000; Transfer Control implicit requester accept + immediate receiver accept; Release `initiatedAt` engine gate; Safemode state, temporary/permanent override, high-water touch and expiry restore; SWAP transaction kind preserved.
- `Core/Storage.js`: additive `relationship.safemode` and `lastControlledPeer` defaults/migration/validation.
- `Core/Session.js`: trusted monotonic clock, Safemode actions and maintenance, release/transfer `initiatedAt`, fingerprint excludes Safemode high-water, remembered peer reconciliation priority.
- `Core/Puppeteer-Core.js`: layer constants, remembered selection restoration and clearing, dashboard same-button 3 s gates for Transfer Control and Release.
- `UI/Tethering-Panel.js`: immediate Yes/Accept popup, 3 s Confirm only, Transfer wording, same-button Transfer Control and Release gates, Safemode UI, removed Synchronisation section, status feedback retained.
- `Tests/Bond-Engine.test.js`, `Tests/Loader.test.js`, `Tests/Layers.test.js` (new), `Tests/UI.test.js`, `Tests/Core-DomBlock.test.js`, `Tests/Session-Reconcile.test.js`, `Tests/Persistence.test.js` updated for the new requirements.
- `package.json`: version 0.10.0; test script includes Layers.
- Release: PR https://github.com/AliciaxxBC/Puppet-Client/pull/4 merged into `main` as `6cb425d2684e59fb67ef2eede1b7002e0bebeacd`; CI run 50402383760 passed; raw main loader `b1af1b36...`, manifest `247d7a64...`, bootstrap `ab51c1c2...`, runtime-1 `1120ec02...`, runtime-2 `4ff034e6...`, runtime-3 `6faacb50...` all MATCHED the merge commit.
- Remaining: live Bondage Club verification (G1).

## Task 4 — Permanent loader startup failure repair and AI context rebuild (version 0.10.1)

Branch `fix/loader-encoder-startup`, created from `main` at `74a8229`.

| Stage | Status | Commit | Tests | Notes |
|---|---|---|---|---|
| 0 — Full audit | Complete | base `74a8229` | baseline `npm test` pass after LF `dist/` rebuild (initial Windows CRLF checkout made bundle-size test fail) | Read loader, build script, workflow, all Core/UI/Features modules by header/global map, docs and all 7 test files. Confirmed root cause of `encoder.encode is not a function`. |
| 1 — Encoding repair | Complete | `7d19cce` | `npm test`: 95 pass, 0 fail; `node --check` pass | Root cause: `ROOT.TextEncoder` is the constructor; `TextEncoder` has no static `encode()`. Added `getUtf8Encoder()` using `new Encoder()` and validating `instance.encode`; sha256Hex and downloadBundle require it; removed `source.length` fallback. Bumped loader/package to 0.10.1 and manifest `minLoaderVersion` to 0.10.1. |
| 2 — Loader verification and repair | Complete | `7d19cce` | Loader tests: 15 pass | Added mocked-browser VM integration tests against the real `Puppet-Client.user.js`: UTF-8/Unicode byte validation, char-length rejection, hash mismatch, missing bundle/404 fail-closed, transient retry, API fallback to cache-busted main, unchanged loader starts newer build without reinstall, duplicate guard, execution order. Added `.gitattributes` (`dist/** -text`) for LF determinism. |
| 3 — Startup compatibility | Complete | `7d19cce` | `npm test`: 95 pass | Audited loader execution routes (nonce inline, Blob, external), Mod SDK gate, pre-login monitor, account attach/detach, duplicate guard. No other confirmed startup defects found. Old 0.10.0 installed loader now stops at manifest `minLoaderVersion` with a clear update message if it reaches the new manifest. |
| 4 — AI context rebuild | Complete | docs commit (this commit) | `npm test`: 95 pass | Rewrote `AI_STATE.txt` from verified source with sections A–J (identity, architecture, ownership, lifecycle, loader/update, workflow, rules, known issues, recent changes, agent instructions). Updated `Documentation/PROJECT_SPEC.md`, `Documentation/VIOLENTMONKEY_LOADERS.md`, `Documentation/FILE_INVENTORY.md` to 0.10.1 and the loader encoding fix. |
| 5 — Final integration | Complete | `7d19cce`, `31c8c7e`, `d9b86bc`, merge `a627c31` | `npm run build:bundles` pass; `git diff --exit-code -- dist` pass; `npm test`: 95 pass; main CI run 50404437259 success | Branch `fix/loader-encoder-startup` pushed, merged into `main` as `a627c319e70c12b762c24ab4bef2cea8cae3f357`, and pushed. Hosted raw `main` manifest and all four bundles matched the merge commit byte-for-byte; hosted raw loader matched the committed LF blob and contains the `getUtf8Encoder()`/`new Encoder()` fix and `LOADER_VERSION="0.10.1"`. Live Bondage Club verification remains NOT TESTED. |

### Task 4 details

- Original error: `Puppet Client could not start: encoder.encode is not a function`.
- Root cause: `Puppet-Client.user.js` assigned `const encoder = ROOT.TextEncoder || ...` (the constructor) and called `encoder.encode(...)` in `downloadBundle()` and `sha256Hex()`. Browsers expose `encode` only on `TextEncoder` instances.
- Fix: `new TextEncoder()` instance via `getUtf8Encoder()`; explicit error if UTF-8 encoding/SHA-256 is unavailable; no silent character-length fallback.
- Files: `Puppet-Client.user.js`, `package.json`, `scripts/build-bundles.js`, `dist/manifest.json`, `Tests/Loader.test.js`, `.gitattributes`, `AI_STATE.txt`, `PROGRESS.md`, `Documentation/VIOLENTMONKEY_LOADERS.md`, `Documentation/PROJECT_SPEC.md`, `Documentation/FILE_INVENTORY.md`.
- Distribution: app bundles unchanged; manifest regenerated for version 0.10.1 and `minLoaderVersion` 0.10.1 (buildId unchanged because bundle hashes are unchanged).
- Remaining: live Bondage Club verification (G1); existing 0.10.0 installations need their userscript manager's `@updateURL` auto-update check to fetch loader 0.10.1.
- Merge into `main`: `a627c319e70c12b762c24ab4bef2cea8cae3f357` (pushed to `origin/main`).
- Main CI: workflow "Puppet Client core regression tests" run 50404437259 completed success for the merge commit.
- Hosted raw verification: `dist/manifest.json` and `dist/Puppet-Client.bootstrap.js`, `runtime-1.js`, `runtime-2.js`, `runtime-3.js` matched the merge commit byte-for-byte; hosted `Puppet-Client.user.js` matched the committed blob (SHA-256 `b6640b2d97ba2faecb84a34917586ba576bba5c05ec0dec36fb174fa19e08d25`) and contains `getUtf8Encoder()` using `new Encoder()` with `LOADER_VERSION="0.10.1"`.
- Deployment is live on `main`; live Bondage Club testing (G1) is still NOT TESTED.

## Task 5 — Tethering workflow, saved/custom Text Overlay, watermark and polish (version 0.11.0)

Branch `main`.

| Stage | Status | Commit | Tests | Notes |
|---|---|---|---|---|
| 0 — Audit | Complete | base `940f8c0` | baseline `npm test`: 95 pass | Audited loader, tethering panel, Puppeteer core, storage, transport (900-char beep limit), Text Overlay control/executor, layers, build script and all 7 test files. |
| 1 — Tethering to Control | Complete | see commit | `npm test`: 97 pass, 0 fail | `selectParticipantAndOpen` validates eligibility and atomically selects + activates Control; Tethering button is now **Open Control**, targets its own Puppet, shows selected state, and reports ineligible players. |

### Stage 1 details

- `Core/Puppeteer-Core.js`: added `selectParticipantAndOpen(id, featureId)` and `getActiveFeature()`. Rejects stopped/sealed/blocked, missing/unbonded/unauthorised players and missing workspaces before changing selection. Restores the panel when minimised.
- `UI/Tethering-Panel.js`: replaced **View Controls** with **Open Control**; calls `selectParticipantAndOpen(puppetId, "control")`, shows feedback on failure, keeps a single selection listener to update the "Selected" state without rebuilding the panel.
- `Tests/UI.test.js`, `Tests/Core-DomBlock.test.js`: new tests for button flow, selected state, missing workspace, revoked/blocked/disconnected players.
- Tests: `npm run build:bundles`, `npm test` (97 pass). Live Bondage Club: NOT TESTED.

### Stage 2 details — Saved Text Overlays

- `Core/Storage.js`: additive `libraries` map with validated `getControlLibrary(featureId)` / `setControlLibrary(featureId, value)` (12 KB cap), preserved across reloads.
- `Core/Puppeteer-Core.js` feature API and `UI/Control-Panel.js` context: `getLibrary()` / `setLibrary(value)`.
- `Features/Controls/Text-Overlay.js`: compact **Saved overlays** list (up to 20 entries, name + Edit/Apply/Delete), optional overlay name field, **Save new** / **Update** / **New** editor states, two-click delete confirmation (never clears the remote screen), Apply reuses `textOverlay.set` with `enabled: true` through the existing permission checks. Saved templates store `enabled: false` so templates are not active overlays. Empty/oversized text rejected; Unicode preserved.
- `Tests/TextOverlay.test.js` (new, wired into `npm test`): storage library persistence/validation; create/edit/apply/delete without duplicates; persistence across remount; 20-entry limit; unverified tether refuses Apply.
- Tests: `npm run build:bundles`, `npm test` (101 pass). Live Bondage Club: NOT TESTED.

### Stage 3 details — Advanced Text Overlay customisation

- `Features/Text-Overlay-Shared.js` (new, runtime-3 before executor/control): single source for font/position tables, overlay defaults, lenient `sanitiseOverlay`, strict `normaliseOverlay`, `coordinates`, and `textStyles` (opacity, weight, alignment, line height, letter spacing, max width, outline/shadow, background darkness, safe wrapping). Loaded by both receiver and controller so rendering and validation match.
- `Features/Executors/Text-Overlay.js`: validates core fields strictly, accepts legacy payloads, gives advanced fields safe defaults, renders only via `textContent` and whitelisted style values (no HTML/CSS/JS injection). Removes layer on off/cleanup.
- `Features/Controls/Text-Overlay.js`: collapsed **Advanced appearance** group (opacity, weight, alignment, line spacing, letter spacing, max width, outline/shadow, background darkness); live preview mirrors all styles; saved overlays and Apply include every field; old saved configs and old Puppet responses load with defaults.
- `scripts/build-bundles.js`: added shared module to runtime-3 (same four bundles/manifest format).
- Tests: `Tests/TextOverlay.test.js` extended with executor validation/rendering/persistence/cleanup, control advanced preview/save/apply and legacy compatibility. `npm run build:bundles`, `npm test` (106 pass). Live Bondage Club: NOT TESTED.

### Stage 4 details — Full-screen repeating watermark

- `Core/Layers.js`: added `WATERMARK` (above Words/Blindness, below the Puppet Client menu) so the watermark never covers application controls; `Tests/Layers.test.js` asserts the order.
- `Features/Text-Overlay-Shared.js`: watermark schema (`watermarkDefaults`, lenient `sanitiseWatermark`, strict `normaliseWatermark`, 120-char text / 800-char config caps), XML-escaped SVG tile generator, `watermarkStyles` (fixed 200vmax rotated layer, repeat, opacity, pointer-events none, overflow hidden, z-index) and `watermarkPreviewStyles`.
- `Features/Executors/Text-Overlay.js`: `textOverlay.watermark.set/get/clear` commands with strict validation and safe defaults; one non-interactive fixed layer with a repeating SVG background (no per-word DOM elements); debounced 120 ms resize listener updates only the existing layer's style; independent storage key `text-overlay-watermark`; presence includes `watermark`; cleanup removes layer, listener, timer and commands. Ordinary Text Overlay untouched by watermark clear and vice versa.
- `Features/Controls/Text-Overlay.js`: **Screen watermark** card with text, colour, size, opacity, angle, horizontal/vertical spacing, weight, outline/shadow, position offsets; local **Preview/Hide preview** (rAF-throttled), **Activate/Deactivate on Puppet**, **Restore defaults**; remote state sync (`textOverlay.watermark.get`) after the overlay state; clear message when an older Puppet client replies `unsupported`.
- `Tests/TextOverlay.test.js`: executor watermark validation/escaping/rendering/persistence/resize debounce/no duplicate listeners/cleanup/restore; control configuration, preview, activate/deactivate independence and unsupported/unverified handling. `npm run build:bundles`, `npm test` (110 pass). Live Bondage Club: NOT TESTED.

### Stage 5 details — UX refinement

- `UI/Control-Panel.js`: target banner now shows verified/tether status, updates on participant status changes as well as selection, explains how to select a Puppet via Dashboard or Tethering **Open Control**, and has `aria-live="polite"`; Escape clears the search box. Cleanup removes the new status subscription.
- `Core/Puppeteer-Core.js`: dashboard empty-selection wording points to **Open Control in Tethering**.
- `Features/Controls/Luck.js`, `Sedate.js`, `Type.js`, `Words.js`, `Blindness.js`: "no Puppet selected" messages now consistently point to Dashboard or **Open Control in Tethering**.
- `Features/Controls/Text-Overlay.js`: tooltips on Apply, Clear and the overlay switch; `aria-live="polite"` on overlay status, confirmed overlay state, watermark state and status line.
- Tests: `npm run build:bundles`, `npm test` (110 pass). Live Bondage Club: NOT TESTED.

### Stage 6 details — Performance and reliability

- `Features/Controls/Text-Overlay.js`: saved-overlay rows are built once and only their Edit/Apply/Delete disabled states are refreshed (`refreshSavedButtons`) for participant status, pending and confirmation changes. Full list rebuilds now happen only when saved entries or editing state change; delete confirmation timers are preserved across status updates.
- Verified no duplicate resize/listener subscriptions: watermark executor keeps one `resize` listener only while active and removes it on deactivate/cleanup; control preview uses a single rAF-coalesced `resize` listener and clears pending frames on unmount; Tethering selection listener is removed in `stop()`.
- Tests: `Tests/TextOverlay.test.js` adds a saved-row identity test proving no DOM rebuild on status/pending changes. `npm run build:bundles`, `npm test` (111 pass). Live Bondage Club: NOT TESTED.

### Stage 7 details — Integration, version and documentation

- Version `0.11.0`: `package.json`, `Puppet-Client.user.js` `@version` and `LOADER_VERSION`; `scripts/build-bundles.js` `MIN_LOADER_VERSION` remains `0.10.1` so installed 0.10.1+ loaders keep auto-updating. Rebuilt all four bundles and `dist/manifest.json` (version 0.11.0, build `4d9f30abe134b187`).
- Documentation: `AI_STATE.txt` (sections A–J updated, new section K for Task 5 architecture/rules/limitations), `Documentation/PROJECT_SPEC.md`, `Documentation/TETHERING_SPEC.md` (Open Control, watermark layering, verification), `Documentation/FILE_INVENTORY.md`, `README.md`.
- Production checks: `npm run build:bundles`, `npm test` (111 pass, 0 fail), `node --check` on loader, changed sources and all four bundles, `git diff --exit-code -- dist`.
- Remaining limitations: live Bondage Club verification NOT TESTED (real browser layout, SVG background rendering, live room/beep delivery, ExtensionSettings sync, real multi-account flows). Beep transport still has its pre-existing 900-character packet limit for cross-room commands; saved overlays accommodate typical text/config sizes.

### Task 5 commit SHAs (all pushed to `main`)

- Stage 1 — `9c26190` feat: select Puppet and open Control from Tethering in one step
- Stage 2 — `213576c` feat: reusable saved Text Overlays with edit, apply and delete
- Stage 3 — `10e7fc6` feat: advanced Text Overlay styling with shared validation and preview
- Stage 4 — `782d29d` feat: full-screen repeating watermark overlay with remote control
- Stage 5 — `da7f87c` polish: consistent target wording, live status and accessibility hints
- Stage 6 — `b889f25` perf: reuse saved overlay rows instead of rebuilding on status changes
- Stage 7 — `d393533` chore: release 0.11.0 with docs for Tethering workflow, Text Overlay and watermark
- Hosted `main` verification after Stage 7: `dist/manifest.json`, bootstrap and runtime-1/2/3 matched the committed files byte-for-byte (SHA-256); hosted `Puppet-Client.user.js` reports `@version 0.11.0` and `LOADER_VERSION="0.11.0"`.

## Task 6 — Premium GUI redesign, unified design system and UX polish (v0.12.0)

Branch: `main` (latest baseline `682a597`). Workstreams are done as staged passes by the lead/architect, design-system, screen, performance and QA roles (parallel agents are not available in this environment).

### Stage 0 — GUI audit

**Screens and ownership (before redesign):**

| Screen | Module | Styling source | Shared pieces | Main inconsistencies / UX gaps |
|---|---|---|---|---|
| Panel shell, header, nav, footer, bubble | `Core/Puppeteer-Core.js` (`pc-core-style`) | inline core CSS: near-black `#0b080c`, pink `#e85a9e/#ff8fc6`, many one-off pinks and borders | `.pc-button`, `.pc-card`, `.pc-title`, `.pc-muted`, `.pc-status`, `.pc-field` | Glow-heavy panel border/shadow; nav has no grouping or icons; header has no clear subtitle hierarchy; `.pc-button` is one generic pink style; no primary/secondary/destructive hierarchy; pill-shaped pink bubble with strong glow; no focus styling; narrow viewport collapses to a 112px nav leaving very little stage width. |
| Dashboard | `Core/Puppeteer-Core.js` (`renderDashboard`, `buildUI`) | mix of `pc-core-style` classes and undefined layout classes (`.pbd-actions` used in JS but not styled) | `.pc-card`, `.pc-peer`, `.pc-button` | Selected-target information is a plain card and is not visually prominent; connection card is a separate plain block; peer actions use the same pink button for ordinary selection, Transfer and Release; release/transfer lack destructive distinction; technical IDs compete with player names; no status indicator dot. |
| Control catalogue and detail view | `UI/Control-Panel.js` (`pc-control-panel-style`) | own CSS block using the same colours but separate duplicated button/input/card rules | `.pc-button` from core plus `.pc-control-*` classes | Heading/target/search/grid/detail styling is not aligned with core radii or surfaces; target banner is a single text line with no active-player emphasis; grid cards have no selected/focus treatment; search input uses a different radius/height; feature controls inside detail view implement their own buttons and inputs. |
| Tethering tab | `UI/Tethering-Panel.js` (`pc-tethering-style`) | own CSS block, mostly hex duplicates of core | `.pc-button`, `.pc-tether-*` | Section cards, statuses and notices use ad-hoc colours; all status labels are the same pink (Connected/Connecting/Offline look alike); all actions use the same button style (Open Control, Transfer, Release, Block, Safeword, Request); player rows lack a clear identity/status/action hierarchy; empty and notice states are plain text. |
| Tethering request/confirm popup | `UI/Tethering-Panel.js` (`pc-tethering-popup-style`) | separate centered dialog CSS | `.pc-button` from core (must be styled even though popup is outside `#pc-puppeteer`) | Dialog has a strong pink border/glow, no close/backdrop treatment, all actions are pink; Yes/Confirm are not visually primary; No/Cancel are not secondary; appears without motion; title/body spacing is hand-tuned. |
| Text Overlay + Watermark workspace | `Features/Controls/Text-Overlay.js` (`lto-*`) | own CSS: `.lto-card`, `.lto-input`, `.lto-button`, `.lto-mini` duplicate input/button styles | `.pc-control-target`, `.pc-control-*` from Control | Long single-column form: editor, saved list, preview, live switch, actions and watermark render as one continuous stack; normal overlay and watermark are not separated by mode; watermark fields are an undifferentiated grid; saved list uses mini buttons with their own colours; no clear group headings; preview and live actions are far apart. |
| Luck | `Features/Controls/Luck.js` | relies on `.pc-control-*` only | `.pc-control-target`, `.pc-control-field`, `.pc-control-toggle`, `.pc-control-value`, `.pc-control-multiplier`, `.pc-control-state`, `.pc-control-note` | Uses the control-panel generic form styles; effective multiplier box and plain number input look like a basic HTML form; no card grouping. |
| Blindness | `Features/Controls/Blindness.js` (`lb-*`) | own CSS block with independent `.lb-card`, `.lb-choice`, `.lb-number`, `.lb-range`, `.lb-toggle` rules | `.pc-control-target`, `.pc-control-state` | Duplicate card/input/button styling with different radii and colours; toggle/coverage/range controls do not match the shared control styles; preview cards are close to target direction already. |
| Sedate | `Features/Controls/Sedate.js` (`pc-sedate-*`) | own CSS block with a custom toggle switch and `<details>` sections | `.pc-control-target`, `.pc-control-state` | Good grouped collapsible structure, but separate colour tokens, custom switch and radii differ from other screens; feedback strip and note styling are one-off. |
| Type | `Features/Controls/Type.js` (`lt-*`) | own CSS block with `.lt-card`, `.lt-button`, `.lt-number`, `.lt-toggle`, `.lt-sentence` | `.pc-control-target`, `.pc-control-state` | Duplicate card/button/input styles; actions use a two-column button row with its own colours; status/note text is separate from the main card. |
| Words | `Features/Controls/Words.js` (`lw-*`) | own CSS block with `.lw-card`, `.lw-button`, `.lw-input`, `.lw-stat`, gradient progress bar | `.pc-control-target`, `.pc-control-state` | Duplicate card/button/input styles; progress bar uses a gradient; stat cards use one-off pink values; same two-button action pattern as Type but styled differently. |
| Notifications/errors | Tethering notice, control status lines, loader `showErrorBadge` | inline per-screen CSS and loader inline `cssText` | none | Feedback is plain coloured text or one-off boxes; error badge uses a separate style not tied to the app palette; no consistent success/warning/error/info treatment. |

**GUI architecture findings:**

- There is no shared design-token layer. The same surfaces, borders, radii, text colours, inputs and buttons are re-declared in `Core/Puppeteer-Core.js`, `UI/Control-Panel.js`, `UI/Tethering-Panel.js` and each feature control.
- Shared class names exist (`.pc-button`, `.pc-card`, `.pc-control-target`, `.pc-control-state`) but only core classes are truly shared; feature screens use prefixed button/input classes with their own visual rules.
- All panel screens live inside `#pc-puppeteer` (`Core/Puppeteer-Core.js` injects `pc-core-style` and builds the shell before login); Tethering and Control mount into `#pc-stage`; feature screens mount inside Control's detail view. The request popup and loader error badge attach to `document.body` and therefore need their own access to shared tokens.
- GUI cleanup is already sound: style elements are removed on feature unmount/stop, workspace DOM is removed on unregister/stop, observers/listeners are owned and removed. The redesign must keep this model and must not add polling/observers/timers.
- Layer priorities stay centralized in `Core/Layers.js` (BLINDNESS < WORDS < WATERMARK < PANEL < TEXT_OVERLAY < POPUP < TYPE_OVERLAY < ERROR_BADGE).

**Redesign plan:** Stage 1 adds scoped `--pc-*` design tokens and shared component classes (buttons, inputs, cards, typography, badges, focus states, reduced motion) to the core style and makes Tethering/Control/feature screens consume them. Stage 2 redesigns Dashboard and Control. Stage 3 redesigns Tethering and the request popup. Stage 4 turns Text Overlay into a two-mode Messages/Watermark workspace. Stage 5 brings Luck, Blindness, Sedate, Type and Words onto the same system. Stage 6 refines dialogs, feedback, hover/focus and error badge. Stage 7 fixes narrow layouts and checks CSS/DOM efficiency. Stage 8 is final QA, docs, version and release.

**Baseline checks:** `npm test` = 111 pass, 0 fail. Live Bondage Club visual verification is NOT TESTED.

### Stage 1 — Shared design system

- `Core/Puppeteer-Core.js` (`pc-core-style`) now owns the scoped `--pc-*` token set (charcoal surfaces, restrained pink accent, semantic success/warning/danger/info colours, spacing, radii, control height, font stack, shadows, focus ring, motion timing) on the panel, restore bubble, request popup and error badge. Game CSS is untouched.
- Shared component rules added: type scale (`.pc-title`, `.pc-section-title`, `.pc-card-title`, `.pc-kicker`, `.pc-muted`, `.pc-label`, `.pc-value`), cards (`.pc-card`, nested/accent variants), buttons (secondary `.pc-button` default, `.pc-button--primary`, `.pc-button--danger`, `.pc-button--ghost`, `.pc-button--compact`, `.pc-button--icon`, pressed state), inputs (`.pc-input`, `.pc-select`, `.pc-textarea`, `.pc-field`, `.pc-range`, `.pc-toggle`, `.pc-value-row`), status pills (`.pc-pill--ok/warn/danger/accent/muted`), notices (`.pc-notice--success/warning/error`) and empty states (`.pc-empty`).
- Panel shell restyled with the tokens: quieter border/shadow, brand mark, uppercase nav label, icon minimise button, footer status bar, rounded restore bubble, focus-visible rings, thin scrollbars and reduced-motion handling. Class names and IDs used by tests and modules are preserved.
- Tests: `npm run build:bundles`; `npm test` = 111 pass, 0 fail. Live Bondage Club: NOT TESTED.

### Stage 2 — Dashboard and Control

- Dashboard (`Core/Puppeteer-Core.js`): new page heading (kicker + title + subtitle); dedicated elevated Current Target panel with target name, status pill (Connected / Not verified / No target), player ID and honest connection text; compact Connection card; Tethered Puppets header with count pill; empty state card; peer cards with player name, technical ID as secondary text, ACTIVE/RELEASED pill, and action hierarchy (View Puppet primary, Transfer Control secondary, Release danger). Selected target updates live via `updateSelectionLabel`.
- Control (`UI/Control-Panel.js`): new page heading, prominent Current Target panel with status pill and verified connection line, consistent search input, 2-column feature grid (collapses to 1 column on narrow widths) with aligned cards, subtle arrow/hover/focus states, empty state, consistent detail header/back button/error notice. Control API, permissions, feature context and search/Escape behaviour are unchanged.
- Tests: `npm run build:bundles`; `npm test` = 111 pass, 0 fail. Live Bondage Club: NOT TESTED.

### Stage 3 — Tethering and player management

- `UI/Tethering-Panel.js`: token-based Tethering layout; page heading with kicker; semantic section cards with subtle accent bars; compact player rows with name, verified/offline pill (green Connected, amber Connecting/Awaiting verification, grey Offline), secondary meta and clear actions. Action hierarchy: Open Control / Request Tether / Enable Safemode / Restore Safemode primary; Transfer Control, Unblock, overrides and Tether Requests preference secondary; Release, Block Dom Client, Block Requests and Safeword danger. Release is last in the Puppet row. Selects use shared `.pc-select`; notices use semantic success/error notice styles; empty states use dashed empty panels; pending/Safemode countdowns use the warning strip.
- Request/confirm popup restyled with tokens, softer dialog border/shadow, kicker label, primary Yes/Accept/Confirm and secondary No/Decline/Cancel, warning countdown strip, short fade/scale appearance (disabled for reduced motion), `aria-modal`, and the existing z-index (test-verified).
- No tethering, permission, consent, gate or engine logic changed. Tests: `npm run build:bundles`; `npm test` = 111 pass, 0 fail. Live Bondage Club: NOT TESTED.

### Stage 4 — Text Overlay and Watermark workspace

- `Features/Controls/Text-Overlay.js`: Text Overlay is now a two-mode workspace with a segmented **Messages / Watermark** control at the top. Both modes stay mounted with independent state, so switching never clears drafts, saved overlays or watermark settings. Tabs support click and Left/Right keyboard navigation with `aria-selected`/tabindex.
- Messages mode: compact **Saved overlays** library card first (New, Save new, compact name/Edit/Apply/Delete rows, edit hint, empty state), then **Message editor** card grouped into Content, Appearance, Position & layout and collapsed Advanced appearance, then **Preview & activation** card with the live preview, Overlay on Puppet switch, Apply/Clear and confirmed-state strip. Primary Apply/Save new, secondary Clear/Preview/New/Edit, danger Delete; inputs/ranges/selects/toggles use shared `.pc-input`/`.pc-range`/`.pc-select`/`.pc-toggle` styles.
- Watermark mode: separate panel containing the Screen watermark card, now grouped into Text, Appearance, Angle, Spacing & density and Position, followed by preview, confirmed state and Preview / Activate on Puppet / Restore defaults actions. Local preview and remote-state logic unchanged; preview renders when switching to Watermark while visible.
- Tested class names and behaviours (saved list, preview text, watermark preview/layer, edit hint, status, button labels) are preserved. Tests: `npm run build:bundles`; `npm test` = 111 pass, 0 fail. Live Bondage Club: NOT TESTED.

### Stage 5 — Remaining features and settings screens

- Added shared feature-workspace helpers to `pc-core-style` (`.pc-feature`, `.pc-feature-card`, `.pc-feature-head`, kicker/title/description, `.pc-feature-actions`, status/note) so every control screen shares cards, spacing and type hierarchy.
- **Luck**: now a card with feature heading, switch row, labelled numeric field with scale, effective-luck summary panel and note; uses shared `.pc-input`/`.pc-toggle`; all read/send/response logic unchanged.
- **Blindness**: root and sections use feature cards; headings use feature kicker/title; toggles use shared `.pc-toggle`; coverage choices use compact shared buttons with pressed state; number/range use shared `.pc-input`/`.pc-range`; preview cards preserved with token-based borders/labels; settings, preview math, send and restore logic unchanged.
- **Sedate**: collapsible section styling moved to tokens; shared `.pc-toggle` replaces the one-off switch; pill uses shared pill; feedback strip/notes use design tokens; restriction keys, send/response logic and expandable structure unchanged.
- **Type**: card + feature heading; textarea number and switches use shared controls; primary Send / secondary Clear buttons; status/note use shared feature typography; validation, send/clear and response logic unchanged.
- **Words**: card + feature heading; shared input/buttons; stat boxes use tokens, progress bar is a solid accent fill (gradient removed); lock strip uses neutral/warning tokens; word-count, lock and response logic unchanged.
- Tests: `npm run build:bundles`; `npm test` = 111 pass, 0 fail. Live Bondage Club: NOT TESTED.

### Stage 6 — Dialogs, notifications and micro-interactions

- Loader startup error badge (`Puppet-Client.user.js`) restyled to the design palette: dark danger surface, muted red left accent, softer radius/shadow, 600-weight body text, dismiss-on-click preserved. Core tokens also target `.pc-error-badge`.
- Dialog/notification consistency: request/confirm popup uses the shared button hierarchy, kicker and warning countdown with a short reduced-motion-safe appearance; Tethering feedback uses semantic success/error notice styles; feature status lines use shared feedback/status typography; countdown gates show the waiting state inside the disabled button and warning strip.
- Micro-interactions: shared 120 ms transitions for buttons, nav items, cards and tabs; consistent focus-visible ring on buttons, inputs, cards, tabs, summaries and saved-name buttons; hover/active/pressed/disabled states; solid or subtle surfaces only (no large gradients/glow/blur); `prefers-reduced-motion` disables all transitions and the popup animation. No new timers, observers or polling.
- Tests: `npm run build:bundles`; `npm test` = 111 pass, 0 fail. Live Bondage Club: NOT TESTED.

### Stage 7 — Responsive and performance refinement

- Responsive: at ≤560 px the panel uses a horizontal scrollable tab strip above the workspace instead of a 112 px sidebar, so the stage keeps nearly full width; subtitle hides, stage/header/footer padding tighten, feature grids collapse to one column at ≤420 px, action rows wrap/fill, Tethering rows become single-column, popup stays within 92vw, long names/descriptions wrap or clamp with titles. Text Overlay saved list has its own scroll area; advanced settings collapse and stay in a two-column grid until the narrow breakpoint.
- Performance/CSS ownership audit: shared tokens and components exist once in `pc-core-style`; Control-Panel/Tethering/feature style tags are each created on mount and removed on cleanup; no new listeners, observers, intervals or rAF loops were added; the existing Tethering room interval, popup tick, Text Overlay rAF preview, watermark debounce and Safemode timers are unchanged and cleaned up as before. DOM rebuilds remain limited to selection/status transitions and explicit actions; saved-overlay row reuse is preserved.
- Tests: `npm run build:bundles`; `npm test` = 111 pass, 0 fail. Live Bondage Club: NOT TESTED.

### Stage 8 — Final visual QA, fixes, documentation and release (v0.12.0)

- Visual QA pass: rendered the real `dist` bundles in a local headless-Chrome harness at 1400×900 and 480×820 and inspected Dashboard, Control, Tethering, request/confirm popups, Text Overlay (Messages + Watermark), Luck, Blindness, Sedate, Type, Words, and narrow Dashboard/Text Overlay. Screenshots are in `Documentation/GUI-REDESIGN/` (before from baseline `682a597`, after from 0.12.0). This is a local browser harness, **not live Bondage Club**.
- Bugs found by visual QA and fixed:
  - Reversed `make(tag, className, value)` / `el(tag, className, text)` arguments showed class names as visible kicker/group/title text in Control, Tethering, Text Overlay, Blindness, Luck, Type and Words. All such calls fixed.
  - Blindness/Type companion numeric inputs (`lb-number`, `lt-number`) were stretched by the shared `.pc-input { width:100% }` rule, squeezing their labels; scoped `#pc-puppeteer .lb-number` / `#pc-puppeteer .lt-number` widths fixed and the Type narrow breakpoint updated.
  - Luck's label duplicated "Luck setting"; fixed so it reads "Luck setting · <value>".
- Saved-library regression fix: `UI/Control-Panel.js` previously called `featureApi.getLibrary()` without an id (so every control shared the `"control"` key). It now passes `item.id`; `Core/Puppeteer-Core.js` `featureApi.getLibrary(id)` / `setLibrary(value, id)` support the optional key. Compatibility: when a control's own library is empty, the legacy 0.11 `"control"` library is read once and migrated to that control's key so existing saved overlays are not lost (`text-overlay`). Regression test added in `Tests/Core-DomBlock.test.js`.
- Documentation/version: `AI_STATE.txt` section L documents the design system, tokens, shared components, screen conventions, responsive rules, saved-library routing and how to test visual changes; `README.md`, `Documentation/PROJECT_SPEC.md`, `Documentation/FILE_INVENTORY.md` updated; `package.json`, loader `@version` and `LOADER_VERSION` bumped to `0.12.0`; `MIN_LOADER_VERSION` stays `0.10.1`; `dist/` rebuilt (manifest 0.12.0).
- Tests: `npm run build:bundles` pass; `npm test` = 112 pass, 0 fail (8 files) including the new saved-library routing/migration regression; `node --check` pass on changed sources/loader/bundles.
- Live Bondage Club verification: **NOT TESTED** (real in-game layout, fonts, CSP, GM storage sync, beep/room delivery and multi-account flows remain unverified in the live game).
- Commit: `b07eeca` (Stage 8 release, v0.12.0); pushed to `main` (exit 0). Hosted `raw.githubusercontent.com/AliciaxxBC/Puppet-Client/main` manifest/bundles match local (loader matches git blob; working copy LF/CRLF differs only locally).
- All Task 6 stages pushed to `main`: `fd3fa34` (0), `442c491` (1), `21cf652` (2), `137151f` (3), `af936e8` (4), `964409e` (5), `f05b581` (6), `a4710a7` (7), `b07eeca` (8).

## Task 7 — Safemode menu cleanup, Puppeteer Safemode permission, Safeword-dependent lock and secure remote control (v0.13.0)

Branch: `main` (latest `main` at `fb5593e`, v0.12.0).

### Stage 0 — Safemode and Safeword audit

- Safemode engine/state: `Core/Bond-Engine.js` owns `account.safemode = { enabled, override, highWater }`; `getSafemode`, `setSafemode`, `setSafemodeOverride`, `touchSafemode`; `Core/Storage.js` validates/migrates/persists it; `Core/Session.js` runs local actions `safemode` / `safemode-override`, expiry maintenance and exposes `safemode` in the UI snapshot. Safemode blocks new tether requests/accepts and is never able to block Release or Safeword.
- Safemode UI: `UI/Tethering-Panel.js` renders a `Safemode` section with Enable Safemode, Temporary Override, Permanent Override, Restore Safemode and a countdown. This is the direct Safemode option to remove in Stage 1. No separate Puppeteer Safemode UI exists today.
- Safeword: `Core/Bond-Engine.js` `emergencyRelease` plus `safeword` packet; Session local action `safeword`; Tethering `Safety` section button. Safeword immediately clears the local parent tether and any Dom Client block, cancels pending transactions and never removes unrelated relationships. It has no separate settings key and no separate block implementation.
- Authoritative DOM block state: there is no separate "blocked Safeword" field in this codebase. The only DOM-imposed block is `relationship.domBlocked = { by, at }` ("Block Dom Client", set by the Puppeteer's `dom-block` packet / `setDomBlock`, cleared by `dom-unblock`, Release or Safeword, revalidated during reconciliation). Safeword itself always stays available and clears the block. For this task the permission lock uses this existing authoritative DOM block state (`domBlocked`) as the "Safeword blocked by DOM" condition. No second Safeword blocking mechanism is added.
- Permission model: `Core/Bond-Engine.js` + `Core/Storage.js` are authoritative; own account record is written only by the account itself via Session local actions; peer records are sender-validated snapshots. Remote commands travel through `Core/Session.js` relationship packets with envelope-derived sender identity, and are validated again in the engine.
- Contract for this task:
  - New own-record boolean `allowPuppeteerSafemode` (default `false`; missing/invalid treated as `false`; reset to `false` when a bond is removed or newly created so an old Puppeteer cannot inherit it).
  - Local action `allowSafemodePermission { enabled }` -> `setAllowPuppeteerSafemode`; rejects disabling with `PERMISSION_LOCKED` while the permission is ON and `domBlocked` is set.
  - Remote packet `safemode-set { puppet, requestId, enabled }` from Puppeteer to Puppet -> `setPuppetSafemode` validates authenticated sender, active bond/authority, and current `allowPuppeteerSafemode === true`, then applies `setSafemode` on the Puppet; replies `safemode-result` and syncs the updated record.
  - UI: remove the Tethering Safemode section; add checkbox beside Safeword labelled exactly `Allow Puppeteer to turn off Safemode`; show checked/locked state with a compact Locked pill and tooltip `Locked while your Safeword is blocked by your DOM.`; add Puppeteer-row Safemode On/Off controls.
- Tests baseline: 112 pass, 0 fail.

### Stage 1 — Tethering UI cleanup (direct Safemode option removed)

- `UI/Tethering-Panel.js`: removed the Safemode section (Enable Safemode, Temporary Override/Permanent Override, Restore Safemode, countdown), its exclusive timer state/functions and render calls. Safemode engine, storage, Session local actions `safemode`/`safemode-override`, and Safeword are unchanged.
- `Tests/UI.test.js`: replaced the old Safemode UI test with a regression test that asserts no direct Safemode controls remain in Tethering and Safeword still works.
- Tests: `node --check UI/Tethering-Panel.js` pass; `node --test Tests/UI.test.js` 8 pass, 0 fail.

### Stage 2 — Permission field, checkbox and persistence

- `Core/Bond-Engine.js`: added own-record `allowPuppeteerSafemode` (default `false`), `setAllowPuppeteerSafemode(world, actor, enabled, now)` (Puppet-owned; enabling requires an active Puppeteer bond; rejects with `NOT_BONDED` otherwise), hydrate validation/defaulting, and reset to `false` when a bond is removed, created or swapped so an old Puppeteer cannot inherit it.
- `Core/Storage.js`: additive field in `emptyRelationship`, validation in `validRelationship`, migration default `false` for existing relationship and peer records.
- `Core/Session.js`: snapshot exposes `allowPuppeteerSafemode` / `safemodePermissionLocked`; local action `allowSafemodePermission` calls the engine, saves, and sends `bond-sync` to the current Puppeteer so the peer snapshot updates.
- `UI/Tethering-Panel.js`: added the checkbox beside Safeword inside the shared Safety section (also shown while Dom Client blocked), exact label `Allow Puppeteer to turn off Safemode`, default unchecked, compact `.pc-tether-perm` styling with ready locked-state styling. No Puppeteer-side permission grant exists.
- Tests: new engine default/ownership/reset/hydrate test, storage persistence/default test, UI checkbox label/default/toggle test. `npm run build:bundles` pass (dist regenerated, covers Stage 1 UI cleanup); `npm test` = 115 pass, 0 fail.

### Stage 3 — Safeword-dependent permission locking

- `Core/Bond-Engine.js`: added `isSafewordBlocked(record)` (uses existing authoritative `record.domBlocked`) and `isSafemodePermissionLocked(record)` (`allowPuppeteerSafemode === true && domBlocked`). `setAllowPuppeteerSafemode` rejects disabling with `PERMISSION_LOCKED` / `Locked while your Safeword is blocked by your DOM.` while locked; enabling while locked is a no-op that keeps ON; lock is reconstructed from persisted state on hydrate (reload/reconnect). Unlocking (`dom-unblock`) keeps the permission ON. OFF + blocked stays OFF and editable, and permission state changes never change actual Safemode state.
- `Core/Storage.js`: own-record saves (`saveRelationshipRecord`, `saveWorldRecords`) refuse to persist a disable while the stored record is locked by a Dom block, so direct stale/tampered storage writes cannot flip it OFF before unblocking. (A user who edits the raw ExtensionSettings data entirely remains a general client-side limitation of this no-backend userscript, documented.)
- `UI/Tethering-Panel.js`: locked state shows checked + disabled checkbox, amber locked container, compact `Locked` pill and tooltip/hint `Locked while your Safeword is blocked by your DOM.`; a forced change event is reverted and calls no action.
- Tests: engine lock/unlock/reload/lock-independence test, storage locked-write rejection test, UI locked/unlocked/OFF+blocked test. `npm run build:bundles` pass; `npm test` = 118 pass, 0 fail.

### Stage 4 — Secure remote Safemode control

- `Core/Bond-Engine.js`: added `setPuppetSafemode(world, puppeteer, puppet, enabled, now)`: validates boolean state/timestamp, uses `authorizeCommand` (sealed, Dom-blocked sender, transaction locks, active bond, verified ancestry), requires current `puppet.allowPuppeteerSafemode === true` (`PERMISSION_DENIED` otherwise), then applies the Puppet's own `setSafemode` for both ON and OFF. Added `safemode-set` receive case (envelope sender is the Puppeteer; packet-body sender is ignored).
- `Core/Session.js`: Puppeteer local action `puppet-safemode` pre-validates authority and permission, sends `safemode-set { puppet, requestId, enabled }`, tracks pending request with timeout, and reports only that the request was sent. Puppet Session receives `safemode-set` for itself, applies and saves via Engine, sends `safemode-result` (actual confirmed state or accurate rejection code/message) and `bond-sync` with its updated record, and shows a Puppet-side notice. Controller handles `safemode-result` only for a matching pending request and sender; success is shown only after confirmation; stale/unknown ids and wrong senders are ignored.
- `UI/Tethering-Panel.js`: added Puppet-row Safemode status (`Safemode: On/Off ... Allowed by this Puppet` or not allowed) and `Safemode On` / `Safemode Off` buttons enabled only for a connected Puppet with the permission. No optimistic state success message.
- Tests: engine remote ON/OFF/permission/identity/forgery/revocation/old-Puppeteer test; Session end-to-end receiver confirmation, forged sender rejection, controller pending/confirmation/denied-without-send test; UI Puppeteer-row button permission test. `npm run build:bundles` pass; `npm test` = 121 pass, 0 fail.

### Stage 5 — Synchronisation, reload and reconnection safety

- `Core/Bond-Engine.js`: reconciliation that removes a one-sided parent claim also clears `allowPuppeteerSafemode`, so a stale saved permission never outlives a broken/old relationship. Existing `reconcileAll`/`revalidateDomBlocks` never clear a valid Dom block; unlock requires the authoritative `dom-unblock`, Release or Safeword.
- Session stop clears transient state (`verifiedPeers`, pending requests, listeners) and keeps saved records; a new session reconstructs `allowPuppeteerSafemode` and the lock from storage. Pending `safemode-result` ids are session-local, so delayed/old confirmations cannot satisfy a new request.
- Tests: engine test for Safeword clearing a locked Dom block while preserving unrelated relationships and per-relationship permission isolation; Session reload/reconnect lock reconstruction, authoritative unblock keeping permission ON, and revocation rejecting a delayed `safemode-set`; Persistence hydrate lock reconstruction. `npm run build:bundles` pass; `npm test` = 123 pass, 0 fail.

### Stage 6 — QA, documentation, release (v0.13.0)

- Full regression matrix verified by automated tests:
  - Permission defaults OFF; existing/hydrated data defaults OFF; Puppet can enable and (when allowed) disable; permission persists across storage reload; permission resets on release/new bond and does not leak to unrelated relationships.
  - Remote Safemode: permission OFF rejects ON and OFF (local and packet); permission ON allows ON and OFF with receiver confirmation; invalid state, wrong/forged identity, self-target, unknown/forbidden packet and spoofed packet-body sender are rejected; receiver sends confirmed `safemode-result` and `bond-sync`; controller shows pending until confirmation; timeout path implemented (15 s); Puppeteer cannot grant permission.
  - Lock: OFF + allowed = unchecked/editable; ON + allowed = checked/editable; ON + Dom blocked = checked/locked with Locked indicator/hint; forced change events and direct engine/Storage disable attempts rejected; Storage refuses locked-off own-record write; reload/reconnection/hydrate reconstruct the lock; unblocking unlocks and keeps ON; Puppet can then uncheck; OFF + blocked stays OFF/editable; permission lock/unlock never alters actual Safemode state.
  - Safeword and release regression: Safeword works while Safemode active and while permission is locked; clears tether/Dom block immediately without touching unrelated relationships; existing release gates and transfer gates pass.
  - UI: no direct Safemode controls in Tethering; exact checkbox label beside Safeword; locked state visible; Puppeteer rows show Safemode status and ON/OFF controls only when connected and allowed; no duplicate listeners (UI unmount clears listeners/popup).
- Version/docs: `package.json`, loader `@version` and `LOADER_VERSION` bumped to `0.13.0`; manifest `minLoaderVersion` remains `0.10.1`; `AI_STATE.txt` section M, `README.md`, `Documentation/PROJECT_SPEC.md`, `Documentation/TETHERING_SPEC.md`, `Documentation/FILE_INVENTORY.md` updated; `dist/` rebuilt (manifest 0.13.0).
- Checks: `npm run build:bundles` pass; `npm test` = 123 pass, 0 fail (8 files); `node --check` pass on loader and changed sources; `git diff --exit-code -- dist` checked after commit.
- Live Bondage Club verification: **NOT TESTED** (real in-game layout, live beep/room delivery, ExtensionSettings server sync, real multi-account flows remain unverified in the live game).
- Limitations: client-side userscript has no trusted backend. A player who edits raw ExtensionSettings or their own code can bypass local checks; the lock is enforced in Engine, Storage and Session, not only by the disabled checkbox. The repository has no separate "Safeword blocked" state; the lock uses the existing authoritative `domBlocked` (Block Dom Client) state. Safeword remains available and clears it.
- Commit: `db40675` (Stage 6 release, v0.13.0); pushed to `main` (exit 0).
- Task 7 stage commits pushed to `main`: `5573d01` (0), `0dd8d88` (1), `fb3a07d` (2), `25e406d` (3), `5c2054c` (4), `046651e` (5), `db40675` (6).

## Task 8 — Logo integration, shared DOM/SUB logs and Safeword investigation (v0.14.0)

Branch: `main` (latest `main` at `a1500d3`, v0.13.0). Work is done sequentially by the Lead Architect role with the Branding/UI, Activity Logging, Safeword, Networking/Persistence and QA responsibilities held as separate review passes.

### Stage 0 — Repository audit and baseline

- Repository is accessible at `origin` = `https://github.com/AliciaxxBC/Puppet-Client.git`; branch `main` at `a1500d3`; working tree contains only the supplied untracked logo asset `puppetlogo.png` (PNG, 1254x1254, 8-bit RGBA, 951428 bytes).
- Supplied logo: `puppetlogo.png` in the repository root. It is the authoritative supplied Puppet Client logo PNG; no other supplied logo PNG exists. It must not be regenerated or redesigned. The final bundled asset will retain the name `puppetlogo.png`; it will be embedded into the production bundle so it loads locally without an external image host.
- Existing placeholder branding: `Core/Puppeteer-Core.js` renders a text `P` in `.pc-brand-mark` in the panel header and a text `P` in the `#pc-bubble` restore button. Both are Puppet Client logo placeholders. No other branded UI components exist.
- Panel/navigation architecture: one shared panel built by `Core/Puppeteer-Core.js` with Dashboard plus registered features. `UI/Tethering-Panel.js` registers `tethering`; `UI/Control-Panel.js` registers `control`. `Core/Puppeteer-Features.js` and `Core/Puppet-Features.js` are feature composers. The new Logs section will be a feature module registered with the same panel, not a separate application.
- Communication: `Core/Transport.js` is the only `PUPPET/1` transport (hidden room messages `Content: "PuppetClient"` and BCX account beeps); sender identity is always taken from the game envelope. `Core/Session.js` handles relationship packets, peer verification, journal replay/ack, Safemode flow and room reconciliation. New log events will use this existing Session/Transport path and the existing ExtensionSettings store; no second networking layer is introduced.
- Existing logging: only the durable relationship journal in `Core/Storage.js` / `Core/Session.js` exists (`journal`, retry/ack, no UI viewer). There is no shared user-facing DOM/SUB activity log, no log viewer and no log sidebar section. The journal is not reused as an activity log because its entries are pending-delivery state and are deleted on acknowledgement.
- Persistence: `Core/Storage.js` stores `Player.ExtensionSettings.PuppetClient` (schema 2, additive migration, 200000-char limit, verified sync). Activity logs will be additive account data with validation, dedupe by event id, per-tether and global retention caps, and no effect on the journal.
- Safeword: `Core/Bond-Engine.js` `emergencyRelease` plus the `safeword` packet, Session local action `safeword`, and the Tethering Safety button. Targeted searches for timed Safeword disabling (timed/time-limited/temporary Safeword, disable Safeword timers, handlers, packets, settings, persistence) found no such feature. Only Safemode has temporary/permanent override timers, and the Tethering countdown timers belong to consent gates and the request popup. No obsolete Safeword timer exists to remove; Stage 4 will re-run the search and record the finding without changing Safeword.
- Test baseline: `npm test` = 123 pass, 0 fail, 8 test files. No lint/typecheck script exists; build check is `npm run build:bundles` plus `git diff --exit-code -- dist`.
- Stage 0 changes: documentation only (`PROGRESS.md`). Commit and push follow.
- Stage 0 commit: `8f98f3d`; pushed to `main` (exit 0).

### Stage 1 — Supplied logo integration

- Located and retained the exact supplied asset `puppetlogo.png` at the repository root (1254x1254 RGBA PNG, 951428 bytes). No new logo was generated, redesigned or substituted.
- Added `Core/Branding.js` (generated from the root `puppetlogo.png` bytes) exposing `window.PuppetClientBranding = { asset: "puppetlogo.png", mime: "image/png", dataUri: "data:image/png;base64,..." }`. The PNG is embedded locally so it loads with the verified bundle and never depends on an external image host. `scripts/build-bundles.js` includes `Core/Branding.js` in `dist/Puppet-Client.runtime-1.js` before the panel module.
- `Core/Puppeteer-Core.js`: replaced the header placeholder `P` in `.pc-brand-mark` and the restore-bubble placeholder `P` in `#pc-bubble` with `<img>` elements using the embedded logo. Added aspect-preserving CSS (`object-fit: contain`, fixed square containers, hidden overflow) for 28 px header size and 42 px bubble size. No other letter `P` or unrelated icon was changed.
- Tests: extended `Tests/Core-DomBlock.test.js` to load `Core/Branding.js` and assert the embedded data URI equals the exact `puppetlogo.png` bytes, and that the header mark and restore bubble render logo images with no placeholder text. `npm run build:bundles` pass; `node --check` pass; targeted `Core-DomBlock` + `Loader` tests = 20 pass, 0 fail. Full `npm test` is run again before push.
- Live Bondage Club/browser visual check: **NOT TESTED** in the live game; logo rendering is covered by VM DOM tests and the production bundles build.
- Version remains 0.13.0 until the final release stage; manifest regenerated (`build 649cc2703d643b01`).
- Stage 1 commit: `6f846bf`; pushed to `main` (exit 0). Full `npm test` = 124 pass, 0 fail.

### Stage 2 — Shared logging architecture (schema, persistence, sync)

- `Core/Activity-Log.js` (new, runtime-1 before Storage) defines the single shared log schema and pure helpers: member-id validation, strict `validate(entry)` for incoming/saved data, lenient `build(input)` for local observation, allow-listed event types with fixed categories and readable `describe(entry, resolveName)` text, `controlLabel(command)` mapping raw commands to readable names (Luck, Sedate, Blindness, Type, Words, Text Overlay, Screen Watermark, generic Control), `matchesPair`, `relationKey` and retention constants. Entry shape: `{ id, ts, category, type, actor, subject, puppeteer, puppet, outcome, detail }`. Rejects unknown types, mismatched categories, third-party actors/subjects, self-pairs and invalid ids/outcomes. Max JSON size 600 chars.
- `Core/Storage.js`: additive `activityLog` array in schema 2 account data (default `[]` for old data), structural validation plus shared schema validation when available, dedupe by event id, deterministic ordering by timestamp then id, retention caps of 80 entries per tether pair and 240 entries total (oldest pruned first, newest retained), and `getActivityLog()` / `appendActivityLog(entry)`. Journal behaviour is unchanged and logs are stored separately; writes still use verified sync and rollback.
- `Core/Session.js`: `logActivityLocal` builds and stores entries and optionally sends `log-event { entry }` through the existing `sendToPeer` PUPPET/1 transport (room when present, otherwise beep); logging failures are contained and never fail the relationship action. Incoming `log-event` validates the entry and requires the envelope sender to be paired with this account and to be a current/known peer or to have an existing log group for that exact pair; invalid, forged or unrelated entries are ignored. Duplicate ids are not stored twice. Events are recorded for: tether request, decline, cancel, establishment, release; control transfer completion; Safeword; Dom Client block/unblock; permission grant/revoke; Safemode enabled/disabled/override; sealing; peer connected/reconnected/disconnected; and successful verified control commands. Logging code is observational and changes no world state.
- `Core/Puppet-Core.js`: after a verified command handler responds `ok`, it calls `PuppetBondSession.recordControlActivity({ actorId: envelope sender, action, requestId })`. Session checks the actor is the current verified Puppeteer, maps the command to a readable label, stores the entry and shares it with the Puppeteer. Other modules cannot inject entries through this hook.
- `scripts/build-bundles.js`: runtime-1 source order is now Layers, Activity-Log, Branding, Storage, Puppeteer-Core, Puppet-Core, Transport, Bond-Engine; regenerated `dist/`.
- Tests: new `Tests/ActivityLog.test.js` (4 tests) covers schema validation/formatting, storage persistence/dedupe/isolation/retention caps and reload, DOM/SUB shared event delivery, duplicate replay, forged/malformed/unrelated rejection, relationship-state immutability, release mirroring, shared ids, reload history, and verified-Puppeteer-only control logging. `npm test` = 128 pass, 0 fail (9 files); `npm run build:bundles` pass; `node --check` pass on changed files. Live Bondage Club: **NOT TESTED**.
- Stage 2 changes are architecture and persistence only; the Logs sidebar/UI is Stage 3.
- Stage 2 commit: `cfff4db`; pushed to `main` (exit 0).

### Stage 3 — Logs sidebar section and shared viewer

- `UI/Logs-Panel.js` (new, runtime-2 after Control-Panel) registers a native `logs` feature titled **Logs** in the existing Puppet Client panel, alongside Dashboard, Tethering and Control. It is read-only and never calls Session actions, `sendCommand` or any control path.
- DOM participant selection: options are built from the current record children, then the current Puppeteer, then historical peers that still have saved logs. A `<select>` (aria-label `Select participant`) appears when there is more than one participant; each option shows name, role (`Your Puppet`/`Your Puppeteer`) and connection status (`Connected`, `Connecting`, `Offline`, `Former tether`). A single participant shows a summary card with the same name/ID/role/status. The selected participant is always visible through the selector value or summary card.
- Isolation: every rendered option has an exact `{ puppeteer, puppet }` pair and the viewer filters entries with `ActivityLog.matchesPair`; DOM switching replaces the list, so events from different Puppets never mix. SUBs get only pair options where they are the `puppet` (current parent or own historical Puppet relationships), never unrelated DOM/Puppet pairs and no browser for another player's history.
- Entry rendering: each card shows category pill, formatted local timestamp with ISO `<time datetime>` title, readable description from `ActivityLog.describe` (for example `Safemode enabled by [name] for [name]`, `[name] used Luck on [name]`), metadata lines for Initiator, Affected participant and Outcome, and the relevant Tether pair. Names come from the Session snapshot (`names`), live room characters or a stable `Player <id>` fallback.
- States and live updates: Waiting for account connection when no Session/account is ready; error notice when the account log cannot be read; empty state when no participant/activity exists; offline/connecting/historical notices; list refreshes through `Session.subscribeChanges` and Puppeteer selection/participant-status listeners. Cleanup removes both listeners, the style element and the workspace DOM.
- `scripts/build-bundles.js`: added `UI/Logs-Panel.js` to runtime-2 after `UI/Control-Panel.js`; regenerated `dist/`. `Puppet-Client.user.js` account readiness now also waits for `PuppetClientLogs`; `Tests/Loader.test.js` mock environment stubs it.
- Tests: new `Tests/Logs-UI.test.js` (3 tests) covers sidebar registration, DOM participant selector, switching and strict history isolation, metadata/time rendering, SUB own-only view, waiting/offline/empty/error states, live update and listener/DOM cleanup. `npm test` = 131 pass, 0 fail (10 files); `npm run build:bundles` pass; `node --check` pass. Live Bondage Club/browser visual check: **NOT TESTED**.
- Stage 3 changes are the Logs interface; Safeword investigation follows in Stage 4.
- Stage 3 commit: `a782bcd`; pushed to `main` (exit 0).

### Stage 4 — Safeword timed-disable investigation and conditional cleanup

- Targeted search performed across maintained source (`Core/`, `UI/`, `Features/`, `Puppet-Client.user.js`, `scripts/`, `Tests/`) and documentation for: `safeword`, timed/time-limited/temporary Safeword, Safeword disable/enable timers, timers/intervals/timeouts/countdowns/expiry/duration/delay near Safeword, related packets/handlers/settings/persistence fields, and obsolete helpers.
- Findings: the old timed Safeword-disable feature **does not exist** in this repository. All Safeword code is the single current emergency-release path: `Core/Bond-Engine.js` `emergencyRelease` plus the `safeword` receive case; `Core/Session.js` local action `safeword`, journal/log propagation and remote `safeword` receive handling; `UI/Tethering-Panel.js` Safety Safeword button; and Task 8's read-only `safeword-used` activity log entry. There are no Safeword settings fields, no Safeword timer/state variables, no `safeword-disable`/`safeword-enable` messages and no obsolete persistence data.
- The only timed/override code is Safemode (temporary/permanent override with `expiresAt` and high-water mark), consent-gate countdowns, the request popup poll, room reconciliation, and log/peer maintenance timers. None is a Safeword-disable feature, so none was removed or changed.
- Removed: nothing. Safeword implementation, Safemode enforcement, DOM/SUB synchronisation and shared utilities remain intact. The new shared `safeword-used` log entry is observational and was verified not to change release behaviour.
- Verification: re-searched for leftover timed-Safeword references (none); ran `Tests/Bond-Engine.test.js`, `Tests/Persistence.test.js`, `Tests/UI.test.js`, `Tests/Session-Reconcile.test.js` and `Tests/ActivityLog.test.js` = 92 pass, 0 fail, including normal emergency release, sealed/stale-peer Safeword, Dom-block clearing, locked-permission Safeword, unrelated-relationship preservation, offline reconciliation and log observability. No code or `dist/` changes in Stage 4 (manifest unchanged). Live Bondage Club: **NOT TESTED**.
- Stage 4 commit: `ea24058`; pushed to `main` (exit 0). Documentation only; no code or `dist/` changes.

### Stage 5 — Full integration and regression testing

- Full suite: `npm test` = **131 pass, 0 fail** across 10 test files (engine, protocol/transport, loader manifest/bundle integrity, layer ordering, storage persistence/journal/activity log, session reconcile, core Dom-block UI, Control panel, Tethering UI, Activity Log sync/observability, Logs UI). `npm run build:bundles` pass; `dist/` diff clean after rebuild. `node --check` pass on every changed JS source (`Core/Activity-Log.js`, `Core/Branding.js`, `Core/Storage.js`, `Core/Session.js`, `Core/Puppet-Core.js`, `Core/Puppeteer-Core.js`, `UI/Logs-Panel.js`, `Puppet-Client.user.js`).
- Branding review: local headless Chrome (File URL harness, non-committed) visually confirmed the supplied logo renders in the panel header (wide 1400×900 and narrow 480×820 layouts) and in the minimized restore bubble (700×400), with `object-fit: contain` and no stretching. The existing tests assert the exact supplied PNG bytes (SHA-256), the `puppetlogo.png` asset name, logo `<img>` elements in `.pc-brand-mark` and `#pc-bubble`, alt text and no placeholder `P` text. Live Bondage Club/browser visual check: **NOT TESTED**.
- Logs review: DOM participant selector, switching between Alice/Bob histories, strict per-pair isolation, SUB own-only selection, readable descriptions, categories, timestamps, initiator/affected/outcome metadata, waiting/offline/connecting/historical/empty/error states, live Session updates, listener/DOM cleanup, duplicate/forged/invalid event rejection, bounded retention and observational-only guarantees are covered by automated tests. Logs transport uses the existing `PUPPET/1` `sendToPeer` path and existing ExtensionSettings storage; no new networking layer or dependency.
- Safeword review: no obsolete timed-disable code exists; existing emergency release, stale-peer release, Dom-block clearing, locked-permission handling, unrelated-relationship preservation, offline reconciliation and logging observability remain passing. No Safeword source changes were made.
- Existing application regression: Dashboard, Control, Tethering, navigation, loader manifest/version and storage checks all pass in the full suite; local harness showed no broken imports or script errors. Live game multi-account networking, ExtensionSettings server sync, beep delivery and real browser UI in Bondage Club: **NOT TESTED**.
- Issues found in Stage 5: none in application code; the Stage 3 test assertion was corrected earlier in Stage 3 to scope participant-isolation checks to history metadata rather than selector `<option>` labels. Temporary `.preview/` harness files used for the local visual check were removed.
- Stage 5 commit: `f90de03`; pushed to `main` (exit 0). Documentation only.

### Stage 6 — Final review and release (v0.14.0)

- Final review: implementation is confined to Task 8 scope — supplied logo branding (`Core/Branding.js`, `Core/Puppeteer-Core.js`, root `puppetlogo.png`), shared activity logging (`Core/Activity-Log.js`, `Core/Storage.js`, `Core/Session.js`, `Core/Puppet-Core.js`), Logs UI (`UI/Logs-Panel.js`), loader readiness/build order/tests/docs. No temporary preview/debug files or new dependencies remain; `.preview/` was removed. `git status` is clean before release edits. Safeword source is unchanged.
- Version/docs: `package.json`, loader `@version` and `LOADER_VERSION` bumped to `0.14.0`; manifest `minLoaderVersion` remains `0.10.1`; `README.md`, `AI_STATE.txt` section N, `Documentation/PROJECT_SPEC.md`, `Documentation/TETHERING_SPEC.md`, `Documentation/FILE_INVENTORY.md` updated; `dist/` rebuilt with manifest version `0.14.0`.
- Final checks: `npm run build:bundles` pass; `npm test` = **131 pass, 0 fail** (10 files); `node --check` pass on changed sources; `git diff --exit-code -- dist` clean after rebuild. Live Bondage Club/browser and multi-account verification: **NOT TESTED**.
- Release commit: `a45c5aa`; pushed to `main` (exit 0). Final docs/progress update follows in a documentation-only commit.

## Task 9 — Extreme connectivity overhaul (v0.15.0)

Branch: `main` (baseline `44c4ff5`). Parallel agents are not available in this environment; roles were performed sequentially as lead/transport/journal/persistence/recovery/UI/QA passes.

### Stage 0 — Forensic audit (root causes)

- Transport (`Core/Transport.js`): hidden room messages via `ServerSend("ChatRoomChat", {Type:"Hidden", Content:"PuppetClient", Dictionary})`; account beeps via `ServerSend("AccountBeep", {BeepType:"BCX", Message:{PuppetClient: body}})`; incoming hooks via Mod SDK `hookFunction("ChatRoomMessage")` and `hookFunction("ServerAccountBeep")`; sender identity only from envelope.
- Session (`Core/Session.js`): routing via `sendToPeer` defaulted to beep unless `preferRoom` and target in room; record sync every 60 s revalidation + 2 s room scan; 15 s response timeout deleted `verifiedPeers`; journal 5 s retry without per-entry backoff; `event-ack` accepted from any sender; duplicates of journaled events returned early without re-ack; same-revision record conflicts rejected both directions.
- Storage (`Core/Storage.js`): `Player.ExtensionSettings.PuppetClient` via `ServerPlayerExtensionSettingsSync`, schema 2, verified writes; `mutate` always synced even when unchanged; journal soft limit 80 but no hard bound.
- Confirmed causes of false untethering: 15 s timeout removing verification, beep routing/900-char refusal losing record-bearing packets, missing duplicate/route handling and stale-conflict deadlocks. Contributing factors: unconditional startup writes, frequent room-scan notifications, no online/offline recovery trigger.

### Stage 1–6 — Implementation and verification

- `Core/Transport.js`: `messageId`/`sentAt` on outbound packets, `sendTargeted` room→beep fallback.
- `Core/Session.js`: recipient `to` validation, bounded 512/120 s dedupe, route-independent journal message id `j-<eventId>`, in-room room-first routing with beep fallback, sender-validated `event-ack`, duplicate journaled-event re-ack, sticky verification with explicit `peerConnections` states (`connected`/`reconnecting`/`unavailable`), deterministic same-revision conflict convergence with `bond-sync` correction, per-peer backoff 4 s→120 s, per-journal backoff 5 s→120 s, change-based room scan, online/offline/visibility recovery triggers, maintenance wakes for retry deadlines, cleanup of listeners/maps on stop.
- `Core/Storage.js`: change-based `mutate` skips identical snapshots; hard journal bound 400 (refuses new entries without dropping unacked ones).
- `UI/Tethering-Panel.js`, `UI/Logs-Panel.js`: transport status labels (`Connected`, `Reconnecting`, `Temporarily unreachable`) independent from saved tether existence.
- `Tests/Connectivity.test.js`: 6 new tests covering duplicate/forged acks, room/beep routing and identity across retries, sticky verification through timeout and recovery, online recovery, conflict convergence, change-based persistence and journal bound.
- Version `0.15.0`: `package.json`, loader `@version`/`LOADER_VERSION`; `MIN_LOADER_VERSION` stays `0.10.1`; `dist/` rebuilt (manifest 0.15.0, build `7867f8fd790ab6b5`).
- Checks: `npm run build:bundles` pass; `npm test` = **137 pass, 0 fail** (11 files); `node --check` pass on changed sources and loader. Live Bondage Club/multi-account delivery: **NOT TESTED** (simulated transport tests only).
- Remaining limitations: delivery depends on Bondage Club server behaviour for `ChatRoomChat`/`AccountBeep` (including beep delivery eligibility and the 900-char packet limit); large record-bearing packets rely on the room route when in-room; no live-game verification was possible in this environment.

## Task — Extreme persistence, control state and data integrity overhaul (v0.16.0)

| Stage | Status | Commit | Tests | Notes |
|---|---|---|---|---|
| 0 — Forensic audit | Complete | `1d62d3f` | — | `Documentation/CONTROL-STATE-OVERHAUL.md`: inventory of all 7 controls, storage/sync/journal map, root causes and authority model. |
| 1 — Persistent control-state foundation | Complete | `bf4f2e1` | 5 new + updated Persistence pass | Schema 3 (`controls`, `controlRequests`, bounded `controlHistory`), `Core/Control-State.js`, validation, tombstones, lazy legacy migration, account isolation. |
| 2 — Control integration | Complete | `7c63787` | ControlPersistence 5 pass; TextOverlay 14 pass | Every executor registers control metadata; Puppet-Core persists before ack, rolls back on failure, restores and marks `unapplied`; clear tombstones; legacy schema 2 migration. |
| 3 — Reliable synchronization | Complete | `05d1498` | ControlSync 3 pass; Connectivity 7 pass | Durable `ctrl-<requestId>` journal queue with route fallback, supersede/cancel, revision confirmation, snapshot merge, release/Safeword/Dom-block cleanup. |
| 4–5 — Recovery, UI, QA and release | Complete | see final commit | full suite | Startup restore reporting and runtime handle; future-control adapter; saved/pending/failed status labels; no auto-send of stale state; TextOverlay late-confirmation handling; real Sedate speech-hook test; Session reset-before-clear fix; version 0.16.0; rebuilt bundles; docs. |

### Root cause of the speaking persistence failure

Speaking is the `sedate.set` executor payload (`blockCommunication`). Previously the Puppeteer UI sent `sedate.set` only as a best-effort transient command; Sub `Puppet-Core` executed it in memory and acknowledged without persisting an authoritative control record. On refresh/close/addon restart nothing reapplied it, generic `features` held only one un-versioned slot per feature, and several control UIs auto-sent stale saved settings on selection, overwriting the real state. Temporary disconnects also removed verification and control authorization.

### Architecture and data rules

- Storage: `Player.ExtensionSettings.PuppetClient` via `ServerPlayerExtensionSettingsSync`, schema 3, read-back verified with retries and rollback. No external database/server/WebSocket or parallel storage authority.
- Authority: Puppeteer owns the requested record and monotonic revision; Sub independently validates its verified tether, applies the executor, persists the imposed record, then confirms. `enabled` and `applied` are separate from confirmation status. `unapplied` is recorded when a runtime executor is missing or fails at restore.
- Offline updates: Puppeteer saves the requested record as pending and queues the exact command packet in the Session durable journal; retries use existing room/beep routing until the matching revision is acknowledged. A timeout is never treated as failure or confirmation.
- Lifecycle: temporary disconnect/room change/refresh/close/addon toggle keeps controls. Only Release, Safeword, Dom Client block and one-sided reconciliation clear that pair's records and queued controls and reset its runtime; other Puppets' records remain untouched.
- Future controls: register through `Puppet.registerCommand(name, handler, { controlId, action, defaultPayload })`; shared `PuppetClientControls` classifies/persists automatically and exposes `commandForControl` and runtime adapter.
- Live Bondage Club, real browser rendering and real server settings/beep delivery: **NOT TESTED**; verification is Node VM/simulated.

## Task 10 — Speech Controls (v0.17.0)

Branch: `feature/speech-controls` created from `main` at `5ed1e0a`. This environment has no parallel agent runtime; the stages below were performed sequentially by the lead role with explicit specialist reviews recorded in the stage notes.

| Stage | Status | Commit | Tests | Notes |
|---|---|---|---|---|
| 0–1 — Audit, shared rules and catalogue foundation | Complete | see branch history | `node --test Tests/SpeechRules.test.js` 6 pass | Audited Control-Panel, shared control-state, Storage schema 3, Puppet-Core/Puppeteer-Core command flow, Sedate room feedback (`ServerSend ChatRoomChat Action` with `BCX_PLAYER_CUSTOM_DIALOG`), Words/Sedate hooks and hidden transport. Added `Features/Speech-Rules.js` (pure shared rules/validation) and independently scrollable alphabetical catalogue area. |
| 2–4 — Executor, workspace and limits/shouting | Complete | see branch history | `Tests/SpeechControls.test.js` 5 pass | Added `Features/Executors/Speech-Controls.js` and `Features/Controls/Speech-Controls.js`: Blocked Words (add/edit/delete/test), Word Replacement (word:replacementword, preview), message limits, shouting and room feedback. ChatRoomSendChat-only ordinary room chat hook; slash/whisper/emote/OOC/hidden transport pass through. Validation rejects malformed/contradictory config; invalid remote payload leaves the last valid runtime config intact. |
| 5 — Forced Speech and permission | Complete | see branch history | covered by SpeechControls tests | Added Puppeteer composer (counter, preview, connection/status, disabled states, no auto-resend) and Puppet-side `speech-controls.say`: active tether verification via `imposedRelationshipFor`, Puppet-owned `allowForcedSpeech` permission (default allowed while tethered, checkbox beside Safeword, engine/session/storage support), plain-chat-only validation, live chat limit, Speech Controls pipeline, Sedate block and room checks, `ServerSend("ChatRoomChat", {Content, Type:"Chat"})`, operation-ID idempotency, local Puppet notice, activity label Forced Speech. |
| 6 — Persistence and reconnection | Complete | see branch history | covered in SpeechControls restore test | Speech Controls uses `speech-controls.set/clear` through shared control-state revisions, requested records, durable journal and `restorePersistedCommands`; a fresh runtime enforces nothing until restore, then the newest saved config applies. Clear stores a disabled tombstone. Per-Puppet requested records and per-Peer forced-speech operation maps isolate multiple Puppets. |
| 7–8 — QA, docs, build and release | Complete | see branch history | `npm test` 163 pass, 0 fail (17 files); `npm run build:bundles` pass; `dist/` matches source | Independent QA review found and fixed: dedup key for room feedback now includes the draft so different rapid attempts are not suppressed; catalogue scroll class guarded for VM DOM tests. Version 0.17.0 (loader `@version`; `LOADER_VERSION` unchanged because bootstrap code did not change). Documentation updated. **Not performed:** real two-account Bondage Club test, live browser layout, real ExtensionSettings sync and BCX-installed/live-hook test. Automated tests are Node VM with mocked SDK/game I/O. |

## Task 11 — Update resilience and compatibility protection

Branch: `update-resilience`, created from `main` at `9d83ed45ecd70561265038bb51cc9cb13bfed449`. No parallel agent runtime is available; stages are executed sequentially with explicit independent review passes and recorded limitations.

| Stage | Status | Commit | Tests | Notes |
|---|---|---|---|---|
| 0 — Audit and baseline | Complete | `f6102dc` | baseline `npm test` 163 pass; build deterministic | Recorded baseline SHA, version 0.17.0, loader 0.15.0, manifest build `e5e0a409e44067d1`, bundle hashes, architecture and weaknesses in `Documentation/AUDIT-BASELINE.md`. |
| 1 — Speech Controls wording | Complete | `bcaedc4` | `npm test`: 164 pass, 0 fail | Replaced all `hate:like` UI examples with `word:replacementword`; kept neutral separate-field placeholders; added regression test. |
| 2 — Architecture design | Complete | `087802b` | docs | Added `Documentation/UPDATE-ARCHITECTURE.md` with ten compatibility boundaries, version concepts, failure taxonomy and recovery route. |
| 3 — Loader protection | Complete | `011ed0d` | `npm test`: 164 pass | Added structured failure categories, optional runtime-contract/protocol manifest validation, strict unexpected-field/duplicate checks, timeout support and post-load health gate. |
| 4 — Build and manifest protection | Complete | `4d97620` | `npm test`: 168 pass; build deterministic | Added `scripts/build-config.js` as the single bundle/module/version source; build now validates duplicate/missing/unsafe modules, rejects stale `dist/` files, writes atomically, checks manifest consistency and emits runtime-contract/protocol metadata. Added `Tests/Build.test.js`. |
| 5 — Runtime compatibility layer | Complete | `21e6cf6` | `npm test`: 176 pass | Added `Core/Compatibility.js`: capability probes, safe calls, owned de-duplicated hooks with cleanup, bounded DOM waits and feature states. Transport uses owned hooks; feature composers report active/failed/stopped; loader isolates optional local feature failures and reports degraded. Added `Tests/Compatibility.test.js`. |
| 6 — Internal module contracts | Complete | `b394032` | `npm test`: 180 pass | Added `Core/Contracts.js` with documented required/optional globals and methods for Storage, Transport, Session, controls, engines, composers and activity log; validates instances and reports module/missing member without fake fallbacks. Added `Tests/Contracts.test.js`. |
| 7 — Persistence and migration protection | Complete | `d0c0ab0` | `npm test`: 186 pass | Preserved valid schema-1 journal entries instead of clearing them; added realistic schema-1/2/partial/unknown-field fixtures, newer-schema rejection without writes, failed/corrupted migration rollback, repeat-safe migration and malformed-control isolation tests in `Tests/Migration.test.js`. |
| 8 — Protocol compatibility | Complete | `ac25c2b` | `npm test`: 191 pass | Transport now exposes supported protocol/version policy, `isCompatible`, and accepted/rejected/malformed counters; unsupported hidden/beep packets are consumed and counted, never reinterpreted. Added `Tests/Protocol.test.js` for old/new compatibility, unsupported versions, malformed packets, spoofed sender claims, room and beep limits; existing Connectivity tests cover duplicate message IDs, delayed retries and forged acks. |
| 9 — Health checks and diagnostics | Complete | `01c7e4d` | `npm test`: 197 pass | Added `Core/Health.js`: loader/app/build/manifest/contract/protocol versions, SDK registration, module contracts, capability probes, transport hooks/protocol counters, storage schema/migrations, UI mount, feature states, essential vs optional checks, structured summary and concise non-spam logging. Loader health gate now runs after module load; no member/message data included. Added `Tests/Health.test.js`. |
| 10 — Existing feature regression protection | Complete | `fe48ce3` | `npm test`: 202 pass | Added `Documentation/FEATURE-DEPENDENCIES.md` for all core/control features and `Tests/FeatureRegression.test.js`: all modules exist and have test files, modules fail soft without game globals/panel, missing dependencies fail only affected executors, all seven controls register correct ids/titles, and composer stop transitions status to stopped. Existing feature suites remain green. |
| 11 — Adversarial update testing | Complete | `10dcc83` | `npm test`: 208 pass | Extended `Tests/Loader.test.js` for invalid JSON/HTML manifests, unsupported manifest/loader/runtime-contract/protocol versions, unexpected fields, extra/duplicate/wrong-order bundles, HTML instead of JS, retry exhaustion and CSP/script execution failure. Loader now classifies uncategorized fetch failures as network and does not retry deterministic manifest/compatibility rejection. Existing Build, Compatibility, Migration, Protocol, Health and feature suites cover adversarial cases. |
| QA fix — pre-login health | Complete | `1b69c6f` | `npm test`: 209 pass | Review found that pre-login health required `game.Player` and account settings sync. Those capabilities are now required only for account health; pre-login startup uses module/SDK/transport/DOM essentials. Added regression test. |
| 12 — Real Bondage Club verification | Not performed | — | — | No logged-in game accounts, room or live userscript environment were available. Recorded exact unperformed checks and required live test steps in `Documentation/LIVE-VERIFICATION.md`. Automated evidence remains Node VM/mocked SDK only. |
| 13 — Documentation, version and QA review | Complete | `5976fff` | `npm test`: 209 pass; build deterministic | Added `COMPATIBILITY.md`, `RELEASE-PROCEDURE.md`, `QA-REVIEW.md`; updated README, AI_STATE, PROJECT_SPEC, FILE_INVENTORY, TETHERING_SPEC, VIOLENTMONKEY_LOADERS, UPDATE-ARCHITECTURE. QA review fixed pre-login health (`1b69c6f`) and network failure classification (`10dcc83`). Bumped release to application/userscript 0.18.0 and loader 0.16.0 so userscript managers deliver the loader changes; `minLoaderVersion` stays 0.10.1 because existing loaders can still consume the additive manifest. No separate parallel agent runtime existed; specialist/QA work was sequential and recorded honestly. Live Bondage Club checks remain NOT TESTED. |
| 14 — Merge and deployment verification | Complete | merge commit | Node 22 and Node 26: 209 pass; published files matched | Initial merge `6cab33d` passed local Node 26 but failed hosted Node 22: `waitForElement` unref'd its timeout and left a pending promise. Fixed on `fix/node22-compat-timer` (remove `unref()`), rebuild to `f7fc35d6b0d16270`, verified Node 22.24.0 + Node 26, merged to `main`, pushed, and verified raw loader/manifest/bundles match final commit. Live Bondage Club verification remains NOT TESTED. |

## Task 12 — Performance optimisation and Timed Blindness

Branch: `performance-timed-blindness`, created from `main` at `5fa4d45c163dd019638a895b0217099744807092`. No parallel agent runtime is available; specialist/QA reviews are sequential and recorded honestly. Reliability gate: communication, delivery, reconnection and state consistency must not regress.

| Stage | Status | Commit | Tests | Notes |
|---|---|---|---|---|
| 0 — Repository audit and baseline | Complete | `bb64191` | baseline tests pass; benchmark recorded | Audited loader/build/session/storage/speech/blindness/control lifecycle. Recorded `Documentation/PERFORMANCE-BASELINE.md`, `Documentation/COMMUNICATION-LIFECYCLE.md`, raw JSON baseline and `scripts/benchmark.js`. Startup is dominated by `Core/Branding.js` (1,269,070 bytes) inside runtime-1; Session polls room every 2 s; Storage syncs every setting update; Speech scans all rules with fuzzy matching per segment. |
| 1 — Startup and bundle optimisation | Complete | `43a693d` | 215 pass, 0 fail | Moved Branding + control UIs to deferred `runtime-3`; moved essential Speech/Text-Overlay executors/rules to `runtime-2`. Manifest shape and all integrity checks preserved; new loader validates deferred bundle from pinned commit/size/SHA-256 and shares one load across concurrent requests. Opening the panel/Control loads it on demand with loading/error state; branding fills logo placeholders. Startup bytes 2,048,349 → 623,004 (-69.6%); required cold parse worst 28.96 ms → 0.11 ms. See `Documentation/PERFORMANCE-RESULTS.md`. |
| 2 — Adaptive room reconciliation | Complete | `daf1b3b` | 218 pass, 0 fail | One room-array read per scan; cached room names/IDs. Optional `ChatRoomCharacterUpdate` hook debounces duplicate events to 40 ms detection; fallback polling stays 2 s when hook absent; stable hook-active fallback 5 s; hidden tab 15 s with immediate visible/online reconciliation. Stop restores/neutralises the hook and timers. Idle reads 434 → 128 (fallback) / 56 (hook) / 24 (hidden) per 120 s; fallback latency unchanged (800/1,760 ms). See `Documentation/PERFORMANCE-RESULTS.md`. |
| 3 — Storage synchronisation optimisation | Complete | `48054ed` | 225 pass, 0 fail | Coalesce only harmless `setControlSettings` / `setPanelPositions` preferences (250 ms bounded timer, promise resolves only after verified read-back). Critical writes remain immediate, merge pending preferences into one verified snapshot, retain retries/rollback/revision ordering; hide/pagehide flush; cached comparable serialisation for change detection. Writes per 100 rapid settings 100 → 1; workload 14.83 → 4.43 ms (-70.1%). New `Tests/StorageCoalesce.test.js`. |
| 4 — Speech Controls matching optimisation | Complete | `ac252f3` | 226 pass, 0 fail | Candidate indexes (exact/collapsed/fuzzy) over prepared tokens/segments; original `matchesNormalised` remains final predicate preserving order/dedup/semantics. Prefix/suffix-stripped banded Levenshtein; bounded 16-entry per-engine prepared-message cache (invalidated by new config engine). Benchmark median 3,082.83 → 838.28 ms (-72.8%), worst 3,170.21 → 1,039.44 ms; result hash unchanged `c57f65…2330`. |
| 5 — Timed Blindness architecture and UI | Complete | `d2e36f2` | 229 pass, 0 fail | Added shared `Features/Blindness-Timer.js` (presets Minimal/Classic/Bold/Elegant/Custom, strict duration 1 s–24 h validation, readable-colour contrast check, size 14–72 px, 9 placements, countdown formatting, timer IDs) in `runtime-2`. Extended existing Blindness workspace with compact Timed Blindness section, presets/custom duration, live preview (no command/timer), progressive custom appearance, saved named appearance presets, Apply/Update/Remove Timer, and honest configuring/sending/awaiting/active/expired/cancelled/failed/disconnected statuses. Timer preferences stored separately from active timer state; preview inputs never send commands. New `Tests/TimedBlindness.test.js` (shared model + UI tests). |
| 6 — Timed Blindness execution and persistence | Complete | `74713f8` | 242 pass, 0 fail | Extended `Puppet-Core` control context with mutable payload, metadata and restore/rollback handling; storage permits only narrow restore/expired-tombstone transitions. Blindness executor validates timer payloads, assigns session IDs, preserves timer ID/deadline across Black/Blur switches, replaces timers safely, cancels without removing blindness, enforces expiry on the Puppet (monotonic in-session clock, persisted wall deadline, retry-safe restore with clamped/fail-closed invalid deadlines), renders `#pc-blindness-timer` above layers (below Text Overlay/Watermark) and still expires if display mount fails. Expiry is once-only, idempotent, persisted as a `disabled` tombstone with advanced revision, announced via presence, and fails closed on invalid state. Manual removal/Safeword/release clear both; stale revisions, duplicate commands, old timers/new sessions, offline expiry, reconnect snapshot, persistence rollback and overlay mount failure tested. |
| 7 — Integration and regression testing | Complete | `7127224` | 244 pass, 0 fail | Added Puppeteer expiry-presence auto-snapshot merge test (expired tombstone revision merges into requested state, next timer uses newer revision) and Text Overlay + Watermark coexistence test with real executors (blindness timer expiry leaves their DOM and records untouched; their controls still work). Hardened expiry race: automatic expiry tombstone advances revision and a delayed same-revision command is rejected (cannot regain blindness); ended timer IDs cannot restart a new countdown; Puppeteer automatically fetches authoritative snapshot on expiry presence; UI queued removal status is honest. Full benchmarks re-run (startup bytes 670,628 vs 623,004 Stage 1 due timer feature; still -67.3% vs baseline 2,048,349; storage/speech unchanged within noise). |
| 8 — Independent QA and performance review | Complete | `f3c468f` | 244 pass, 0 fail | Sequential independent QA review documented in `Documentation/QA-REVIEW.md`: verified reliability gate, found/fixed same-revision expiry conflict, delayed-command expiry race, ended timer ID restart, corrupt enabled expired record restore and queued-cancel UI status. Added fail-closed restore test assertion; final build `f65e43f585cc3d40`, manifest hashes verified. Accepted startup byte trade-off (672,127 vs baseline 2,048,349 = -67.2%); no critical open findings. Live BC/browser verification remains unavailable. |
| 9 — Documentation and final verification | Complete | see commit | 244 pass, 0 fail; build/manifest verified | Updated `README.md`, `Documentation/TIMED-BLINDNESS.md` (workflow, presets, payload, clock/reload/reconnect design, revision safety, interactions, future preset steps, limitations), `Documentation/PERFORMANCE-RESULTS.md` (final Stages 1–7 table and build `f65e43f585cc3d40` sizes) and `Documentation/QA-REVIEW.md`. Final build manifest byte sizes/SHA-256 verified; no source changes pending; all backgrounds/mock limitations documented honestly. Ready for Stage 10 merge to `main`. |

## Task 13 — Words startup failure repair and feature installer hardening (v0.19.1)

Branch: `fix/words-module-startup`, created from `main` at `4c4cfba`. No parallel agent runtime is available; investigation, fix and QA were done sequentially from the real repository state.

| Stage | Status | Commit | Tests | Notes |
|---|---|---|---|---|
| 0 — Reproduce and root cause | Complete | base `4c4cfba` | baseline `npm test`: 244 pass | Rebuilt runtime-2 feature order in Node VM. Words executor installed before Sedate executor, so `PuppetClientSedateIntegration` did not exist yet and Words threw `Puppet Client Sedate must be installed before the Words executor.` Current loader already degrades optional local feature failures instead of aborting account startup. |
| 1 — Installer and Words fix | Complete | see fix commit | New FeatureInstaller + Words tests pass | `Core/Puppet-Features.js`: modules may declare `dependencies`; deterministic topological install order; missing/failed/circular dependencies fail only affected modules with the real reason; reverse-order cleanup; partial install failure reporting. `Features/Executors/Words.js`: declares `dependencies: ["sedate"]` and removes partial command/counter on failed registration. `Features/Executors/Speech-Controls.js`: commands now unregister on cleanup. `scripts/build-config.js`: Sedate executor now precedes Speech Controls and Words. Loader degrade detail now includes the failing module reason. |
| 2 — Regression and distribution | Complete | see fix commit | `npm run build:bundles` pass; `npm test`: 251 pass, 0 fail | New `Tests/FeatureInstaller.test.js` (5) and `Tests/Words.test.js` (2) cover real runtime-2 install order, dependency ordering, missing/failed/cycle errors, duplicate ids, partial cleanup, idempotent reinstall, Words counting/lock/clear/cleanup. Rebuilt all four bundles and manifest 0.19.1 build `f9ff8d9b9d60795e`. Live Bondage Club verification NOT TESTED. |

## Task 14 — Feature polish, bug fixes and Orgasm Controller (branch `feature/polish-orgasm-controller`, base `main` `6c533a6`)

Lead plus six genuine concurrent Freebuff subagents: Core-Safemode, Speech, TextOverlay, Blindness, OrgasmCore and OrgasmUI (disjoint file ownership). A second wave ran two genuine agents: QA-Testing added `Tests/FeaturePolishIntegration.test.js`, and an Independent-Audit agent reviewed the integrated work read-only. Three repair agents (OrgasmFix, SpeechFix, BlindnessFix) fixed the audit findings, followed by a second integration review/build/test pass.

| Stage | Status | Commit | Tests | Notes |
|---|---|---|---|---|
| 0 — Audit and baseline | Complete | — | baseline 251 pass | Traced Forced Speech, Text Overlay/Watermark, Speech Rules, Safemode, Timed Blindness and verified BC orgasm APIs/hooks from current BC source (`ActivityOrgasmPrepare/Start/Stop`, `ActivitySetArousal`); BCX used only as read-only reference. |
| 1 — Existing fixes (A–D) | Complete | see final commit | targeted suites pass | Removed Forced Speech Puppet toast; added multi-instance Text Overlay with stable IDs and combined preview; repaired Watermark sliders/value labels/live shared-math preview/reset/latest apply; replaced Safemode controls with one confirmed ON/OFF toggle for own Safety and per-Puppet rows, preserving permissions, overrides, expiry/high-water and independent Safeword. |
| 2 — Speech replacement (E) | Complete | see final commit | SpeechRules/SpeechControls pass | Per-rule Chance 0–100% and Every-N modes with legacy `word:replacement` compatibility, deterministic seeded chance, per-Puppet/per-rule counters committed only for accepted sends, and reset rules; UI mode controls and live displayed values. |
| 3 — Timed Blindness (F) | Complete | see final commit | TimedBlindness 26 pass | Hardened Puppet-authoritative expiry (earlier of monotonic/wall deadline, missed-callback catch-up, `blindness.get` fail-closed probe), confirmed-remaining countdown without per-second network traffic, +30s/+1m/-30s/custom acknowledged adjustments, clearer statuses, `Set new duration`, newer-revision presence acceptance; Black/Blur expiry and reload/reconnect covered. |
| 4–5 — Orgasm Controller (G) | Complete | see final commit | OrgasmController 15 + OrgasmUI 24 pass | New shared/executor/control/popup modules: ModSDK-hooked Orgasm Lock with honest capability reporting; Forced Orgasm with verified start check, idempotency and Completed/Denied/Expired/Failed states; Puppet-authoritative Automatic Timer with start/pause/resume/stop/interval changes, deterministic grid recovery and no duplicates; Ask Puppet and Puppet Asks Puppeteer workflows with request IDs, 30s expiry, stale-decision rejection, cancellation, decision notices, relationship/permission validation and independent popups. |
| 6–7 — Integration, QA and audit | Complete | see final commit | full suite 318 pass (31 files) | Added new modules to runtime-2/runtime-3 and test list; aliases/effectiveEnabled in Control-State/Puppet-Core; QA cross-feature tests 8 pass; independent audit findings repaired (false Forced Orgasm completion, Puppet decision notice/cancel, timer stop cancelling pending timer request, Blindness newer-presence handling and fail-closed `blindness.get`, Speech counter rollback on send failure, dedupe scoping and popup offset). |
| 8 — Docs, build and deployment | Complete | see final commit | `npm run build:bundles`, `git diff --exit-code -- dist`, `npm test` | Updated README, AI_STATE, TIMED-BLINDNESS, FEATURE-DEPENDENCIES, FILE-INVENTORY and this log. Rebuilt manifest version 0.19.1 build `19d0ff304fbd717b` (runtime-1 308,867; runtime-2 445,921; runtime-3 1,573,717 bytes) — final hashes in `dist/manifest.json`. All automated checks are Node VM/mocked; live Bondage Club behaviour (including orgasm hooks, popups, overlays and multi-account delivery) remains **NOT TESTED**. No performance regression benchmark was run for these features; no new background polling loops were added beyond the local UI display tickers (Orgasm control and Blindness countdown) and existing event-driven timers. |

## Task 15 — Position Controller (branch `feature/position-controller`, base `main` `909dd0f`)

Six genuine concurrent read-only Stage 0 agents audited core architecture, Bondage Club pose APIs and BCX/LSCG references, UI patterns, integration/cleanup, tests/build and security/risk requirements. Verified APIs: `PoseSetActive(C, poseName, ForceChange=false, RefreshDialog=true)`; `PoseAvailable(C, category, poseName)`; `Player.AllowedActivePose` for AllFours; `ServerSend("ChatRoomCharacterPoseUpdate", { Pose: C.ActivePose })` in chat rooms; manual paths `DialogSelfMenuMapping.Pose._ClickButton`, `ChatRoomToggleKneel`, `ChatRoomAttemptStandMinigameEnd`, `ChatRoomKneelStandAssist`; `CharacterRefresh` reconciliation. BCX (GPL-3.0) and LSCG (LGPL-3.0-or-later) were read-only references; no code or assets copied.

| Stage | Status | Commit | Tests | Notes |
|---|---|---|---|---|
| 0 — Repository and API audit | Complete | `ed6b679` | no code changes | Six concurrent read-only agents audited architecture, BC pose APIs, BCX/LSCG references (GPL-3.0 / LGPL-3.0-or-later, reference only), UI patterns, integration, tests and safety. Architecture, contract, verified 25-position catalogue and limitations recorded in `Documentation/POSITION-CONTROLLER.md`. |
| 1–3 — Backend, pose application and Position Lock | Complete | `04da351` | PositionController targeted tests pass | Added shared 25-position catalogue/validation, real `PoseSetActive` application with availability/AllFours/room checks and verified sync, persistent set/clear and non-persistent relationship-checked get, control-state aliases and lock-only `effectiveEnabled`, four manual-path block hooks, `CharacterRefresh` reconciliation, atomic locked changes and restore. |
| 4–5 — UI, build and tests | Complete | `c12da04` | full suite 342 pass | Themed pose grid with original SVG icons, confirmed-only selected/pending/locked states, lock toggle and locked-position updates; wired into runtime-2/runtime-3 and package tests; regenerated `dist/`. |
| 6 — Integration, QA, audit fixes and build | Complete | `997b962` | full suite 345 pass, 0 fail (34 files) | Independent read-only audit found native Safeword reconciliation (High) and unlocked persistence rollback (Medium) blockers. Fixed with six owned hooks including `ChatRoomSafewordRevert` (release + disabled tombstone or removal of the stale enabled record when tombstone persistence fails, reconciliation suppressed) and persistence-failure rollback for unlocked and locked changes; added regression tests. Rebuilt manifest 0.19.1 build `e6588522591d1717`. Focused post-fix re-audit approved the fixes and documentation. Live Bondage Club remains **NOT TESTED**. |
| 7 — Documentation and deployment | Complete | see Stage 7 docs commit | build/test verified | Updated `Documentation/POSITION-CONTROLLER.md`, README, PROGRESS, AI_STATE, FEATURE-DEPENDENCIES, FILE_INVENTORY and LIVE-VERIFICATION. This docs commit is staged for merge and push to `main`; final SHAs and remote verification are recorded in the final report. No performance benchmark was run for Position Controller. |

## Task 16 — Safemode removal, Tethering/Forced Speech cleanup, eager logo, compact Control header, compact Position Controller (main, app 0.19.1)

Stage 0 baseline was `1c28239`. Six genuine concurrent read-only/native Freebuff agents (Core-Backend, BC-API-Docs, UI-Polish, Integration-Build, Test-QA, Audit-Baseline) worked under lead ownership; an independent `freebuff-auditor` audit ran in Stage 9. The supplied Position Controller screenshot was not present in the workspace, so the verified catalogue order was used; required state is second arm (`yoked`) and third leg (`kneel`) with All Fours unselected.

| Stage | Status | Commit | Tests / evidence | Notes |
|---|---|---|---|---|
| 0 — Repository, API and dependency audit | Complete | baseline `1c28239` | read-only audit | Audited Safemode references/state, Forced Speech gate, logo/startup bundle order, Control fixed header structure, Position/Lock architecture and BCX (GPL-3.0)/LSCG (LGPL-3.0-or-later, read-only references) pose APIs. |
| 1–2 — Safemode removal; Tethering Safety and Forced Speech cleanup | Complete | `ef6a7c8` | targeted + final full suite | Removed Safemode GUI/blue chips/notices/settings/backend state, commands, timers, activity types and packets from `Core/Contracts.js`, `Core/Activity-Log.js`, `Core/Bond-Engine.js`, `Core/Session.js`, `Core/Storage.js`, `UI/Tethering-Panel.js`, `UI/Logs-Panel.js`. Legacy Safemode/Forced Speech permission fields stripped safely during hydration/save; unrelated data preserved. Kept Block Tether Requests (`blockedMembers`) and Disable Tether Requests (`allowRequests`), request gates, Dom blocking, auth and Safeword. Safety contains only Safeword. Forced Speech now requires a valid active tether via `imposedRelationshipFor`; removed the permission checkbox/check while retaining plain-chat validation, rules, Sedate block, operation IDs and acknowledgements. |
| 3–4 — Immediate logo and compact Control header | Complete | `7e70b7f` | DOM/build tests; local headless Chrome | Added eager `Core/Logo.js` (96×96 real PNG, 10,146 bytes) before `Core/Puppeteer-Core.js` in runtime-1; full `Core/Branding.js` stays deferred in runtime-3; P fallback only on image error. Compact Control header: single title row, compact target row and search above `.pc-control-scroll`. Measured fixed top area: desktop 249.5 px → 123.3 px (-126.2 px, -50.6%); 504 px narrow 242.5 px → 135.3 px (-107.2 px, -44.2%); scroll area 490.5→616.8 px desktop, 269.9→323.5 px narrow. |
| 5–8 — Compact Position Controller and Puppet-side Position Lock | Complete | `c3bd363` | PositionController/PositionUI/PositionIntegration + full suite | Replaced the old 25-combination catalogue with compact independent state `{mode,armPosition,legPosition,lockEnabled,lastArmPosition,lastLegPosition}`: six arm options `down,yoked,up,back,elbows,wrists` (BaseUpper,Yoked,OverTheHead,BackBoxTie,BackElbowTouch,BackCuffs), four leg options `stand,closed,kneel,kneelspread` (BaseLower,LegsClosed,Kneel,KneelingSpread), one top-right All Fours (BodyFull AllFours). Arm/leg deltas resolve the unchanged Puppet-authoritative component and use `ForceChange=false`; All Fours clears individual active highlights and leaving applies both remembered components after verification; legacy stored `positionId` migrates. Six owned lock hooks (four manual pathways, event-driven `CharacterRefresh` reconciliation, native `ChatRoomSafewordRevert` release with disabled tombstone/stale-record fallback), atomic locked updates, persistence/application rollback, lock-only restore, untether/Dom-block/transfer/account-switch cleanup. Compact three-column workspace with independent highlights, distinct All Fours, confirmed-only feedback; required `yoked` + `kneel` state verified by DOM tests and local headless Chrome at 570/504/360 px widths with no horizontal overflow. |
| 9–10 — Integration, independent audit, docs, build and release | Complete | docs/build commit (this commit) | `npm test` 344 pass, 0 fail (34 files); build `de54de9ac760b737` | Full suite run after final source/build changes. Independent auditor found no security/correctness blocker; actionable findings fixed: outdated active docs updated, Speech Controls status wording corrected from removed permission to active tether, Position workspace rendered in local headless Chrome. Build bytes bootstrap 10,984 / runtime-1 309,719 / runtime-2 501,317 / runtime-3 1,638,638; manifest version 0.19.1 build `de54de9ac760b737`. Docs updated: README, PROGRESS, AI_STATE, FEATURE-DEPENDENCIES, POSITION-CONTROLLER, FILE_INVENTORY, LIVE-VERIFICATION, PROJECT_SPEC, TETHERING_SPEC, PERFORMANCE-RESULTS historical note, COMMUNICATION-LIFECYCLE. All tests are Node VM/mocked; live Bondage Club behaviour is **NOT TESTED**. No performance benchmark was run for this task. |

## Task 17 — Critical Position Controller pose mapping correction (LSCG Assume Pose, BodyUpper/BodyLower/BodyFull, main)

Stage 0 baseline `c6fa29a`. Stage 0 used six genuine concurrent native Freebuff agents (Core-Audit, LSCG-API-Research, UI-Icon-Audit, Integration-Audit, Test-Audit, Independent-Audit) plus lead; the implementation wave used six native coding agents (Executor-Impl, Backend-Tests, UI-Tests, Core-Tests, Docs-Impl, UI-Impl; one spawn failed and was relaunched, so UI ran after the first five). Current LSCG `src/Modules/hypno.ts` (`ForcePose()`), `src/Settings/Remote/suggestions.tsx` (`PoseSelection`) and `src/Settings/Models/hypno.ts`, plus Bondage Club `BondageClub/Scripts/Pose.js` and `BondageClub/Assets/Female3DCG.js`, were inspected read-only; LSCG (LGPL-3.0-or-later) and BCX (GPL-3.0) code/assets were not copied.

Verified mapping: `BodyUpper` = `BaseUpper`, `Yoked`, `OverTheHead`, `BackBoxTie`, `BackElbowTouch`, `BackCuffs`; `BodyLower` = `BaseLower`, `LegsClosed`, `Kneel`, `KneelingSpread` (`Spread` non-menu, excluded); `BodyFull` = `AllFours` only (`Hogtied` excluded). UI keeps `Yoked` second upper and `Kneel` third lower with All Fours unselected. State uses `{upperPose,lowerPose,fullPose,lockEnabled,lastUpperPose,lastLowerPose}`; Full Pose clears upper/lower active values; legacy `positionId`/old compact records migrate. Application follows LSCG: pre-apply `CharacterRefresh(Player,false)`, `PoseCategoryAvailable` and current `PoseFemale3DCG` validation, Full alone or Lower then Upper, `PoseSetActive` defaults (`ForceChange=false`), mapping verification, one `ChatRoomCharacterPoseUpdate` sync and `CharacterLoadCanvas`. Position Lock retains six owned hooks, atomic changes, rollback, Safeword override/tombstone and cleanup.

| Stage | Status | Commit | Tests / evidence | Notes |
|---|---|---|---|---|
| 0 — LSCG/BC research and mapping report | Complete | `c6fa29a` (baseline) | read-only audit | Six concurrent agents + lead verified LSCG Assume Pose, BC `PoseSetActive`/`PoseCategoryAvailable`/`PoseFemale3DCG`, All Fours and official icon appearance; root cause: invented arm/leg model and wrong icons/labels, missing category/catalogue checks and pre-refresh/sync order. |
| 1–4 — State model, mappings, LSCG application, Position Lock | Complete | `ee14f73` | targeted 42–47 pass | Rewrote shared model, executor, UI and correction tests; removed old `mode`/`armPosition`/`legPosition` from emitted state/commands; added category/catalogue validation, corrected icons/labels/columns, lower-then-upper LSCG application, Full Pose override, authoritative preservation, lock/rollback/Safeword/restore with new fields. |
| 5 — Regression, build and independent audit | Complete | `ee14f73` | `npm test`: 350 pass, 0 fail (34 files); build `92d327c85dc0a3d9` | Full suite, production build and dist integrity verified. Independent `freebuff-auditor` found two correctness gaps: stale remembered preference overwriting the live other category when saved config was Full Pose but the game had moved to individual mode, and unlocked snapshots showing saved `BaseUpper`/`BaseLower` defaults for an unsupported live mapping (`Hogtied`/`Spread`). Both fixed: live individual mapping is authoritative; unsupported live mapping reports null selections with `UNSUPPORTED_GAME_POSE`, shows the reason in UI and disables locking. Regression tests added (350 total). Focused re-audit confirmed both fixes and found one related medium edge: re-entering All Fours while saved config was Full Pose but the live mapping was individual kept older remembered preferences; fixed by capturing the live individual components as new preferences, with upper-leave and lower-leave tests. Full suite re-run after that fix: 350 pass, 0 fail. Build sizes bootstrap 10,984 / runtime-1 309,719 / runtime-2 517,185 / runtime-3 1,641,720. Live Bondage Club appearance/lock/Safeword/BCX/LSCG: **NOT TESTED**. |
| 6 — Documentation, commit and release | Complete | docs commit (this commit); final main SHA in final report | build/test clean; remote verified after push | Updated README, PROGRESS, AI_STATE, FEATURE-DEPENDENCIES, POSITION-CONTROLLER, FILE_INVENTORY, LIVE-VERIFICATION, PROJECT_SPEC and TETHERING_SPEC. Implementation/tests/dist and docs committed separately and pushed to `main`; no force-push or history rewrite. |

## Task 18 — Safeword permission and consensual control restriction (main, app 0.20.0, loader 0.18.0)

Stage 0 baseline `47a56c3`. Six genuine concurrent native Freebuff agents plus lead worked under disjoint file ownership: Core-Engine (engine state model), Safeword-Audit (Safeword path audit + regression tests), UI-Impl (two-sided UI + core restriction enforcement), Integration-Core (Session/Storage/Activity-Log handshake and lifecycle), Core-Tests (transition/security/Safeword tests + additive expectations), Sec-Audit (read-only independent design/security review); final independent `freebuff-auditor` audit covered the integrated diff. Root cause: `ef6a7c8` removed Safemode and the old permission fields without a generic replacement. The new system uses explicit Puppet opt-in (`allowControlRestriction`) and Puppeteer restriction requests, authoritative Puppet validation/application, session/revision/operation checks, locked Puppet toggle while active, local-first Safeword override, and reconnect/transfer/untether cleanup. Legacy Safemode fields remain stripped; no Safemode feature is revived.

| Stage | Status | Commit | Tests / evidence | Notes |
|---|---|---|---|---|
| 0 — Repository and Safeword audit | Complete | `47a56c3` (baseline) | read-only audit + six agents | Identified root cause `ef6a7c8`; mapped Safeword button/action/packet/journal/engine paths; confirmed baseline 350 pass. |
| 1–5 — Permission backend, two-sided UI, Safeword override, lifecycle | Complete | `a7985c0`, `c5ecd15` | focused 37 pass; full 385 pass after audit fixes | Added engine permission/restriction API and fields; Session handshake/timeouts/reconnect/Safeword cleanup; Storage additive defaults/validation; Activity-Log permission events; Puppet Safety toggle beside Safeword with locked state; Puppeteer Restrict Puppet Controls beside Transfer Control; Puppet ordinary control restriction with notice; loader detach reset. Sec-Audit fixes: Safeword local release/restore before persistence and journal failure fallback; `PERSISTENCE_FAILED` ack and rollback; transfer-lock permission rejection. |
| 6 — Independent final audit and fixes | Complete | `83f858d` | full suite 385 pass, 0 fail | Final `freebuff-auditor` found High revision desync (Puppet-side permission/restriction ops inflated the Puppet's peer-copy of the Puppeteer record, breaking later Transfer Control). Fixed by bumping only the Puppet record; added two-session handshake→restriction→release→Transfer Control regression and old-permission reset. Fixed Medium persistence-failure inconsistencies: shared save-failure-safe local release helper, reconnect/offline/peer-timeout cleanup restores runtime even if saving fails, failed release save keeps runtime aligned with active authoritative record, added regression tests. Removed redundant `bond-sync` after record-carrying packets; strengthened stale old-session activation assertion to require rejection. |
| 7 — Docs, build and release | Complete | final docs/build commit (this commit); final main SHA in final report | `npm test` 385 pass, 0 fail (37 files); `npm run build:bundles`; build `b3a57c46658b2173` | Added `Tests/ControlRestriction.test.js` (19), `Tests/SafewordRegression.test.js` (11), `Tests/UI-Restriction.test.js` (5); additive `Tests/Persistence.test.js` update; strengthened Safety UI assertion. Rebuilt dist version 0.20.0 (bootstrap 10,984 / runtime-1 333,329 / runtime-2 556,696 / runtime-3 1,641,720 bytes). Updated README, AI_STATE, FEATURE-DEPENDENCIES, TETHERING_SPEC and this log. All tests are Node VM/mocked; live Bondage Club two-account handshake, layout and Safeword: **NOT TESTED**; no performance benchmark. Known limits: restrictions cover Puppet Client ordinary controls only; native BC Safeword hook releases Position Lock only; raw ExtensionSettings edits are outside client-side enforcement. |
