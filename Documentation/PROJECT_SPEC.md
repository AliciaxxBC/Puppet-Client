# Puppet Client — architecture

## Purpose

One shared Bondage Club userscript. Every account can be a Puppeteer, a Puppet, or both through individually consented relationships. The client is universal: role comes from authoritative verified tether state, not from a separate installer.

## Permanent installer and loading

`Puppet-Client.user.js` is the only installer (loader v0.10.1). It uses `@grant none`, `@run-at document-end`, page injection, and no `@require`. The release branch constant is `CHANNEL = "main"`. The loader verifies bundle byte sizes and SHA-256 with a `new TextEncoder()` instance.

On every page load the loader resolves the newest main commit, downloads and validates `dist/manifest.json` from that commit, then downloads and verifies every allowed bundle (path/order allow-list, byte size, IIFE format, SHA-256) before executing any code. Network failures retry with bounded exponential backoff. A manifest `minLoaderVersion` stops an incompatible loader with a clear error. A page-session guard prevents duplicate loaders/applications. After validation it executes the bootstrap, verifies Mod SDK 1.2.0 and Puppet Client registration, then loads runtime-1/2/3 sequentially. The panel is created before login; the account runtime attaches after required game globals exist.

Maintained modules live under `Core/`, `UI/`, and `Features/`. `npm run build:bundles` generates all four `dist/` bundles and `dist/manifest.json` from the same source. CI rebuilds, verifies the committed `dist/` matches source (`git diff --exit-code -- dist`), and runs tests. GitHub raw content for the pinned commit is the single hosting mechanism. Only a rare loader/bootstrap change requires the userscript manager's `@updateURL` update.

## Runtime and state

- `Core/Layers.js`: centralized stacking priorities: Blindness < Words < menu < active Text Overlay < request popup; Type task and startup error badge highest.
- `Core/Bond-Engine.js`: pure relationship state machine. Immediate Yes (`ACCEPT_DELAY_MS = 0`), target-only three-second Confirm gate, three-second Transfer Control initiation gate, three-second Release confirmation gate, 60-second expiry, cooldowns, sole-Puppeteer rules, multiple Puppets, nested chains, cycle rejection, unilateral Release, Safeword, safemode enable/override/expiry with rollback high-water mark, Swap/Transfer atomicity, Allow Tether Requests, legacy Block Puppeteer compatibility, Dom Client blocking eligibility, and reconnect reconciliation.
- `Core/Storage.js`: account-owned `Player.ExtensionSettings.PuppetClient`, schema version 2 with additive migration from schema 1. Relationships, all peers, features, control settings, last controlled peer, Safemode state and panel positions are preserved. Durable journal stores pending relationship events, never truncates unacknowledged events, remembers acknowledged IDs, and reports queue health. Writes verify read-back, retry and roll back on failure.
- `Core/Transport.js`: versioned `PUPPET/1` room and account-beep envelopes. Inbound sender identity comes only from `ChatRoomMessage.Sender` or `ServerAccountBeep.MemberNumber`.
- `Core/Session.js`: joins storage, transport and engine. Handles request state, timeouts, sender validation, peer verification, journal retry/ack, Safeword propagation, Dom block packets, Safemode expiry/high-water persistence and automatic room-triggered reconciliation with bounded batches. The most recently controlled peer is prioritised for reconciliation. Uses a monotonic-anchored clock so backward wall-clock changes cannot extend sessions/overrides.
- `Core/Puppeteer-Core.js` / `Core/Puppet-Core.js`: local panel and Puppet-side executor. Dashboard buttons use the same three-second confirmation for Transfer Control and Release. `setDomBlocked` removes Dom views while keeping Puppet-side Tethering. The panel remembers the last selected verified participant and restores it only when eligible; it never silently switches player.
- `Core/Puppeteer-Features.js` / `Core/Puppet-Features.js`: feature registration and cleanup.
- `Features/Controls/` and `Features/Executors/`: Luck, Blindness, Sedate, Type, Words and Text Overlay, each using `Core/Layers.js` for overlays.

## GUI

`UI/Tethering-Panel.js` registers the **Tethering** tab inside the existing Puppet Client panel, next to Dashboard and Control. It contains Your Relationship Status, Your Puppeteer, Your Puppets (View Controls, Transfer Control, Release, Block/Unblock Dom Client), Manage Tethers with Selected Player Management, Preferences (hidden while tethered), Safemode, and Safety. The bottom Synchronisation section is removed; essential pending/error feedback appears in Your Relationship Status. An independent centered request popup on the page body works while the menu is closed or another section is open: Yes/Accept is immediate; only the separate bond Confirm screen has a three-second gate. All player text uses `textContent`.

Bondage Club profile integration is removed. `UI/Profile-Menu.js` and `UI/Bond-Dialogs.js` do not exist.

## Persistence, safety and limits

The canonical store is `Player.ExtensionSettings.PuppetClient` written through `ServerPlayerExtensionSettingsSync` with read-back verification and rollback. Peer records are snapshots, not proof. Relationships are verified only after both accounts exchange matching records. Saved records display immediately and reconcile automatically when both clients are present. Invalid one-sided records, invalid Dom blocks, cycles and orphaned locks clear fail-closed without deleting valid relationships. A disabled userscript cannot receive messages while off.

Safeword clears the local tether and Dom Client block immediately, writes a durable journal event and sends reconciliation. It is available in Tethering even while Dom Client is blocked and is never blocked by Safemode.

Safemode is client-side self-protection. Its temporary override uses a persisted absolute expiry plus high-water mark and monotonic page clock to resist simple clock rollback and reload resets. Because each player controls their browser and userscript, this is not cryptographic anti-tamper protection and is documented as such.

A Puppet has at most one Puppeteer. A Puppeteer can control multiple Puppets. A Puppet can also be a Puppeteer. Non-circular chains are supported with ancestry verification; cycles are rejected. Every privileged action is checked by the pure engine. A player can disable or modify their own client; per-account writes are not atomic; peer snapshots are not server-signed.

## Verification boundary

`npm test` passes 95 tests covering engine/protocol, loader manifest/bundle integrity (including mocked-browser loader startup, UTF-8 byte encoding, failure handling and newer-build auto-update), layer ordering, UI VM DOM tests, Safemode persistence/rollback, transfer/release gates, remembered selection, session room reconciliation/release, and storage/journal/peer-preservation. Real Bondage Club login, browser layout, live delivery, ExtensionSettings server sync, real multi-account flows and BCX/Divine coexistence are NOT TESTED in the live game. See `Documentation/TETHERING_SPEC.md` and `PROGRESS.md`.
