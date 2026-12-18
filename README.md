# Puppet Client

Puppet Client is being reformed into one userscript shared by every player. A player may be both a Puppeteer and a Puppet through consented, saved bonds; installs do not determine roles.

## Development installer

The current test build is on the `reform` branch:

`https://raw.githubusercontent.com/AliciaxxBC/Puppet-Client/reform/Puppet-Client.user.js`

Install this one script in Violentmonkey. Disable/remove the earlier separate controller and Puppet userscripts first. The userscript has one pinned Bondage Club Mod SDK 1.2.0 dependency and fetches its own source modules from one pinned `reform` commit on every page load.

The final production installer will use `main` only after all phases pass and the verified merge is complete:

`https://raw.githubusercontent.com/AliciaxxBC/Puppet-Client/main/Puppet-Client.user.js`

## Current development status

The current branch includes:
- One loader and one local runtime startup for every player.
- The existing floating control panel, which starts minimised.
- The six existing controls and local effects: Luck, Blindness, Sedate, Type, Words and Text Overlay.
- A pure, tested relationship engine for request/consent/confirm, sole Puppeteer, cycles, release, seal, trade, two-sided preparation/finalization and reconnect reconciliation.
- A self-profile Puppeteer menu button using the BCX-compatible Mod SDK dialog-menu hooks.
- Plain-text request, Accept/Decline, swap and five-second Confirm dialogs.

**Important:** The profile UI is currently a Phase D development surface. Account-synced ExtensionSettings, relationship network messaging and the live session adapter are still to be completed in Phase E. Relationship action buttons remain disabled until that service is attached. Do not treat this branch as a finished in-game bond system yet.

## Profile menu and BCX coexistence

The profile entry is added only when the local player's own character is open in the main Items or Permissions profile mode. It is appended to the current `DialogMenuButton` array only when the calculated slot is still inside the profile canvas. Because the live array is inspected after BCX's button-build hooks, Puppet Client places its entry to the left of existing BCX/game buttons instead of assuming a fixed index. Clicks use the current array index and the game's own hitbox coordinates.

Names and player-supplied text in relationship dialogs are assigned with `textContent`, never HTML. The five-second Confirm countdown only enables the button; a separate click is always required.

## Architecture

- `Puppet-Client.user.js`: sole userscript loader and account-runtime startup.
- `Core/`: Puppeteer/Puppet compatibility cores, Mod SDK registration, transport, pure bond engine and feature composers.
- `UI/Profile-Menu.js`: self-profile menu button and live BCX-compatible hooks.
- `UI/Bond-Dialogs.js`: relationship request, accept/decline, swap, countdown, confirm and status dialogs.
- `UI/Control-Panel.js`: existing searchable Control catalogue.
- `Features/Controls/`: six user-facing controls.
- `Features/Executors/`: six local game-side effects.
- `Tests/`: Node test suites for relationship logic and profile UI behaviour.

## Verification

Run the repository tests with:

`npm test`

GitHub Actions runs `node --test Tests/*.test.js` on pushes to `reform` and pull requests to `main`. Repository tests and mocked hooks do not establish live-game compatibility. In-game verification with two or three accounts, with and without BCX, is still required.

## Important limits

The script runs in each player's browser. A player can disable or modify their own client, so the addon cannot enforce a relationship against an offline or modified client. Bondage Club clients also cannot make a truly atomic transaction across two different players' account settings; the engine uses pending snapshots, two-sided commits and fail-closed reconciliation, but a network failure can temporarily leave a pending state until reconnect.
