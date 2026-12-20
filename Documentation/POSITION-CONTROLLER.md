# Position Controller

Status: compact independent arm/leg Position Controller contract for Puppet Client. Live Bondage Club behaviour is **NOT TESTED** in this environment. Automated checks use Node VM mocks for Bondage Club, the Mod SDK, DOM, timers and transport. This document records the verified game facts, state model, pose application, Position Lock enforcement, safety rules, UI layout, BCX/LSCG findings, limitations and verification boundary.

## 1. Verified Bondage Club pose API (source research, 2026-12-20)

The current Bondage Club source (`gitgud.io/BondageProjects/Bondage-College`, `master`) uses `PoseSetActive`, not the deprecated `CharacterSetActivePose` alias:

```js
PoseSetActive(C, poseName, ForceChange = false, RefreshDialog = true)
```

Verified facts:

- `BondageClub/Scripts/Pose.js`: `PoseSetActive` sets the requested category in `C.ActivePoseMapping`, then calls `CharacterRefresh(C, false)` when the mapping changes.
- With `ForceChange = false`, an arm or leg pose preserves the other valid individual component. It clears invalid/non-menu/`BodyFull` entries and fills a missing `BodyUpper`/`BodyLower` with `BaseUpper`/`BaseLower`.
- `ForceChange = true` or a `BodyFull` pose replaces the whole pose mapping. **Do not use `ForceChange = true` for arm-only or leg-only changes.**
- `PoseSetActive` does not check availability. `PoseRefresh` resolves `C.PoseMapping` from the requested pose and worn-item restrictions.
- `PoseAvailable(C, category, poseName)` checks `C.AllowedActivePoseMapping[category]`. It returns `true` when no item restricts that category.
- `BodyFull` pose `AllFours` requires `Player.AllowedActivePose` to include `"AllFours"` (and `PoseAvailable(C, "BodyFull", "AllFours")`). It requires supporting items.
- `PoseCanChangeUnaidedStatus(C, poseName)` returns `NEVER (0)`, `NEVER_WITHOUT_AID (1)`, `ALWAYS_WITH_STRUGGLE (2)` or `ALWAYS (3)`. `NEVER_WITHOUT_AID` includes the room-owner `BlockChangePose` presence rule.
- Client-to-server sync: `ServerSend("ChatRoomCharacterPoseUpdate", { Pose: C.ActivePose })`, only while `CurrentScreen === "ChatRoom"`.
- Server-to-client: `ChatRoomSyncPose`, character sync, room transitions and item changes call `CharacterRefresh`.
- Verified selectable menu poses:
  - `BodyUpper`: `BaseUpper`, `BackBoxTie`, `BackCuffs`, `BackElbowTouch`, `OverTheHead`, `Yoked`
  - `BodyLower`: `BaseLower`, `Kneel`, `KneelingSpread`, `LegsClosed`
  - `BodyFull`: `AllFours`
- Non-menu/item-set poses (`Spread`, `Hogtied`, `Suspension`, `TapedHands`) are not exposed as direct options.

## 2. Supported options (compact independent model)

The controller is not a catalogue of full-body combinations. The Puppeteer selects an arm/hand position independently from a leg position, or selects the one combined All Fours position.

Arm/hand options, in order:

| Key | Bondage Club pose | Label |
|---|---|---|
| `down` | `BaseUpper` | Arms Down |
| `yoked` | `Yoked` | Arms Spread |
| `up` | `OverTheHead` | Arms Up |
| `back` | `BackBoxTie` | Hands Behind Back |
| `elbows` | `BackElbowTouch` | Elbows Behind Back |
| `wrists` | `BackCuffs` | Wrists Behind Back |

Leg options, in order:

| Key | Bondage Club pose | Label |
|---|---|---|
| `stand` | `BaseLower` | Standing |
| `closed` | `LegsClosed` | Legs Closed |
| `kneel` | `Kneel` | Kneeling |
| `kneelspread` | `KneelingSpread` | Kneeling, Legs Spread |

Combined option:

| Key | Bondage Club pose | Label |
|---|---|---|
| `allfours` | `AllFours` (`BodyFull`) | All Fours |

## 3. State and payload contract

Control ID: `position-controller`; alias: `positionController`.

Canonical control state and payload:

```json
{
  "mode": "individual",
  "armPosition": "down",
  "legPosition": "stand",
  "lockEnabled": false,
  "lastArmPosition": "down",
  "lastLegPosition": "stand"
}
```

- `mode` is `"individual"` or `"allfours"`.
- In individual mode, `armPosition` is a supported arm key and `legPosition` is a supported leg key.
- In All Fours mode, `armPosition` and `legPosition` are `null`; All Fours is the confirmed active position.
- `lastArmPosition` and `lastLegPosition` are inactive preferences used when leaving All Fours. They are never shown as active individual selections.
- `lockEnabled` is the Position Lock state. `effectiveEnabled` is true only when `lockEnabled === true`, so an unlocked one-shot selection is not replayed on reload.
- Commands remain persistent `positionController.set` and `positionController.clear`, plus relationship-checked non-persistent `positionController.get`.
- Presence key remains `positionController` and carries the confirmed snapshot.

### Partial commands and authoritative other component

The Puppeteer sends only what changed where possible:

- Arm selection: `{ armPosition, lockEnabled }` (or `{ mode: "individual", armPosition, lockEnabled }` when leaving All Fours).
- Leg selection: `{ legPosition, lockEnabled }` (or `{ mode: "individual", legPosition, lockEnabled }` when leaving All Fours).
- All Fours: `{ mode: "allfours", lockEnabled }`.
- Lock toggle: `{ lockEnabled }`.

When the Puppet is already in individual mode:

- An arm-only change preserves the Puppet's current authoritative `BodyLower` from `Player.ActivePoseMapping`/`PoseMapping` (falling back to the current confirmed leg only if the game mapping is not a valid individual pose). It does not trust a stale Puppeteer-side leg value.
- A leg-only change preserves the Puppet's current authoritative `BodyUpper` in the same way.
- If both components are supplied, both are validated and applied together.

When leaving All Fours with only one component supplied, the other component comes from the remembered inactive preference (`lastLegPosition` for an arm selection, `lastArmPosition` for a leg selection), defaulting to `stand`/`down` if no valid preference exists. If both components are supplied, both are used.

### Legacy stored records

Older records may store `{ positionId, lockEnabled }` with one of the old combination IDs (`stand-down`, `kneel-yoked`, `allfours`, and so on). Stored records are converted on restore and sanitisation: a valid combination ID maps to `mode: "individual"` with its arm and leg keys; `allfours` maps to `mode: "allfours"` with null active components. Unsupported or missing data falls back safely or fails closed on restore. Unlocked legacy selections are not replayed; only a valid enabled lock is restored. New commands use the compact fields; unknown fields and unsupported values are rejected.

## 4. Pose application and transitions

Application rules:

1. Validate the command schema, supported option keys, mode/component consistency and `lockEnabled` type.
2. Resolve the target state using authoritative Puppet-side current components where a partial command omits the other component.
3. Check capabilities (`PoseSetActive`, `PoseAvailable`, sync), `PoseAvailable` for requested categories, `Player.AllowedActivePose` for `AllFours`, unaided status (`0`/`1` rejected) and room-owner `BlockChangePose` restrictions. Unavailable or restricted options reject with a useful reason and preserve the previous confirmed state.
4. Apply the pose through the internal authorised bypass, then verify the resolved effective `Player.PoseMapping` matches the full target before reporting success.
5. Send one `ChatRoomCharacterPoseUpdate` when in a chat room and the pose changed. Do not send repeated updates on rendering or reconciliation loops.

Transitions:

- **Individual to individual, arm only:** apply only the new arm pose with `ForceChange = false`; verify the requested arm changed and the authoritative leg stayed intact. If the game altered the other component, restore the previous mapping and fail honestly.
- **Individual to individual, leg only:** apply only the new leg pose with `ForceChange = false`; verify the requested leg changed and the arm stayed intact. Same rollback rule.
- **Individual to All Fours:** verify All Fours availability, apply `PoseSetActive(Player, "AllFours", false, false)`, verify `Player.PoseMapping.BodyFull === "AllFours"`, and sync once. Confirmed state becomes `mode: "allfours"` with both individual active fields `null`; inactive preferences are retained.
- **All Fours to individual:** do not use `ForceChange = true`. Apply both desired individual component poses in verified order with `ForceChange = false` (for example arm then leg), verify `Player.PoseMapping` has no `BodyFull` and matches both target components, then sync once. If either call or final verification fails, restore the previous All Fours pose where possible and fail honestly.
- **All Fours already active:** All Fours selection is a confirmed no-op; individual highlights remain cleared.

Availability snapshot exposes separate `arms`, `legs` and `allfours` entries with `{ available, code, message }` plus the active state, mode, lock state, capabilities, reason and last result. If the current effective pose does not match a supported option (for example an item-set pose), the snapshot reports raw pose information and no active individual selection honestly.

## 5. Position Lock enforcement

Position Lock is enforced locally on the Puppet by `Features/Executors/Position-Controller.js`; greying out the Puppeteer UI is not enforcement.

Six owned Mod SDK hooks are installed once at feature registration and removed on cleanup:

1. `DialogSelfMenuMapping.Pose._ClickButton` — manual pose menu selection for the Player is blocked while locked.
2. `ChatRoomToggleKneel` — Kneel/Stand top-menu action is blocked while locked.
3. `ChatRoomAttemptStandMinigameEnd` — kneel/stand minigame completion cannot move the locked Player.
4. `ChatRoomKneelStandAssist` — assistance targeting the locked Player is blocked; other characters pass through.
5. `CharacterRefresh` — event-driven reconciliation after legitimate game refresh, room sync or item changes.
6. `ChatRoomSafewordRevert` — native Safeword release of Position Lock.

`PoseSetActive` is **not** blanket-blocked because game sync, Safeword, dialog/NPC scripts, item transitions and other extensions legitimately call it. Direct extension calls are detected after refresh and reconciled safely; live hook ordering with BCX/LSCG is **NOT TESTED**.

### Lock behaviour

- When OFF: manual arm, leg and All Fours changes work; Puppeteer commands still apply.
- When ON: unauthorised manual arm changes, leg changes and transitions out of All Fours are prevented on the Player's client; the confirmed combination or All Fours remains enforced.
- Individual lock: the current arm and leg are both locked. Changing the arm remotely keeps the leg lock; changing the legs remotely keeps the arm lock.
- All Fours lock: the combined `BodyFull` pose is locked; manual transitions to individual poses are prevented.
- Authorised Puppeteer commands bypass enforcement internally and remain atomic.

### Game-driven reconciliation

`CharacterRefresh` observes the Player's effective pose while locked:

- If the locked target is still available and the pose differs, the executor reapplies the confirmed target once through the internal bypass, verifies it and sends one pose sync when in a chat room.
- If the locked target is unavailable because of restraints/items/room rules/missing API, the executor does not loop or fight the game. It reports `temporarily-unavailable` (or `failed`) with the reason and stops claiming the lock is active. It rechecks only on later refresh events, with a reentrancy/throttle guard and no polling loop.
- Other extensions that call `PoseSetActive` directly trigger the same safe reconciliation rather than a blanket block.

### Atomic locked changes

Changing position while locked uses one persistent control revision:

1. Validate the new option, mode, availability and capabilities while the old lock remains installed and enforced.
2. Apply the target through the internal bypass with the lock still active; verify the effective `Player.PoseMapping`.
3. Update the confirmed state and lock target only after successful application and verification.
4. If validation, application, verification, sync or persistence fails, restore the previous pose and previous valid lock (or previous unlocked pose) before returning an error. Position Lock is never silently disabled and there is no unlocked window between positions.
5. Disabling Position Lock sends `{ lockEnabled: false }` with the current state; the unlock path does not require reapplying an unavailable pose and immediately makes enforcement hooks inert/permits normal pose selection.

### Native Safeword release

When Bondage Club runs its native Safeword flow, `ChatRoomSafewordRevert` releases Position Lock immediately, persists a disabled tombstone at the next revision and suppresses reconciliation during the native restore. If tombstone persistence fails, the executor removes the old enabled record so a reload cannot restore the lock. `CharacterRefresh` cannot reapply the locked pose after a Safeword, and normal manual pose selection returns even if the game pose cannot be restored.

## 6. Permissions, session and safety

Position Controller uses the existing `PUPPET/1` command and control-state architecture; it adds no second transport or permission system.

- **Authorised Puppeteer only:** `Core/Puppet-Core.js` verifies `authorizePuppeteer` on receive and execution. Persistent controls validate `Core/Control-State.js` `imposedRelationshipFor` (current parent, exact bond ID, correct Puppet, not sealed, not Dom-blocked). Non-persistent `positionController.get` checks the same relationship and fails closed.
- **Revisions and replay protection:** persistent `set` and `clear` use monotonic control revisions and operation IDs. Stale revisions, same-revision conflicts, duplicate operations and duplicate `(sender, requestId)` packets are rejected or return the cached result without a second game application.
- **Cross-Puppet isolation:** commands and stored records are keyed by the exact Puppet account and tether relationship. A command for another Puppet or a previous tether fails validation.
- **Unknown/unsupported/restrained targets:** rejected without changing confirmed state or lock state. No success is reported before the game state is applied and verified.
- **Untether / release / transfer / Dom block / account switch:** existing Session cleanup cancels queued controls and clears Position Controller records and runtime state before old relationships are removed. Late commands fail relationship/revision checks. Hooks check current relationship validity and become inert immediately when the tether is invalid. `Puppet-Features.stop()` removes hooks, commands, presence and listeners.
- **Safeword:** Safeword remains independent and is never blocked by Position Lock. Existing Safeword handling clears Position Lock, pending commands and queued control records; the native `ChatRoomSafewordRevert` hook and disabled tombstone ensure reconciliation cannot restore the lock. Emergency release does not depend on a pose API succeeding.
- **Safemode removal:** Position Controller does not depend on Safemode or Forced Speech permissions. Independent protections (Block Tether Requests, `allowRequests`, `blockedMembers`, Dom blocking, sender authentication, relationship checks and Safeword) remain in the core architecture.
- **Other features:** Blindness, Timed Blindness, Sedate, Speech Controls, Text Overlay, Watermark and Orgasm Controller are not altered by Position Controller. Overlays do not prevent `PoseSetActive`; Sedate does not block position transport.

## 7. Persistence and reconnect

- Control payload/state is the compact object in section 3. Only `lockEnabled === true` makes a record effective for restore; unlocked one-shot selections are saved as status/history but not replayed.
- On reload/reconnect, `Core/Puppet-Core.js` restores persisted commands only when the record's relationship ID, Puppet account and Puppeteer account still match the current verified tether. Expired or previous-tether locks are ignored.
- Restore validates the compact state (including legacy `positionId` conversion), option support, availability and capabilities before re-enabling enforcement. If the locked target cannot be restored (unavailable/restricted/missing API), the executor marks the control inactive so `Puppet-Core` persists a disabled record at a newer revision; it never claims the lock is active or forces an impossible pose.
- Restore applies the locked pose once if needed and does not repeatedly send pose updates. Presence carries the confirmed snapshot and revision to the Puppeteer.
- A failed persistence save rolls back the runtime change for both unlocked and locked changes before returning `PERSISTENCE_FAILED`. If both the Safeword disabled tombstone write and fallback record removal fail (for example account storage completely unavailable), the in-memory lock still releases for the current session, but a stale enabled record could remain for a later reload. This edge is logged and documented.

## 8. UI and visual layout

The workspace follows Puppet Client's charcoal/pink design tokens and existing control workspace conventions. CSS is scoped and removed on cleanup. The required compact layout uses the supplied screenshot as the functional and visual reference; no screenshot file is present in this workspace, so the exact option order follows the verified catalogue above.

- **Left column:** arm/hand options in the order `down`, `yoked`, `up`, `back`, `elbows`, `wrists`, as compact square icon tiles.
- **Middle column:** leg options in the order `stand`, `closed`, `kneel`, `kneelspread`, as compact square icon tiles.
- **Top-right:** one visually distinct combined **All Fours** button.
- No unnecessary tabs, categories, search bars, pose descriptions or dozens of full-body combinations.
- Each tile is an original inline SVG silhouette icon with readable label, tooltip/accessible name, `aria-pressed`, and unselected/selected/pending/unavailable/failed states. No Bondage Club image assets are copied.
- Active arm and leg selections are highlighted independently from the Puppet's confirmed snapshot. Before confirmation the UI shows pending state and does not optimistically move the highlight.
- In All Fours mode, individual active highlights are cleared and All Fours is highlighted. Selecting an arm or leg option leaves All Fours and restores highlights independently after Puppet confirmation.
- Position Lock is a clear confirmed-only ON/OFF toggle. Pending lock changes show a pending state and revert on rejection. The UI never reports lock active or a pose changed before a matching Puppet confirmation.
- Compact feedback shows current mode, active arm position, active leg position, Position Lock status, pending command state and Puppet connection state, plus rejection/unavailability reasons.

**Mandatory screenshot acceptance state:** second arm option (`yoked`, Arms Spread) highlighted, third leg option (`kneel`, Kneeling) highlighted, All Fours not highlighted, in individual mode. This state maps to the old combined ID `kneel-yoked` for legacy conversion.

## 9. BCX and LSCG reference findings

- **BCX** (`https://github.com/jomshir98/bondage-club-extended`) is **GPL-3.0**. **LSCG** (`https://github.com/littlesera/LSCG`) is **LGPL-3.0-or-later**. Both were read-only references for API/compatibility research. No code or assets were copied.
- BCX command definitions/rules confirm `PoseSetActive`, `AllFours` requiring `Player.AllowedActivePose.includes("AllFours")`, `PoseCanChangeUnaidedStatus`/`block_restrict_allowed_poses` usage, `ServerSend("ChatRoomCharacterPoseUpdate", { Pose: Player.ActivePose })`, and manual pose/rule interception points. BCX also hooks `DialogSelfMenuMapping.Pose._ClickButton` and uses rules before calling `PoseSetActive`.
- LSCG's relevant command effect calls `PoseSetActive(Player, "Kneel", true)` for a magical kneel; this project does not copy that code and does not use `ForceChange = true` for normal arm/leg changes.
- Live coexistence, hook priority interactions and rule conflicts with BCX/LSCG/other pose extensions are **NOT TESTED**. Position Lock is local enforcement and can be bypassed by a player who controls their browser/userscript or calls game functions outside hooked manual paths.

## 10. Known limitations and compatibility

- **Live game not verified:** real Bondage Club login, actual pose menu, `PoseSetActive`, `PoseAvailable`, sync packets, mod hooks, multi-account flow and UI layout are **NOT TESTED**. APIs are verified from current BC source and can change in future updates; missing APIs are detected and reported unsupported/degraded.
- **Local enforcement boundary:** a player who edits the userscript or uses a script outside the hooked manual paths can bypass Position Lock. Direct extension `PoseSetActive` calls are reconciled after refresh rather than blocked at call time.
- **Item-set poses:** `Spread`, `Hogtied`, `Suspension` and `TapedHands` are not direct options. Restraints/items/room rules can reject an option or make a locked pose temporarily unavailable; the executor does not force impossible poses.
- **Component preservation:** if Bondage Club filters a requested pose or changes the other component, the executor restores the previous mapping where possible and rejects honestly. Live edge cases for item interactions are **NOT TESTED**.
- **Refresh timing:** reconciliation is event-driven; a game transition can briefly show a changed pose before the refresh hook restores an available locked pose.
- **Logo/Control header (separate UI changes):** Position Controller UI is tested at DOM/source level in Node VM; real browser layout inside Bondage Club is **NOT TESTED**.
- **No performance benchmark:** no before/after benchmark was run for Position Controller. Design avoids polling, per-render network messages, repeated reapply loops, unbounded listeners and high-frequency storage writes; hooks are installed once and cleaned up.

## 11. Testing and verification boundary

Automated coverage uses Node VM with mocked Bondage Club pose APIs, Mod SDK hook chain, fake DOM, deterministic timers and real core state/transport modules. Planned/implemented coverage includes:

- Shared model: arm option count/order, leg option count/order, All Fours, strict command schema, legacy `positionId` conversion, authoritative mapping helpers.
- Every arm option, every leg option, arm change preserving leg, leg change preserving arm, All Fours entering/leaving, unavailable/restraint/room restrictions, failed acknowledgement, duplicate/stale/out-of-order commands, invalid sender/relationship.
- Position Lock: enable/disable, all four manual pathways blocked while locked, authorised change while locked succeeds with lock remaining active, failed locked change preserves pose and lock, entering/leaving All Fours while locked, game-driven refresh reconciliation, unavailable locked pose, no repeated loops/sync, Safeword/unether/transfer/account switching, multi-Puppet isolation, reload/reconnect restore only valid enabled locks, legacy records, persistence rollback, cleanup and no duplicate hooks.
- UI: registration, compact columns/order/All Fours placement, independent highlights, screenshot acceptance state (second arm selected, third leg selected, All Fours unselected), confirmed-only pending/error/disconnected/unavailable states, lock toggle, target switching and cleanup.
- Regression/build: full existing suite, production build and generated `dist/` integrity; independent audit and staged commits.

**Verification boundary:** automated tests are mocked Node VM tests. Live Bondage Club testing with two real accounts (select each arm and leg option, verify visible change, enter/leave All Fours, enable Position Lock, verify manual arm/leg/All Fours escapes are prevented, change position while locked, fail a locked change, disable lock, reload/reconnect, trigger Safeword, untether/transfer/Dom block) has **NOT been performed**. Do not describe mocked results as live game verification. Record any future live result with date, domain, browser, userscript manager, accounts and exact pass/fail notes.
