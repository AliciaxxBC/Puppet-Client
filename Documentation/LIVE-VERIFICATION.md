# Live Bondage Club verification record

Status: **NOT PERFORMED in this environment.**

## What was available

- Source repository and Node.js test runner.
- Mocked Bondage Club globals, Mod SDK hooks, DOM and multi-account transport in Node VM tests.
- Local build and bundle verification.
- Git push access to the working branch.

## What was not available

- A logged-in Bondage Club account, two simultaneous accounts, or access to an actual room.
- A userscript manager running the permanent userscript against the live game page.
- Interactive browser inspection of the live game UI, DOM timing, CSP behaviour, server ExtensionSettings sync, room/beep delivery, or BCX/Divine coexistence.

## Checks that remain required in the live game

Run these with two accounts on a supported Bondage Club domain after installing the single `Puppet-Client.user.js`:

1. Userscript starts on a supported domain; no duplicate loader or duplicate panel appears.
2. Mod SDK registers once as `PuppetClient`, and no conflict appears with other installed mods.
3. Panel opens before login and attaches after login.
4. Create a tether, transfer control, release, use Safeword, block/unblock Dom Client, and verify Block Tether Requests and Disable/Enable Tether Requests in their intended locations; confirm no Safemode control, indicator or notice appears anywhere.
5. Reload the page and reconnect both accounts; saved tethers, permissions, controls and journal recover.
6. Confirm `Player.ExtensionSettings.PuppetClient` loads and syncs through the server, and a schema-2 account migrates without losing settings.
7. Observe room hidden transport and account-beep fallback; check logs do not show private transport content in normal chat.
8. Apply each control (Luck, Blindness, Sedate, Type, Words, Speech Controls, Text Overlay, watermark) and verify the Puppet-side effect and cleanup.
9. Speech Controls: blocked words, replacement, shouting, limits and Forced Speech use the real game chat hook and chat input length.
10. Verify room-visible feedback appears once per rejected attempt with the Puppet's character name.
11. Check the game DOM for the panel, popup, overlays, watermark, chat input and logs at normal and narrow window sizes.
12. Check browser console for the single `Puppet Client health:` summary and confirm it reports READY after login without exposing private data.
13. Deliberately block or modify a game capability in a test account and confirm only the affected feature reports degraded/unsupported while unrelated features keep working.
14. Text Overlay: activate three independent messages with different text, sizes, colours and positions; edit one, remove another, reload/reconnect both accounts, and confirm no duplicate elements and the saved library still loads.
15. Watermark: move every slider, observe live value labels and preview changes (opacity, size, rotation, spacing, text, colour), resize the game window, apply and compare against the Puppet screen; reset to defaults.
16. Safemode removal/migration: load an account saved by an older client containing Safemode and Forced Speech permission fields; confirm unrelated settings, peers, block lists and logs survive, old fields are stripped, no Safemode chip/card/toggle/notice returns after reload or reconnect, and Safeword still releases immediately while Dom-blocked.
17. Speech replacement: test Chance 50%, 0% and 100% rules plus Every 2nd/3rd through real room chat and Forced Speech; retry a failed send and confirm the same text is produced.
18. Timed Blindness: apply Black and Blur with timers, use +30s/+1m/-30s/custom adjustments, confirm synchronized countdown, expiry removes both blindness and timer after Puppeteer disconnect, reload/reconnect does not restart expired timers, and Safeword/manual removal cleans up.
19. Orgasm Controller with two accounts: verify Orgasm Lock actually blocks natural orgasm in game and reports unsupported if APIs are absent; Forced Orgasm shows Completed only when an orgasm starts; Automatic Timer start/pause/resume/stop/interval changes create no duplicate events and survive reload without bursts; test both Ask Puppet Before Orgasm and Puppet Asks Puppeteer popups, denial, timeout, cancellation, stale decisions and reconnect; confirm Safeword is never blocked.
20. Position Controller with two accounts: confirm each of the six arm options and four leg options applies independently without changing the other selected component, All Fours clears both highlights and applies the combined pose, and leaving All Fours restores both selected components; confirm the second arm (`yoked`) + third leg (`kneel`) state with All Fours unselected; test unavailable/restrained positions and legacy stored `positionId` migration; enable Position Lock and verify the Kneel/stand menu and the other three manual pose pathways are blocked while locked; change a locked position and confirm atomic success or failure preserves the old pose and lock; trigger game-driven pose changes and confirm safe reconciliation or an honest temporarily-unavailable state; reload/reconnect and confirm only valid enabled locks restore while unlocked positions do not replay; trigger native Safeword while locked and confirm the lock is released, is not restored by reconciliation, and normal pose selection works; test untether, Dom block, transfer and account switch cleanup.
21. Startup logo and Control header: load the production bundles in the live game and confirm the real logo appears in the first minimised control before opening the panel, survives opening/closing, reload and reconnect, and falls back gracefully on image error; compare the compact Control fixed top area against the old layout at desktop, narrow, short and zoomed viewports, confirming no overlap, nested scrollbars or clipped navigation.
22. Forced Speech with two accounts: confirm the active verified Puppeteer can send without a permission checkbox, a non-tethered player or old Puppeteer after transfer/untether is rejected, and all message rules, Sedate block, operation IDs and acknowledgements still behave.

## Current implementation verification notes

- Safemode removal is covered by Node VM/mocked tests and source grep; source retains only documented legacy-field strip/prune compatibility lines and historical documentation references. No live-game check has been done.
- Forced Speech active-tether authorization, Block Tether Requests, request acceptance gates, Safeword and legacy migration are covered by Node VM/mocked tests only.
- Immediate minimised logo rendering is covered by DOM/build tests; live game image rendering is **NOT TESTED**.
- Compact Control header and Position workspace layout were rendered in a local headless-Chrome harness using source CSS/scripts (Control fixed top: 249.5 px -> 123.3 px desktop, 242.5 px -> 135.3 px at 504 px width; Position workspace no horizontal overflow at 570/504/360 px, required `yoked` + `kneel` highlights verified). This is not live Bondage Club.
- Compact Position Controller application and Position Lock use mocked Bondage Club pose APIs, Mod SDK hooks and transport; live game pose/lock/Safeword/BCX/LSCG behaviour is **NOT TESTED**.

## Honest reporting rule

Do not describe the Node VM tests, mocked SDK calls or headless-bundle checks as live Bondage Club tests. Record any future live result with the date, game domain, browser, userscript manager, account roles and exact pass/fail notes.
