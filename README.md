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
- `Core/Storage.js`: account data and durable event journal persisted through `Player.ExtensionSettings.PuppetClient`.
- `Core/Session.js`: peer verification, consent transactions, Allow Tether Requests, Safeword, Dom Client block packets and automatic room-triggered reconciliation.
- `Core/Puppeteer-Core.js` / `Core/Puppet-Core.js`: the local Puppet Client panel and Puppet-side executor.
- `UI/Tethering-Panel.js`: the **Tethering** tab inside the existing Puppet Client panel.
- `UI/Control-Panel.js`, `Features/Controls/` and `Features/Executors/`: Luck, Blindness, Sedate, Type, Words and Text Overlay.

The four shipped bundles under `dist/` are regenerated from source with `npm run build:bundles`.

## Included functionality

- **Tethering** tab inside the Puppet Client panel. Bondage Club profile integration is removed. No profile buttons, profile hooks or popup windows are used.
- Your Relationship Status, Your Puppeteer, Your Puppets with accurate connection/verification status, Manage Tethers with player selection and Block Requests, Preferences (hidden while tethered), Safety with Safeword, and Synchronisation status (automatic, no manual reconcile button). Incoming requests appear in an independent centered popup.
- Incoming request: immediate No, five-second disabled Yes, then a separate Confirm screen with its own five-second disabled countdown, all enforced by the engine.
- Nested Puppeteer/Puppet chains with cycle prevention, multiple Puppets per Puppeteer, consensual two-sided Swap Control and Release.
- Dom Client blocking: a Puppet keeps Dom Client by default; a Puppeteer can block a Puppet's Dom Client only while that Puppet has no Puppets of their own. Unblock restores access. Saved settings and relationships are kept.
- Safeword emergency release. It clears the local tether and Dom block immediately even when the other player is offline, then records and retries authenticated reconciliation.
- Allow Tether Requests (default enabled, stored per account).
- Luck, Blindness, Sedate, Type, Words and Text Overlay.

## Persistence and migration

Tethers, peer snapshots, Dom Client block state, Allow Tether Requests, block lists, feature state, control presets, panel positions and the pending-event journal use `Player.ExtensionSettings.PuppetClient` and `ServerPlayerExtensionSettingsSync`. Storage schema 2 migrates schema 1 additively without losing relationships or settings. Writes are read back and retried; a failed write does not report success. Saved relationships appear immediately after reload or userscript re-enable, then reconcile automatically when a known peer enters the room. Unacknowledged journal events are never silently truncated, and all saved peers are kept.

## Diagnostics and limits

Startup and runtime errors use the `[Puppet Client]` console prefix, with a dismissible startup badge for fatal loader errors. Automated engine, protocol, loader, persistence and VM DOM UI tests pass (`npm test`, 70 tests). Real Bondage Club login, browser layout, live delivery, ExtensionSettings server sync and multi-account flows are NOT TESTED until exercised in the live game.

This client runs in each player's browser. A player can disable or modify their own userscript; it cannot enforce a relationship against an offline or modified client. Writes to separate player accounts are not atomic. A disabled userscript cannot receive messages while it is off.
