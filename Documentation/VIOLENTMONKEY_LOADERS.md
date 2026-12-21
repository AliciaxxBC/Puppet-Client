# Puppet Client permanent userscript loader

## Install once

## Stable loader

Install or replace the Stable userscript:

`https://raw.githubusercontent.com/AliciaxxBC/Puppet-Client/main/Puppet-Client.user.js`

Use only one Puppet Client entry in Tampermonkey or Violentmonkey. Disable older separate controller or listener userscripts. Do not install individual source or bundle files.

After this one-time installation, new application releases on `main` load automatically. Users do not edit or reinstall the userscript for normal application changes.

## Separate Development loader

Install the separate Development userscript from the Development repository:

`https://raw.githubusercontent.com/AliciaxxBC/Puppet-Client-DEV/main/Puppet-Client-DEV.user.js`

- Userscript name: **Puppet Client DEV**.
- `@namespace` and `@homepageURL`: `https://github.com/AliciaxxBC/Puppet-Client-DEV`.
- `@downloadURL` and `@updateURL`: `https://raw.githubusercontent.com/AliciaxxBC/Puppet-Client-DEV/main/Puppet-Client-DEV.user.js`.
- The loader fetches `dist/manifest.json` and all bundles only from `https://raw.githubusercontent.com/AliciaxxBC/Puppet-Client-DEV/main/` (pinned to the resolved `main` commit, with the same manifest, size and SHA-256 checks). It does not fetch code or assets from the Stable repository.
- Console messages use the `[Puppet Client DEV]` prefix. The startup error badge also says `Puppet Client DEV`.
- The Stable loader `Puppet-Client.user.js` is unchanged. Do not enable the Stable and DEV loaders together on the same page: both register the single `PuppetClient` Mod SDK identity. Disable one in the userscript manager before testing the other.

## Loader contract

- One `.user.js` file per loader (Stable `Puppet-Client.user.js`, Development `Puppet-Client-DEV.user.js`), loader version `0.18.0` (userscript `@version` `0.18.0` follows the application version); application bundle version comes from `package.json`/manifest.
- `@grant none`, `@run-at document-end`, `@inject-into page`, `@noframes`.
- `@downloadURL` and `@updateURL` both target the main-branch installer. Userscript-manager metadata updates are separate from automatic application loading and are needed only if the bootstrap itself changes.
- No third-party `@require`; Mod SDK 1.2.0 is bundled and loaded first.
- Exactly one branch selector: `CHANNEL = "main"`.
- A page-session guard stops a duplicate loader or application from starting twice.

## Startup sequence

1. Wait for `document.body`.
2. Resolve the current `main` commit SHA from GitHub. If the lookup fails, use cache-busted `main` URLs with a unique stamp; the manifest hash check still rejects a mixed build.
3. Download `dist/manifest.json` from that commit and validate it strictly:
   - manifest format version, channel, application version and build identifier;
   - minimum compatible loader version (stops safely with an update message if older);
   - optional runtime contract and protocol versions (rejected with clear incompatible-runtime/protocol diagnostics if unsupported);
   - exactly the four allowed bundle paths in the required order, with no unexpected fields and no duplicate bundle paths. A manifest cannot redirect execution to an arbitrary URL;
   - positive byte sizes and SHA-256 hashes for every bundle.
4. Download all required bundles from the same commit with cache-busting query parameters, and verify UTF-8 byte size, minimum length, no HTML, IIFE wrapper and SHA-256 before executing any code. Byte size and SHA-256 input use a real `new TextEncoder()` instance.
5. Execute the bootstrap bundle (Mod SDK, then Puppet Client registration). Verify `window.bcModSdk`, the registration API and the `PuppetClient` registered identity.
6. Execute the three runtime bundles in dependency order, then verify layers, Tethering tab, panel and the health report. Health must not report ready if an essential module, SDK registration, capability or UI mount is missing.
7. Start the pre-login panel/runtime monitor. Account and room services attach after login when game globals are ready; pre-login health does not require a logged-in `Player`.

## Retry and failure handling

- Network requests retry up to three times with bounded exponential backoff (500 ms, 1000 ms, 2000 ms, capped at 4000 ms); browser fetch requests use a bounded abort timeout when supported.
- Startup retries up to three times while no source has executed.
- Deterministic manifest/compatibility rejection is not retried.
- Failures record a structured category (`network`, `manifest`, `incompatible-loader`, `incompatible-runtime`, `protocol`, `integrity`, `execution`, `initialisation`) in `window.__PUPPET_CLIENT_REMOTE_LOADER__`.
- If loading fails, no partial application is started and a dismissible startup error badge explains the reason. A later page load retries normally without reinstalling.
- A failed download, mismatched size/hash, HTML response, missing bundle, incompatible manifest or duplicate registration stops safely. The loader never falls back to an old incompatible or unverified cached build.

## Publishing and deployment

- `npm run build:bundles` validates `scripts/build-config.js`, refuses stale files in `dist/`, writes the four bundles and `dist/manifest.json` atomically, and emits version, deterministic build ID, minimum loader version, runtime contract, protocol version and per-bundle size/hash.
- GitHub Actions rebuilds `dist/` and runs `git diff --exit-code -- dist`. A mismatch fails CI before the commit is considered publishable.
- GitHub raw content for the pinned commit is the single hosting mechanism. The loader fetches the manifest and all bundles from that same resolved commit, so a later commit cannot create a mixed set. No second hosting system is used.
- To publish an application update: change source, run `npm run build:bundles`, commit source and regenerated `dist/` including `dist/manifest.json`, and push to `main`. Existing installations pick it up on the next page load.
- Roll back with a revert or corrective release on `main`; see `Documentation/RELEASE-PROCEDURE.md`. Account data is never erased by a rollback.

## Content Security Policy

The loader tries nonce-authorised inline execution, then Blob-backed script execution, then a cache-busted raw GitHub script URL. Source fetches need page `connect-src` to permit `api.github.com` and `raw.githubusercontent.com`; execution needs an authorised nonce, `blob:`, or the raw GitHub origin under `script-src`. A strict CSP blocking all routes cannot be bypassed by a page-injected userscript.

## Diagnostics

In the browser console:

- `window.__PUPPET_CLIENT_REMOTE_LOADER__` — loader state, versions, build ID, failure category and error.
- `PuppetClientHealth.report()` / `PuppetClientHealth.format()` — privacy-safe component/capability/storage/feature report.

Real-game boot remains NOT TESTED until exercised in Bondage Club; see `Documentation/LIVE-VERIFICATION.md`.
