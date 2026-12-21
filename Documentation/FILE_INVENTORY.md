# File inventory

## Installer and generated delivery

- `Puppet-Client-DEV.user.js` — separate Development userscript loader (`Puppet Client DEV`), loads only from `https://raw.githubusercontent.com/AliciaxxBC/Puppet-Client-DEV/main/` and keeps the Stable loader unchanged.
- `Puppet-Client.user.js` — only userscript/permanent loader v0.16.0 (`@version` 0.18.0; manifest minimum loader remains 0.10.1). Resolves the release `main` commit, validates the strict manifest (format, channel, version, build ID, minimum loader, optional runtime contract/protocol, four-path allow-list/order, sizes and SHA-256), verifies bundle bytes/hash with a `new TextEncoder()` instance, retries bounded network failures, records structured failure categories and embeds the shared account runtime.
- `dist/manifest.json` — generated manifest: manifest version, channel, application version, build ID, minimum loader version, runtime contract, protocol version, and four ordered bundle entries with bytes and SHA-256.
- `dist/Puppet-Client.bootstrap.js` — Mod SDK vendor and Puppet Client registration.
- `dist/Puppet-Client.runtime-1.js` to `runtime-3.js` — ordered application bundles (generated; never hand edit).
- `scripts/build-config.js` — single authoritative bundle/module/order/version configuration and build/manifest validation.
- `scripts/build-bundles.js` — validates configuration, rejects stale files, writes bundles and manifest atomically, regenerates all delivery output from source.

## Core

- `Core/Layers.js` — centralized overlay/menu/popup stacking priorities including repeating WATERMARK below the menu.
- `Core/Compatibility.js` — capability probes, safe calls, owned de-duplicated hooks with cleanup, bounded DOM waits and feature states.
- `Core/Contracts.js` — documented internal module contracts, instance validation and structured missing-member errors.
- `Core/Health.js` — privacy-safe startup/runtime health report, essential vs optional checks, concise non-spam summary.
- `Core/Logo.js` — small eager 96×96 real logo PNG data URI (10,146-byte PNG) generated from `puppetlogo.png`; loaded in `runtime-1` before `Puppeteer-Core` so the first minimised control renders the real logo immediately.
- `Core/Branding.js` — full generated local branding data URI from the supplied root `puppetlogo.png` (exact PNG bytes); deferred in `runtime-3` to upgrade logo elements when the UI bundle loads.
- `puppetlogo.png` — authoritative supplied Puppet Client logo PNG at the repository root; retained unchanged.
- `Core/Bond-Engine.js` — pure relationship state machine: immediate Yes, three-second Confirm/Transfer/Release gates, Safeword, Swap/Transfer Control, Allow/Block Tether Requests, Dom Client blocking and reconnect reconciliation; legacy Safemode/Forced Speech permission fields are stripped on hydration.
- `Core/Activity-Log.js` — shared DOM/SUB activity event schema, strict validation, readable descriptions, command labels and retention constants; observational only; removed Safemode/permission types are rejected and old entries pruned.
- `Core/Control-State.js` — shared versioned control records, command classification, relationship ownership checks and control status facade.
- `Core/Storage.js` — account-owned ExtensionSettings store (schema 3), additive migration from schema 1/2, unknown-field preservation, write verification/rollback, durable journal, bounded activity log, permissions/block lists, last-controlled peer and per-account control libraries; legacy Safemode/Forced Speech permission fields stripped safely.
- `Core/Transport.js` — versioned `PUPPET/1` room/account-beep transport, supported protocol/version policy, accepted/rejected/malformed counters and server-envelope sender identity.
- `Core/Session.js` — relationship protocol/session, peer verification, journal retry, remembered-peer reconciliation, Safeword propagation and automatic reconciliation; no Safemode expiry or permission actions.
- `Core/Mod-SDK.js`, `Core/Vendor-Mod-SDK.js` — one SDK registration and bundled SDK dependency.
- `Core/Puppeteer-Core.js`, `Core/Puppet-Core.js` — shared local runtime roles, panel, dashboard confirmation controls, remembered selection restoration, atomic `selectParticipantAndOpen`, shared design tokens and logo rendering.
- `Core/Puppeteer-Features.js`, `Core/Puppet-Features.js` — feature composers with error isolation, status reporting and cleanup.

## UI and features

- `UI/Tethering-Panel.js` — Tethering tab, Safety section containing only Safeword, Block/Disable Tether Requests in their intended locations, same-button countdowns, independent request popup and Open Control; no Safemode or Forced Speech permission UI.
- `UI/Control-Panel.js` — compact fixed Control top area (single title row, compact target row, search) above the independently scrollable searchable controls workspace; `getLibrary`/`setLibrary` keyed by control id.
- `UI/Logs-Panel.js` — read-only Logs tab with strict per-pair history isolation and live Session updates.
- `Features/Controls/` — nine control surfaces: Luck, Blindness (with Timed Blindness adjustments), Sedate, Speech Controls (neutral `word:replacementword` examples plus Chance/Every-N replacements), Text Overlay (multiple messages + Watermark), Orgasm Controller, Position Controller (compact independent six-arm/four-leg columns plus All Fours and Position Lock), Type, Words.
- `Features/Executors/` — local effects and command handlers, including Speech Controls enforcement on ordinary room chat and active-tether-authorised Forced Speech delivery, Timed Blindness adjustments/expiry, Orgasm Controller lock/forced/timer/permission workflow, and Position Controller compact independent arm/leg/All Fours application, Position Lock enforcement (six owned hooks including native Safeword release) and persistence rollback.
- `Features/Speech-Rules.js` — shared pure Speech Controls rules, validation, chance/every-N replacement selection and forced-speech validation.
- `Features/Text-Overlay-Shared.js` — shared multi-instance overlay/watermark schema, validation, coordinates and style/SVG helpers shared by preview and renderer.
- `Features/Blindness-Timer.js` — shared Timed Blindness validation, presets, adjustment bounds, countdown formatting and timer IDs.
- `Features/Orgasm-Controller-Shared.js` — shared Orgasm Controller config/payload validation, request IDs and countdown formatting.
- `Features/Orgasm-Request-Popup.js` — independent Puppeteer popup for `Puppet Asks Puppeteer` approval requests.
- `Features/Position-Controller-Shared.js` — shared category-accurate Position model: six verified `BodyUpper` poses (`BaseUpper`, `Yoked`, `OverTheHead`, `BackBoxTie`, `BackElbowTouch`, `BackCuffs`), four menu `BodyLower` poses (`BaseLower`, `LegsClosed`, `Kneel`, `KneelingSpread`), `AllFours` (`BodyFull`) Full Pose override, strict canonical `{upperPose,lowerPose,fullPose,lockEnabled,lastUpperPose,lastLowerPose}` validation, `PoseFemale3DCG` catalogue validation, legacy `positionId`/old compact migration and authoritative mapping helpers.
- `Features/Controls/assets/` — Blindness preview images (not bundled).

## Build, tests and documentation

- `package.json` — package metadata (0.19.1), build and test commands.
- `Tests/Loader.test.js` — loader contract, manifest/bundle integrity, mocked-browser startup, auto-update and adversarial failure tests.
- `Tests/Build.test.js` — loader/build-config drift, invalid build definitions and manifest validation.
- `Tests/Compatibility.test.js` — capability probes, safe calls, hook lifecycle/error isolation, feature states, DOM waits and transport integration.
- `Tests/Contracts.test.js` — module/instance contract failures and documented coverage.
- `Tests/Migration.test.js` — schema 1/2 preservation, unknown fields, newer schema rejection, failed/corrupt writes and malformed records.
- `Tests/Protocol.test.js` — old/new `PUPPET/1` compatibility, unsupported protocol/version, malformed packets, sender spoofing and limits.
- `Tests/Health.test.js` — pre-login/account health, essential/optional failures and non-spam logging.
- `Tests/FeatureRegression.test.js` — feature/test existence, fail-soft loading, isolated dependency failures and control registration.
- `Tests/Bond-Engine.test.js`, `Tests/Connectivity.test.js`, `Tests/Persistence.test.js`, `Tests/Session-Reconcile.test.js`, `Tests/UI.test.js`, `Tests/Core-DomBlock.test.js`, `Tests/ActivityLog.test.js`, `Tests/Logs-UI.test.js`, `Tests/Layers.test.js`, `Tests/TextOverlay.test.js`, `Tests/ControlState.test.js`, `Tests/ControlPersistence.test.js`, `Tests/ControlSync.test.js`, `Tests/SpeakingEnforcement.test.js`, `Tests/SpeechRules.test.js`, `Tests/SpeechControls.test.js`, `Tests/TimedBlindness.test.js`, `Tests/Words.test.js`, `Tests/FeatureInstaller.test.js`, `Tests/OrgasmController.test.js`, `Tests/OrgasmUI.test.js`, `Tests/FeaturePolishIntegration.test.js`, `Tests/PositionController.test.js`, `Tests/PositionUI.test.js`, `Tests/PositionIntegration.test.js` — feature, subsystem and cross-feature regression coverage (34 test files, 344 tests).
- `AI_STATE.txt` — compact source of truth for future agents.
- `README.md`, `Documentation/PROJECT_SPEC.md`, `Documentation/TETHERING_SPEC.md`, `Documentation/VIOLENTMONKEY_LOADERS.md` — install, loader, architecture and feature documentation.
- `Documentation/UPDATE-ARCHITECTURE.md` — ten compatibility boundaries, version concepts, failure taxonomy and recovery.
- `Documentation/COMPATIBILITY.md` — maintenance guide for modules, bundles, manifest, contracts, capabilities, migrations and protocol changes.
- `Documentation/FEATURE-DEPENDENCIES.md` — dependency map for every core/control feature.
- `Documentation/RELEASE-PROCEDURE.md` — verification, merge, published-file check and rollback procedure.
- `Documentation/AUDIT-BASELINE.md` — recorded pre-change baseline.
- `Documentation/LIVE-VERIFICATION.md` — exact live-game checks not performed and what must be tested.
- `Documentation/QA-REVIEW.md` — final sequential review findings and evidence.
- `Documentation/GUI-REDESIGN/` — before/after screenshots from an earlier local headless-Chrome harness (not live Bondage Club).
