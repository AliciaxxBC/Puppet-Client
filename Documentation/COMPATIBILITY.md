# Compatibility and maintenance guide

Puppet Client is designed to detect, contain and diagnose compatibility failures. It does not guarantee that external changes can never break a feature.

## Version rules

| Version | Where it lives | When to change it |
|---|---|---|
| Loader version | `0.16.0` — `LOADER_VERSION` in `Puppet-Client.user.js` | Only when the installed userscript needs new loader functionality or a security fix. |
| Userscript `@version` | Header of `Puppet-Client.user.js` | Together with `package.json` version so userscript managers offer an update. |
| Application version | `package.json` version → manifest `version` | Every published application release. Does not require a loader reinstall. |
| Manifest format | `MANIFEST_VERSION` in loader and `scripts/build-config.js` | Only when manifest fields change incompatibly; loader and builder must agree. |
| Runtime contract | `RUNTIME_CONTRACT_VERSION` in loader and build config | Only when module globals/contracts change incompatibly. |
| Protocol | `PUPPET/1`, message version `1` in `Transport`, `Puppet-Core`, `Puppeteer-Core`, `Session` | Only for an intentional wire change with a compatibility policy. Do not bump for an app release. |
| Storage schema | `VERSION` in `Core/Storage.js` | Only for an additive, tested account-data migration. |

The manifest's `minLoaderVersion` is the minimum loader that can consume the new manifest. Existing installations at or above it update automatically. An older loader shows a clear minimum-loader error; it never executes an incompatible release.

## Adding or changing a source module

1. Add/edit the file under `Core/`, `UI/` or `Features/`.
2. Add it to the correct bundle and position in `scripts/build-config.js` (`BUNDLES`). `ALLOWED_BUNDLES` stays the exact four-path allow-list.
3. Respect load order: `Layers`, `Compatibility`, `Contracts`, `Health`, `Activity-Log`, `Branding`, `Control-State`, `Storage`, `Puppeteer-Core`, `Puppet-Core`, `Transport`, `Bond-Engine`; runtime-2 adds Session, UI and features; runtime-3 adds Speech Rules, Speech executor/control, Words, Text-Overlay shared/executor/controls.
4. If the module exposes a shared global API, add or update its contract in `Core/Contracts.js`.
5. Run `npm run build:bundles`, `npm test`, and check `git diff --exit-code -- dist`.
6. Never use one module twice in the same bundle; the builder rejects duplicates, missing modules, unsafe paths and stale `dist/` files.

## Adding a bundle

The loader deliberately uses a hardcoded allow-list so a compromised manifest cannot redirect execution to an arbitrary URL. A new bundle requires changes in both places in the same release:

1. `ALLOWED_BUNDLES` and `BUNDLES` in `scripts/build-config.js`.
2. `ALLOWED_BUNDLES` in `Puppet-Client.user.js`.
3. Loader/version logic if new execution ordering is required.
4. `Tests/Build.test.js` and `Tests/Loader.test.js` expectations.
5. Build, test and verify hashes. `npm test` fails if the two allow-lists drift.

Prefer adding modules to an existing bundle unless a separate load boundary is truly required.

## Changing the manifest format

1. Update `MANIFEST_VERSION` in both the loader and `scripts/build-config.js`.
2. Update `validateManifest` in both places with strict checks for required, optional, unexpected and duplicate fields.
3. Decide whether old loaders must remain supported. If not, raise `minLoaderVersion` and provide a clear update message.
4. Add tests for valid, missing, unexpected, duplicate and incompatible manifests before merging.
5. Update `Documentation/UPDATE-ARCHITECTURE.md` and this guide.

## Maintaining module contracts

- Contract definitions are in `Core/Contracts.js`; the documentation table is in `Documentation/FEATURE-DEPENDENCIES.md`.
- A required method that is removed or renamed is a contract failure reported by `PuppetClientHealth.report()` with the module and missing member.
- When changing an internal API, update all consumers in the same stage, keep compatibility wrappers where an older caller must still work, and add a regression test.
- Never replace a missing method with a fake success. Fail closed or report degraded.
- `validateInstance("PuppetClientStorage", store)` checks the account-store instance.

## Game and Mod SDK compatibility

- Use `PuppetClientCompat.probe()` to inspect required and optional capabilities.
- Use `PuppetClientCompat.safeCall()` for checked calls to external functions.
- Use `PuppetClientCompat.registerHook(owner, functionName, priority, handler)` for SDK hooks. It rejects duplicate owner/function registrations, wraps callback failures so the game's `next(args)` still runs, and exposes `dispose()`.
- Use `PuppetClientCompat.waitForElement(selector, { timeoutMs })` for a bounded DOM wait; it starts one observer and disconnects on resolution or timeout.
- Feature modules use the composers, which catch install errors and record `active`, `failed` or `stopped`. Optional failures are degraded; essential startup failures make health not ready.
- Do not guess capabilities purely from a game version. Probe actual functions/objects.

## Storage migrations

- `Core/Storage.js` owns schema migration and account validation.
- Migrations must be additive, versioned, deterministic, idempotent and tested with realistic fixtures in `Tests/Migration.test.js`.
- Preserve unknown fields when the schema version is supported. Reject a newer schema without writing or resetting it.
- Before writing migrated data, validate the result. Keep the original record for rollback if synchronisation fails or read-back does not match.
- Never clear a whole account because one optional field is missing.

## Protocol changes

- `PUPPET/1` message version 1 is the current protocol. `Core/Transport.js` exposes `supportedProtocols`, `supportedVersions`, `isCompatible()` and accepted/rejected/malformed counters.
- Unsupported protocol names or message versions are ignored and counted; unknown commands are rejected, not treated as success.
- Sender identity always comes from the game envelope (`ChatRoomMessage.Sender` or `ServerAccountBeep.MemberNumber`); packet-body `from`/`sender` claims are removed.
- A future wire change must define compatibility ranges, negotiation or explicit rejection, update `Transport`, `Puppet-Core`, `Puppeteer-Core`, `Session`, and add old/new combination tests. Do not silently reinterpret an old packet as a new command. Authorization stays enforced from verified relationship state.

## Diagnostics

Call `PuppetClientHealth.report()` or `PuppetClientHealth.format()` in the browser console. The loader also exposes `window.__PUPPET_CLIENT_REMOTE_LOADER__` with `status`, `loaderVersion`, `version`/`activeVersion`, `buildId`, `commit`, `failureCategory` and `error`. The loader writes one concise `Puppet Client health:` summary; `logSummary()` avoids repeating an unchanged summary.

Failure categories: `network`, `manifest`, `incompatible-loader`, `incompatible-runtime`, `protocol`, `integrity`, `execution`, `initialisation`.

## Rollback

Puppet Client does not auto-rollback to an unverified cache. To roll back, use the release procedure in `Documentation/RELEASE-PROCEDURE.md`: revert the bad commit or publish a corrective build on `main`. Users pick it up on the next page load without reinstalling the userscript. Account data is never erased by a rollback.
