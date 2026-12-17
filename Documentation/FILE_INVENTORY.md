# File inventory

## One installable userscript

- `Puppet-Client.user.js` — only userscript metadata and bootstrap. It loads the shared Mod SDK registration, runtime modules and all feature code from one pinned `reform` commit per page load.

## Core

- `Core/Controller-Core.js` — existing floating controller window, dashboard, participant state, feature workspaces, commands and transport lifecycle. It builds before login and supports replacing its pre-login placeholder ID with the actual member number before connecting.
- `Core/Listener-Core.js` — local effect runtime, command registry, sender discovery, request deduplication, response cache and heartbeat.
- `Core/Transport.js` — shared hidden-room-message adapter. It derives incoming sender identity from the server-supplied `ChatRoomMessage.Sender`.
- `Core/Mod-SDK.js` — one Mod SDK registration shared by all feature hooks.
- `Core/Controller-Features.js` — controller workspace composer and cleanup.
- `Core/Listener-Features.js` — local effect composer and cleanup.

## User interface

- `UI/Control-Panel.js` — searchable, alphabetic, two-column control catalogue.

## Features

- `Features/Controls/Luck.js` — Luck settings control.
- `Features/Controls/Blindness.js` — Blur/Blackout controls and previews.
- `Features/Controls/Sedate.js` — local restriction controls.
- `Features/Controls/Type.js` — typing task controls.
- `Features/Controls/Words.js` — word allowance and remaining-count controls.
- `Features/Controls/Text-Overlay.js` — styled text editor, preview and confirmed commands.
- `Features/Controls/assets/lucy-blindness-chat.webp` — Chat preview image.
- `Features/Controls/assets/lucy-blindness-room.webp` — Room preview image.
- `Features/Executors/Luck.js` — local ActionDice weighting hook.
- `Features/Executors/Blindness.js` — local Room/Chat overlays.
- `Features/Executors/Sedate.js` — local movement, interaction and communication restrictions.
- `Features/Executors/Type.js` — local full-screen typing task.
- `Features/Executors/Words.js` — local word counter and Sedate lock integration.
- `Features/Executors/Text-Overlay.js` — per-account text overlay state and rendering.

## Documentation and state

- `README.md` — single-installer instructions and feature summary.
- `Documentation/PROJECT_SPEC.md` — current module split, loading and test limitations.
- `Documentation/FILE_INVENTORY.md` — this inventory.
- `Documentation/VIOLENTMONKEY_LOADERS.md` — installer URL, channel and update behaviour.
- `AI_STATE.txt` — authoritative AI handoff and phase status.

Historical backups and optional demo scripts are intentionally excluded from the new runtime tree. The obsolete `PROJECT_KNOWLEDGE.txt` is replaced by `AI_STATE.txt`.
