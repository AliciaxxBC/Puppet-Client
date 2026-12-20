# Timed Blindness

Timed Blindness is an optional extension of the existing **Blindness** control. It does not add a separate control card, does not replace normal Black or Blur blindness, and does not create a second blindness overlay. Without a timer, Black and Blur behave exactly as before (indefinite until changed or removed).

## Workflow

1. Apply **Black** and/or **Blur** in the existing Blindness workspace.
2. In the compact **Timed Blindness** section, enable the timer, choose a duration and appearance, then press **Apply Timer**.
3. The timer starts only when the Puppet accepts and activates the timer payload. Configuring fields, selecting presets or changing the preview never sends a command and never starts a countdown.
4. While a timer is active, the Puppeteer can adjust it with **+30 seconds**, **+1 minute**, **-30 seconds** or a custom adjustment without removing blindness. Each adjustment is a validated `blindness.set` command; the Puppet computes the new deadline and returns a new timer ID/revision while keeping the visual state. Use **Set new duration** to replace an active timer with the configured duration; switching Black/Blur reuses the attached timer operation ID so its deadline is preserved.
5. **Remove Timer** (or turning the timer toggle off while a timer is attached) sends a visual-blindness payload with `timer: null`. Blindness remains active indefinitely; only the timer is cancelled.
6. Removing blindness manually sends visual blindness off and cancels the timer. Safeword, release, tether termination, Dom block cleanup and one-sided reconciliation clear both through the existing `resetPuppetControls`/reset path.

The Puppeteer workspace shows honest states: **Configuring**, **Sending/Awaiting confirmation**, **Updating**, **Active**, **Expired**, **Cancelled**, **Failed** and **Puppet disconnected**. The countdown is anchored to the Puppet-confirmed `remainingMs` and ticks once per second locally without sending network messages. When it reaches zero the client sends one read-only `blindness.get` probe for authoritative catch-up. The Puppeteer never enforces expiry.

## Duration and validation

`Features/Blindness-Timer.js` is loaded in `runtime-2` before the Blindness executor and before the deferred UI bundle. It provides:

- Duration limits: minimum **1 second**, maximum **24 hours**, default **5 minutes**; `validateDuration` rejects negative, zero, NaN, Infinity, strings and out-of-range values.
- Built-in presets: **Minimal**, **Classic**, **Bold**, **Elegant**. Built-in presets have canonical styles and ignore client-supplied style overrides.
- **Custom** appearance: six-digit hex text colour, font size **14–72 px** whole numbers, nine placements (`top-left`, `top-centre`, `top-right`, `middle-left`, `centre`, `middle-right`, `bottom-left`, `bottom-centre`, `bottom-right`), optional backing and outline/shadow.
- Readability guard: the colour's relative luminance must be at least **0.18**, which gives WCAG-AA-level contrast against pure black. Dark colours that would be unreadable over Black blindness are rejected; UI colour changes revert and show an error.
- `sanitiseTimer` for lenient reads of saved records and `formatCountdown` (`mm:ss` under an hour, `h:mm:ss` above).
- Timer operation IDs matching `^[A-Za-z0-9._:-]{1,120}$`.

The UI provides duration buttons **30s / 1m / 5m / 10m / 30m**, a custom seconds input, a compact live preview (showing a sample `duration - 1s` countdown), an expandable custom appearance area, and saved named appearance presets (up to 12, 24-character names). Appearance preferences are stored in the existing per-Puppet control settings under `timerPrefs`, separate from active timer state and remaining duration. Preview changes never send commands or alter active blindness.

## Protocol and payload

Timed Blindness uses the existing `blindness.set` command, control ID `blindness`, requested/imposed records, revisions, operation IDs and journal/acknowledgement flow. The payload extends the existing visual payload with:

```json
{
  "blurEnabled": true,
  "blackoutEnabled": false,
  "blurCoverage": "room",
  "blackoutCoverage": "room",
  "blurStrength": 50,
  "blackoutOpacity": 100,
  "timer": {
    "enabled": true,
    "id": "tb-...",
    "durationMs": 300000,
    "preset": "classic"
  },
  "timerState": {
    "status": "active",
    "timerId": "tb-...",
    "sessionId": "bs-...",
    "durationMs": 300000,
    "startedAt": 1700000000000,
    "deadlineAt": 1700000300000,
    "controlRevision": 1
  }
}
```

- `timer` contains the validated operation ID, duration, preset and single style record. Built-in presets send only the canonical preset reference; custom sends its validated style.
- `timerState` is written by the Puppet executor; it stores only the reference/expiry state (including `remainingMs` in responses/presence), never a per-second countdown and never duplicate style data.
- Timer adjustments use the same `blindness.set` command with a signed `timer.adjustMs` and the active timer id. The Puppet computes the new deadline (clamped to 1 s–24 h), replaces the timer id safely and acknowledges a new revision. `blindness.get` is read-only, relationship-authorized and expires overdue timers before replying; it fails closed when verified storage/control context is unavailable.
- The executor mutates the mutable `context.controlPayload` supplied by `Puppet-Core`, so the imposed record is persisted atomically before the `ok` response. Rollback after persistence failure replays the previous record in restore mode, preserving its deadline.
- The response `result` includes the current `timer` and `timerState`; the Puppet also publishes `blindnessTimer` in its existing presence metadata. Puppet expiry triggers a presence announcement, and the Puppeteer automatically requests an authoritative `controlState.get` snapshot when it receives `blindnessTimer.status === "expired"`.

## Authoritative expiry and clock handling

The Puppet is the sole authority for expiry:

- On accepting a new timer the Puppet starts a local timer operation with `deadlineAt = Date.now() + durationMs` for persistence and a monotonic `performance.now()` deadline for the live session where supported.
- A single timeout and a once-per-second display interval are scheduled from the remaining deadline (never a decrementing counter, never per-frame). Both recompute remaining time; timeout callbacks reschedule if remaining time is positive (throttled tabs) and expiry checks timer object identity, timer ID and session ID before acting.
- The DOM countdown (`#pc-blindness-timer`, `z-index = BLINDNESS + 1`, `pointer-events: none`) is rendered above the existing `#pc-blindness-blur`/`#pc-blindness-blackout` layers and below Words, Watermark, menu, Text Overlay and popups. Visual display and expiry are separate: if the overlay fails to mount/render, the timeout still expires blindness.
- Expiry happens exactly once. It removes only its own timer/blindness layers, sets local visual state off, advances the imposed record to a disabled tombstone revision (`timer-expire-...` operation ID) with `payload.timer=null`, visual flags false and `timerState.status="expired"`, appends control history (`action: "clear"`), updates the applied-control set and announces the new status. If persistence fails, local removal still happens and the active persisted record is retried on next restore using its elapsed deadline.
- Reload/reconnect recovery reads the persisted `timerState`/`timer`; it computes remaining time from `deadlineAt` (falling back to `startedAt + durationMs`). Remaining time greater than the configured duration is clamped to the duration; elapsed or invalid/missing deadlines (including an enabled record with an expired timer state) fail closed by immediately removing blindness and writing a disabled tombstone. A page refresh therefore resumes the remaining time and never restarts the original duration.
- In-session countdown and expiry use the earlier of the monotonic deadline and the persisted wall-clock deadline, so a suspended/throttled tab or wall-clock change cannot leave blindness stuck past its deadline. Ticks over an overdue deadline and the read-only `blindness.get` probe also expire overdue timers and persist the disabled tombstone. Across reloads the wall-clock deadline is authoritative; forward clock changes can expire early and backward changes are clamped to at most the configured duration. Active presence with a newer control revision is accepted even when it carries a new timer id; older/equal-revision stale presence is still rejected. Clock skew between Puppeteer and Puppet does not affect Puppet expiry; Puppet-side status displays may show an approximate remaining time.

## Session, revision and idempotency safety

- Each continuous visual blindness session gets a `sessionId` (`bs-...`). A new session gets a new ID; Black/Blur switches keep the current session ID and timer ID/deadline.
- Updates/restarts use a new timer ID. Same timer ID on an active session preserves its deadline; ended/expired/cancelled timer IDs are tracked in a bounded 32-entry set and checked against the persisted tombstone, so they cannot start a new countdown.
- Repeated request delivery is handled by Puppet request cache/in-flight deduplication; repeated `operationId` at the same revision returns the saved payload with `duplicate: true` without re-running the handler. Stale revisions and conflicting same-revision operations are rejected by `Puppet-Core`.
- An expiry tombstone advances the control revision. The Puppeteer presence trigger fetches the authoritative snapshot and merges it into the requested record; a delayed command at the tombstone revision is rejected, so blindness cannot be regained by a late timer update. New user actions use a newer revision and a fresh timer ID.
- On release/Safeword/tether end, `resetPuppetControls` replays the default disabled blindness payload through restore mode (which clears schedules/overlays and marks the timer cancelled/cleared) before the existing session cleanup removes the stored records. A stale timer callback cannot fire because schedules are cleared and expiry checks identity/session.

## Interactions

- **Manual removal**: cancels the timer and removes blindness; timer state is recorded as cancelled where still persisted.
- **Timer cancellation**: removes only the timer; blindness stays active indefinitely and its timer state is recorded as cancelled.
- **Safeword / emergency release / tether termination / Dom block**: existing emergency reset clears both blindness and timer immediately; no timer work delays the reset path.
- **Text Overlay / Watermark / other controls**: expiry only updates the `blindness` record and its own DOM elements; other records and DOM layers are untouched. Tests compose the real Text Overlay and Watermark executors alongside Blindness and verify coexistence.
- **Speech Controls / Luck / Sedate / Type / Words / Transfer Control**: no protocol or UI changes; the full existing suites remain green and `Puppet-Core` changes are generic context/restore only.

## Adding a future appearance preset safely

1. Add the preset key/label/default style to `PRESETS` in `Features/Blindness-Timer.js`.
2. Add the key to `BUILT_IN_PRESETS` (and therefore `PRESET_NAMES` order). Keep the style within the existing validation limits and readable-luminance rule.
3. The UI appearance selector, preview, save/load and Puppet validation use `BUILT_IN_PRESETS`/`PRESET_NAMES`/`presetStyle`, so no executor protocol change is needed.
4. If the preset should have a distinct placement or rendering behaviour, keep rendering driven by the validated style fields in `Features/Executors/Blindness.js` and add coverage in `Tests/TimedBlindness.test.js`.
5. Rebuild bundles (`npm run build:bundles`) and run the full test suite.

## Known limitations

- Real Bondage Club two-account/browser UI/DOM/CSP/ExtensionSettings/BCX/live delivery and real browser timing are **not tested** in this environment. Evidence is Node VM/mocked tests and deterministic fake timers.
- Puppet-side countdown uses the browser's `setTimeout`/`setInterval`; heavily throttled or suspended tabs expire when the tab next runs its timer. The authoritative deadline remains persisted and is applied on reload/restore.
- Puppeteer display of remaining seconds is approximate because it derives from the Puppet's `deadlineAt` and the local clock; authoritative status comes from Puppet snapshots/presence.
- Corrupt saved timer state fails closed (removes associated blindness) rather than guessing a remaining duration.
