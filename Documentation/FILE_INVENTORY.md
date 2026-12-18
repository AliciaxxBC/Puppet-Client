# File inventory

## Installer and generated delivery

- `Puppet-Client.user.js` — only userscript/loader; resolves the release `main` branch and embeds the shared account runtime.
- `dist/Puppet-Client.bootstrap.js` — Mod SDK vendor and Puppet Client registration.
- `dist/Puppet-Client.runtime-1.js` to `runtime-3.js` — ordered application bundles.
- `scripts/build-bundles.js` — regenerates the delivery bundles from source modules.

## Core

- `Core/Bond-Engine.js` — pure relationship state machine, including Safeword, Swap Control and Dom Client blocking.
- `Core/Storage.js` — account-owned ExtensionSettings store (schema 2), migration, write verification and durable journal.
- `Core/Transport.js` — versioned room/account-beep transport with server-envelope sender identity.
- `Core/Session.js` — relationship protocol/session, peer verification, journal retry, Safeword propagation and reconciliation.
- `Core/Mod-SDK.js`, `Core/Vendor-Mod-SDK.js` — one SDK registration and its bundled SDK dependency.
- `Core/Puppeteer-Core.js`, `Core/Puppet-Core.js` — shared local runtime roles and panel.
- `Core/Puppeteer-Features.js`, `Core/Puppet-Features.js` — feature composers.

## UI and features

- `UI/Tethering-Panel.js` — Tethering tab inside the existing Puppet Client panel; complete tether management and safety UI.
- `UI/Control-Panel.js` — searchable controls workspace inside the panel.
- `Features/Controls/` — six control surfaces.
- `Features/Executors/` — six local effects.
- `Features/Controls/assets/` — Blindness preview images.

## Build, tests and handoff

- `package.json` — package metadata, bundle build and test commands.
- `Tests/Bond-Engine.test.js` — unit and multi-client protocol regression tests.
- `Tests/Loader.test.js` — loader, bundle manifest, parse and no-profile-remnant checks.
- `Tests/UI.test.js` — VM DOM tests for the Tethering tab and central request popup.
- `Tests/Core-DomBlock.test.js` — VM DOM test for immediate Dom Client block navigation/workspace removal and restoration.
- `Tests/Session-Reconcile.test.js` — automatic room-triggered reconciliation and Puppeteer-only release session test.
- `Tests/Persistence.test.js` — storage migration, journal, write-failure and offline-reconciliation tests.
- `AI_STATE.txt` — compact source of truth for future agents.
- `README.md`, `Documentation/PROJECT_SPEC.md`, `Documentation/VIOLENTMONKEY_LOADERS.md` — install and architecture documentation.
