# Puppet Client — architecture

## Purpose

One shared Bondage Club userscript. Every account can be a Puppeteer, a Puppet, or both through individually consented relationships.

## Unified installer and loading

`Puppet-Client.user.js` is the only installer. It uses `@grant none`, `@run-at document-end`, page injection, and no `@require`. The release branch constant is `CHANNEL = "main"`; on every page load the loader resolves the newest main commit and cache-busts source fetches.

The loader waits for `document.body`, executes `dist/Puppet-Client.bootstrap.js`, verifies Mod SDK 1.2.0 and Puppet Client registration, then loads `runtime-1.js`, `runtime-2.js`, and `runtime-3.js` sequentially. SDK registration remains a hard gate before any application bundle. The pre-login floating panel is created before Player/account services are available; the account runtime attaches after its required game globals exist.

Maintained modules live under `Core/`, `UI/`, and `Features/`. The `dist/` files are delivery bundles, generated from source by `npm run build:bundles`.

## Runtime and state

- `Core/Bond-Engine.js`: pure relationship state machine. It has no browser UI, Bondage Club globals, timers, network, or storage dependencies. It handles request/accept/decline/confirm, 60-second transaction expiry, cooldowns, sole-Puppeteer rules, cycles, release, seal (only with no verified active children), swap preparation/finalisation, blocking and reconnect reconciliation. Reconciliation also checks child-side seal references so an orphan seal cannot survive a missing parent-side snapshot.
- `Core/Storage.js`: account-owned `Player.ExtensionSettings.PuppetClient` schema, synced by `ServerPlayerExtensionSettingsSync`. Relationships, peer snapshots, seals, blocklists, feature state, per-target control presets and panel positions are stored here.
- `Core/Transport.js`: versioned `PUPPET/1` room/account-beep envelopes. Inbound sender identity is taken from `ChatRoomMessage.Sender` or `ServerAccountBeep.MemberNumber`; packet-body identity claims are discarded.
- `Core/Session.js`: joins storage, transport and engine; handles request state, timeouts, sender validation, peer verification and reconnect reconciliation. Relationship-change notifications refresh both verified Puppets and the local sealed-panel state immediately. Incoming duplicate requests are idempotently acknowledged; denial packets are accepted only from the actual target of the exact pending request; ancestry bundles fail closed rather than truncate; record snapshots are returned only to known peers.
- `Core/Puppeteer-Core.js` / `Core/Puppet-Core.js`: local Puppeteer panel and Puppet-side executor.
- `Core/Puppeteer-Features.js` / `Core/Puppet-Features.js`: feature registration and cleanup.
- `Features/Controls/` and `Features/Executors/`: Luck, Blindness, Sedate, Type, Words and Text Overlay.

## Profile entry and dialogs

`UI/Profile-Menu.js` installs a button on the player's own profile using Mod SDK hooks. It calls `next(args)` before appending to the live `DialogMenuButton` array, then resolves the click from the current array index and the game's profile icon coordinate grid. The order is intended to leave the button to the left of existing vanilla/mod buttons and refuses to append when the available row would clip. BCX's dispatcher is respected through hook priority and delegation. Live placement and coexistence are NOT TESTED.

`UI/Bond-Dialogs.js` renders all names and player text with `textContent`. For a new bond, the target Accepts and then performs the five-second Confirm; the requester waits for that confirmation. A swap requires both players to Accept and independently Confirm. The UI presents decline, cancellation, pending-transaction recovery and status. The self-profile menu exposes any still-pending transaction with a Review/continue path, so closing a popup does not strand a request. Sealed accounts see the access state and cannot initiate new Puppeteer requests. Relationship management remains in this menu; feature controls remain in the floating panel.

## Persistence and legacy migration

The canonical store is `Player.ExtensionSettings.PuppetClient`, synchronised through `ServerPlayerExtensionSettingsSync`. Peer records are snapshots, not proof: relationships are only considered verified after both accounts exchange matching records. On reconnect, one-sided relationships, seal mismatches, cycles and orphaned transaction locks are cleared fail-closed.

Known legacy Text Overlay state is imported only from the member-scoped saved key; the old panel/bubble coordinates can also be imported. Former controller presets were associated with generated listener IDs and cannot reliably be mapped to account member numbers. The previous presence protocol did not establish verified bonds. Those controller presets and assumed relationships are not migrated.

## Security and limits

A Puppet has at most one Puppeteer; a Puppeteer can control multiple Puppets. There is no Puppet-side release action. Every relationship change requires explicit local actions from both accounts where specified. The transport derives sender identity from the game envelope, never packet body fields. A player can disable or modify their client, and per-account writes are not atomic. Account snapshots exchanged by clients are not server-signed; sender identity is server-envelope verified, but a modified client can misrepresent its own stored graph.

## Verification boundary

No tests were written or run for this release. The repository workflow is manual-only; automatic push/PR test triggers are disabled. Real login registration, the profile button, BCX coexistence, live room/account-beep delivery, ExtensionSettings sync, room/relog persistence and two/three-account transactions remain NOT TESTED until exercised in Bondage Club.
