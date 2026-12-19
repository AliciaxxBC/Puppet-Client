# Update-resilience audit baseline

Recorded before any update-resilience change.

## Baseline identity

- Branch: `main`
- Commit: `9d83ed45ecd70561265038bb51cc9cb13bfed449`
- Working branch: `update-resilience`
- Application version: `0.17.0`
- Loader version: `0.15.0` (userscript `@version` is `0.17.0`)
- Manifest format version: `1`
- Manifest build ID: `e5e0a409e44067d1`
- Minimum loader version: `0.10.1`
- Protocol: `PUPPET/1`, message version `1`
- Storage schema: `3`
- Mod SDK registration identity: `PuppetClient`, registration version `1.31.0`

## Published bundle baseline

| Order | Bundle | Bytes | SHA-256 |
|---|---|---:|---|
| 1 | `dist/Puppet-Client.bootstrap.js` | 10984 | `ab51c1c2cfebf91c7b6940a8c556c0e41b0c314adc575fc906d697f6bc3d81fb` |
| 2 | `dist/Puppet-Client.runtime-1.js` | 1532261 | `f32a43a448d4b27befb78b2e21d729b2343f4bf54b3fe899fa1e61c7832b71c9` |
| 3 | `dist/Puppet-Client.runtime-2.js` | 231398 | `2490fa58a935fba81a269b7958d136fd0d037fc3ca9f8022f1be937b9d5560d9` |
| 4 | `dist/Puppet-Client.runtime-3.js` | 238736 | `2d6393ef67937c06d5dd81be6c817b8341885a49c8e679df2b0a7ea1502d05d1` |

## Baseline commands

- `npm run build:bundles`: pass, four bundles and manifest generated.
- `git diff --exit-code -- dist`: pass, committed output matches source.
- `npm test`: 163 tests, 163 pass, 0 fail (17 test files).

## Existing architecture (from source)

1. **Startup:** `Puppet-Client.user.js` runs at `document-end`, waits for `document.body`, and keeps a page-global guard `__PUPPET_CLIENT_REMOTE_LOADER__`.
2. **Commit resolution:** It requests the GitHub API `main` ref. If that fails it falls back to cache-busted `main` raw URLs.
3. **Manifest:** It downloads `dist/manifest.json` from the pinned commit, rejects HTML/invalid JSON, validates version, channel, build ID, minimum loader version, exact four allowed bundle paths, order, byte size and SHA-256.
4. **Atomic load:** It downloads all four bundles, verifies UTF-8 byte size, minimum source length, IIFE wrapper and SHA-256 before executing any bundle.
5. **Execution:** Bootstrap first, then Mod SDK registration checks, then runtime-1/2/3 in order through CSP nonce inline, Blob or external script.
6. **Readiness:** After load it checks key globals, starts the pre-login runtime monitor, waits for `Player.MemberNumber`, `ServerSend`, `ChatRoomMessage`, core globals and Mod SDK, then attaches the account runtime.
7. **Duplicate guard:** The loader global prevents a second loader. The runtime global stops a previous runtime before creating a new one.
8. **Errors:** Bounded three-attempt startup retries are only used before any bundle executes. A visor badge reports the final error.
9. **Build:** `scripts/build-bundles.js` has its own hardcoded bundle/module map, version from `package.json`, fixed minimum loader version, build ID from bundle hashes, and writes the four bundles and manifest. CI rebuilds and checks `dist` is unchanged.
10. **Storage:** `Player.ExtensionSettings.PuppetClient`, schema 3, additive migration from schema 1/2, unknown top-level fields are cloned and kept, write read-back verification with three attempts and rollback. A future schema version is rejected without overwriting.
11. **Protocol:** `PUPPET/1` with envelope sender identity, hidden room and account-beep routes, a 900-character beep limit, message IDs, duplicate-message suppression in Session and journal acknowledgements.
12. **Game/SDK access:** Code calls game globals directly (`ServerSend`, `ChatRoomMessage`, `ServerPlayerExtensionSettingsSync`, DOM input/chat elements) and hooks through `PuppetClientModSDK.api.hookFunction`. Transport installs hooks once and keeps removers.
13. **Lifecycle:** Feature modules register with Puppeteer/Puppet feature composers, which catch install errors and run cleanup on stop. Loader disconnects account runtime on page hide, logout or account switch.
14. **Tests:** Node built-in tests with VM mocks. Loader tests execute the real userscript against mocked fetch/DOM/crypto. GUI tests use VM DOM mocks. No real Bondage Club live tests exist.

## Identified weaknesses

- The loader allow-list, build module map and manifest metadata are maintained separately. A drift is only caught by tests that hardcode the expected paths and version.
- Loader validation does not check optional runtime-contract/protocol metadata, and failure state uses free-text messages instead of structured categories.
- No central capability detection or compatibility boundary. Modules access game/SDK globals directly.
- No health report that distinguishes "bundles downloaded" from "components initialised".
- Startup aborts the whole account runtime if any local feature module fails to install.
- Build script does not reject duplicate or missing source modules, stale extra bundles, or an invalid manifest configuration before writing output.
- Storage has no explicit migration backup or test suite for unknown fields, newer schemas, repeated interrupted writes and preservation of every section.
- Protocol compatibility has no explicit documented policy or adversarial test suite for old/new combinations and malformed/delayed/duplicate packets.
- Feature dependency inventory and regression tests are incomplete for update-resilience failure modes.
- Previous documentation has stale version references (for example loader v0.14.0/storage schema 2) in places.

## Known baseline limitations

- Real Bondage Club login, live room/beep delivery and server ExtensionSettings sync are not tested in this environment.
- Browser layout inside live Bondage Club is not tested.
- BCX/Divine coexistence is not tested.
- Client-side safety checks can be bypassed by a user who controls their own browser.
- GitHub ref lookup can fall back to `main`; integrity still relies on manifest hashes from that fetched manifest, not a pinned commit in that fallback.
