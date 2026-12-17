# File inventory

## Production DOM client

- `DOM/Loader/Lucy-DOM.user.js` — DOM userscript metadata and bootstrap; loads DOM modules and shared transport.
- `DOM/Core/DOM-Core.js` — controller state, GUI, commands, transport lifecycle and per-listener local settings.
- `DOM/Features/DOM-Features.js` — generic controller feature composer and registry.
- `DOM/Features/Control-Panel.js` — searchable Control workspace and control registry.
- `DOM/Features/Controls/Luck.js` — Luck controller UI.
- `DOM/Features/Controls/Blindness.js` — blur/blackout UI and previews.
- `DOM/Features/Controls/Sedate.js` — listener restriction UI.
- `DOM/Features/Controls/Type.js` — typing task UI.
- `DOM/Features/Controls/Words.js` — word allowance UI.
- `DOM/Features/Controls/Text-Overlay.js` — local text designer, live preview and response-confirmed commands.
- `DOM/Features/Controls/assets/lucy-blindness-chat.webp` — Chat preview image.
- `DOM/Features/Controls/assets/lucy-blindness-room.webp` — Room preview image.
- `DOM/Features/Demo/DOM-Demo.js` — optional local in-memory demo, not loaded by production DOM loader.

## Production SUB client and shared runtime

- `SUB/Loader/Lucy-SUB.user.js` — SUB userscript metadata/bootstrap; loads the SDK dependency and SUB runtime.
- `SUB/Core/SUB-Core.js` — listener identity, command registry, controller discovery, presence metadata providers, response cache and heartbeat.
- `SUB/Features/SUB-Features.js` — listener feature composer.
- `SUB/Features/Luck.js` — SDK-hooked ActionDice weighting.
- `SUB/Features/Blindness.js` — listener blur/blackout overlays.
- `SUB/Features/Sedate.js` — SDK-hooked restrictions and communication controls.
- `SUB/Features/Type.js` — listener typing task overlay.
- `SUB/Features/Words.js` — word counting and Sedate lock integration.
- `SUB/Features/Text-Overlay.js` — per-account saved, click-through text display and presence snapshot provider.
- `SUB/Features/Demo/SUB-Demo.js` — optional demo command handlers, not loaded by production SUB loader.
- `Shared/Lucy-Mod-SDK.js` — one shared Mod SDK registration for all Lucy hooks.
- `Shared/BC-V3-Transport.js` — LUCY/1 to LUCY3 hidden-room transport adapter; SDK hook for incoming room messages.

## Documentation

- `README.md` — user-facing overview, install and limitations.
- `Documentation/PROJECT_SPEC.md` — architecture, features, loading and hook map.
- `Documentation/FILE_INVENTORY.md` — this inventory.
- `Documentation/VIOLENTMONKEY_LOADERS.md` — userscript load order and update behaviour.
- `PROJECT_KNOWLEDGE.txt` — complete developer/AI handoff.

## Historical files (not loaded by production userscripts)

- `Backups/DomClient.original.js` — legacy monolithic DOM V3 client.
- `Backups/SubClient.original.js` — legacy monolithic SUB V3 client.
- `Backups/Legacy-V3/DomClient.js` — byte-identical copy of `Backups/DomClient.original.js`.
- `Backups/Legacy-V3/SubClient.js` — legacy monolithic SUB V3 client, byte-identical to `Backups/SubClient.original.js`.
- `Backups/Legacy-V3/DomClient.original.js` — empty placeholder (zero bytes).
- `Backups/Legacy-V3/SubClient.original.js` — empty placeholder (zero bytes).
- `Backups/PreIntegration-2026-12-03/Core/DOM-Core.js` — earlier generic DOM core snapshot.
- `Backups/PreIntegration-2026-12-03/Core/SUB-Core.js` — earlier generic SUB core snapshot.
- `Backups/PreIntegration-2026-12-03/Documentation/PROJECT_SPEC.md` — historical architecture notes from the pre-integration snapshot.
- `Backups/PreIntegration-2026-12-03/Features/DOM-Features.js` — earlier combined DOM feature/demo implementation.
- `Backups/PreIntegration-2026-12-03/Features/SUB-Executors.js` — earlier combined demo executor implementation.
