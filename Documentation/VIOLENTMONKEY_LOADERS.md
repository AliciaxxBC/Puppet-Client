# Violentmonkey loaders — always-fresh source

Both userscripts are install-once loaders. Their own updateURL and downloadURL still point to the raw GitHub files on main, but the addon source is fetched again on every Bondage Club page load. Feature-source @require caching is no longer used.

## How page-load updates work

1. The loader resolves main through the GitHub refs API and obtains a commit SHA. If this lookup fails, it falls back to main.
2. It downloads every source file in its declared list with a unique lucyFresh query value, cache: no-store, CORS mode and omitted credentials.
3. Each response is checked for HTTP success, minimum content length, an HTML error page and the expected IIFE module wrapper.
4. No source is executed until every file in that loader's list has downloaded and passed validation.
5. The loader executes files sequentially in the exact dependency order below.
6. Execution uses a nonce-authorised inline script when the game page exposes a nonce. If this is rejected or no nonce exists, it tries a Blob-backed script URL; if CSP blocks Blob execution it falls back to the cache-busted raw GitHub URL. The loader stops and reports an error if all execution options are blocked.

This is CSP-aware, not a universal CSP bypass. Source prefetch needs the page connect-src to permit api.github.com and raw.githubusercontent.com. Execution needs a valid page nonce, blob: under script-src, or the GitHub raw origin under script-src. A strict policy that blocks all routes cannot be bypassed by a page-injected @grant none userscript.

The GitHub API lookup pins one page-load source set to a single main commit. If the API is unavailable or rate-limited, the cache-busted main fallback still fetches current branch content but cannot guarantee a single revision if main changes mid-download.

## DOM loader

File: DOM/Loader/Lucy-DOM.user.js
Install URL:
https://raw.githubusercontent.com/AliciaxxBC/Lucy-s-Sub-Addon/main/DOM/Loader/Lucy-DOM.user.js

- Loader version: 1.30.0
- No source-file @require entries remain.
- The existing on-screen GUI is built before login, and every new controller instance starts minimised.
- The loader waits for a logged-in Player, ServerSend, ChatRoomMessage, and the shared SDK registration before connecting transport.

Source execution order:
1. DOM/Core/DOM-Core.js
2. Shared/BC-V3-Transport.js
3. DOM/Features/DOM-Features.js
4. DOM/Features/Control-Panel.js
5. DOM/Features/Controls/Luck.js
6. DOM/Features/Controls/Sedate.js
7. DOM/Features/Controls/Blindness.js
8. DOM/Features/Controls/Type.js
9. DOM/Features/Controls/Words.js
10. DOM/Features/Controls/Text-Overlay.js

The DOM loader does not load or register the Mod SDK. It expects SUB's shared LucyModSDK.api to exist. Installed by itself, the DOM script can fetch and show its GUI but cannot attach the room transport or fully operate as the controller. Install both DOM and SUB.

## SUB loader

File: SUB/Loader/Lucy-SUB.user.js
Install URL:
https://raw.githubusercontent.com/AliciaxxBC/Lucy-s-Sub-Addon/main/SUB/Loader/Lucy-SUB.user.js

- Loader version: 1.30.0
- Keeps the one pinned third-party dependency: bondage-club-mod-sdk@1.2.0 from jsDelivr.
- All Lucy SUB/shared source files are fetched fresh per page load; none are left as @require.
- The first fetched source is Shared/Lucy-Mod-SDK.js. It registers LucySUB / Lucy SUB Addon version 1.30.0 before the loader waits for Player login.
- It runs the listener runtime only once after the complete source set has been downloaded and executed.

Source execution order:
1. Shared/Lucy-Mod-SDK.js
2. SUB/Core/SUB-Core.js
3. Shared/BC-V3-Transport.js
4. SUB/Features/SUB-Features.js
5. SUB/Features/Luck.js
6. SUB/Features/Sedate.js
7. SUB/Features/Blindness.js
8. SUB/Features/Type.js
9. SUB/Features/Words.js
10. SUB/Features/Text-Overlay.js

The SUB loader owns the single SDK dependency and registration. DOM reuses the resulting window.LucyModSDK.api.

## GUI position and startup state

The GUI always starts minimised, independent of how it was left on the previous page. The panel and restore bubble positions are saved under lucy.ui.positions.v1 in localStorage. Dragging the panel or bubble updates its own saved position. Restoring the panel uses its saved location; the bubble remains at its separate saved location. Existing per-listener feature settings are unchanged.

## Installation/update steps

1. Install the DOM loader once:
   https://raw.githubusercontent.com/AliciaxxBC/Lucy-s-Sub-Addon/main/DOM/Loader/Lucy-DOM.user.js
2. Install the SUB loader once:
   https://raw.githubusercontent.com/AliciaxxBC/Lucy-s-Sub-Addon/main/SUB/Loader/Lucy-SUB.user.js
3. Enable both scripts in Violentmonkey. Keep the Bondage Club Mod SDK 1.2.0 dependency enabled for SUB.
4. Reload Bondage Club. From then on, each page load pulls the current main source automatically. You do not need to reinstall for each code update.

Do not install raw feature files individually. Do not add a Profile > Extensions menu.


## Text Overlay modules

- DOM/Features/Controls/Text-Overlay.js is loaded after Control-Panel.js and registers the Text Overlay card.
- SUB/Features/Text-Overlay.js is loaded after SUB-Features.js and registers the listener command handlers and per-account persistence.
- SUB Core presence providers are ready before the initial hello because the loader composes the listener features before attaching its transport.


Text Overlay's per-account stored state carries a monotonically increasing revision. The revision is included in command snapshots and hello metadata, but not in command requests or periodic heartbeat messages. DOM uses it to distinguish fresh Sub hello snapshots from unchanged participant metadata emitted by unrelated response/status updates.
