# Update resilience architecture

This document defines how Puppet Client detects, contains, diagnoses and recovers from changes in Puppet Client, Bondage Club, the Mod SDK, browser behaviour and integrations. It does not claim that future external changes cannot affect the client.

## Ten compatibility boundaries

1. **Loader compatibility** — `Puppet-Client.user.js` loads and validates an application release before any application code runs.
2. **Build compatibility** — source modules, generated bundles, `dist/manifest.json`, `package.json` version and metadata agree.
3. **Runtime contract compatibility** — internal modules validate the public interfaces they need from each other.
4. **Game API compatibility** — external game functions, globals and DOM are accessed through checked capabilities.
5. **Mod SDK compatibility** — hook registration is owned, checked and removable.
6. **Persistence compatibility** — older schemas migrate additively; newer unsupported schemas fail safely without overwriting.
7. **Protocol compatibility** — `PUPPET/1` validates protocol, message version, sender identity, duplicates and authorization.
8. **Feature isolation** — a missing optional capability or failed optional feature can degrades one feature without taking down unrelated features.
9. **UI compatibility** — DOM access uses checked lookups and bounded observation; missing game DOM is reported, not assumed.
10. **Deployment compatibility** — CI rebuilds `dist`, checks no diff, runs tests, and the loader verifies the published manifest and bundles for one commit.

## Distinct version concepts

| Concept | Current value | Owner | Purpose |
|---|---|---|---|
| Loader version | `0.16.0` | `Puppet-Client.user.js` | Capabilities of the installed userscript. |
| Userscript package version | `package.json` version | `Puppet-Client.user.js` header | Userscript manager update detection. |
| Application version | `package.json` version | manifest `version` | Published application release. |
| Manifest format version | `1` | loader + builder | JSON shape understood by the loader. |
| Runtime contract version | `1` | builder + loader + health | Internal module contract generation. |
| Protocol version | `PUPPET/1`, message version `1` | Transport, Puppet Core, Puppeteer Core, Session | Wire compatibility between accounts. |
| Persistence schema | `3` | Storage | Account record schema. |

An application release does not change the loader version. A loader update is only required when the manifest's `minLoaderVersion` exceeds the installed loader, or when the loader needs a new capability. A protocol bump is independent of an application version bump.

## Loader contract

Before execution the loader:

1. Resolves the `main` commit (or falls back to cache-busted `main` when the GitHub ref API is unavailable).
2. Downloads and validates the manifest from that ref.
3. Validates format version, channel, application version, build ID, minimum loader version, optional runtime contract and protocol version, and the exact four-bundle allow-list with order, sizes and hashes.
4. Downloads all four bundles from the same ref.
5. Verifies UTF-8 byte length, minimum source size, absence of HTML, IIFE wrapper and SHA-256 for every bundle.
6. Only after all four pass does it execute bootstrap, verify Mod SDK registration, then execute runtime bundles in order.
7. It records structured failure categories (`network`, `manifest`, `incompatible-loader`, `incompatible-runtime`, `integrity`, `execution`, `initialisation`) in `__PUPPET_CLIENT_REMOTE_LOADER__`.
8. It does not execute a partial or mixed-commit release. It does not silently fall back to an unverified cached release.

The allow-list remains hardcoded in the loader for security. The build tests verify the builder configuration and committed manifest agree with it, so drift fails CI instead of weakening the loader.

## Runtime contract and capability layer

`Core/Compatibility.js` owns:

- capability records (`available`, `missing`, `type`, `required`, `detail`);
- checked game/SDK accessors;
- owned hook registration with duplicate protection, wrapped callbacks and cleanup;
- feature status reporting (`available`, `initialising`, `active`, `degraded`, `unsupported`, `failed`, `stopped`);
- bounded DOM lookup/wait helpers.

`Core/Contracts.js` validates internal module interfaces and returns structured failures naming the module and missing member. It fails closed for required methods.

`Core/Health.js` collects startup and runtime health: installed/latest loader version, application version, build ID, manifest/runtime contract/protocol versions, SDK registration, module presence, storage schema/migration, capability state, feature states, and degraded/failed items. It exposes `PuppetClientHealth.report()` and `PuppetClientHealth.format()` and emits one concise console summary. It never includes account member numbers, messages or private data.

## Feature isolation

Puppet and Puppeteer feature composers catch and report module install failures. Essential startup globals are checked by the loader. An optional feature failure is reported as degraded and must not throw away the rest of the account runtime. A feature whose essential capability is unavailable reports `unsupported` or `degraded`, never `active`.

## Persistence and migration

`Core/Storage.js` keeps the canonical `Player.ExtensionSettings.PuppetClient` store. Migrations are additive, versioned and repeat-safe. Before a migration write, the store validates the migrated result and retains the original data for rollback if the synchronised write fails. Unknown fields from newer releases are preserved when the schema is still supported. A schema newer than this release rejects loading and leaves data untouched. Unsupported or malformed records never trigger a blanket reset.

## Protocol compatibility

`PUPPET/1` message version 1 remains the supported wire protocol. Unknown protocol names or message versions are ignored and counted, never reinterpreted as another command. Authorization still comes from verified relationship state, not packet claims. Compatible old/new application releases using `PUPPET/1` version 1 remain interoperable. A future protocol change must define supported version ranges, negotiates or rejects explicitly, and ships tests for old/new combinations.

## Failure taxonomy

- **No network** — fetch retry exhaustion; startup stops with a network error.
- **No valid release** — HTTP error, missing manifest, invalid JSON or HTML instead of JSON.
- **Incompatible loader** — manifest requires a newer loader.
- **Invalid manifest** — unexpected format, bundle list, paths, order, sizes or hashes.
- **Bundle integrity failure** — size, wrapper, HTML or SHA-256 mismatch.
- **Execution failure** — CSP or script execution error before runtime start.
- **Runtime initialisation failure** — required runtime global or health check missing after load.

## Recovery route

The loader gives a clear startup badge and records the failed version/build and reason category. A page reload retries the latest release. The client does not retry forever, does not re-execute a broken bundle in the same page session, and does not erase account data. Recovery to a known-good release is a controlled repository action: revert or publish a corrective commit on `main`; users then pick it up on reload without reinstalling the userscript. No automatic branch rollback is performed by the client.
