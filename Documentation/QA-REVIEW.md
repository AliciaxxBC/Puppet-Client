# Final QA review — update resilience

## Environment note

No separate parallel coding-agent runtime was available in this environment. The requested specialist roles were executed sequentially by the lead role, with adversarial tests and an explicit second-pass review of the complete diff. This document records that honestly; it does not claim that separate agents reviewed one another.

## Review scope

Full diff from baseline `main` `9d83ed45ecd70561265038bb51cc9cb13bfed449` (v0.17.0, loader 0.15.0) to the `update-resilience` branch tip, including all generated `dist/` output and documentation.

## Findings and fixes during review

1. **Pre-login health required a logged-in account.** `Core/Compatibility.js` initially marked `game.Player` and `game.ServerPlayerExtensionSettingsSync` as required capabilities, so the loader health gate would fail before login. Fixed in `1b69c6f`: they are account-time requirements; pre-login health requires only module/SDK/transport/DOM essentials, and account health adds them. Regression test in `Tests/Health.test.js`.
2. **Uncategorized fetch failures were reported as `initialisation`.** Cross-realm Error checks in the loader caused plain network errors to lose classification. Fixed in `10dcc83`: fetch errors are classified as `network`, and deterministic manifest/compatibility errors are not retried.
3. **Strict manifest validation could break the real build.** Build metadata was extended with `runtimeContract`/`protocolVersion` before the loader accepted them; the loader and build are now aligned and `Tests/Build.test.js` checks drift in allow-lists and version constants.
4. **Stale documentation versions.** Loader/application/storage versions in current docs were updated to loader 0.16.0, application 0.18.0 and storage schema 3; the audit baseline keeps the true baseline values.
5. **Node 22 CI failure after merge.** The first merge commit (`6cab33d`) failed CI because Node 22 cancelled three compatibility tests: `waitForElement` unref'd its timeout timer, so a pending promise could be left when the event loop emptied. Fixed on `fix/node22-compat-timer` by removing the Node-only `unref()`; timeout is still bounded and cleared on resolution. Both Node 22.24.0 and Node 26.15.1 pass all 209 tests with the final build `f7fc35d6b0d16270`.

## Evidence checked

- `npm run build:bundles`: pass; four bundles and manifest generated for version `0.18.0`, final build `f7fc35d6b0d16270`.
- `npm test`: 209 pass, 0 fail (25 test files) on Node 26 and on Node 22.24.0 (the CI Node version).
- Initial merge CI run `50548027247` failed on Node 22; corrective fix branch `fix/node22-compat-timer` was verified locally on Node 22 before merging again.
- `node --check` on loader, Core, UI, Features, Controls, Executors and scripts: pass.
- `git diff --exit-code -- dist` after committing regenerated output: verified before merge.
- Loader tests execute the real `Puppet-Client.user.js` against mocked fetch/DOM/crypto and cover:
  - valid load and execution order, UTF-8 byte sizing, real SHA-256;
  - invalid JSON/HTML manifests; unsupported manifest format, loader, runtime contract and protocol; unexpected fields; extra/duplicate/wrong-order bundles;
  - missing bundle/404, wrong size, wrong hash, HTML bundle;
  - temporary network failure retry, API rate-limit fallback, retry exhaustion;
  - script/CSP execution failure; no partial execution;
  - duplicate loader guard; unchanged loader starts a newer build; failure categories and version fields.
- Build tests cover allow-list drift, missing/duplicate/extra/unsafe modules, invalid manifest version/order/size/hash/contract/protocol, deterministic committed output and stale dist entries.
- Compatibility tests cover capability probes, safe calls, missing SDK, duplicate-hook protection, hook error pass-through, cleanup, bounded DOM wait, feature states and transport hook ownership.
- Contract tests cover missing module/method/instance diagnostics and documented coverage.
- Migration tests cover schema 1/2 preservation, unknown fields, partial records, newer-schema rejection without writes, failed/corrupted write rollback, repeat-safe migration and malformed-control isolation.
- Protocol tests cover old/new `PUPPET/1` interoperability, unsupported protocol/version rejection, malformed packets, envelope sender authority, room/beep limits and counters; existing Connectivity tests cover duplicate IDs, delayed retry and forged acks.
- Health tests cover pre-login vs account checks, missing essential components, optional degradation, custom checks, privacy (no member number/name), loader failure visibility and non-spam summary logging.
- Feature regression tests cover all feature/test files, fail-soft loading without game globals/panel, isolated missing-dependency executor failures, all seven control registrations and stop status transitions.
- All pre-existing feature suites remain green (engine, UI, persistence, connectivity, control state/sync/persistence, Speech, Text Overlay, Logs, layers).

## Not verified

- Real Bondage Club login, two-account flow, live room/beep transport, browser CSP, server ExtensionSettings synchronisation, real DOM layout and BCX coexistence were not tested. See `Documentation/LIVE-VERIFICATION.md`.
- CI and deployed raw GitHub files are verified after merge in Stage 14, not by this local review.

## Decision

Approve the corrective branch and final `main` release after Node 22 and Node 26 tests pass and published-file hashes match. Live-game verification remains an explicit outstanding limitation, not a passed check.
