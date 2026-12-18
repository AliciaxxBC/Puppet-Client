# Puppet Client userscript loader

## Install

Install or update the single userscript:

`https://raw.githubusercontent.com/AliciaxxBC/Puppet-Client/main/Puppet-Client.user.js`

Replace the existing Puppet Client entry in Tampermonkey or Violentmonkey rather than installing a duplicate. Disable older separate controller or listener userscripts. Do not install individual source or bundle files.

## Installer contract

- One `.user.js` file, `@grant none`, `@run-at document-end`, `@inject-into page`, `@noframes`.
- No third-party `@require`; Mod SDK 1.2.0 is bundled and loaded first.
- Exactly one branch selector: `CHANNEL = "main"`. The loader resolves its current commit SHA every page load, then requests cache-busted files from that same commit.
- `@downloadURL` and `@updateURL` both target the main-branch installer.
- Pre-login panel creation is preserved. The network/account runtime starts only after the SDK and required game/account functions are available. Tethering is a tab inside the panel; there is no profile integration.

## Startup sequence

1. Wait until `document.body` exists.
2. Resolve the current `main` commit from GitHub.
3. Download and execute `dist/Puppet-Client.bootstrap.js` (bundled SDK, then Puppet Client SDK registration).
4. Verify `window.bcModSdk`, the Puppet Client registration API and the registered `PuppetClient` identity.
5. Download and execute the three runtime bundles sequentially in dependency order.
6. Confirm the Tethering tab and Puppet Client panel were created.
7. Start the adaptive account-readiness monitor; it connects storage, relationship session, transports and both local roles after login.

## Source layout and rebuild

Edit maintained source under `Core/`, `UI/` and `Features/`. After source changes, run `npm run build:bundles` to regenerate the four files under `dist/`. Run `npm test` for loader and bond-engine regression tests.

## Content Security Policy

The loader tries nonce-authorised inline execution, then Blob-backed script execution, then a cache-busted raw GitHub script URL. Source fetches need page `connect-src` to permit `api.github.com` and `raw.githubusercontent.com`; execution needs an authorised nonce, `blob:`, or the raw GitHub origin under `script-src`. A strict CSP blocking all routes cannot be bypassed by a page-injected userscript.

The loader emits `[Puppet Client]` diagnostics and displays a dismissible error badge on fatal bootstrap failures. Real-game boot remains NOT TESTED until exercised in Bondage Club.
