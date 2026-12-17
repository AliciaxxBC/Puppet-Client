# Lucy's SUB Addon

Lucy is a Bondage Club addon with two cooperating userscripts:

- **Lucy DOM** is the controller window. It discovers Lucy SUB clients, lets you select a listener, and provides the feature controls.
- **Lucy SUB** is the listener runtime. It receives controller commands and applies the requested features on that player's client.

The clients communicate through Lucy's V3 hidden-room-message adapter. The SUB userscript also loads the Bondage Club Mod SDK and registers one shared SDK identity for the addon before account login.

**Repository:** https://github.com/AliciaxxBC/Lucy-s-Sub-Addon

## Features

| Feature | What it does |
|---|---|
| Luck | Changes the weighting of the listener's outgoing ActionDice results. |
| Blindness | Adds click-through blur and/or blackout overlays over the listener's Room area, Chat area, or both. |
| Sedate | Restricts self-removal/escape actions, item use against other characters, and outgoing communication. |
| Type | Shows a private typing task with a sentence, repetitions, optional blackout, and optional strict input checking. |
| Words | Counts outgoing words and activates Sedate's communication block when the allowance reaches zero. |
| Text Overlay | Designs styled text in DOM and displays it as a persistent, click-through layer on the Sub screen. |

The controller also includes a Dashboard, participant selection, a searchable alphabetical Control catalogue, and participant-specific local settings. A local demo implementation is kept in source but is not included in the production loaders.

## Installation

Install **both** userscripts in Violentmonkey (or a compatible userscript manager):

- [Lucy DOM loader](DOM/Loader/Lucy-DOM.user.js)
- [Lucy SUB loader](SUB/Loader/Lucy-SUB.user.js)

The loaders are configured to update from the raw GitHub files on the repository's `main` branch. The DOM loader loads only DOM source plus the shared transport. The SUB loader loads only SUB source plus the shared transport, and loads the pinned Bondage Club Mod SDK 1.2.0 dependency before Lucy's SDK bootstrap.

The SUB loader owns the single Mod SDK registration. It registers **Lucy SUB Addon** (SDK short name `LucySUB`, version `1.30.0`, repository link above) at document end, without waiting for a logged-in Player. The DOM loader waits for that registration before attaching its room transport. Both on-screen interface and SDK registration are intended to be present before the player logs in. No Profile > Extensions menu is registered.

## On-screen controller

The controller is created by `DOM/Core/DOM-Core.js` when the DOM userscript loads. It is an on-screen window, not a Profile/Extensions menu. Use the header to drag it, the dash button to minimise it, and the floating `L` bubble to restore it. The Dashboard shows listener discovery and selection; the Control workspace exposes the six controls.

## Architecture and loading

The production loader orders are documented in [Documentation/VIOLENTMONKEY_LOADERS.md](Documentation/VIOLENTMONKEY_LOADERS.md). The component responsibilities, packet protocol, state storage and game hooks are described in [Documentation/PROJECT_SPEC.md](Documentation/PROJECT_SPEC.md).

A complete file-by-file handoff for another developer or coding AI is in [PROJECT_KNOWLEDGE.txt](PROJECT_KNOWLEDGE.txt).

## Development and verification

There is no checked-in package manifest or automated test suite. Source-level validation should include a JavaScript syntax check of all active scripts, SDK registration and hook smoke tests with a mock Mod SDK, and then an in-game two-account test. Static checks do not prove that the current Bondage Club build exposes every game hook used by Sedate or that the effects behave correctly in a live room.

The SDK dependency is pinned to 1.2.0 in the SUB loader. See the Mod SDK source and package information at [Jomshir98/bondage-club-mod-sdk](https://github.com/Jomshir98/bondage-club-mod-sdk).

## Important limitations

- The LUCY/1 packet protocol is not cryptographic authentication. A client that successfully announces itself as a controller can be discovered; do not treat packet IDs or metadata as proof of trust.
- Controller settings are stored in the browser's localStorage per feature and listener ID. Listener IDs are generated at runtime, so settings may not carry over to a newly-created listener identity after a reload.
- Blindness, Sedate, Type and Words state is runtime state on the listener and is not persisted by the SUB client. Text Overlay is persisted separately for each Sub account.
- The game-specific SDK hooks require in-game validation against the current Bondage Club version. See the project knowledge file for known risks and unresolved questions.


## Always-fresh page-load updates

Both loaders fetch their complete source list from one resolved main commit on every Bondage Club page load, validate all files before executing any, then run them sequentially. Feature source files are no longer loaded with @require, avoiding userscript-manager caching of stale files. SUB retains only the pinned third-party Mod SDK 1.2.0 @require. Install each loader once; later source updates are picked up automatically on the next page load.

The Lucy GUI now starts minimised every time. The panel and floating restore bubble retain separate dragged positions in localStorage. The DOM loader relies on the Mod SDK registration made by the SUB loader: DOM can show its GUI by itself, but cannot fully connect or function as controller without SUB.


## Text Overlay

Use the Text Overlay control to write up to 280 characters, choose colour, font, screen-relative size and placement, and view a local black-screen preview. Changes remain local until you turn the overlay on or press Apply. Clear turns it off and removes its text. The Sub stores the state separately for each account and keeps displaying it across room changes and DOM disconnection. The DOM only shows a change as successful after the Sub confirms it.
