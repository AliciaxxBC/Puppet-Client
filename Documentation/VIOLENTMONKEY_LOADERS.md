# Violentmonkey installation — one userscript

## Development build

Install this single userscript:

`https://raw.githubusercontent.com/AliciaxxBC/Puppet-Client/reform/Puppet-Client.user.js`

The development installer is pinned to the `reform` branch. On every page load it resolves one commit SHA from the GitHub refs API, downloads and validates the entire source list from that commit with caching disabled, and only then executes modules sequentially. If ref lookup is unavailable, it uses cache-busted raw URLs on the same branch.

The userscript has one pinned third-party dependency:

`https://cdn.jsdelivr.net/npm/bondage-club-mod-sdk@1.2.0/dist/bcmodsdk.js`

No second addon userscript should be installed. Disable/remove the older separate loader scripts before testing this unified build; otherwise both old and new runtimes may be active together.

## Module order

1. `Core/Mod-SDK.js`
2. `Core/Controller-Core.js`
3. `Core/Listener-Core.js`
4. `Core/Transport.js`
5. `Core/Controller-Features.js`
6. `UI/Control-Panel.js`
7. `Core/Listener-Features.js`
8. `Features/Executors/Luck.js`
9. `Features/Executors/Sedate.js`
10. `Features/Executors/Blindness.js`
11. `Features/Executors/Type.js`
12. `Features/Executors/Words.js`
13. `Features/Executors/Text-Overlay.js`
14. `Features/Controls/Luck.js`
15. `Features/Controls/Sedate.js`
16. `Features/Controls/Blindness.js`
17. `Features/Controls/Type.js`
18. `Features/Controls/Words.js`
19. `Features/Controls/Text-Overlay.js`

## Runtime startup

The floating panel is built at document end, before login, and starts minimised. After login, the same local account starts both the UI/controller core and the local feature executor core. Both use the server-recognised account member number as their transport identity. The SDK registration is performed once before the loader waits for account login.

## Production channel

After all phases pass Manager and Breaker review and the final merge is completed, the production installer will be:

`https://raw.githubusercontent.com/AliciaxxBC/Puppet-Client/main/Puppet-Client.user.js`

The production loader will then resolve and fetch `main) on each page load. Do not use the development link as the production loader until Phase F is complete.

## CSP limitations

The loader tries nonce-authorised inline execution, then Blob-backed script execution, then a cache-busted raw GitHub script URL. Source fetches need page `connect-src` to allow GitHub API/raw sources; execution needs the nonce, `blob:`, or raw GitHub origin allowed by `script-src`. A strict page CSP blocking all options cannot be bypassed by an `@grant none` page-injected userscript.
