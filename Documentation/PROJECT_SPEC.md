# Lucy DOM / SUB Addon — Project Specification

## Purpose

Lucy is a Bondage Club addon built as two cooperating, independently loaded userscripts. The DOM client is the controller interface; the SUB client is the listener runtime that applies commands on the listener's own browser. The two sides exchange JSON-like packets through a shared adapter for Bondage Club's hidden room messages.

The DOM client is intentionally an on-screen window. The addon does not register a menu beneath Profile > Extensions.

## Production feature set

| Feature | Controller UI | Listener implementation |
|---|---|---|
| Luck | Enable switch and luck value (-99 to +10,000). Shows multiplier (M = 1 + luck / 100). | Hooks outgoing ServerSend through the Mod SDK and modifies ActionDice DiceResult values. |
| Blindness | Blur/blackout toggles; Room/Chat/Both coverage; blur strength and opacity sliders; Room/Chat previews. | Creates click-through overlays. Room and Chat are approximated as the left and right halves of the viewport. |
| Sedate | Expandable Movement & escape, Interactions, and Communication sections. | Installs reversible Mod SDK hooks for self escape, item use against other characters, chat, commands, emotes, whispers and beeps. |
| Type | Sentence field (maximum 2,000 characters), 1–100 repetitions, blackout, strict mode, Send and Clear. | Full-screen typing task with automatic completion, progress, strict prefix checking and cleanup. |
| Words | Sets an allowance (0–1,000,000) and displays total, remaining, progress and lock status. | Counts words sent through the supported chat paths and uses Sedate's communication lock when exhausted. |
| Text Overlay | Edits text, colour, font, screen-relative size, nine placements and offsets; shows a black 16:9 preview; On/Off, Apply and Clear are acknowledged. | Saves state per account and displays plain text in a fixed, click-through viewport layer until the DOM disables it. |

The controller contains a Dashboard and a searchable, alphabetically ordered Control catalogue. Settings can be stored independently for a selected listener.

## File responsibilities

### Runtime loaders

- `DOM/Loader/Lucy-DOM.user.js`: userscript metadata and fresh-source bootstrap. Fetches the complete DOM source list from one resolved main commit on every page load, validates all files before executing any, then runs them sequentially. It keeps no source-file @require entries. The GUI is built before login and starts minimised. The loader waits for a logged-in Player, room functions and the shared Mod SDK registration before connecting.
- `SUB/Loader/Lucy-SUB.user.js`: userscript metadata and bootstrap. Loads the pinned Mod SDK 1.2.0 dependency, `Shared/Lucy-Mod-SDK.js`, SUB core, shared transport, SUB composer and all five listener modules. Its registration occurs before waiting for a Player/room. It polls for login/room readiness before creating the listener and transport.

### DOM client

- `DOM/Core/DOM-Core.js`: owns the controller instance, participant discovery/selection, command IDs, response timeouts, heartbeat, feature workspaces, localStorage settings and GUI.
- `DOM/Features/DOM-Features.js`: general module composer/registry. Supports late module registration, install, status and cleanup.
- `DOM/Features/Control-Panel.js`: registers the Control workspace on the DOM core. Creates the search field, alphabetical two-column catalogue, selected-listener banner, detail workspace and a scoped control context.
- `DOM/Features/Controls/Luck.js`: Luck control.
- `DOM/Features/Controls/Blindness.js`: Blur and Blackout control and image previews.
- `DOM/Features/Controls/Sedate.js`: listener restrictions control.
- `DOM/Features/Controls/Type.js`: typing task composer.
- `DOM/Features/Controls/Words.js`: word allowance and remaining-count display.
- `DOM/Features/Controls/Text-Overlay.js`: Text Overlay designer, local preview and response-confirmed commands.
- `DOM/Features/Controls/assets/lucy-blindness-chat.webp`: Chat preview image.
- `DOM/Features/Controls/assets/lucy-blindness-room.webp`: Room preview image.
- `DOM/Features/Demo/DOM-Demo.js`: optional local in-memory demo feature; not referenced by the production DOM loader.

### SUB client

- `SUB/Core/SUB-Core.js`: creates a listener, learns controller identities from hello/presence messages, registers command handlers and presence metadata providers, executes each request once, caches responses, and sends heartbeat announcements.
- `SUB/Features/SUB-Features.js`: module composer/registry for listener-side features.
- `SUB/Features/Luck.js`: weighted ActionDice executor. Uses the shared Mod SDK API and unregisters its SDK hook when the feature is removed.
- `SUB/Features/Blindness.js`: listener-side blur/blackout overlay.
- `SUB/Features/Sedate.js`: listener-side restrictions, feedback and shared communication lock. Uses the shared Mod SDK API and unregisters only its own hooks during feature cleanup.
- `SUB/Features/Type.js`: listener-side typing task overlay.
- `SUB/Features/Words.js`: word counter, status publication and Sedate communication-lock integration.
- `SUB/Features/Text-Overlay.js`: validates overlay commands, stores state per Sub account, renders plain text and publishes a one-off presence snapshot.
- `SUB/Features/Demo/SUB-Demo.js`: optional harmless increment/echo command handlers; not referenced by the production SUB loader.

### Shared runtime

- `Shared/Lucy-Mod-SDK.js`: registers one Mod SDK identity for the addon, under name `LucySUB`, full name `Lucy SUB Addon`, version `1.30.0`, and the repository URL. It stores the returned API on `window.LucyModSDK` for all feature modules. Only the SUB loader imports the Mod SDK dependency and bootstrap.
- `Shared/BC-V3-Transport.js`: bridges generic `LUCY/1` packets to the existing `LUCY3` hidden-message envelope (`LUCY_DOMSUB_V3`, type `Hidden`). It uses a Mod SDK hook on `ChatRoomMessage` while subscribed, and removes that hook after the last subscriber closes.

### Documentation

- `README.md`: installation overview and user-facing feature summary.
- `Documentation/PROJECT_SPEC.md`: architecture and module responsibilities.
- `Documentation/FILE_INVENTORY.md`: source and backup inventory.
- `Documentation/VIOLENTMONKEY_LOADERS.md`: exact loader dependencies and order.
- `PROJECT_KNOWLEDGE.txt`: comprehensive AI/developer handoff.

### Historical backups

The `Backups` tree contains historical monolithic V3 scripts, a pre-integration framework snapshot and older feature/composer versions. Nothing under `Backups` is referenced by either production loader.

## Initialization and load order

Both userscripts use `@run-at document-end`, page injection and no privileged grants.

1. The DOM loader runs on the supported Bondage Club pages and loads the DOM core first. The core automatically creates the on-screen controller when a document is available. The feature composer, Control Panel and control modules then register the UI.
2. The SUB loader first loads the Bondage Club Mod SDK 1.2.0 from jsDelivr, then `Shared/Lucy-Mod-SDK.js`. The latter calls `bcModSdk.registerMod` once before the loader waits for a logged-in Player. It does not create an Extensions menu.
3. The SUB loader waits until Player, ServerSend, ChatRoomMessage, the core/composer/transport and the registered Mod SDK API are available.
4. The DOM loader waits for its own core/transport and the same page's shared Mod SDK registration, then creates the controller-role V3 adapter and attaches it to `LucyDOM`.
5. The SUB loader creates its listener, creates a listener-role V3 adapter using that listener's generated ID, composes the listener modules, then attaches the transport so presence providers are registered before the first hello.

Do not hard-code generated controller/listener IDs. Never load the DOM source into the SUB loader or SUB source into the DOM loader.

## Mod SDK identity and hooks

The addon registers exactly one identity:
- SDK short name: `LucySUB`
- Full name: `Lucy SUB Addon`
- Version: `1.30.0`
- Repository: `https://github.com/AliciaxxBC/Lucy-s-Sub-Addon`
- SDK dependency: `bondage-club-mod-sdk@1.2.0`

The shared API is stored at `window.LucyModSDK.api`. Feature modules reuse it; they do not call `registerMod` or `unload` the shared registration.

Active SDK hook registrations:
- Luck: `ServerSend` (priority 100), modifies the ActionDice payload before continuing with `next(args)`.
- Shared transport: `ChatRoomMessage` (priority 100), calls the next function first, then inspects the incoming message for Lucy hidden packets.
- Sedate: `InterfaceTextGet`, `DrawGetImage`, `DialogMenuButtonBuild`, `DialogMenuButtonClick`, `DialogMenuMapping.items._ClickButton`, `DialogMenuMapping.items.eventListeners._ClickDisabledButton`, `ChatRoomSendChat`, `CommandParse`, `ChatRoomSendAttemptEmote`, `ChatRoomSendEmote`, `ChatRoomSendWhisper`, and `ServerSendBeepMessage`.

The old direct wrappers around `window.ServerSend` and `window.ChatRoomMessage` have been replaced by SDK hooks. Sedate also temporarily registers a callback in the game's `DialogMenuMapping.items.clickStatusCallbacks` registry under `lucy_sedate_tying_others`; this is a callback-registry entry, not a function replacement, and it restores any previous entry on cleanup. DOM pointer/keyboard/resize listeners are ordinary event listeners, not overrides.

## GUI behaviour

The controller core builds the window with standard DOM APIs and its own CSS. The main panel is `#lucy-controller`; the minimized floating restore button is `#lucy-bubble`. The header is draggable using pointer events. The dash button minimises the panel; clicking or dragging the bubble restores it. Every new controller instance starts minimised. Panel and bubble coordinates are stored separately under lucy.ui.positions.v1 in localStorage and restored independently. The Dashboard displays connection state, current selection and discovered listeners. The Control Panel shows a searchable, alphabetically ordered two-column list. Selecting a control opens its workspace with a back control.

The DOM client does not call `PreferenceRegisterExtensionSetting`, create a Profile > Extensions item, or add another in-game profile menu.

## Packet format and trust boundary

The core-level protocol is `LUCY/1`. The shared transport wraps it in Bondage Club messages:
- Content: `LUCY_DOMSUB_V3`
- Type: `Hidden`
- Dictionary protocol: `LUCY3`
- Packet kinds: hello, presence, goodbye, command and response

The transport uses the server-supplied `Sender` member number rather than trusting a sender number inside the packet. This is not cryptographic authentication. The SUB core accepts controllers that have announced themselves with `metadata.role = "controller"`; packet IDs, display labels and role metadata must not be treated as proof of authorization. Avoid adding sensitive commands without a separate wearer-side authorization design.

## Persisted and runtime data

DOM feature settings use localStorage keys:
- `lucy.settings.luck.<listenerId>`
- `lucy.settings.blindness.<listenerId>`
- `lucy.settings.sedate.<listenerId>`

The DOM core builds these from `lucy.settings.<featureId>.<participantId>` and stores a JSON object per feature/listener. Writes are best-effort; storage errors are swallowed and the current session can continue. Listener IDs are randomly generated when the SUB core starts, so persisted settings may not map to the next listener instance after a reload.

The listener keeps Luck settings, Blindness state, Sedate switches, Type task and Words counters in runtime memory. They are reset by feature/listener cleanup or a page reload. Text Overlay is persisted separately for each Sub account under lucy.text-overlay.v1.<MemberNumber> and restored if enabled. Words uses the separate integration flag `wordsCommunicationLock` in Sedate so clearing Words does not clear a manual Sedate communication restriction.

Important globals include:
- `LucyDOMCore`, `LucyDOM`, `LucyDOMFeatures`, `LucyControlPanel`
- `LucySUBCore`, `LucySUBFeatures`, `LucySUB`
- `LucyBCV3Transport`, `LucyModSDK`, `LucySedateIntegration`, `LucyWordsCounter`

## Validation and known risks

The repository has no package manifest, test runner or checked-in automated tests. JavaScript syntax checks and mock SDK tests can validate code structure and key protocol behaviour, but they do not prove that every hook path exists or behaves as expected in the current live game.

In-game checks are required for:
- Mod SDK registration visible before account login and no duplicate identity.
- Two-client discovery and hidden-message traffic after both userscripts load.
- Every Sedate hook path and the click-status callback registry against the deployed Bondage Club build.
- Luck's outgoing ActionDice mutation and compatibility with other SDK-hooking mods.
- Overlay sizing/position and typing input handling on desktop/mobile.
- Words counting for chat, whisper, and supported spoken commands; interaction with Sedate's independent communication toggle.

Other known limitations: Blindness splits the viewport at 50/50 rather than reading the game's responsive room/chat layout. The Type overlay intentionally captures most ordinary keyboard events while active but allows browser/OS modifier shortcuts and F5/F12. The transport requires an active room for server messages. A blocked or unavailable jsDelivr SDK dependency prevents the shared registration and consequently prevents the two production loaders from attaching their transports.


## Always-fresh source loading

The production loaders no longer use @require for Lucy source modules. On each page load they resolve main to one commit SHA (falling back to cache-busted main if the GitHub ref API is unavailable), fetch and validate the entire source list with cache disabled, and only then execute it sequentially in dependency order. The SUB loader keeps only the pinned third-party Mod SDK 1.2.0 @require.

CSP fallback order is nonce-authorised inline script, Blob-backed script URL, then cache-busted raw GitHub script URL. The browser policy must still allow the source prefetch through connect-src and at least one script execution path. A strict page CSP that blocks all available routes cannot be bypassed by an @grant none page-injected userscript.

Lucy DOM alone can build the GUI but cannot attach its game transport because the Mod SDK registration is owned by the SUB loader. Install both scripts for a complete controller/listener setup.


## Text Overlay details

The Text Overlay card is registered in the same Control catalogue as the other controls. Its draft form is local to the DOM and supports up to 280 Unicode code points, #RRGGBB colour, five local system-font stacks, font size from 1–10% of screen height, nine anchor presets and independent -20..+20 percentage offsets. Its 16:9 black preview scales the text relative to the preview box. Draft edits never send a command.

Only On/Off, Apply, Clear and a one-time state re-sync send commands: textOverlay.set, textOverlay.clear and textOverlay.get. The UI distinguishes the local draft from the Sub-confirmed state and only commits a change after the matching response.

The Sub validates every field and caps the serialized state at 1,600 characters. It stores the overlay per Player.MemberNumber, with a per-account revision incremented on accepted set/clear commands and returned in snapshots/hello metadata. The DOM uses that revision to identify fresh reconnect data without allowing unrelated status updates to roll back a newer acknowledgement. It uses textContent (never HTML), and displays a fixed, pointer-events:none layer. Font size uses vh and placement uses viewport percentages, so resize is handled by CSS without a polling or animation loop. The layer remains present through room changes and DOM disconnection; it is recreated from account storage after a Sub page reload.

SUB Core presence providers are included in listener hello metadata and hello replies only. They are not added to periodic heartbeat. The SUB loader composes modules before attaching transport so the Text Overlay provider is ready before the initial hello.
