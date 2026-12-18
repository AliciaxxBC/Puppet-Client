# Puppet Client — architecture

## Purpose

One shared Bondage Club userscript for all players. Any player may be a Puppeteer, a Puppet, or both through independently consented relationships.

## Loader and SDK

`Puppet-Client.user.js` is the only installer. Its header uses `@grant none`, `@run-at document-end`, `.user.js` download/update URLs, and no `@require`. The loader waits for `document.body` and resolves the latest `main` commit on every load. It downloads four ordered bundles rather than 25 individual modules: the SDK bootstrap, then three runtime bundles. The SDK identity is verified before runtime code executes. `Core/Vendor-Mod-SDK.js` contains Mod SDK 1.2.0 with its upstream MIT licence notice; `Core/Mod-SDK.js` registers Puppet Client and verifies the identity through `getModsInfo()`. Source modules remain independently maintained; regenerate `dist/` with `npm run build:bundles` after source edits.

Startup stages, module execution, SDK registration, profile hook installation, game readiness, panel creation and failures are logged with `[Puppet Client]`. Fatal errors and profile placement failures use a dismissible on-screen badge.

## Runtime

- `Core/Bond-Engine.js`: pure relationship state machine. Covers request/Accept/Decline/Confirm, five-second Confirm, sole-Puppeteer rules, multiple Puppets, cycle checks, release, seal, block/cooldown, two-party swap, preparation/finalisation and reconnect reconciliation.
- `Core/Storage.js`: member-scoped `Player.ExtensionSettings.PuppetClient` persistence, safe migrations and synchronisation through `ServerPlayerExtensionSettingsSync`; per-Puppet control presets are account-scoped here, not browser localStorage.
- `Core/Transport.js`: targeted PUPPET/1 room and AccountBeep messages. Inbound sender identity is taken from the server envelope, never packet body fields.
- `Core/Session.js`: joins storage, transport and engine; schedules expiry/revalidation with one deadline timer and a 15-second room-discovery fallback rather than a 1-second polling loop.
- `Core/Puppeteer-Core.js` / `Core/Puppet-Core.js`: local role runtimes.
- `Core/Puppeteer-Features.js` / `Core/Puppet-Features.js`: feature composers.
- `Features/Controls/` and `Features/Executors/`: Luck, Blindness, Sedate, Type, Words and Text Overlay.
- `UI/Bond-Dialogs.js`: request, incoming request, Accept/Decline, swap, Confirm, cancellation and status.
- `UI/Control-Panel.js`: searchable control catalogue.

## Profile entry

`UI/Profile-Menu.js` uses Mod SDK hooks. It checks the current own-character, a focused group and the supported main profile modes. It calls `next(args)` before appending its name to the current `DialogMenuButton` array. The build hook priority follows the Divine/BCX ordering; the click hook runs after BCX's dispatcher. It calculates the live hitbox using the game's profile grid and refuses to add the entry if the slot would be off-canvas. Real visual placement remains unverified until tested in the live game.

## Panel lifecycle

The Puppeteer panel is created as soon as the document body is ready, before account login, and starts minimised with its bubble visible. Only a verified seal hides both panel and bubble. Repeated unsealed account saves preserve the user's expanded/minimised choice; a true unseal transition restores the minimised bubble. Panel/bubble dragging and stored positions remain supported.

## Security and limits

A Puppet has at most one Puppeteer; a Puppeteer can control multiple Puppets. There is no Puppet-side leave action; only the current Puppeteer can release. Every bond and swap needs explicit actions from both parties. Server-supplied sender envelopes are authoritative. A player can disable or modify their own client, so the addon cannot enforce a relationship against an offline or modified client. Cross-account persistence is not an atomic server transaction.

## Verification boundary

The local regression suite covers only the loader/SDK bootstrap contract and pure bond-engine invariants. It deliberately does not pretend mocked game functions prove live-game compatibility. The real login mod list, in-game profile rendering, BCX coexistence, pre-login injection, AccountBeep server delivery and account-settings persistence require a live Bondage Club session.
