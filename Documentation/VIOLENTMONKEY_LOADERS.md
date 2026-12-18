# Puppet Client userscript loader

## Installation

Install the one userscript:

`https://raw.githubusercontent.com/AliciaxxBC/Puppet-Client/main/Puppet-Client.user.js`

Disable the earlier separate Lucy DOM and Lucy SUB userscripts first. Puppet Client uses `@grant none`, `@run-at document-end`, and no `@require` metadata. The Mod SDK v1.2.0 distribution is vendored at `Core/Vendor-Mod-SDK.js` with its MIT notice and is loaded into the page context before the Puppet Client registration module.

## Startup sequence

1. Wait until `document.body` exists.
2. Resolve the current `main` commit and load `Core/Vendor-Mod-SDK.js`.
3. Load `Core/Mod-SDK.js`; register `PuppetClient` and verify it appears in `bcModSdk.getModsInfo()`.
4. Download and execute the remaining source modules sequentially.
5. The Puppeteer core creates the minimised panel before account login.
6. Once game/account globals are available, the session and transports connect.
7. The profile button uses the live `DialogMenuButton` array and BC coordinate grid; it is added after Divine/BCX build hooks and its click is handled after BCX's dispatcher.

The loader logs each stage with the `[Puppet Client]` prefix. A fatal error produces a console report and a dismissible on-screen badge. Missing runtime globals are logged by name.

## Source execution and CSP

The loader tries nonce-authorised inline execution, then Blob-backed script execution, then a cache-busted raw GitHub script URL. Source fetches need page `connect-src` to allow the GitHub API and raw GitHub; execution needs the nonce, `blob:`, or the raw GitHub origin allowed by `script-src`. A strict page CSP blocking all those paths cannot be bypassed by a page-injected userscript.

Tampermonkey/Violentmonkey use the same `@grant none` page-context design. `@inject-into page` is also present for Violentmonkey.
