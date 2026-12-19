# File inventory

## Installer and generated delivery

- `Puppet-Client.user.js` — only userscript/permanent loader v0.14.0 (manifest minimum loader remains 0.10.1); resolves the release `main` commit, validates `dist/manifest.json`, verifies bundle size/SHA-256 with a `new TextEncoder()` instance, retries downloads and embeds the shared account runtime.
- `dist/manifest.json` — machine-readable build manifest (version, build ID, minimum loader version, allowed bundle order, sizes and SHA-256 hashes).
- `dist/Puppet-Client.bootstrap.js` — Mod SDK vendor and Puppet Client registration.
- `dist/Puppet-Client.runtime-1.js` to `runtime-3.js` — ordered application bundles.
- `scripts/build-bundles.js` — regenerates the four delivery bundles and `dist/manifest.json` from source modules.

## Core

- `Core/Layers.js` — centralized overlay/menu/popup stacking priorities including the repeating WATERMARK layer below the menu.
- `Core/Branding.js` — generated local branding data URI from the supplied root `puppetlogo.png` (exact PNG bytes), used by the panel header and restore bubble.
- `puppetlogo.png` — authoritative supplied Puppet Client logo PNG at the repository root; retained unchanged.
- `Core/Bond-Engine.js` — pure relationship state machine, including immediate Yes, three-second Confirm/Transfer/Release gates, Safemode temporary/permanent overrides, Puppet-owned `allowPuppeteerSafemode` with Safeword/Dom-block locking, remote `setPuppetSafemode` ON/OFF authority checks, Safeword, Swap/Transfer Control and Dom Client blocking.
- `Core/Activity-Log.js` — shared DOM/SUB activity event schema, strict validation, readable descriptions, command labels and retention constants; observational only.
- `Core/Storage.js` — account-owned ExtensionSettings store (schema 2), additive migration, write verification, durable journal, bounded `activityLog` history (80 per tether, 240 total), Safemode state, `allowPuppeteerSafemode` with locked-off write protection, last-controlled peer and additive per-account control libraries (`getControlLibrary` / `setControlLibrary`).
- `Core/Transport.js` — versioned room/account-beep transport with server-envelope sender identity.
- `Core/Session.js` — relationship protocol/session, peer verification, journal retry, Safemode expiry, permission action, `puppet-safemode` request and `safemode-set`/`safemode-result` confirmation flow, remembered-peer reconciliation priority, Safeword propagation and automatic reconciliation.
- `Core/Mod-SDK.js`, `Core/Vendor-Mod-SDK.js` — one SDK registration and its bundled SDK dependency.
- `Core/Puppeteer-Core.js`, `Core/Puppet-Core.js` — shared local runtime roles, panel, dashboard confirmation controls, remembered selection restoration and atomic `selectParticipantAndOpen` for Tethering-to-Control. `Core/Puppeteer-Core.js` (`pc-core-style`) owns the shared `--pc-*` design tokens and component classes used by every screen, and renders the supplied Puppet Client logo in the header mark and restore bubble.
- `Core/Puppeteer-Features.js`, `Core/Puppet-Features.js` — feature composers.

## UI and features

- `UI/Tethering-Panel.js` — Tethering tab inside the existing Puppet Client panel; sections, Safety (Safeword plus the `Allow Puppeteer to turn off Safemode` checkbox with locked state), Puppet-row Safemode On/Off controls, same-button countdowns, independent request popup and **Open Control** (selects the Puppet and opens Control, with selected-state feedback). Direct Safemode controls are removed.
- `UI/Control-Panel.js` — searchable controls workspace inside the panel with Current Target panel and aligned feature grid; exposes `getLibrary`/`setLibrary` keyed by each control id (with one-time migration from the legacy 0.11 `control` library key).
- `UI/Logs-Panel.js` — read-only **Logs** tab inside the panel: DOM participant selector with strict per-pair history isolation, SUB own-only history, timestamps, readable descriptions, initiator/affected/outcome metadata, network/empty/error states and live Session updates; exposes `PuppetClientLogs`.
- `Features/Controls/` — seven control surfaces (Luck, Blindness, Sedate, Speech Controls, Text Overlay, Type, Words). Text Overlay includes saved overlays (compact Edit/Apply/Delete list, persistence via control library), advanced appearance settings, live preview and the independent Screen Watermark card. Speech Controls provides Blocked Words, Word Replacement, Message Limits, Forbid Shouting and Forced Speech.
- `Features/Executors/` — local effects using centralized layers for Blindness, Text Overlay and Type, plus Speech Controls enforcement on ordinary room chat and validated Forced Speech delivery. Text Overlay handles `textOverlay.set/get/clear` and `textOverlay.watermark.set/get/clear`, rendering validated advanced styles and one repeating SVG tile watermark layer.
- `Features/Speech-Rules.js` — shared pure Speech Controls normalisation, matching, replacement, shouting, counting, config validation and forced-speech validation.
- `Features/Text-Overlay-Shared.js` — shared overlay and watermark schema, validation/defaults, coordinates and style/SVG helpers used by both control and executor.
- `Features/Controls/assets/` — Blindness preview images.

## Build, tests and handoff

- `package.json` — package metadata (0.14.0), bundle build and test commands.
- `Tests/Bond-Engine.test.js` — engine/protocol regressions, including Safemode, transfer and release gates.
- `Tests/Loader.test.js` — loader contract, manifest/bundle hash matching, mocked-browser permanent-loader startup tests (UTF-8 encoding, size/hash/404 failures, retries, API fallback, duplicate guard, newer-build auto-update) and no-profile-remnant checks.
- `Tests/Layers.test.js` — centralized layer ordering (including WATERMARK below the menu) and feature wiring checks.
- `Tests/TextOverlay.test.js` — VM tests for the control library storage, saved overlay create/edit/apply/delete/persistence/limits, overlay customisation and legacy compatibility, executor validation/rendering/cleanup, watermark rendering/escaping/resize/persistence/cleanup and watermark control preview/activate/deactivate/unsupported handling.
- `Tests/UI.test.js` — VM DOM tests for the Tethering tab, popup gates, same-button confirmations, removed direct Safemode controls, Safemode permission checkbox/locked state, Puppet-row Safemode controls and removed Synchronisation section.
- `Tests/Core-DomBlock.test.js` — immediate Dom Client block/restore, remembered last-controlled participant restoration, atomic Tethering-to-Control selection/navigation and per-control saved-library routing with legacy key migration.
- `Tests/Session-Reconcile.test.js` — automatic room-triggered reconciliation, gated Puppeteer-only release, remote Safemode confirmation and reload/reconnection/revocation safety.
- `Tests/ActivityLog.test.js` — shared log schema/formatting, bounded storage/retention/isolation, DOM/SUB log sync, duplicate/forged-event rejection, observational guarantees and verified control-action logging.
- `Tests/Logs-UI.test.js` — VM DOM tests for the Logs sidebar section, DOM participant switching and isolation, SUB own-only view, metadata/timestamps, offline/empty/error states, live updates and cleanup.
- `Tests/Persistence.test.js` — storage migration, journal, write-failure, offline reconciliation, Safemode override persistence/rollback and permission lock write-protection/reload tests.
- `AI_STATE.txt` — compact source of truth for future agents.
- `README.md`, `Documentation/PROJECT_SPEC.md`, `Documentation/TETHERING_SPEC.md`, `Documentation/VIOLENTMONKEY_LOADERS.md` — install, loader, architecture and feature documentation.
- `Documentation/GUI-REDESIGN/` — before/after screenshots captured from the real production bundles in a local headless-Chrome harness (not live Bondage Club).
