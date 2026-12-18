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
