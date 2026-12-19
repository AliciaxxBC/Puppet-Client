# Puppet Client

Puppet Client is one shared Bondage Club userscript. Every player installs the same client and can be a Puppeteer, a Puppet, or both through consented, saved tethers.

## Install once

Install this single userscript:

`https://raw.githubusercontent.com/AliciaxxBC/Puppet-Client/main/Puppet-Client.user.js`

Replace any existing Puppet Client userscript in Tampermonkey or Violentmonkey. Do not install a second copy. Disable older separate controller or listener userscripts.

The installed userscript is a stable bootstrap. Every page load it resolves the latest `main` commit, downloads `dist/manifest.json` from that same commit, verifies the manifest, then downloads and checks size and SHA-256 for every required bundle before executing any code. New application releases therefore reach existing installations without reinstalling or editing the userscript. Only a rare loader/bootstrap change needs the userscript manager's normal update from `@updateURL`; the manifest's `minLoaderVersion` stops an incompatible loader with a clear error. Invalid manifests, incompatible runtime/protocol versions, unexpected or duplicated bundles, HTML responses, hash/size failures, retry exhaustion and script execution failures stop startup with a structured failure category; no partial or mixed-commit application is executed.

## Build and publish

Maintained source lives under `Core/`, `UI/` and `Features/`. Run `npm run build:bundles` to generate the four `dist/Puppet-Client.*.js` bundles and `dist/manifest.json` from the same source. `scripts/build-config.js` is the single build definition and validates missing, duplicate, unsafe or mismatched modules/bundles before writing; the build refuses stale extra files in `dist/`. CI builds them again, verifies the committed `dist/` files match the source, and runs the tests. GitHub serves the committed files from the pinned `main` commit, so the loader never mixes old and new bundles.

## Update resilience and diagnostics

- `Core/Compatibility.js`: central capability probes, checked calls, owned/de-duplicated Mod SDK hooks with cleanup, bounded DOM waits and feature states.
- `Core/Contracts.js`: documented and validated internal module interfaces; reports the module and missing member without fake fallbacks.
- `Core/Health.js`: privacy-safe startup/runtime health covering loader/app/build/manifest/contract/protocol versions, SDK registration, module contracts, capabilities, transport, storage schema and feature states. It logs one concise `Puppet Client health:` summary; call `PuppetClientHealth.report()` or `.format()` in the console for the readable report.
- `Core/Storage.js`: schema 3 additive migration preserves existing sections and unknown future fields, rolls back failed/corrupted writes, and rejects newer unsupported schemas without modifying them.
- `Core/Transport.js`: explicit `PUPPET/1` version policy and accepted/rejected/malformed counters; unsupported packets are consumed and counted, never reinterpreted.
- Optional feature failures are isolated by the composers and reported as degraded. A missing optional capability does not take down unrelated features; an essential startup failure makes health not ready.
- See `Documentation/UPDATE-ARCHITECTURE.md`, `Documentation/COMPATIBILITY.md`, `Documentation/FEATURE-DEPENDENCIES.md`, `Documentation/RELEASE-PROCEDURE.md` and `Documentation/LIVE-VERIFICATION.md`.

## Architecture

- `Core/Layers.js`: centralized stacking priorities (Blindness below the menu, menu below active Text Overlay, popups above overlays).
- `Core/Compatibility.js`, `Core/Contracts.js`, `Core/Health.js`: capability detection, module contract validation, owned hooks, feature states and health diagnostics.
- `Core/Activity-Log.js`: shared, validated, observational DOM/SUB activity log schema and readable descriptions; entries are stored separately from the relationship journal and synced with `log-event` packets.
- `Core/Branding.js`: embeds the supplied `puppetlogo.png` as a local data URI for the panel header and restore bubble.
- `Core/Bond-Engine.js`: pure tether, consent, release, Safemode and transaction state machine.
- `Core/Transport.js`: versioned `PUPPET/1` room and account-beep transport using the server sender identity.
- `Core/Storage.js`: account data, durable event journal and last-controlled peer persisted through `Player.ExtensionSettings.PuppetClient`.
- `Core/Session.js`: peer verification, consent transactions, Safemode expiry, journal retries and automatic room-triggered reconciliation.
- `Core/Puppeteer-Core.js` / `Core/Puppet-Core.js`: the Puppet Client panel, dashboard selection and Puppet-side executor.
- `UI/Tethering-Panel.js`: the Tethering tab and the independent centered request popup.
- `UI/Control-Panel.js`, `Features/Controls/` and `Features/Executors/`: Luck, Blindness, Sedate, Speech Controls, Text Overlay, Type and Words (catalogue sorted alphabetically with an independently scrollable card area).
- `Features/Speech-Rules.js`: shared Speech Controls normalisation, matching, replacement, shouting, word/character counting and forced-speech validation.

## Included functionality

- **Tethering** tab inside the Puppet Client panel. Bondage Club profile integration is removed.
- **Logs** tab inside the Puppet Client panel: read-only shared tether activity for both sides. A DOM with several Puppets selects which Puppet's history to view; each history is isolated by its exact tether pair. A SUB sees only their own relationship history. Entries show a readable description, category, timestamp, initiator, affected participant, outcome and tether pair. Logs are stored in account data with a cap of 80 entries per tether and 240 total, sync through the existing `PUPPET/1` transport as validated `log-event` packets, ignore duplicates and reject forged/unrelated events. Logging never changes permissions, Safemode, Safeword or controls.
- Incoming tether request: **No** and **Yes** are available immediately. Yes opens a separate confirmation step with a three-second disabled **Confirm** countdown and a deliberate click. The engine enforces the same gate.
- **Transfer Control**: the current controller clicks the same button, waits through the three-second countdown, then clicks **Confirm Transfer**. The receiving Puppet gets immediate **Accept** and **Decline** with no countdown and no second confirmation. The change still uses the atomic two-account prepare/finalize commit; decline or expiry keeps the current controller. Existing Swap Control rules and nested relationships are preserved.
- **Release**: Puppeteer-only, with a same-button three-second countdown and **Confirm Release**. The Puppet does not accept. The engine rejects early confirmation. Safeword remains a separate immediate emergency release.
- **Safemode**: a separate local self-protection state that blocks new tether requests and accepts. The old direct Safemode controls are removed from Tethering; the engine, temporary/permanent override state, absolute expiry, rollback high-water mark and automatic restore remain. Beside **Safeword** is a checkbox **Allow Puppeteer to turn off Safemode** (default off, Puppet-owned). When enabled, the Puppet's current Puppeteer can turn Safemode ON and OFF through validated `safemode-set` requests, confirmed by the receiving Puppet. If the Dom blocks the Puppet's Dom Client while the permission is ON, the checkbox locks ON (checked, disabled, visible Locked indicator and tooltip) until the Dom unblocks it or Safeword clears the block; unlocking keeps the permission ON, and the Puppet can then uncheck it. Blocking with the permission OFF does not enable it. Safeword is never blocked by Safemode.
- **Dom Client blocking**, Allow Tether Requests, Block Requests and the accurate relationship status labels are unchanged from the tethering release.
- **Open Control**: pressing **Open Control** on a connected Puppet in Tethering selects that exact Puppet, synchronises the active target and opens the Control tab immediately, so no second selection on Dashboard is needed.
- **Text Overlay**: reusable saved overlays (up to 20 per account) with a compact Edit/Apply/Delete list, optional names, live preview, advanced appearance (opacity, weight, alignment, line spacing, letter spacing, max width, outline/shadow, background darkness), and legacy payload compatibility. Saved templates never bypass tether permissions.
- **Screen watermark**: an independent, non-interactive repeating text pattern across the Puppet's whole game screen with configurable text, size, colour, opacity, rotation angle, spacing, weight, outline/shadow and position; local preview, activate/deactivate, restore defaults, resized automatically and kept below the Puppet Client menu.
- **Speech Controls**: one workspace with Blocked Words, Word Replacement, Message Limits, Forbid Shouting and Forced Speech, persisted through the shared control-state system per Puppet.
  - **Blocked Words** (up to 100 entries, 40 characters each): whole-word/phrase matching after Unicode/leet/case normalisation, repeated-letter collapse and whitespace/hyphen/punctuation-separator handling. Conservative typo tolerance: exact after normalisation, repeated-character collapse for entries with 4+ normalised letters, and a bounded edit distance (1 for 6–11 letters, 2 for 12+) only when the first letter matches. Short entries never use fuzzy matching. No naive substring matching (blocking `ass` does not block `class`).
  - **Word Replacement** (up to 100 `word:replacementword` entries): same normalisation; longest source wins; overlapping matches resolve deterministically from left to right; replacements never run recursively; all-caps and title-case source words preserve their casing; punctuation and spacing outside the match are kept. Replacements run before blocked-word and limit checks on the final text.
  - **Message Limits**: optional maximum words, minimum words and maximum characters per word. Words are whitespace tokens containing a letter or number (hyphenated expressions count as one word; emoji-only tokens do not count). For the character limit, surrounding punctuation/symbols are ignored, hyphens split components, and grapheme clusters count as one visible character (combining marks and emoji are not split). Contradictory minimum > maximum is rejected before applying.
  - **Forbid Shouting**: configurable uppercase threshold (50–100%, default 60%), ignoring punctuation, numbers and short all-capital acronyms (3 letters or fewer).
  - **Room-visible feedback** on rejected ordinary room-chat attempts uses the verified Sedate `ServerSend("ChatRoomChat", { Content: "BCX_PLAYER_CUSTOM_DIALOG", Type: "Action", Dictionary })` mechanism with the Puppet's own character name. One message per rejected attempt; feedback is not intercepted by Speech Controls.
  - **Forced Speech**: Puppeteer composes plain room chat with character counter, preview, Connected/Not verified status and Pending/Sent/Rejected/Failed/Expired feedback. The Puppet verifies the active tether and its own **Allow Puppeteer to use Forced Speech** permission (default on while tethered), validates plain-chat-only syntax (rejects `/ . ! * ( [` commands, emotes and OOC), enforces chat length (live `#InputChat` maxLength, fallback 2500), applies replacement/blocked/shouting/limit rules, checks Sedate communication block and room presence, then sends through `ServerSend("ChatRoomChat", { Content, Type: "Chat" })`. Operation IDs are idempotent: a retried operation never sends twice; a lost acknowledgement is reported as unconfirmed and is not auto-resent. Forced Speech rejections return only to the Puppeteer without room feedback. The Puppet sees a local notice and the action is logged in shared Logs as Forced Speech.
  - **Scope**: rules apply to ordinary room chat only in this release. Slash commands, whispers, emotes, OOC, dot/exclamation commands and Puppet Client hidden transport messages are not restricted. No BCX dependency.
  - **Known limits**: live Bondage Club delivery, actual chat input maxLength, two-account behaviour and browser layout are **NOT TESTED** in the live game; automated tests use Node VM with a mocked game SDK. Fuzzy matching is intentionally bounded and documents its thresholds above.
- **Layering**: the menu stays above Blindness, Words and the repeating watermark. Active Text Overlay sits above the menu. Request popups sit above overlays.
- **Automatic reconnection**: the most recently selected or controlled verified Puppet is remembered per account. When that peer returns and reconciles, the client restores the selection without opening the dashboard. Released, blocked, unauthorised or Dom-blocked peers are not restored and the client never switches silently to another player.
- The separate **Synchronisation** section at the bottom of Tethering is removed; essential pending/error feedback appears in the relationship status. The automatic reconciliation engine is unchanged.
- Luck, Blindness, Sedate, Speech Controls, Text Overlay, Type and Words.

## Persistence and safety limits

Storage schema 3 migrates schema 1 and schema 2 additively. All saved peers, relationships, feature settings, per-account control libraries (saved Text Overlays), watermark state, pending journal events and unknown future fields are kept where the schema is supported. Writes are verified and retried; failures do not report success and failed migrations roll back. Unacknowledged journal events are never silently truncated. A newer unsupported schema is rejected without overwriting it.

Safemode runs in each player's browser. A player who controls their browser or modifies their own userscript can bypass local checks. Absolute expiry, a persisted rollback high-water mark and a monotonic page clock stop simple clock rollback and reload resets; they are not cryptographic anti-tamper protection. Safeword stays independent.

## GUI design system

All screens share one visual system owned by `pc-core-style` in `Core/Puppeteer-Core.js`: charcoal surfaces, restrained pink accents, semantic status colours, consistent typography, spacing, radii, cards, inputs, ranges, toggles and button hierarchy (secondary, primary, danger). Dashboard shows a Current Target panel; Control has a searchable, alphabetically sorted card grid with an independently scrollable card area (target and search stay fixed); Tethering uses compact player rows with connection pills and action hierarchy; Text Overlay is a two-mode Messages/Watermark workspace with a compact saved library, grouped editor and preview; Speech Controls is a five-section workspace with tab navigation, inline editors, test/preview areas and a fixed apply/status bar. Luck, Blindness, Sedate, Type and Words use the same components. Narrow windows switch navigation to a horizontal strip. The request popup and startup error badge share the palette. The screens were rendered and checked in a local headless-Chrome harness using the production bundles, not inside live Bondage Club.

## Verification boundary

Automated tests (209) cover the loader manifest/bundle integrity and adversarial failures, build-config drift and invalid definitions, runtime capability detection/hook cleanup/feature isolation, internal module contracts, storage migrations/unknown fields/rollback/future-schema rejection, protocol compatibility/rejection/spoofing, health diagnostics, every feature module's fail-soft registration, plus the existing engine, UI, connectivity, persistence, control-state, Text Overlay and Speech Controls suites. All of these are Node VM tests with mocked game/SDK I/O, not live game tests. Redesigned screens were inspected in an earlier local headless-Chrome harness with production bundles (screenshots in `Documentation/GUI-REDESIGN/`). Real Bondage Club login, live room/beep delivery, ExtensionSettings server sync, real multi-account flows, browser layout inside Bondage Club and BCX coexistence are **NOT TESTED**; see `Documentation/LIVE-VERIFICATION.md`.
