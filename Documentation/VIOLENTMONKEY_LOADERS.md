# Puppet Client permanent userscript loader

## Install once

Install or replace the single userscript:

`https://raw.githubusercontent.com/AliciaxxBC/Puppet-Client/main/Puppet-Client.user.js`

Use only one Puppet Client entry in Tampermonkey or Violentmonkey. Disable older separate controller or listener userscripts. Do not install individual source or bundle files.

After this one-time installation, new application releases on `main` load automatically. Users do not edit or reinstall the userscript for normal application changes.

## Loader contract

- One `.user.js` file, version `0.10.1` (loader code; application bundle version comes from `package.json`/manifest), `@grant none`, `@run-at document-end`, `@inject-into page`, `@noframes`.
- `@downloadURL` and `@updateURL` both target the main-branch installer. Userscript-manager metadata updates are separate from automatic application loading and are needed only if the bootstrap itself changes.
- No third-party `@require`; Mod SDK 1.2.0 is bundled and loaded first.
- Exactly one branch selector: `CHANNEL = "main"`.
- A page-session guard stops a duplicate loader or application from starting twice.

## Startup sequence

1. Wait for `document.body`.
2. Resolve the current `main` commit SHA from GitHub. If the lookup fails, use cache-busted `main` URLs with a unique stamp; the manifest hash check still rejects a mixed build.
3. Download `dist/manifest.json` from that commit and validate it:
   - manifest version, channel, application version and build identifier;
   - minimum compatible loader version (stops safely with an update message if older);
   - exactly the four allowed bundle paths in the required order. A manifest cannot redirect execution to an arbitrary URL;
   - positive byte sizes and SHA-256 hashes for every bundle.
4. Download all required bundles from the same commit with cache-busting query parameters, and verify byte size, minimum length, JavaScript format (no HTML error page), IIFE wrapper and SHA-256 before executing any code. Byte size and SHA-256 input use a real `new TextEncoder()` instance (v0.10.1 fix; earlier v0.10.0 called `.encode` on the constructor and failed with `encoder.encode is not a function`).
5. Execute the bootstrap bundle (Mod SDK, then Puppet Client registration). Verify `window.bcModSdk`, the registration API and the `PuppetClient` registered identity.
6. Execute the three runtime bundles in dependency order, then verify the central layer module, Tethering tab and panel exist.
7. Start the pre-login panel/runtime monitor. Account and room services attach after login when game globals are ready.

## Retry and failure handling

- Network requests retry up to three times with bounded exponential backoff (500 ms, 1000 ms, 2000 ms, capped at 4000 ms).
- Startup retries up to three times with the same bounded backoff while no source has executed.
- If loading still fails, no partial application is started and a dismissible startup error badge explains the reason. A later page load retries normally without reinstalling.
- A failed download, mismatched size/hash, HTML response, missing bundle, incompatible manifest or duplicate registration stops safely. The loader never falls back to an old incompatible build.

## Publishing and deployment

- `npm run build:bundles` writes the four bundles and `dist/manifest.json` from the same source in one run. The manifest contains the version, deterministic build ID, minimum loader version and per-bundle size/hash.
- GitHub Actions rebuilds `dist/` and runs `git diff --exit-code -- dist`. A mismatch fails CI before the commit is considered publishable.
- GitHub raw content for the pinned commit is the single hosting mechanism. The loader fetches the manifest and all bundles from that same resolved commit, so a later commit cannot create a mixed set. No second hosting system is used.
- To publish an application update: change source, run `npm run build:bundles`, commit source and regenerated `dist/` including `dist/manifest.json`, and push to `main`. Existing installations pick it up on the next page load.

## Content Security Policy

The loader tries nonce-authorised inline execution, then Blob-backed script execution, then a cache-busted raw GitHub script URL. Source fetches need page `connect-src` to permit `api.github.com` and `raw.githubusercontent.com`; execution needs an authorised nonce, `blob:`, or the raw GitHub origin under `script-src`. A strict CSP blocking all routes cannot be bypassed by a page-injected userscript.

Real-game boot remains NOT TESTED until exercised in Bondage Club.
