# Puppet Client — progress record

Chronological implementation record for the tethering finalisation work.
Release branch: `main`. Development branch for this work: `tethering-finalise`.

| Stage | Status | Commit | Tests | Notes |
|---|---|---|---|---|
| 0 — Baseline and branch | Complete | base `a95df81` | `npm test`: 49 pass, 0 fail | Created `tethering-finalise` from latest `main`. Inspected engine, session, transport, storage, profile menu, dialogs, runtime and bundles. |
| 1 — Relationship engine and storage | Complete | `37824f4` | `npm test`: 62 pass, 0 fail | Added persistent `allowRequests` (default true), engine-enforced five-second Accept gate (`ACCEPT_NOT_READY`), safe cancellation of pending incoming requests when requests are disabled, legacy record hydration, and storage migration that keeps feature settings. |
| 2 — Session and transport | Complete | `37824f4` | `npm test`: 62 pass, 0 fail | Routed `allowRequests` actions through the existing session/account store, propagated cancellation to peers, passed `acceptReadyAt` to the incoming popup, and mapped request-denial reason codes to clear messages. Existing `PUPPET/1` transport, sender verification, correlation and reconciliation are unchanged. |
| 3 — Profile and relationship UI | Complete | `37824f4` | `npm test`: 62 pass, 0 fail | Rebuilt own-profile Puppeteer Control Centre (identity, status, TETHERED BY, YOUR PUPPETS, Allow Tether Requests toggle, Block Puppeteer, room request list). Rebuilt peer Request Tether screen. Incoming popup now has immediate No and a disabled Yes gate with a five-second countdown, followed by a separate five-second Confirm screen. Unified user-facing wording to Puppeteer/Puppet/Tether. |
| 4 — Profile placement and lifecycle | Complete | `37824f4` | `npm test`: 62 pass, 0 fail | Preferred slot is to the left of the live `DialogMenuButton` row using the live array index; when that slot would clip, the fallback inserts at index 0 (start/top). Duplicate removal, Block Puppeteer hiding, click routing by live index, and hook/safety cleanup are covered by UI tests. BCX/Divine coexistence is implemented and unit-checked; live game check remains unverified. |
| 5 — Full integration and build | Complete | `37824f4` | `npm test`: 62 pass, 0 fail; `node --check` all sources + 4 dist bundles: pass | Version set to `0.7.0`. Rebuilt all four dist bundles with `npm run build:bundles`. Single userscript loader and SDK registration unchanged. |
| 6 — Red-team / automated lifecycle tests | Complete (automation only) | `37824f4` | `npm test`: 62 pass, 0 fail | Expanded engine/protocol tests for premature Yes, premature Confirm, expired request rejection, disabled requests cancellation, allowRequests migration, multi-client protocol, cycles, swap rollback, replay/forgery, Safeword, Block Puppeteer. Added `Tests/UI.test.js` DOM harness for profile placement, click routing, countdown states, toggle persistence, peer request feedback, safety dock and storage migration. Live Bondage Club session: NOT TESTED. |
| 7 — Final review and release | Complete | merge `9187aff`, docs `64c90da` | PR checks pass; `npm test`: 62 pass, 0 fail; main CI runs 50383312823 and 50383369856 pass | Reviewed PR #1 diff, merged `tethering-finalise` into `main` as `9187aff6c8efc2b96f55e7392b451b5fcce88010`. Raw main loader and four dist bundles matched commit `64c90da`. Live game verification still not available. |

## Stage details

### Stage 1 — Engine and storage

Files: `Core/Bond-Engine.js`, `Core/Storage.js`, `Tests/Bond-Engine.test.js`.

- `allowRequests` added to account records; legacy records hydrate as enabled.
- New bond transactions store `acceptReadyAt = now + 5000`; `acceptRequest` rejects early `Yes` with `ACCEPT_NOT_READY`. Decline is still immediate.
- `setAllowRequests(actor, false)` cancels pending incoming bond transactions with reason `REQUESTS_DISABLED` and unlocks both accounts.
- Storage validates/migrates missing `allowRequests` and `blocked` without discarding existing feature settings.
- New tests: 5 (incoming gate, late expiry rejection, allowRequests default/outgoing, disable cancellation, legacy hydration).

### Stage 2 — Session

Files: `Core/Session.js`.

- New `allowRequests` action persists through `Engine.setAllowRequests` and `saveWorld`.
- Cancelled incoming requests send authenticated `cancel` packets with reason `REQUESTS_DISABLED`.
- Incoming popup receives engine-owned `acceptReadyAt`.
- `request-denied` and expired/cancelled accept/confirm results now show clear messages instead of false success.
- Exposed `isRequestsAllowed()` for runtime/UI consumers.

### Stage 3 — UI

Files: `UI/Bond-Dialogs.js`, `Core/Puppeteer-Core.js`, `Features/Controls/*.js`.

- Own profile: Puppeteer Control Centre with identity, role, live tether status, TETHERED BY, YOUR PUPPETS (View/Swap Control/Release), Allow Tether Requests, Block Puppeteer, room request list.
- Peer profile: Request Tether with explanation and feedback.
- Incoming request: No immediately available; Yes disabled with countdown; separate Confirm screen with its own disabled countdown.
- Visible "bond" wording replaced with "tether" in dialogs, dashboard and control feature messages.

### Stage 4 — Placement

Files: `UI/Profile-Menu.js`, `Tests/UI.test.js`.

- Preferred left-side slot appended against the live game button array and coordinate grid.
- Fallback index 0 (start/top) when the left slot would clip outside the canvas.
- Click routing derives coordinates from the same live index; blocked users remove all copies; stop removes hooks and closes dialogs.

### Stage 5 — Build

- `npm run build:bundles` rebuilt `dist/Puppet-Client.bootstrap.js` (unchanged), `runtime-1`, `runtime-2`, `runtime-3`.
- `node --check` passed on the loader, all `Core/UI/Features` sources and all four dist bundles.
- Version: `0.7.0` in `Puppet-Client.user.js` and `package.json`.

### Stage 6 — Automated and UI tests

Commands:

- `npm test` → 62 tests, 62 pass, 0 fail.
- `node --test Tests/Bond-Engine.test.js` → engine/protocol cases.
- `node --test Tests/UI.test.js` → VM-based DOM harness and profile hook tests.
- `node --test Tests/Loader.test.js` → single userscript and bundle manifest checks.

Not verified: live Bondage Club login, real profile placement with BCX/Divine installed, live network delivery, ExtensionSettings server sync, real two/three-account flows.
