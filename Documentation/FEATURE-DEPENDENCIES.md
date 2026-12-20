# Feature dependency map

This map lists each existing feature, its source modules, required external capabilities, persistence, protocol interactions, lifecycle and existing automated coverage. Live Bondage Club verification is not available in this environment for any row; see the verification boundary at the end.

## Core relationship features

| Feature | Source modules | Required dependencies | Persistence / protocol | Lifecycle | Automated coverage | Live-game limits |
|---|---|---|---|---|---|---|
| Dashboard and panel | `Core/Puppeteer-Core.js`, `UI/Control-Panel.js`, `UI/Tethering-Panel.js`, `UI/Logs-Panel.js` | DOM body, Mod SDK for hooks used by tabs | Panel positions and last controlled peer in account storage; no direct protocol | Created before login; account detach clears participant state; listeners removed on stop | UI tests, Core-DomBlock, Logs-UI | Real game DOM/layout not tested |
| Tethering and incoming requests | `Core/Session.js`, `Core/Bond-Engine.js`, `UI/Tethering-Panel.js` | `Player.MemberNumber`, `ServerSend`, `ChatRoomMessage`, Mod SDK room/beep hooks | Relationship records, journal, activity log via account storage; `PUPPET/1` room/beep packets | Session start/subscribe, maintenance timers, UI cleanup; stop closes transport and removes listeners | Bond-Engine, Session-Reconcile, Connectivity, UI, Persistence | Live two-account flow not tested |
| Consent and confirmation gates | `Core/Bond-Engine.js`, `Core/Session.js`, `UI/Tethering-Panel.js` | Loaded engine/session/UI | Transaction snapshots in relationship records; packets | Engine pure; UI timers cleaned up on unmount | Bond-Engine, Session-Reconcile, UI | Real click timing in game not tested |
| Transfer Control / Swap | `Core/Bond-Engine.js`, `Core/Session.js`, `Core/Puppeteer-Core.js`, `UI/Tethering-Panel.js` | Loaded engine/session/panel | Atomic prepare/finalize snapshots; protocol transactions | Same as tethering | Bond-Engine, Session-Reconcile, Core-DomBlock | Live swap not tested |
| Release | `Core/Bond-Engine.js`, `Core/Session.js`, `Core/Puppeteer-Core.js`, `UI/Tethering-Panel.js` | Loaded engine/session/panel | Durable journal, relationship records; `release` packet | UI gate timer cleanup | Bond-Engine, Session-Reconcile, Core-DomBlock, UI | Live timing not tested |
| Safemode | `Core/Bond-Engine.js`, `Core/Session.js`, `Core/Storage.js`, `UI/Tethering-Panel.js` | Loaded engine/session/storage | Relationship `safemode` with expiry/high-water; one confirmed ON/OFF toggle in Safety and one per Puppet row; `puppet-safemode`, `safemode-set`, `safemode-result` | Persisted, maintenance expiry, UI updates, failed changes revert with reason | Bond-Engine, Persistence, Session-Reconcile, UI | Live clock/rollback not tested |
| Safeword | `Core/Bond-Engine.js`, `Core/Session.js`, `UI/Tethering-Panel.js` | Loaded engine/session/UI | Journal event, immediate relationship clear; `safeword` packet | Always available while Dom-blocked; cleanup same as session | Bond-Engine, Session-Reconcile, UI, Persistence | Live emergency flow not tested |
| Dom Client blocking / Block Requests / Allow Tether Requests | `Core/Bond-Engine.js`, `Core/Session.js`, `Core/Storage.js`, `Core/Puppeteer-Core.js`, `UI/Tethering-Panel.js` | Loaded engine/session/panel/storage | Relationship fields, journal/activity log; `dom-block`, `dom-unblock`, `block-request`/preference packets | Revalidated on reconcile; UI hides Dom views immediately | Core-DomBlock, Bond-Engine, Persistence, Session-Reconcile, UI | Live permission flow not tested |
| Control target selection and automatic reconnection | `Core/Puppeteer-Core.js`, `Core/Session.js`, `Core/Storage.js` | Loaded panel/session/storage | `lastControlledPeer`, verified relationship records; `bond-sync`/record requests | Selection listener cleanup; remember only eligible verified peer | Core-DomBlock, Session-Reconcile, UI | Live reconnect not tested |
| Logs and activity sync | `Core/Activity-Log.js`, `Core/Storage.js`, `Core/Session.js`, `UI/Logs-Panel.js` | Panel APIs from `Core/Puppeteer-Core.js`, `Core/Puppet-Core.js` | Bounded `activityLog`; `log-event` protocol packets | Mount/unmount cleanup, read-only | ActivityLog, Logs-UI, Persistence | Live sync not tested |

## Controls and executors

| Feature | Control module | Executor module | Required capabilities | Persistence / protocol | Cleanup | Automated coverage | Live-game limits |
|---|---|---|---|---|---|---|---|
| Luck | `Features/Controls/Luck.js` | `Features/Executors/Luck.js` | Mod SDK hook API, `ServerSend` | Shared control records, settings, history; `luck.set/clear` | Removes hook and command registration | Bond-Engine, ControlState, ControlPersistence, ControlSync, FeatureRegression | Live dice flow not tested |
| Blindness / Timed Blindness | `Features/Controls/Blindness.js` | `Features/Executors/Blindness.js`, `Features/Blindness-Timer.js` | DOM document/window; overlay layers; performance clock when available | Shared control records; `blindness.set/get/clear`; Puppet-authoritative timer, adjustment and expiry tombstones | Removes overlay, timer layer, style, timers and resize listener; expired timers fail closed | Layers, ControlState, ControlPersistence, ControlSync, TimedBlindness, FeaturePolishIntegration | Live overlay/timer rendering not tested |
| Sedate | `Features/Controls/Sedate.js` | `Features/Executors/Sedate.js` | Mod SDK hooks, `ServerSend`, `ServerPlayerExtensionSettingsSync`, game chat DOM | Shared controls plus executor feature state; `sedate.set/clear` | Removes hooks, timers and integration object | ControlState, ControlPersistence, SpeakingEnforcement | Live chat/item hooks not tested |
| Type | `Features/Controls/Type.js` | `Features/Executors/Type.js` | DOM document/window, keyboard events | Shared control records; `type.set/clear` | Removes overlay, style, listener and commands | ControlState, ControlPersistence, ControlSync, FeatureRegression | Live typing overlay not tested |
| Words | `Features/Controls/Words.js` | `Features/Executors/Words.js` | Sedate integration, chat send hook, Mod SDK | Shared control records; `words.set/clear` and `PuppetClientWordsCounter` runtime | Resets lock, removes hooks and integration handles | ControlState, ControlPersistence, ControlSync, SpeakingEnforcement | Live counting not tested |
| Speech Controls | `Features/Controls/Speech-Controls.js` | `Features/Executors/Speech-Controls.js`, `Features/Speech-Rules.js` | Mod SDK `ChatRoomSendChat`, `ServerSend`, `Player`, `#InputChat` (optional; fallback 2500), Sedate integration (optional forced-speech block check) | Shared control records/operation IDs; `speech-controls.set/clear/say`; chance/every-N replacements with deterministic retry seeds and per-rule counters; room feedback actions | Removes hooks, timers and integration handles; removed old Forced Speech toast | SpeechRules, SpeechControls, SpeakingEnforcement, FeatureRegression, FeaturePolishIntegration | Live chat hook, room feedback, forced speech not tested |
| Text Overlay and watermark | `Features/Controls/Text-Overlay.js` | `Features/Executors/Text-Overlay.js`, `Features/Text-Overlay-Shared.js` | DOM document/window, overlay layers | Per-account control library + shared control records; multi-instance `overlays` keyed by stable ID with legacy single-overlay compatibility; `textOverlay.set/get/clear`, `textOverlay.watermark.set/get/clear` | Removes per-ID overlay nodes, watermark DOM, styles, resize listeners and commands | TextOverlay, ControlPersistence, FeatureRegression, FeaturePolishIntegration | Live rendering/watermark SVG not tested |
| Orgasm Controller | `Features/Controls/Orgasm-Controller.js` | `Features/Executors/Orgasm-Controller.js`, `Features/Orgasm-Controller-Shared.js`, `Features/Orgasm-Request-Popup.js` | Mod SDK `hookFunction`, Bondage Club `Player.ArousalSettings`, `ActivitySetArousal`, `ActivityOrgasmPrepare`, `ActivityOrgasmStart`, `ActivityOrgasmStop`; DOM popup | Shared control records/operations; `orgasmController.set/clear/get/force/decide/cancel`; presence metadata `orgasmController`; request IDs, expiry, dedupe, cancellation | Removes hooks, timers, popups, listeners, presence and commands; clears pending requests; hooks inert when lock off | OrgasmController, OrgasmUI, FeaturePolishIntegration | Game hooks/API names verified against current BC source; live in-game orgasm behaviour **NOT TESTED** |

## Shared resilience dependencies

All features depend on:

- `Core/Layers.js` for stacking order.
- `Core/Compatibility.js` for capability checks, owned hooks, bounded DOM waits and feature state.
- `Core/Contracts.js` for internal API validation.
- `Core/Health.js` for readiness and diagnostics.
- `Core/Storage.js` with schema 3 and additive migration.
- `Core/Transport.js` with `PUPPET/1` message version 1 validation.
- `Core/Puppet-Features.js` / `Core/Puppeteer-Features.js` for registration, error isolation and cleanup.

## Verification boundary

All automated tests use Node with VM mocks for Bondage Club, the Mod SDK, DOM and multi-account transport. Real Bondage Club login, live room/beep delivery, server ExtensionSettings synchronisation, real browser layout, real multi-account flows and BCX/Divine coexistence were not tested in this environment.
