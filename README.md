# Puppet Client

Puppet Client is one shared Bondage Club userscript. Every player installs the same client and can be a Puppeteer, a Puppet, or both through consented, saved bonds.

## Install

Install this single userscript:

`https://raw.githubusercontent.com/AliciaxxBC/Puppet-Client/main/Puppet-Client.user.js`

Replace the existing Puppet Client userscript in Tampermonkey or Violentmonkey. Do not install a second copy. Disable older separate controller or listener userscripts. Do not install source modules individually.

The installer uses `@grant none`, `@run-at document-end`, page injection, and no `@require`. Its single `CHANNEL = "main"` constant resolves the newest main commit on every page load.

## Startup and architecture

The loader waits for `document.body`, downloads the SDK bootstrap bundle, verifies the single Puppet Client Mod SDK registration, then executes three runtime bundles in dependency order. The panel and minimized restore bubble are created before login. Account and room services attach when their game globals exist.

Maintained source modules are separated by responsibility:

- `Core/Bond-Engine.js`: pure bond and transaction state machine.
- `Core/Transport.js`: versioned `PUPPET/1` room and account-beep transport using the server sender identity.
- `Core/Storage.js`: account data persisted through `Player.ExtensionSettings.PuppetClient`.
- `Core/Session.js`: peer verification, consent transactions, Safeword, Block Puppeteer and reconnect reconciliation.
- `Core/Puppeteer-Core.js` / `Core/Puppet-Core.js`: the local Puppeteer panel and Puppet-side executor.
- `UI/Profile-Menu.js`, `UI/Bond-Dialogs.js`: universal profile entry, request and confirmation dialogs, and safety controls.
- `UI/Control-Panel.js`, `Features/Controls/` and `Features/Executors/`: Luck, Blindness, Sedate, Type, Words and Text Overlay.

The four shipped bundles under `dist/` are regenerated from source with `npm run build:bundles`.

## Included functionality

- One universal profile entry on every player profile. Your own profile opens the Puppet Client menu. Another player's profile lets you request to become their Puppeteer.
- Puppeteer Dashboard with independent Puppet cards and Release and Swap Control actions.
- Request flow with target Accept and a separate five-second Confirm enforced by the engine.
- Sole-Puppeteer bonds, multiple Puppets per Puppeteer, cycle prevention, swap confirmation and reconnect reconciliation.
- Safeword emergency release. It clears the local bond immediately even when blocked, sealed, offline or without network access, then sends reconciliation to the other account.
- Block Puppeteer for unconnected players. It hides the profile entry and panel, blocks new requests and remains active until the local user disables it.
- Luck, Blindness, Sedate, Type, Words and Text Overlay.

## Persistence and migration

Bonds, peer snapshots, Block Puppeteer state, block lists, feature state, control presets and panel positions use `Player.ExtensionSettings.PuppetClient` and `ServerPlayerExtensionSettingsSync`. Existing saved records without the new Block Puppeteer field load as unblocked. Known legacy per-account Text Overlay state and panel positions remain eligible for import. Old controller presets tied to generated listener IDs and unverified presence relationships are not imported.

## Diagnostics and limits

Startup and runtime errors use the `[Puppet Client]` console prefix, with a dismissible startup badge for fatal loader errors. Automated unit, protocol and loader tests pass. Real Bondage Club login, profile placement, BCX coexistence, network delivery and multi-account flows are NOT TESTED until exercised in the live game.

This client runs in each player's browser. A player can disable or modify their own userscript; it cannot enforce a relationship against an offline or modified client. Writes to separate player accounts are not atomic.
