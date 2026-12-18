# Puppet Client — current architecture and profile UI

## Goal

All players install one userscript and run the same code. Roles come from consented Puppeteer/Puppet bonds, not separate separate role-specific installations. The current development branch preserves the six original control features while introducing the bond engine and profile UI.

## Single loader and local runtime

`Puppet-Client.user.js` is the sole installer. It registers one Mod SDK identity, downloads every source module from one pinned `reform` commit, validates the complete set before execution and then starts the pre-login UI. Once Player.MemberNumber is available, the Puppeteer and Puppet runtime cores use that same member number as their transport identity. The floating panel appears before login and starts minimised.

The only third-party userscript dependency is `bondage-club-mod-sdk@1.2.0`.

## Profile menu and BCX integration

`UI/Profile-Menu.js` uses Mod SDK `hookFunction` rather than replacing game functions.

- It hooks `DialogMenuButtonBuild` at priority 1. The Mod SDK calls higher priorities first, so this hook calls `next(args)` and appends its unique `PuppetClient` name only after the vanilla and BCX build hooks have completed.
- It adds the button only for `C.ID === 0), matching `C.MemberNumber` to `Player.MemberNumber`, with a focused group and the main `items` or `permissions` dialog mode. Other characters and extended, color, struggle, locking, activity and crafting subscreens are excluded.
- It checks the current `DialogMenuButton` array length and the actual game hitbox equation `x = 1885 - index * 110`, width 90. The button is appended to the end of the current list, which places it to the left of existing BCX/game buttons. If the next slot would leave the 2000px profile canvas, the button is not added rather than overlapping or rendering off-screen.
- It hooks `DialogMenuButtonClick` at priority 10, resolves the current button index at click time, tests the corresponding game hitbox and consumes only its own click. All other clicks continue to BCX and the game.
- It supplies `DialogMenuPuppetClient` through the same `InterfaceTextGet` extension point BCX uses for menu labels and redirects `Icons/PuppetClient.png` to the built-in `Icons/Heart.png` image through `DrawGetImage`.

The button is installed before login and uses the same code for every account. The profile button has been checked with mocked BCX hooks and without them; real-game visual placement and live coexistence remain NOT TESTED.

## Bond dialogs

`UI/Bond-Dialogs.js` renders a centered relationship dialog over the game UI. All player names, numbers and messages are assigned with `textContent`. It exposes `setActionHandler` for the upcoming session/storage integration.

Dialogs include:
- Incoming request with requester name/member number, sole-Puppeteer statement, Accept and Decline.
- Incoming swap proposal and the initiator's second Accept step.
- A Confirm prompt with a disabled five-second countdown. When the countdown ends, the control becomes enabled but no action happens until the user clicks it.
- Cancel controls while a transaction is pending and plain-text waiting/status screens.

Relationship buttons are disabled while the live bond/session service is not attached. Phase D deliberately does not pretend that the network or persistent account layer is already connected.

## Relationship engine

`Core/Bond-Engine.js` is a pure versioned state machine. It uses explicit timestamps and an authenticated sender envelope and has no screen, game, browser UI, timer or storage dependency. It covers request expiry/cooldown/blocking, sole-parent validation, ancestry-cycle checks, two-sided consent/confirmation/preparation/finalization, release, seal, swap projection/rollback and reconnect mismatch recovery.

Every player's pending transaction snapshot is mirrored into their account record. Rehydration compares both copies and reconciliation clears one-sided bonds, stale seals, incomplete transactions, orphaned locks and corrupted cycles. New bonds and reverse swaps are not active until the two simulated participants finalize.

The engine is tested with three simulated accounts. Its account storage and network protocol have not yet been connected to the game runtime.

## Existing controls

The six existing controls and their local executors are retained:
- Luck: weighted outgoing ActionDice.
- Blindness: click-through Room/Chat blur and blackout overlays.
- Sedate: movement, interaction and communication restrictions.
- Type: full-screen typing task with repetitions and strict input.
- Words: outgoing word allowance and automatic Sedate communication lock.
- Text Overlay: styled plain-text layer with preview and confirmations.

The original control panel stays searchable, alphabetic and two-column. It starts minimised.

## Current limitations and testing

Phase D has a profile menu and interaction dialogs but the action handler is not connected to the live relationship protocol. Phase E must add account-synced `Player.ExtensionSettings.PuppetClient`, `ServerPlayerExtensionSettingsSync`, migration and a server-authenticated PUPPET/1 transport/session adapter; it must then gate all feature commands by the verified bond engine.

The script runs on each player's client, so a player can turn it off or modify it. Client code cannot enforce a bond against a modified/offline client. Two different accounts also cannot be written in one atomic server transaction; pending snapshots and reconnect reconciliation provide fail-closed recovery but not an absolute simultaneous-commit guarantee.
