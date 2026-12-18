# Puppet Client — architecture

## Purpose

One shared Bondage Club userscript. Every account can be a Puppeteer, a Puppet, or both through individually consented relationships. The client is universal: role comes from authoritative verified bond state, not from a separate installer.

## Unified installer and loading

`Puppet-Client.user.js` is the only installer. It uses `@grant none`, `@run-at document-end`, page injection, and no `@require`. The release branch constant is `CHANNEL = "main"`. On every page load the loader resolves the newest main commit and cache-busts source fetches.

The loader waits for `document.body`, executes `dist/Puppet-Client.bootstrap.js`, verifies Mod SDK 1.2.0 and Puppet Client registration, then loads `runtime-1.js`, `runtime-2.js`, and `runtime-3.js` sequentially. SDK registration remains a hard gate before any application bundle. The pre-login floating panel is created before Player/account services are available. The account runtime attaches after its required game globals exist.

Maintained modules live under `Core/`, `UI/`, and `Features/`. The `dist/` files are delivery bundles generated from source by `npm run build:bundles`.

## Runtime and state

- `Core/Bond-Engine.js`: pure relationship state machine with no browser UI, game globals, timers, network or storage dependency. It handles request, accept, decline, target-only Confirm, 60-second expiry, cooldowns, sole-Puppeteer rules, cycle rejection, release, Safeword emergency release, Swap Control, local Block Puppeteer and reconnect reconciliation. Legacy persisted access-block records remain reconcilable for saved-state compatibility.
- `Core/Storage.js`: account-owned `Player.ExtensionSettings.PuppetClient` schema synced by `ServerPlayerExtensionSettingsSync`. Existing records without the Block Puppeteer field load as unblocked.
- `Core/Transport.js`: versioned `PUPPET/1` room and account-beep envelopes. Inbound sender identity comes from `ChatRoomMessage.Sender` or `ServerAccountBeep.MemberNumber`. Packet-body identity claims are discarded.
- `Core/Session.js`: joins storage, transport and engine. It handles request state, timeouts, sender validation, peer verification, Safeword propagation and reconnect reconciliation. Safeword clears local state first and sends best-effort remote reconciliation. Block Puppeteer is local only and cannot be enabled during a bond or pending transaction.
- `Core/Puppeteer-Core.js` / `Core/Puppet-Core.js`: local Puppeteer panel and Puppet-side executor.
- `Core/Puppeteer-Features.js` / `Core/Puppet-Features.js`: feature registration and cleanup.
- `Features/Controls/` and `Features/Executors/`: Luck, Blindness, Sedate, Type, Words and Text Overlay.

## Profile entry and dialogs

`UI/Profile-Menu.js` installs one universal profile entry on every player profile using Mod SDK hooks. It calls `next(args)` before adding to the live `DialogMenuButton` array and resolves clicks from the current array index and the game profile grid. It refuses to overlap or clip existing vanilla, BCX or Divine buttons. Own profiles open the Puppet Client menu. Other profiles open the peer request menu. Block Puppeteer removes the entry and blocks opening the menu.

`UI/Bond-Dialogs.js` renders all names and player text with `textContent`. New bonds require target Accept, a five-second disabled Confirm, explicit Confirm and the two-account commit. Swap Control requires both players to Accept and Confirm and keeps the original bond until mutual finalization. The menu uses consistent terminology: Puppeteer, Puppet, Bond, Request, Release, Swap Control, Block Puppeteer and Safeword. A persistent safety dock keeps Safeword available outside the panel and profile menu, and provides local unblock when Block Puppeteer is enabled.

## Persistence, safety and limits

The canonical store is `Player.ExtensionSettings.PuppetClient`, synchronised through `ServerPlayerExtensionSettingsSync`. Peer records are snapshots, not proof. Relationships are verified only after both accounts exchange matching records. On reconnect, one-sided relationships, legacy access-block mismatches, cycles and orphaned transaction locks are cleared fail-closed.

Safeword remains available even when the panel is hidden, the legacy access block is active, Block Puppeteer is enabled, the Puppeteer is offline or network delivery fails. It removes the acting Puppet's local parent claim immediately and requests authenticated reconciliation from the peer.

A Puppet has at most one Puppeteer. A Puppeteer can control multiple Puppets. Non-circular chains are supported with ancestry verification; any cycle, including direct reverse bonds, is rejected. Every privileged action is checked by the pure engine. Sender identity comes from the game envelope, never packet body fields. A player can disable or modify their client, and per-account writes are not atomic. Account snapshots exchanged by clients are not server-signed.

## Verification boundary

`npm test` passes 49 loader, protocol and bond-engine tests. UI behavior, real Bondage Club login, profile placement, BCX coexistence, live delivery, ExtensionSettings sync, reload persistence and two/three-account flows are NOT TESTED in the live game.
