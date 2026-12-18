# File inventory

## Installer and generated delivery

- `Puppet-Client.user.js` — only userscript/loader; currently resolves the `reform` branch.
- `dist/Puppet-Client.bootstrap.js` — Mod SDK vendor and Puppet Client registration.
- `dist/Puppet-Client.runtime-1.js` to `runtime-3.js` — ordered application bundles.
- `scripts/build-bundles.js` — regenerates the delivery bundles from source modules.

## Core

- `Core/Bond-Engine.js` — pure relationship state machine.
- `Core/Storage.js` — account-owned ExtensionSettings store and known-key migrations.
- `Core/Transport.js` — versioned room/account-beep transport with server-envelope sender identity.
- `Core/Session.js` — relationship protocol/session, peer verification and reconciliation.
- `Core/Mod-SDK.js`, `Core/Vendor-Mod-SDK.js` — one SDK registration and its bundled SDK dependency.
- `Core/Puppeteer-Core.js`, `Core/Puppet-Core.js` — local roles.
- `Core/Puppeteer-Features.js`, `Core/Puppet-Features.js` — role feature composers.

## UI and features

- `UI/Profile-Menu.js` — self-profile relationship menu entry.
- `UI/Bond-Dialogs.js` — request/consent/confirm/swap and relationship status screens.
- `UI/Control-Panel.js` — existing searchable floating feature panel.
- `Features/Controls/` — six control surfaces.
- `Features/Executors/` — six local effects.
- `Features/Controls/assets/` — Blindness preview images.

## Build and handoff

- `package.json` — package metadata and bundle build command.
- `AI_STATE.txt` — approved phase plan, design rules, progress and known limitations.
- `README.md`, `Documentation/PROJECT_SPEC.md`, `Documentation/VIOLENTMONKEY_LOADERS.md` — install and architecture documentation.
- Existing `Tests/` files are retained unchanged; this task does not add or run tests.
