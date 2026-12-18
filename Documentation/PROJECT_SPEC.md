# Puppet Client — architecture

## Purpose

One shared Bondage Club userscript. Every account can be a Puppeteer, a Puppet, or both through individually consented relationships. The client is universal: role comes from authoritative verified tether state, not from a separate installer.

## Unified installer and loading

`Puppet-Client.user.js` is the only installer. It uses `@grant none`, `@run-at document-end`, page injection, and no `@require`. The release branch constant is `CHANNEL = "main"`. On every page load the loader resolves the newest main commit and cache-busts source fetches.

The loader waits for `document.body`, executes `dist/Puppet-Client.bootstrap.js`, verifies Mod SDK 1.2.0 and Puppet Client registration, then loads `runtime-1.js`, `runtime-2.js`, and `runtime-3.js` sequentially. SDK registration remains a hard gate before any application bundle. The panel is created before login. The account runtime attaches after its required game globals exist.

Maintained modules live under `Core/`, `UI/`, and `Features/`. The `dist/` files are delivery bundles generated from source by `npm run build:bundles`.

## Runtime and state

- `Core/Bond-Engine.js`: pure relationship state machine. It handles request, five-second Accept readiness, decline, target-only Confirm with a five-second gate, 60-second expiry, cooldowns, sole-Puppeteer rules, multiple Puppets, nested chains, cycle rejection, release, Safeword emergency release, Swap Control, persistent Allow Tether Requests, legacy Block Puppeteer compatibility, Puppet-driven Dom Client blocking (only when the Puppet has no Puppets of their own), and reconnect reconciliation.
- `Core/Storage.js`: account-owned `Player.ExtensionSettings.PuppetClient`, schema version 2 with additive migration from schema 1. Relations, all peers, features, control settings and panel positions are preserved. A durable idempotent journal stores pending relationship events, never truncates unacknowledged events, remembers acknowledged IDs, and reports queue health. Writes are verified by read-back, retried and rolled back on failure.
- `Core/Transport.js`: versioned `PUPPET/1` room and account-beep envelopes. Inbound sender identity comes from `ChatRoomMessage.Sender` or `ServerAccountBeep.MemberNumber`. Packet-body identity claims are discarded.
- `Core/Session.js`: joins storage, transport and engine. It handles request state, timeouts, sender validation, peer verification, journal retry/ack, Safeword propagation, Dom block packets and automatic room-triggered reconciliation with bounded batches. The UI reads snapshots and notices from the session.
- `Core/Puppeteer-Core.js` / `Core/Puppet-Core.js`: local Puppet Client panel and Puppet-side executor. `setDomBlocked` disables Dom Client actions while keeping the panel and Puppet-side interface.
- `Core/Puppeteer-Features.js` / `Core/Puppet-Features.js`: feature registration and cleanup.
- `Features/Controls/` and `Features/Executors/`: Luck, Blindness, Sedate, Type, Words and Text Overlay.

## GUI

`UI/Tethering-Panel.js` registers the **Tethering** tab inside the existing Puppet Client panel, next to Dashboard and Control. It reuses the panel's `pc-*` styling, navigation and size. It contains simplified sections: Your Relationship Status, Your Puppeteer, Your Puppets, Manage Tethers with Selected Player Management, Preferences (hidden while tethered), Safety and Synchronisation status with no manual reconcile button. An independent centered request popup on the page body works while the menu is closed or another section is open and enforces both five-second gates. All player text uses `textContent`.

Bondage Club profile integration has been removed. `UI/Profile-Menu.js` and `UI/Bond-Dialogs.js` no longer exist. There are no profile hooks, profile buttons or floating safety docks. The only overlay is the centered incoming-request popup inside the Puppet Client system.

## Persistence, safety and limits

The canonical store is `Player.ExtensionSettings.PuppetClient`, written through `ServerPlayerExtensionSettingsSync` with read-back verification. Peer records are snapshots, not proof. Relationships are verified only after both accounts exchange matching records. On reload or re-enable, saved relationships display immediately and reconcile when both clients are present. One-sided relationships, legacy access-block mismatches, invalid Dom blocks, cycles and orphaned transaction locks are cleared fail-closed without deleting valid relationships. A disabled userscript cannot receive messages while it is off; changes are recovered at the next meeting.

Safeword clears the local tether and Dom Client block immediately, then writes a journal event and sends authenticated reconciliation. It is available in the Tethering tab even while the Dom Client is blocked.

A Puppet has at most one Puppeteer. A Puppeteer can control multiple Puppets. A Puppet can also be a Puppeteer. Non-circular chains are supported with ancestry verification; any cycle is rejected. Every privileged action is checked by the pure engine. Sender identity comes from the game envelope. A player can disable or modify their own client, per-account writes are not atomic, and account snapshots exchanged by clients are not server-signed.

## Verification boundary

`npm test` passes 76 tests: engine/protocol, loader and profile-removal checks, VM DOM tests for the Tethering tab, popup and Dom-block core, session room reconciliation/release, and storage/journal/peer-preservation tests. Real Bondage Club login, browser layout, BCX/Divine coexistence, live delivery, ExtensionSettings server sync and two/three-account flows are NOT TESTED in the live game. See `Documentation/TETHERING_SPEC.md` for the stable feature specification and `PROGRESS.md` for the implementation record.
