# File inventory

## Installer and generated delivery

- `Puppet-Client.user.js` — only userscript/loader; resolves the release `main` branch and embeds the shared account runtime.
- `dist/Puppet-Client.bootstrap.js` — Mod SDK vendor and Puppet Client registration.
- `dist/Puppet-Client.runtime-1.js` to `runtime-3.js` — ordered application bundles.
- `scripts/build-bundles.js` — regenerates the delivery bundles from source modules.

## Core

- `Core/Bond-Engine.js` — pure relationship state machine, including Safeword and Block Puppeteer.
- `Core/Storage.js` — account-owned ExtensionSettings store and known-key migrations.
- `Core/Transport.js` — versioned room/account-beep transport with server-envelope sender identity.
- `Core/Session.js` — relationship protocol/session, peer verification, Safeword propagation and reconciliation.
- `Core/Mod-SDK.js`, `Core/Vendor-Mod-SDK.js` — one SDK registration and its bundled SDK dependency.
- `Core/Puppeteer-Core.js`, `Core/Puppet-Core.js` — shared local runtime roles and panel.
- `Core/Puppeteer-Features.js`, `Core/Puppet-Features.js` — feature composers.

## UI and features

- `UI/Profile-Menu.js` — universal profile entry for own and other player profiles.
- `UI/Bond-Dialogs.js` — request, consent, confirmation, Swap Control, Block Puppeteer and Safeword dialogs and safety dock.
- `UI/Control-Panel.js` — searchable floating feature panel.
- `Features/Controls/` — six control surfaces.
- `Features/Executors/` — six local effects.
- `Features/Controls/assets/` — Blindness preview images.

## Build, tests and handoff

- `package.json` — package metadata, bundle build and test commands.
- `Tests/Bond-Engine.test.js` — unit and multi-client protocol regression tests.
- `Tests/Loader.test.js` — loader, bundle manifest and parse checks.
- `AI_STATE.txt` — compact source of truth for future agents.
- `README.md`, `Documentation/PROJECT_SPEC.md`, `Documentation/VIOLENTMONKEY_LOADERS.md` — install and architecture documentation.
