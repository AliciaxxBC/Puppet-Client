# File inventory

## Installer and generated delivery

- `Puppet-Client.user.js` — only userscript/permanent loader v0.10.1; resolves the release `main` commit, validates `dist/manifest.json`, verifies bundle size/SHA-256 with a `new TextEncoder()` instance, retries downloads and embeds the shared account runtime.
- `dist/manifest.json` — machine-readable build manifest (version, build ID, minimum loader version, allowed bundle order, sizes and SHA-256 hashes).
- `dist/Puppet-Client.bootstrap.js` — Mod SDK vendor and Puppet Client registration.
- `dist/Puppet-Client.runtime-1.js` to `runtime-3.js` — ordered application bundles.
- `scripts/build-bundles.js` — regenerates the four delivery bundles and `dist/manifest.json` from source modules.

## Core

- `Core/Layers.js` — centralized overlay/menu/popup stacking priorities.
- `Core/Bond-Engine.js` — pure relationship state machine, including immediate Yes, three-second Confirm/Transfer/Release gates, Safemode temporary/permanent overrides, Safeword, Swap/Transfer Control and Dom Client blocking.
- `Core/Storage.js` — account-owned ExtensionSettings store (schema 2), additive migration, write verification, durable journal, Safemode state and last-controlled peer.
- `Core/Transport.js` — versioned room/account-beep transport with server-envelope sender identity.
- `Core/Session.js` — relationship protocol/session, peer verification, journal retry, Safemode expiry, remembered-peer reconciliation priority, Safeword propagation and automatic reconciliation.
- `Core/Mod-SDK.js`, `Core/Vendor-Mod-SDK.js` — one SDK registration and its bundled SDK dependency.
- `Core/Puppeteer-Core.js`, `Core/Puppet-Core.js` — shared local runtime roles, panel, dashboard confirmation controls and remembered selection restoration.
- `Core/Puppeteer-Features.js`, `Core/Puppet-Features.js` — feature composers.

## UI and features

- `UI/Tethering-Panel.js` — Tethering tab inside the existing Puppet Client panel; sections, Safemode controls, same-button countdowns and independent request popup.
- `UI/Control-Panel.js` — searchable controls workspace inside the panel.
- `Features/Controls/` — six control surfaces.
- `Features/Executors/` — six local effects using centralized layers for Blindness, Text Overlay and Type.
- `Features/Controls/assets/` — Blindness preview images.

## Build, tests and handoff

- `package.json` — package metadata (0.10.1), bundle build and test commands.
- `Tests/Bond-Engine.test.js` — engine/protocol regressions, including Safemode, transfer and release gates.
- `Tests/Loader.test.js` — loader contract, manifest/bundle hash matching, mocked-browser permanent-loader startup tests (UTF-8 encoding, size/hash/404 failures, retries, API fallback, duplicate guard, newer-build auto-update) and no-profile-remnant checks.
- `Tests/Layers.test.js` — centralized layer ordering and feature wiring checks.
- `Tests/UI.test.js` — VM DOM tests for the Tethering tab, popup gates, same-button confirmations, Safemode controls and removed Synchronisation section.
- `Tests/Core-DomBlock.test.js` — immediate Dom Client block/restore and remembered last-controlled participant restoration.
- `Tests/Session-Reconcile.test.js` — automatic room-triggered reconciliation and gated Puppeteer-only release.
- `Tests/Persistence.test.js` — storage migration, journal, write-failure, offline reconciliation and Safemode override persistence/rollback tests.
- `AI_STATE.txt` — compact source of truth for future agents.
- `README.md`, `Documentation/PROJECT_SPEC.md`, `Documentation/TETHERING_SPEC.md`, `Documentation/VIOLENTMONKEY_LOADERS.md` — install, loader, architecture and feature documentation.
