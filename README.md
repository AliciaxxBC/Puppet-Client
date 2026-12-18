# Puppet Client

Puppet Client is one shared Bondage Club userscript. Every player installs the same code and can be a Puppeteer, a Puppet, or both through consented, saved bonds.

## Install

Install the single userscript:

`https://raw.githubusercontent.com/AliciaxxBC/Puppet-Client/main/Puppet-Client.user.js`

Disable the previous separate Lucy DOM and Lucy SUB userscripts before installing. The loader uses `@grant none`, has no `@require`, and resolves the latest `main` commit on every page load. It downloads four ordered bundles: an SDK bootstrap (Mod SDK 1.2.0 first), then three runtime bundles. The SDK identity is verified before any runtime bundle executes. Source modules remain separate under `Core/`, `UI/` and `Features/`; regenerate the shipped bundles with `npm run build:bundles` after editing them.

## Included functionality

- Pre-login floating Puppeteer panel, minimised by default; only the Seal state hides it.
- Self-profile menu entry for bond request, incoming requests, bond list, release, seal, swap and block actions.
- Bond engine with independent Accept and five-second Confirm actions, sole-Puppeteer rules, cycles, swap preparation/finalisation, offline rollback and reconnect reconciliation.
- Six local controls/effects: Luck, Blindness, Sedate, Type, Words and Text Overlay.
- Member-scoped account persistence through `Player.ExtensionSettings.PuppetClient`.

## Startup diagnostics

The browser console uses the `[Puppet Client]` prefix for each startup stage. Missing game globals and startup failures are reported there and in a dismissible on-screen error badge. Profile menu placement failures also show the badge rather than silently overlapping an existing icon.

## Verification

Run the reduced regression suite with `npm test`. It retains the loader/SDK bootstrap checks and pure bond-engine rules. These tests do not substitute for an actual game session.

Live verification is still required for the game's login-screen mod list, profile rendering, BCX coexistence, Content Security Policy, AccountBeep delivery and account-settings persistence.

## Limits

The addon runs in each player's browser. A player can disable or modify their own client, so it cannot enforce a relationship against an offline or modified client. Separate account settings cannot be written in one atomic server transaction; pending snapshots and reconnect reconciliation are fail-closed safeguards, not true distributed atomicity.
