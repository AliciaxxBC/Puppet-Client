# Position Controller

Status: implementation complete on branch `feature/position-controller` (Stages 0–7). Live Bondage Club behaviour is **NOT TESTED** in this environment. All automated checks are Node VM mocks for Bondage Club, the Mod SDK, DOM, timers and transport. The full suite passes 345 tests across 34 files; manifest version 0.19.1 build `e6588522591d1717`. This document describes the verified game facts, the integration contract, supported positions, enforcement design, safety rules, limitations and the verification boundary.

## 1. Verified Bondage Club pose API (source research, 2026-12-20)

The current Bondage Club source (`gitgud.io/BondageProjects/Bondage-College`, `master`) uses `PoseSetActive`, not the deprecated `CharacterSetActivePose` alias:

```js
PoseSetActive(C, poseName, ForceChange = false, RefreshDialog = true)
```

Verified facts:

- `BondageClub/Scripts/Pose.js`: `PoseSetActive` applies `poseName` to `C.ActivePoseMapping` for its category, then calls `CharacterRefresh(C, false)`. `BodyFull` replaces the arm/leg mapping. `null` resets to base pose.
- `PoseSetActive` does **not** check availability. `PoseRefresh` resolves `C.PoseMapping` from the requested active pose and worn-item restrictions (`AllowActivePose`, `SetPose`). `C.PoseMapping` is the effective resolved pose; `C.ActivePoseMapping` is the requested mapping.
- `PoseAvailable(C, category, poseName)` checks `C.AllowedActivePoseMapping[category]`. It returns `true` when no item restricts that category.
- The `BodyFull` pose `AllFours` requires an additional check that `C.AllowedActivePose` includes `"AllFours"` (matching BCX's check).
- `PoseCanChangeUnaidedStatus(C, poseName)` returns `NEVER (0)`, `NEVER_WITHOUT_AID (1)`, `ALWAYS_WITH_STRUGGLE (2)` or `ALWAYS (3)`. `NEVER_WITHOUT_AID` also covers the room-owner `BlockChangePose` presence rule.
- Client-to-server sync: `ServerSend("ChatRoomCharacterPoseUpdate", { Pose: C.ActivePose })`, sent by BC only while `CurrentScreen === "ChatRoom"`.
- Server-to-client: `ChatRoomSyncPose` sets `character.ActivePose` and calls `CharacterRefresh`; character sync, room transitions and item changes also call `CharacterRefresh`.
- Verified selectable pose menu entries (`AllowMenu` / `AllowMenuTransient`):
  - `BodyUpper`: `BaseUpper`, `BackBoxTie`, `BackCuffs`, `BackElbowTouch`, `OverTheHead`, `Yoked`
  - `BodyLower`: `BaseLower`, `Kneel`, `KneelingSpread`, `LegsClosed`
  - `BodyFull`: `AllFours`

Non-menu pose types (`Spread`, `Hogtied`, `Suspension`, `TapedHands`) are item-set or game-forced poses. They are not exposed as direct tiles.

Application and sync rules:

1. Validate the selected position ID against the verified catalogue. Unknown IDs are rejected; `PoseSetActive` would reset the character for an unknown name.
2. Check `PoseAvailable` for each requested category. For `AllFours`, also require `Player.AllowedActivePose` to include `"AllFours"`.
3. Respect `PoseCanChangeUnaidedStatus` and the room-owner `BlockChangePose` rule; reject unavailable/restricted poses with an explicit reason.
4. Apply with `PoseSetActive(Player, poseName, false, false)` for arm/leg categories so the other category is preserved. Apply `AllFours` as a `BodyFull` pose.
5. Verify the resolved `Player.PoseMapping` matches the requested target before returning success. A filtered or failed pose never reports success.
6. Send `ServerSend("ChatRoomCharacterPoseUpdate", { Pose: Player.ActivePose })` once when in a chat room and the pose changed. Do not send repeated updates on rendering or reconciliation loops.

## 2. Supported positions

Bondage Club composes arm poses and leg/stance poses. The controller therefore exposes complete valid combinations from the six verified arm poses and four verified stance poses, plus the verified full-body pose: **25 selectable positions**.

Arm pose definitions:

| Key | Bondage Club pose | Tile label |
|---|---|---|
| `down` | `BaseUpper` | Arms Down |
| `yoked` | `Yoked` | Arms Spread (Yoked) |
| `up` | `OverTheHead` | Arms Up |
| `back` | `BackBoxTie` | Hands Behind Back |
| `elbows` | `BackElbowTouch` | Elbows Behind Back |
| `wrists` | `BackCuffs` | Wrists Behind Back |

Position catalogue:

| Group | Position ID | Upper pose | Lower / full pose |
|---|---|---|---|
| Standing (`BaseLower`) | `stand-down` | `BaseUpper` | `BaseLower` |
| Standing | `stand-yoked` | `Yoked` | `BaseLower` |
| Standing | `stand-up` | `OverTheHead` | `BaseLower` |
| Standing | `stand-back` | `BackBoxTie` | `BaseLower` |
| Standing | `stand-elbows` | `BackElbowTouch` | `BaseLower` |
| Standing | `stand-wrists` | `BackCuffs` | `BaseLower` |
| Standing, legs closed (`LegsClosed`) | `closed-down` | `BaseUpper` | `LegsClosed` |
| Standing, legs closed | `closed-yoked` | `Yoked` | `LegsClosed` |
| Standing, legs closed | `closed-up` | `OverTheHead` | `LegsClosed` |
| Standing, legs closed | `closed-back` | `BackBoxTie` | `LegsClosed` |
| Standing, legs closed | `closed-elbows` | `BackElbowTouch` | `LegsClosed` |
| Standing, legs closed | `closed-wrists` | `BackCuffs` | `LegsClosed` |
| Kneeling (`Kneel`) | `kneel-down` | `BaseUpper` | `Kneel` |
| Kneeling | `kneel-yoked` | `Yoked` | `Kneel` |
| Kneeling | `kneel-up` | `OverTheHead` | `Kneel` |
| Kneeling | `kneel-back` | `BackBoxTie` | `Kneel` |
| Kneeling | `kneel-elbows` | `BackElbowTouch` | `Kneel` |
| Kneeling | `kneel-wrists` | `BackCuffs` | `Kneel` |
| Kneeling, legs spread (`KneelingSpread`) | `kneelspread-down` | `BaseUpper` | `KneelingSpread` |
| Kneeling, legs spread | `kneelspread-yoked` | `Yoked` | `KneelingSpread` |
| Kneeling, legs spread | `kneelspread-up` | `OverTheHead` | `KneelingSpread` |
| Kneeling, legs spread | `kneelspread-back` | `BackBoxTie` | `KneelingSpread` |
| Kneeling, legs spread | `kneelspread-elbows` | `BackElbowTouch` | `KneelingSpread` |
| Kneeling, legs spread | `kneelspread-wrists` | `BackCuffs` | `KneelingSpread` |
| Full body | `allfours` | — | `AllFours` |

Excluded positions and why:

- `Spread` (`BodyLower`): valid BC pose type but not `AllowMenu`; used by item `SetPose`.
- `Hogtied` (`BodyFull`): no `AllowMenu`; item-set/forced pose.
- `Suspension` (`BodyAddon`): no `AllowMenu`; item-set pose.
- `TapedHands` (`BodyHands`): no `AllowMenu`; item-set pose.

If the Puppet's current effective pose does not match a catalogue position (for example an item-set pose), the snapshot reports the raw pose mapping and `positionId: null`; the UI shows an unlisted current pose rather than forcing or faking a catalogue tile.

## 3. How position selection works

The workspace is registered as `position-controller` in the existing Control catalogue (`Features/Controls/Position-Controller.js`, deferred `runtime-3`). The visual grid is generated from the shared verified catalogue (`Features/Position-Controller-Shared.js`, `runtime-2`), not from a UI-only list.

- Each tile is a large square button with an original SVG silhouette icon, readable label, tooltip/accessible name, selected state, disabled/unavailable state and pending state.
- Clicking a tile sends the persistent `positionController.set` command with `{ positionId, lockEnabled }` for the selected Puppet through the existing Control workspace and transport path. If Position Lock is active, `lockEnabled` remains `true`; if off, it remains `false`.
- The UI does not claim the Puppet changed position before a matching `ok` response. While in flight it shows **Sending Position** / **Awaiting Puppet Confirmation** and marks the requested tile as pending.
- Clicking the already-confirmed position sends no duplicate command. A duplicate operation ID/revision is handled by the existing Puppet command cache and returns the cached result without applying twice.
- Responses are matched by selected Puppet ID, request ID/correlation and command. Late replies from another Puppet or a previous selection are ignored.
- Disconnected, untethered, reconnecting, API-unavailable and busy states disable commands with a clear explanation. Availability from the Puppet snapshot greys out unavailable tiles with the game/restriction reason.
- On selection or workspace open, the UI may send one read-only `positionController.get`; it never sends saved settings or poses automatically.

## 4. How Position Lock is enforced on the Puppet

Position Lock is enforced locally by the Puppet executor (`Features/Executors/Position-Controller.js`). It is not a cosmetic UI toggle.

### Manual pose pathways

The executor installs owned Mod SDK hooks once at feature registration and gates them on the active lock. Verified manual Player pathways are blocked while locked:

1. `DialogSelfMenuMapping.Pose._ClickButton` — manual pose menu selection for the Player is stopped before `next(args)`.
2. `ChatRoomToggleKneel` — the Kneel/Stand top-menu action is stopped while locked.
3. `ChatRoomAttemptStandMinigameEnd` — a kneel/stand minigame completion cannot move the locked Player.
4. `ChatRoomKneelStandAssist` — assistance that targets the locked Player is stopped; other characters pass through.

The executor installs six owned hooks in total: these four manual pathways, `CharacterRefresh` for reconciliation, and `ChatRoomSafewordRevert` for native Safeword release.

`PoseSetActive` is **not** blanket-blocked because room sync, Safeword, dialog/NPC scripts, item transitions and other extensions legitimately call it.

### Native Safeword release

When Bondage Club runs its native Safeword flow, the `ChatRoomSafewordRevert` hook releases Position Lock immediately, writes a disabled lock tombstone at the next revision and suppresses reconciliation while the native restore runs. If tombstone persistence fails, the executor removes the old enabled record so a reload cannot restore the lock. `CharacterRefresh` cannot reapply the locked pose after a Safeword, and normal manual pose selection returns even if the game pose cannot be restored.

### Game-driven changes and reconciliation

`CharacterRefresh` is observed. When the Player's effective pose no longer matches the locked target after a legitimate game refresh, room sync or item change:

- If the locked position is still available, the executor reapplies it once through the internal authorised bypass, verifies the result and sends one pose sync update when in a chat room.
- If the locked position is unavailable (restraints/items/room restriction/missing API or support), the executor does **not** loop or fight the game. It enters an explicit `temporarily-unavailable` (or `failed`) state with a reason, reports that the lock cannot currently be maintained, and stops claiming the lock is active. It rechecks only on later game refresh events, with a reentrancy guard and no polling loop.
- Other extensions that call `PoseSetActive` directly are reconciled the same way (detected after refresh), rather than blocked at every call. This is a local-client limitation documented below.

### Locked-position changes are atomic

Changing position while locked uses one persistent control revision:

1. Validate the new catalogue position, availability and capabilities while the old lock remains installed and enforced.
2. Apply the new pose through the internal bypass with the lock still active; verify the effective `Player.PoseMapping`.
3. Replace the confirmed locked position only after successful application and verification.
4. If validation, application, verification, sync or persistence fails, restore/preserve the previous pose and the previous valid lock (or the previous unlocked pose), and return a clear error. A persistence failure restores the prior runtime configuration and pose for both unlocked and locked changes before returning `PERSISTENCE_FAILED`. Position Lock is never silently disabled and there is no unlocked window between positions.
5. Turning Position Lock off sends the same position with `lockEnabled: false`; this unlock path does not require reapplying an unavailable pose and immediately makes enforcement hooks inert/permits normal pose selection.

### Lock states

The UI and snapshots use explicit states: `disabled`, `enabling`, `awaiting-confirmation`, `active`, `updating`, `temporarily-unavailable`, `failed`, `disconnected`, `cancelled`.

- Puppet-confirmed enforcement states are `disabled`, `active`, `temporarily-unavailable` and `failed`.
- Puppet pending/connection states are shown by the Puppeteer UI: enabling, awaiting confirmation, updating, disconnected and cancelled.
- **Active** is shown only after the Puppet confirms that enforcement is installed and the locked position is currently valid. If enforcement hooks or pose APIs are missing, lock enablement is rejected with a clear capability error and never reported active.

## 5. Permissions and safety

Position Controller uses the existing `PUPPET/1` command and control-state architecture; it does not add a second transport or permission system.

- **Authorised Puppeteer only:** `Core/Puppet-Core.js` verifies `authorizePuppeteer` on receive and at execution. Persistent controls validate `Core/Control-State.js` `imposedRelationshipFor` (current parent, bond ID, not sealed, not Dom-blocked). The non-persistent `positionController.get` checks the same relationship in its handler and fails closed.
- **Revisions and replay protection:** persistent `set` and `clear` use monotonic control revisions and operation IDs. Stale revisions are rejected (`STALE_CONTROL_REVISION`), same-revision conflicts are rejected, and same-operation replays return the cached result without a second game application. Duplicate `(sender, requestId)` packets use the existing Puppet response cache/in-flight guard.
- **Cross-Puppet isolation:** commands and stored records are keyed by the exact Puppet account and relationship; responses are matched to the selected Puppet. One Puppet's command or state cannot affect another.
- **Untether / old Puppeteer / transfer / account switch:** `clearPeerControls` in `Core/Session.js` cancels queued controls and invokes `positionController.clear` before records are removed on release, Safeword, Dom block, swap and ended relationships. Late commands fail relationship/revision checks. `Puppet-Features.stop()` removes hooks, commands and presence on account detach; hooks also verify current relationship ownership before blocking manual paths, so they become inert immediately when the tether is invalid.
- **Safeword:** Safeword remains independent and is never blocked by Position Lock. Existing Safeword handling clears Position Lock and pending position commands. `clear` only disables enforcement and never depends on a pose API succeeding, so emergency release always returns normal pose control even if the game pose cannot be restored. The native `ChatRoomSafewordRevert` hook also releases the lock and writes a disabled tombstone so `CharacterRefresh` reconciliation cannot restore the lock after Safeword.
- **Safemode / Blindness / Sedate / Text Overlay / Watermark / Timed Blindness / Orgasm Controller:** Position Controller does not alter their state machines or overlays. Blindness and visual overlays do not prevent PoseSetActive; Sedate does not block position transport; Safemode does not remove an existing tether lock unless the relationship ends; Dom block clears controls through existing Session behavior.
- **Reconnect / reload:** see section 6.

## 6. Persistence and reconnect behaviour

- The control payload is `{ positionId, lockEnabled }`. Only `lockEnabled === true` makes the record effective for restore; an unlocked one-shot position selection is saved as history/status but is **not** replayed on reload or reconnect.
- On reload/reconnect, `Core/Puppet-Core.js` restores persisted commands only when the record's relationship ID, Puppet account and Puppeteer account still match the current verified tether. A lock from an expired or previous tether is ignored.
- Restore validates the supported position and current availability/capabilities before re-enabling enforcement. If the locked pose cannot be restored (unavailable/restricted/missing API), the executor marks the control inactive so `Puppet-Core` persists a disabled record at a newer revision; it never claims the lock is active or forces an impossible pose.
- Restore applies the locked pose only once if needed and does not repeatedly send pose updates. Presence carries the confirmed snapshot and revision for the Puppeteer.
- If the Puppet's pose becomes unavailable while locked, the Puppet reports `temporarily-unavailable` rather than claiming `active`. Available checks are event-driven (game refresh/command) with no high-frequency polling and no per-render storage writes.

## 7. Integration contract

- Control ID: `position-controller`; alias `positionController` in `Core/Control-State.js` and `Core/Puppet-Core.js` `effectiveEnabled`.
- Commands: `positionController.set` (persistent), `positionController.clear` (persistent), `positionController.get` (non-persistent, relationship-checked).
- Presence key: `positionController`, containing the confirmed snapshot (`controlId`, `revision`, `positionId`, `pose`, `availability`, `lockEnabled`, `lockedPositionId`, `lockState`, `available`, `reason`, `capabilities`, `lastResult`).
- Supported API mapping: `PoseSetActive`, `PoseAvailable`, `Player.AllowedActivePose` (AllFours), `PoseCanChangeUnaidedStatus`/room rule when present, `ServerSend("ChatRoomCharacterPoseUpdate", { Pose: Player.ActivePose })`, and the six owned hooks: the four manual-path blocks, `CharacterRefresh` reconciliation and `ChatRoomSafewordRevert` native Safeword release.
- Module placement: `Features/Position-Controller-Shared.js` and `Features/Executors/Position-Controller.js` in `runtime-2`; `Features/Controls/Position-Controller.js` in deferred `runtime-3`. No storage schema change, no new layer, no new transport.

## 8. UI and visual assets

- The workspace follows Puppet Client's charcoal/pink design tokens, cards, buttons, pills, toggle and status conventions; CSS is scoped and removed on cleanup.
- The grid groups positions logically by stance (`Standing`, `Standing, legs closed`, `Kneeling`, `Kneeling, legs spread`, `Full body`) and is responsive.
- Each icon is an original inline SVG silhouette data URI in a consistent viewBox/style, with padding, transparent background, clear contrast and a sensible text fallback if the image fails to load. No Bondage Club image assets are copied.
- Selected-position summary shows confirmed position, pending requested position, lock status, connection state, capabilities and rejection/unavailability reason. It never shows optimistic success or vague errors when the Puppet supplied a reason.

## 9. Known limitations and compatibility

- **Live game not verified:** real Bondage Club login, actual pose menu, `PoseSetActive`, `PoseAvailable`, sync packets, mod hooks, multi-account flow and UI layout are **NOT TESTED** here. Function names and behavior are verified from current BC source, but can change in future game updates; implementation detects missing APIs and reports unsupported/degraded state.
- **Local enforcement boundary:** Position Lock is enforced by hooks in the Puppet's local client. A player who controls their browser, edits the userscript or uses a script that calls game functions outside the hooked paths can bypass it. It is not cryptographic anti-tamper protection. Direct extension calls to `PoseSetActive` are reconciled after refresh rather than blocked at call time.
- **Item-set poses:** `Spread`, `Hogtied`, `Suspension` and `TapedHands` cannot be selected directly. Position locks that become unavailable because of restraints/items or game restrictions enter `temporarily-unavailable`/`failed` and do not force impossible poses.
- **Room/owner rules:** owner `BlockChangePose`/unaided restrictions and item `AllowActivePose` checks can reject a command; the reason is returned to the Puppeteer.
- **Character refresh/room sync:** reconciliation is event-driven; a game transition can temporarily change the visible pose before the refresh hook restores an available locked pose.
- **BCX / LSCG:** BCX is GPL-3.0; LSCG is LGPL-3.0-or-later. This feature is an independent implementation using verified public game APIs; no BCX/LSCG code or assets are copied. Live coexistence with BCX, LSCG or other pose extensions, including hook priority interactions, is **NOT TESTED**.
- **Safeword storage failure:** if both the disabled tombstone write and fallback record removal fail during native Safeword (for example completely unavailable account storage), the in-memory lock still releases for the current session and normal pose selection returns, but a stale enabled record could remain for a later reload. Both failures are logged; the normal tombstone-failure path is covered by the fallback removal test.
- **No performance benchmark:** no before/after benchmark was run for Position Controller. Design avoids polling, per-render network messages, repeated reapply loops, unbounded listeners and high-frequency storage writes; hooks are installed once and cleaned up.

## 10. Permissions / lifecycle summary

- Only the currently verified Puppeteer of the active tether can set/clear lock or position.
- Untethering, Safeword, release, Dom block, control transfer and account switching invalidate old commands and clear lock state through existing Session/Puppet cleanup; old queued commands cannot apply after a new tether begins.
- Removing the feature via `Puppet-Features.stop()` removes all game hooks, commands, presence provider and state; normal pose selection returns.

## 11. Testing and verification boundary

Automated coverage uses Node VM with mocked Bondage Club pose APIs, Mod SDK hook chain, fake DOM, deterministic timers and real core state/transport modules. The full suite passes 345 tests across 34 files; Position Controller coverage is in `Tests/PositionController.test.js` (14), `Tests/PositionUI.test.js` (10) and `Tests/PositionIntegration.test.js` (3), plus updates to ControlState, FeatureRegression and FeaturePolishIntegration tests:

- Shared catalogue validation: all 25 verified positions, unsupported IDs, invalid payloads, pose matching, group ordering.
- Position application: every supported position, already-active no-op, restrained/unavailable pose, AllFours prerequisite, room restriction, missing API, sync failure, duplicate/stale/out-of-order commands, invalid sender/relationship.
- Position Lock: enable/disable, all four manual pathways blocked while locked, authorised change while locked succeeds with lock remaining active, failed change preserves previous pose and lock, game-driven refresh reconciliation, unavailable locked pose, no repeated loops/sync, hook cleanup and no duplicate hooks on reinstall.
- Persistence failure and native Safeword: failed `saveImposedControl` rolls back both unlocked and locked changes without reporting success; native `ChatRoomSafewordRevert` releases Position Lock, persists a disabled tombstone and is not undone by `CharacterRefresh` reconciliation; if tombstone persistence fails, the old enabled record is removed so reload cannot restore the lock. An independent read-only audit identified the native Safeword reconciliation (High) and unlocked persistence rollback (Medium) blockers; both were fixed and regression-tested in Stage 6, and a focused post-fix re-audit approved the fixes and documentation.
- Session/safety: Safeword/unether/Dom block/transfer/account switching, stale old Puppeteer, multi-Puppet isolation, reconnect/reload restore only valid enabled lock, unlocked selection not replayed, unavailable restore marked inactive.
- UI: registration, generated grid and icons/fallbacks, selected state only after confirmation, pending/error/disconnected/unavailable states, lock toggle confirmed-only, locked change flow, target switching and cleanup.
- Regression/build: full existing suite, production build and generated `dist/` integrity; independent audit and staged commits.

**Verification boundary:** automated tests are mocked Node VM tests. Live Bondage Club testing with two real accounts (select position, visible change, enable lock, manual attempt prevented, change while locked, disable lock, Safeword release) has **NOT been performed**. Do not describe mocked results as live game verification. Record any future live result with date, domain, browser, userscript manager, accounts and exact pass/fail notes.
