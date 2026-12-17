# Puppet Client

Puppet Client is being restructured as **one userscript shared by every player**. Each installed player runs the same local account runtime, the same control panel and the same feature modules. A player can eventually be both a Puppeteer and a Puppet; roles will come from consented player-to-player bonds, not from separate installs.

## Development install

The current development installer is on the `reform` branch:

[Install Puppet Client (reform)](https://raw.githubusercontent.com/AliciaxxBC/Puppet-Client/reform/Puppet-Client.user.js)

Install that single script in Violentmonkey. It has one pinned Bondage Club Mod SDK 1.2.0 dependency and fetches its own source modules from the same `reform` commit on every page load. You do not install individual source files.

**Do not install both of the former two-script versions alongside this build.** Disable/remove those older scripts first to avoid duplicate runtimes. The production installer will point to `main) after the final verified merge:

`https://raw.githubusercontent.com/AliciaxxBC/Puppet-Client/main/Puppet-Client.user.js`

## Current Phase B contents

Phase B consolidates the old paired runtime into one loader and one local account runtime. The existing floating panel still starts minimised, and the six existing features remain in the tree:

| Feature | Behaviour retained |
|---|---|
| Luck | Weighted outgoing ActionDice results. |
| Blindness | Click-through blur and blackout overlays, with Room/Chat coverage. |
| Sedate | Local escape, interaction and communication restrictions. |
| Type | Full-screen sentence task, repetitions, blackout and strict input. |
| Words | Outgoing word allowance and automatic communication restriction. |
| Text Overlay | Styled plain text overlay, preview, per-account state and confirmations. |

The old controller window and feature catalogue are retained during this restructuring. The profile bond menu and relationship engine are later phases; this Phase B build is a development build and is not the final consent-based product.

## Target architecture

- `Puppet-Client.user.js`: the only installer, source loader and account-runtime startup.
- `Core/`: controller/listener core adapters, SDK registration, unified transport and feature registries.
- `UI/`: the floating control panel and catalogue.
- `Features/Controls/`: user-facing controls for the six feature modules.
- `Features/Executors/`: local effects applied on the account that owns them.
- `Tests/`: isolated bond-engine and multi-client tests (added in Phase C).

## Verification status

Static repository checks and simulated protocol tests will be recorded by phase in `AI_STATE.txt). Profile-screen placement, SDK hooks, extension-settings persistence and real account-to-account behaviour require live Bondage Club testing; repository-side checks will not be described as in-game proof.

## Important limits

The script runs in each player's browser. A player can disable or modify their own client, so the addon cannot enforce a relationship against a client that is offline or modified. A Bondage Club client also cannot perform a truly atomic transaction across two different players' account settings; interrupted relationship changes must fail closed and reconcile when both sides reconnect.

See [AI_STATE.txt](AI_STATE.txt) for the architecture, rules, phase status, migration limits and next task.
