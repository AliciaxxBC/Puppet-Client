# Puppet Client — Phase B architecture

## Purpose and current phase

Puppet Client is consolidating the former paired runtime into one userscript shared by all players. Every account loads the same code. The eventual Puppeteer/Puppet role is a relationship, not an installer role. Phase B is a structural migration only: it preserves the six existing feature controls and local executors. Consent, bonds and the profile relationship menu are introduced only in later phases.

## One installer and account startup

`Puppet-Client.user.js` is the only installable userscript. It:
1. registers the one shared Mod SDK identity before login;
2. downloads all listed modules from one resolved `reform` commit (the production channel will be `main) after merge);
3. validates the complete source set before executing any module;
4. loads the pre-login floating panel;
5. waits for the logged-in account and then starts both the local control interface and local effect runtime.

Both local cores use the actual `Player.MemberNumber` as their runtime identity before attaching transport. The controller core keeps its pre-login UI and exposes a one-time identity reset before transport connection. The transport maps incoming senders from the game envelope's `Sender` value, so the member number is also the valid targeted-message recipient. A local account ignores its own messages; remote controller and effect runtimes use the same member number for the same player.

The only third-party userscript dependency is `bondage-club-mod-sdk@1.2.0). All internal modules are fetched freshly by the root loader; no other installable userscript or source `@require` is needed.

## File responsibilities

### Core
- `Core/Controller-Core.js`: existing dashboard, participant list, command requests/timeouts, workspace registry, local UI positioning, pre-login panel creation and transport lifecycle.
- `Core/Listener-Core.js`: local command runtime, controller discovery, response deduplication/cache, presence metadata, heartbeat and executor registry.
- `Core/Transport.js`: one server-message adapter shared by both local cores. It normalises inbound identity from `ChatRoomMessage.Sender`; packet-body identity is not the sender authority.
- `Core/Mod-SDK.js`: single SDK registration and shared hook API.
- `Core/Controller-Features.js` and `Core/Listener-Features.js`: module composers.

### UI
- `UI/Control-Panel.js`: the existing searchable, alphabetically sorted, two-column feature catalogue and detail workspaces.
- The existing floating panel still begins minimised and retains its separate draggable panel/bubble positions.

### Features
- `Features/Controls/` contains the six existing control surfaces: Luck, Blindness, Sedate, Type, Words and Text Overlay.
- `Features/Executors/` contains the local game-side effects for those same six features. Each executor runs on the account that owns the effect.
- Blindness preview assets remain byte-for-byte copies of the original images.

## Current command model and security boundary

Phase B preserves the old command names and local feature behavior while replacing random ephemeral runtime identifiers with actual account member numbers. **This is transitional and is not yet a consent or bond authorization system.** Do not treat this build as the final relationship product; Phase C/D add the bond engine and gate control commands on verified bonds.

The transport accepts hidden room messages only when the game's envelope supplies a valid positive sender member number. Message body fields cannot override that sender. The current feature command protocol itself is inherited from the earlier code and will be replaced by the versioned relationship protocol in Phase C.

## Retained features

| Feature | Control side | Local effect |
|---|---|---|
| Luck | enable and weighting value | outgoing ActionDice weighting |
| Blindness | blur/blackout, area and strength | click-through room/chat overlays |
| Sedate | escape, interaction and communication switches | Mod SDK hooks and blocked-action feedback |
| Type | sentence, repetition, blackout and strict settings | full-screen local typing task |
| Words | allowance and remaining counter | outgoing word counter and automatic Sedate communication lock |
| Text Overlay | text, colour, font, placement and preview | plain-text click-through overlay with per-account persistence |

The optional in-memory demos and historical backups are not part of the production tree.

## SDK hooks retained

- Shared transport: `ChatRoomMessage`.
- Luck: `ServerSend`.
- Sedate: `InterfaceTextGet`, `DrawGetImage`, `DialogMenuButtonBuild`, `DialogMenuButtonClick`, item menu callbacks, chat/command/emote/whisper and beep send hooks.

Features continue to reuse one SDK API and remove only their own hooks during cleanup.

## Validation

Repository-side syntax and isolated tests can detect parse errors and logic regressions. They do not prove the current Bondage Club build exposes every hook or that layout placement works with other mods. Real-game checks with two or three accounts remain required for the profile menu, bonds, server-synced storage and the final control authorization. No such live test is claimed from Phase B.
