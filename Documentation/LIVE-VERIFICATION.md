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
4. Create a tether, transfer control, release, use Safeword and Safemode, and block/unblock Dom Client.
5. Reload the page and reconnect both accounts; saved tethers, permissions, controls and journal recover.
6. Confirm `Player.ExtensionSettings.PuppetClient` loads and syncs through the server, and a schema-2 account migrates without losing settings.
7. Observe room hidden transport and account-beep fallback; check logs do not show private transport content in normal chat.
8. Apply each control (Luck, Blindness, Sedate, Type, Words, Speech Controls, Text Overlay, watermark) and verify the Puppet-side effect and cleanup.
9. Speech Controls: blocked words, replacement, shouting, limits and Forced Speech use the real game chat hook and chat input length.
10. Verify room-visible feedback appears once per rejected attempt with the Puppet's character name.
11. Check the game DOM for the panel, popup, overlays, watermark, chat input and logs at normal and narrow window sizes.
12. Check browser console for the single `Puppet Client health:` summary and confirm it reports READY after login without exposing private data.
13. Deliberately block or modify a game capability in a test account and confirm only the affected feature reports degraded/unsupported while unrelated features keep working.

## Honest reporting rule

Do not describe the Node VM tests, mocked SDK calls or headless-bundle checks as live Bondage Club tests. Record any future live result with the date, game domain, browser, userscript manager, account roles and exact pass/fail notes.
