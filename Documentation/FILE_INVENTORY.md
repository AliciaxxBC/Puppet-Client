# File inventory

## One installable userscript

- `Puppet-Client.user.js` — only userscript metadata and bootstrap. It loads the shared SDK, runtime, engine, UI and feature modules from one pinned `reform` commit per page load.

## Core

- `Core/Controller-Core.js` — retained floating control window, dashboard, commands, workspaces and transport lifecycle. It builds before login and supports replacing its placeholder ID with the actual member number before connecting.
- `Core/Listener-Core.js` — retained local effect runtime, command registry, sender discovery, request de-duplication, response cache and heartbeat.
- `Core/Transport.js` — hidden-room-message adapter for the retained feature protocol. Incoming sender identity is taken from the server-supplied `ChatRoomMessage.Sender`.
- `Core/Mod-SDK.js` — one Mod SDK registration shared by all feature hooks.
- `Core/Bond-Engine.js` — pure version-1 relationship state machine with no DOM, game or network dependencies.
- `Core/Controller-Features.js` and `Core/Listener-Features.js` — module composers for the existing feature controls and effects.

## User interface

- `UI/Profile-Menu.js` — adds the self-profile Puppeteer button through Mod SDK hooks. It uses the live button array and BCX-compatible priority/click conventions.
- `UI/Bond-Dialogs.js` — plain-text request/accept/decline, swap, confirm-countdown, cancellation and status dialogs. Exposes an action-handler connection point for the Phase E session layer.
- `UI/Control-Panel.js` — existing searchable, alphabetic, two-column controls catalogue.

## Features

- `Features/Controls/Luck.js`, `Blindness.js`, `Sedate.js`, `Type.js`, `Words.js`, `Text-Overlay.js` — six existing control surfaces.
- `Features/Controls/assets/lucy-blindness-chat.webp` and `lucy-blindness-room.webp` — existing preview assets.
- `Features/Executors/Luck.js`, `Blindness.js`, `Sedate.js`, `Type.js`, `Words.js`, `Text-Overlay.js` — matching local game effects.

## Tests and documentation

- `Tests/Bond-Engine.test.js` — three-client relationship protocol, consent, cycles, release, seal, swap, sender forgery, concurrency and reconnect tests.
- `Tests/Profile-UI.test.js` — Mod SDK hook registration, BCX coexistence/placement, self-profile gating, plain-text dialogs and five-second Confirm UI tests.
- `package.json` — `npm test` runs all Node tests.
- `.github/workflows/bond-engine.yml` — GitHub Actions Node test workflow.
- `README.md`, `Documentation/PROJECT_SPEC.md`, `Documentation/FILE_INVENTORY.md`, `Documentation/VIOLENTMONKEY_LOADERS.md` — current architecture and development installation.
- `AI_STATE.txt` — authoritative AI handoff and phase status.

Historical backups, optional demo scripts, the two old loaders and `PROJECT_KNOWLEDGE.txt` are not in the active tree.
