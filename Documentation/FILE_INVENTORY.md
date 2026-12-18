# File inventory

## Installer and SDK

- `dist/Puppet-Client.bootstrap.js` — ordered Mod SDK vendor and Puppet Client registration bundle.
- `dist/Puppet-Client.runtime-1.js` to `runtime-3.js` — generated application bundles, preserving source dependency order.
- `scripts/build-bundles.js` — rebuilds all four shipped bundles from the maintained source modules.

- `Puppet-Client.user.js` — only userscript. Waits for body, loads and validates the source set sequentially, exposes diagnostics and starts the account runtime.
- `Core/Vendor-Mod-SDK.js` — vendored Mod SDK 1.2.0 with MIT attribution; reuses an existing compatible global and exports `window.bcModSdk`.
- `Core/Mod-SDK.js` — registers Puppet Client before app modules and keeps the Mod SDK API shared.

## Core

- `Core/Bond-Engine.js` — pure relationship state machine.
- `Core/Storage.js` — account-scoped ExtensionSettings storage and legacy UI setting migration.
- `Core/Transport.js` — PUPPET/1 room and AccountBeep transport with server-envelope sender identity.
- `Core/Session.js` — relationship action/session coordination, persistence and reconciliation.
- `Core/Puppeteer-Core.js`, `Core/Puppet-Core.js` — role runtimes.
- `Core/Puppeteer-Features.js`, `Core/Puppet-Features.js` — role feature composers.

## UI and features

- `UI/Profile-Menu.js` — own-profile Puppeteer entry using the live menu array and BCX-compatible hooks.
- `UI/Bond-Dialogs.js` — bond, swap, Accept/Decline, Confirm, cancellation and status dialogs.
- `UI/Control-Panel.js` — searchable control catalogue.
- `Features/Controls/` — six control surfaces.
- `Features/Executors/` — six local effects.
- `Features/Controls/assets/pc-blindness-chat.webp`, `pc-blindness-room.webp` — preview assets.

## Regression tests

- `Tests/Bond-Engine.test.js` — pure bond rules and multi-client state-machine invariants.
- `Tests/Loader.test.js` — userscript header, no-`@require`, module manifest order, vendor SDK global export and the single installer.
- `package.json` / `.github/workflows/bond-engine.yml` — Node regression command and GitHub Actions workflow.
- `AI_STATE.txt` — project handoff, design rules and verification status.
