# Puppet Client

Puppet Client is one shared Bondage Club userscript. Every player runs the same client and can be a Puppeteer, a Puppet, or both through consented, saved bonds.

## Install

Install this single userscript:

`https://raw.githubusercontent.com/AliciaxxBC/Puppet-Client/main/Puppet-Client.user.js`

Replace the existing Puppet Client userscript in Tampermonkey or Violentmonkey; do not install a second copy. Disable any older, separate controller/listener userscripts first. Do not install source modules individually. The installer uses `@grant none`, `@run-at document-end`, page injection, and no `@require`. Its single `CHANNEL = "main"` constant resolves the newest main commit on every page load.

## Startup and architecture

The loader waits for `document.body`, downloads the SDK bootstrap bundle, verifies the single Puppet Client Mod SDK registration, then executes three runtime bundles in dependency order. The panel and minimized restore bubble are created before login; account/room services attach once their required game globals exist.

Maintained source modules remain separated by responsibility:

- `Core/Bond-Engine.js`: pure bond/transaction state machine.
- `Core/Transport.js`: versioned hidden-room and account-beep transport using server-supplied sender identity.
- `Core/Storage.js`: account data persisted through `Player.ExtensionSettings.PuppetClient`.
- `Core/Session.js`: peer verification, consent transactions and reconnect reconciliation.
- `Core/Puppeteer-Core.js` / `Core/Puppet-Core.js`: the two local roles.
- `UI/Profile-Menu.js`, `UI/Bond-Dialogs.js`: self-profile relationship entry and consent screens.
- `UI/Control-Panel.js` plus `Features/Controls/` and `Features/Executors/`: the six preserved feature workspaces and local effects.

The four shipped bundles under `dist/` are regenerated from source using `npm run build:bundles`.

## Included functionality

- Pre-login floating Puppeteer panel, minimized by default.
- Self-profile menu for bond requests, requests received, relationship management, release, seal, swap and blocking.
- Sole-Puppeteer relationship rules, target-side Accept and five-second Confirm for new bonds, two-sided swap confirmation, cycle prevention and reconnect reconciliation.
- Luck, Blindness, Sedate, Type, Words and Text Overlay.

## Persistence and migration

Relationships, peer snapshots, seals, blocklists, feature state, control presets and panel positions use `Player.ExtensionSettings.PuppetClient` and `ServerPlayerExtensionSettingsSync`. Known legacy per-account Text Overlay state and legacy panel positions are eligible for import. Old controller presets tied to generated listener IDs and unverified presence relationships cannot be safely assigned to member accounts and are not migrated.

## Diagnostics and limits

Startup and runtime errors use the `[Puppet Client]` console prefix, with a dismissible startup badge for fatal loader errors. Profile placement and live transport still require real-game confirmation.

This client runs in each player's browser. A player can disable or modify their own userscript; it cannot enforce a relationship against an offline or modified client. Writes to separate player accounts are not atomic.
