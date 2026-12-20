# Independent QA / adversarial review — performance & Timed Blindness

Review mode: sequential specialist review (no parallel agent runtime was available). The reviewer role is separate from the implementing role; all findings below were rechecked against the actual branch source and tests, not just summaries.

## Scope reviewed

- Branch `performance-timed-blindness` from `main` (`5fa4d45c163dd019638a895b0217099744807092`).
- Stage 0 baseline and lifecycle documents, benchmark harness and results.
- Stage 1 deferred loader/bundle split and integrity checks.
- Stage 2 adaptive room reconciliation and hook lifecycle.
- Stage 3 preference write coalescing and critical-write ordering.
- Stage 4 Speech matching indexes, banded Levenshtein and bounded cache.
- Stage 5/6 Timed Blindness shared model, UI, `Puppet-Core` context/restore hooks, storage transition options and Blindness executor.
- Stage 7 integration tests, Puppeteer snapshot merge and Text Overlay/Watermark coexistence.

## Checks performed

- Full suite: `npm test` → **244 pass, 0 fail** (26 test files including `Tests/TimedBlindness.test.js` with 18 tests).
- Production build: `npm run build:bundles` succeeds; manifest byte sizes and SHA-256 hashes verified against generated bundles; no stale dist files.
- Benchmarks: `node scripts/benchmark.js all` re-run; Speech result hash remains `c57f65ac4462340058f0a81744bb3b50edb82dbfecade4f5b04a16f5a9de2330`.
- Reviewed failure paths: stale/conflicting revisions, duplicate operation replay, persistence failures/rollback, restore after elapsed/invalid deadlines, offline transport expiry, wrong/unauthorised sender, save/restore corruption, Safeword/reset, Text Overlay/Watermark coexistence, Timer UI preview/config sending no commands, dark-colour rejection, queued timer states.
- Reliability gate: sender authorisation, relationship ownership, revisions/idempotency, journal/acks, retry/backoff, reconnect triggers, multi-Puppet isolation and Safeword paths were not weakened. Storage gained two narrowly scoped restore/correction allowances; normal same-revision conflict rules remain strict and existing ControlState/ControlPersistence/ControlSync tests pass.

## Findings and resolutions

1. **Same-revision expiry persistence conflict (blocking, fixed).** `Core/Storage.js` rejects same-revision imposed changes; Puppet-side expiry initially tried to save a disabled tombstone at the same revision. Fixed by advancing the expiry tombstone to `revision + 1` with a bounded `timer-expire-…` operation ID. On restore, expired records similarly advance to a disabled tombstone; normal restore corrections use the narrow `allowRestoreState` option only with matching operation ID and enabled state.
2. **Delayed timer command regaining blindness after expiry (blocking, fixed).** Allowing a Puppeteer command to supersede an expired tombstone at the same revision could let a delayed command re-enable blindness. Removed that allowance: expired tombstones consume the next revision, same-revision delayed commands are rejected, Puppeteer automatically requests a fresh `controlState.get` snapshot on expiry presence, and the next user command uses a newer revision. UI request records merge the tombstone; a fresh timer ID is required.
3. **Old timer ID restart (fixed).** Added a bounded 32-entry used-timer-ID set plus persisted tombstone checks so an expired/cancelled timer ID cannot start a second countdown on a later visual change; fresh user timer actions generate new IDs.
4. **Corrupt enabled record with expired timer (fixed).** Restore now fails closed for an enabled visual record carrying `timerState.status === "expired"` even with no timer config.
5. **Queued timer removal status (fixed).** UI now distinguishes a pending cancel from a pending apply and shows an honest awaiting-confirmation status when delivery is queued.
6. **Puppeteer expired snapshot merge (verified).** Presence auto-sync plus `applyControlSnapshot` merges the tombstone revision and expired timer state; next request uses the newer revision.
7. **Restore/rollback deadline preservation (verified).** Persistence failure replay restores the previous timer deadline rather than restarting it; tests assert remaining countdown and original deadline.
8. **Text Overlay/Watermark coexistence (verified).** Real executors composed with Blindness retain their records/DOM across timer expiry; their controls remain usable.
9. **Performance gate (accepted with trade-off).** Required startup bytes rose from 623,004 (Stage 1) to 672,127 (final build) because Timed Blindness adds the shared timer model, executor logic and core persistence hooks to required bundles. Against the 2,048,349 baseline this is still a **-67.2%** reduction; parse median remained at the measurement floor and total bundle bytes grew only by the feature code. Speech hash and storage coalescing behaviour are unchanged within benchmark noise. The trade-off is justified by the required feature; it is reported rather than hidden.

## Residual risks / not verified

- No live Bondage Club two-account session, real browser DOM/CSP/Tampermonkey environment, real `ExtensionSettings`/beep/room delivery, BCX interaction, or real CPU/memory profile was available. Verification is Node VM with mocked transport/storage/timers.
- Browser timer throttling on suspended tabs can delay the visual countdown/expiry callback until the tab resumes; persisted deadlines and reload recovery handle this, and background throttling behaviour could not be browser-tested.
- Wall-clock changes across a reload can only be bounded/clamped (forward can expire early, backward is capped at duration); in-session monotonic time handles live clock changes where `performance.now()` exists.
- Timer colour readability uses a luminance threshold rather than full rendered-browser contrast measurement.

## QA decision

Approved for final documentation and merge, subject to the standard verification boundary (no live-game claim) and final post-merge manifest/bundle check on `main`.
