# Puppet Client

Puppet Client is one shared Bondage Club userscript. Every player installs the same client and can be a Puppeteer, a Puppet, or both through consented, saved tethers.

## Install

Install this single userscript:

`https://raw.githubusercontent.com/AliciaxxBC/Puppet-Client/main/Puppet-Client.user.js`

Replace the existing Puppet Client userscript in Tampermonkey or Violentmonkey. Do not install a second copy. Disable older separate controller or listener userscripts. Do not install source modules individually.

The installer uses `@grant none`, `@run-at document-end`, page injection, and no `@require`. Its single `CHANNEL = "main"` constant resolves the newest main commit on every page load.

## Startup and architecture

The loader waits for `document.body`, downloads the SDK bootstrap bundle, verifies the single Puppet Client Mod SDK registration, then executes three runtime bundles in dependency order. The panel and minimized restore bubble are created before login. Account and room services attach when their game globals exist.

Maintained source modules are separated by responsibility:

- `Core/Bond-Engine.js`: pure tether and transaction state machine.
- `Core/Transport.js`: versioned `PUPPET/1` room and account-beep transport using the server sender identity.
- `Core/Storage.js`: account data persisted through `Player.ExtensionSettings.PuppetClient`.
- `Core/Session.js`: peer verification, consent transactions, Allow Tether Requests, Safeword, Block Puppeteer and reconnect reconciliation.
- `Core/Puppeteer-Core.js` / `Core/Puppet-Core.js`: the local Puppeteer panel and Puppet-side executor.
- `UI/Profile-Menu.js`, `UI/Bond-Dialogs.js`: universal profile entry, request and confirmation dialogs, and safety controls.
- `UI/Control-Panel.js`, `Features/Controls/` and `Features/Executors/`: Luck, Blindness, Sedate, Type, Words and Text Overlay.

The four shipped bundles under `dist/` are regenerated from source with `npm run build:bundles`.

## Included functionality

- One universal profile entry on every player profile. It sits to the left of existing menu icons, or at the start of the menu if there is no room. Your own profile opens the Puppeteer Control Centre. Another player's profile opens the Request Tether screen.
- Puppeteer Control Centre with identity, live tether status, TETHERED BY, YOUR PUPPETS (View, Swap Control, Release), Allow Tether Requests and Block Puppeteer.
- Request flow: incoming popup with immediate No and a five-second disabled Yes, then a separate Confirm screen with its own five-second disabled countdown, all enforced by the engine.
- Sole-Puppeteer tethers, multiple Puppets per Puppeteer, cycle prevention, two-sided Swap Control and reconnect reconciliation.
- Safeword emergency release. It clears the local tether immediately even when blocked, sealed, offline or without network access, then sends reconciliation to the other account.
- Allow Tether Requests (default enabled) and Block Puppeteer for unconnected players. Block Puppeteer hides the profile entry and panel, blocks new requests and remains active until the local user disables it with the persistent Unblock control.
- Luck, Blindness, Sedate, Type, Words and Text Overlay.

## Persistence and migration

Tethers, peer snapshots, Allow Tether Requests, Block Puppeteer state, block lists, feature state, control presets and panel positions use `Player.ExtensionSettings.PuppetClient` and `ServerPlayerExtensionSettingsSync`. Existing saved records without the Block Puppeteer field load as unblocked, and records without Allow Tether Requests load with requests enabled. Known legacy per-account Text Overlay state and panel positions remain eligible for import. Old controller presets tied to generated listener IDs and unverified presence relationships are not imported.

## Diagnostics and limits

Startup and runtime errors use the `[Puppet Client]` console prefix, with a dismissible startup badge for fatal loader errors. Automated unit, protocol, loader, storage migration and DOM-harness UI tests pass (`npm test`). Real Bondage Club login, profile placement, BCX/Divine coexistence, network delivery and multi-account flows are NOT TESTED until exercised in the live game.

This client runs in each player's browser. A player can disable or modify their own userscript; it cannot enforce a relationship against an offline or modified client. Writes to separate player accounts are not atomic.
