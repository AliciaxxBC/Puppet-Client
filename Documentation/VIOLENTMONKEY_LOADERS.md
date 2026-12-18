# Violentmonkey loader — one userscript

## Development build

Install this single userscript while testing the `reform` branch:

`https://raw.githubusercontent.com/AliciaxxBC/Puppet-Client/reform/Puppet-Client.user.js`

Disable/remove the earlier separate controller and Puppet userscripts first. The single installer has one pinned third-party dependency, Mod SDK 1.2.0. Internal source modules are downloaded with caching disabled from one resolved `reform` commit on every page load.

## Source execution order

1. `Core/Mod-SDK.js`
2. `Core/Puppeteer-Core.js`
3. `Core/Puppet-Core.js`
4. `Core/Transport.js`
5. `Core/Bond-Engine.js`
6. `UI/Bond-Dialogs.js`
7. `UI/Profile-Menu.js`
8. `Core/Puppeteer-Features.js`
9. `UI/Control-Panel.js`
10. `Core/Puppet-Features.js`
11–16. `Features/Executors/` — Luck, Sedate, Blindness, Type, Words and Text Overlay.
17–22. `Features/Controls/` — Luck, Sedate, Blindness, Type, Words and Text Overlay.

The loader downloads and validates the full list before executing any module.

## Profile button testing

The profile menu hook loads before account login. It uses the same BCX-compatible SDK hooks on every client. It adds a self-only button on the main Items/Permissions screen when a focused group is selected. It appends after the current menu array if a visible slot remains; otherwise it declines to add the button. It is intentionally absent on other characters and extended/item-specific submenus.

## Production channel

Do not install the production URL until Phase F has passed and the branch has been merged:

`https://raw.githubusercontent.com/AliciaxxBC/Puppet-Client/main/Puppet-Client.user.js`

The production loader will then resolve and fetch the newest `main) source set on every page load.

## CSP limitations

The loader tries nonce-authorised inline execution, then Blob-backed script execution, then a cache-busted raw GitHub script URL. Source fetches need page `connect-src` to allow GitHub API/raw sources; execution needs the nonce, `blob:`, or raw GitHub origin allowed by `script-src`. A strict page CSP blocking all options cannot be bypassed by an `@grant none` page-injected userscript.
