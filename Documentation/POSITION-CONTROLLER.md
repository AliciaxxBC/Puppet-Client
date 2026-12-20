# Position Controller

Status: category-accurate Position Controller contract aligned with LSCG's **Assume Pose** and the current Bondage Club pose catalogue. Live Bondage Club behaviour is **NOT TESTED** in this environment. Automated checks use Node VM mocks for Bondage Club, the Mod SDK, DOM, timers and transport. This document records why the previous mapping was wrong, the verified LSCG and Bondage Club findings, the exact pose mapping table, state model, application sequence, Position Lock integration, limitations and verification boundary.

## 1. Why the previous arm mappings were wrong

The previous implementation used real pose strings (`BaseUpper`, `Yoked`, `OverTheHead`, `BackBoxTie`, `BackElbowTouch`, `BackCuffs`), but the model around them was wrong:

- It invented an `armPosition` / `legPosition` / `mode` model instead of the real game categories `BodyUpper`, `BodyLower` and `BodyFull`. It presented the upper selector as individual arm/hand joints even though `BodyUpper` is a whole upper-body pose category.
- Several icons and labels did not match the actual poses. `Yoked` was labelled **Arms Spread** and drawn as a horizontal T-pose, but the real `Yoked` pose has upper arms out horizontally with elbows bent and hands raised beside the head (goalpost shape). `BackElbowTouch` was drawn like hands-on-hips instead of elbows together behind the back. `BackCuffs` looked like arms hanging straight down instead of wrists brought behind the lower back. `BackBoxTie` was ambiguous. `Kneel` read as knees apart instead of kneeling with legs close together.
- It did not call `PoseCategoryAvailable()` or validate requests against the current `PoseFemale3DCG` catalogue. It checked only `PoseAvailable()` and did not verify the actual upper/lower/full category locally against the game catalogue.
- It did not follow the verified LSCG application order (lower before upper when both are applied), did not perform LSCG's pre-apply `CharacterRefresh(Player, false)`, and did not call `CharacterLoadCanvas(Player)` after a chat-room pose sync.
- Its tests used a handcrafted pose table and a `PoseSetActive` fake that did not mirror Bondage Club category/full-pose behaviour, so the old suite could pass while the icons and state model were wrong.

The correction uses the real categories and pose catalogue; it does not merely swap icons or guess new pose strings.

## 2. LSCG Assume Pose findings (read-only reference, 2026-12-20)

Sources inspected from current LSCG `main`:

- `src/Modules/hypno.ts` — `ForcePose()`
- `src/Settings/Remote/suggestions.tsx` — `PoseSelection` and the Full/Upper/Lower selectors
- `src/Settings/Models/hypno.ts` — instruction model

### 2.1 Data model and selectors

```ts
export interface PoseSelection {
  upper: AssetPoseName | undefined | "";
  lower: AssetPoseName | undefined | "";
  full: AssetPoseName | undefined | "";
}
```

- The three selectors are built from the real game catalogue, not hardcoded lists:

```ts
const poses = (category: string) =>
  PoseFemale3DCG.filter(p => p.Category == category).map(p => p.Name);
```

- **Full pose** uses `BodyFull`; its description is “Overrides the upper and lower pose.” Selecting a non-empty Full pose clears `upper` and `lower` (`sel.upper = ""; sel.lower = "";`).
- **Upper pose** uses `BodyUpper` and is disabled while Full is selected.
- **Lower pose** uses `BodyLower` and is disabled while Full is selected.
- `PoseSelection` is stored in the instruction's `arguments["selection"]`. Missing selections are handled as an incomplete instruction.

### 2.2 `ForcePose()` complete flow

1. Read `poseSelection = instruction.arguments["selection"] as PoseSelection`.
2. If no selection: show a local “vague and incomplete instructions” message, reduce speaker influence and return.
3. Send the action emote `%NAME% moves their body into a pose obediently.`
4. Call `CharacterRefresh(Player, false)` before applying anything.
5. If `poseSelection.full` is truthy:
   - Check `PoseCategoryAvailable(Player, "BodyFull")`.
   - If available: `PoseSetActive(Player, poseSelection.full)` (with the default `ForceChange=false`, `RefreshDialog=true`); otherwise set `blocked = true`.
6. Else:
   - If `poseSelection.lower`: check `PoseCategoryAvailable(Player, "BodyLower")`; if available `PoseSetActive(Player, poseSelection.lower)`; otherwise `blocked = true`.
   - If `poseSelection.upper`: check `PoseCategoryAvailable(Player, "BodyUpper")`; if available `PoseSetActive(Player, poseSelection.upper)`; otherwise `blocked = true`.
7. If `blocked`: report that the current state prevents following the instruction, reduce speaker influence and return. LSCG does not roll back a category that was already applied before the second category failed.
8. If `CurrentScreen == "ChatRoom"`: send `ServerSend("ChatRoomCharacterPoseUpdate", { Pose: Player.ActivePose })` and call `CharacterLoadCanvas(Player)`.

Puppet Client follows the same category checks, pre-apply refresh, lower-then-upper order and single chat-room sync/canvas refresh. It strengthens failure handling with local category validation, result verification and rollback so it never acknowledges a pose it did not confirm.

### 2.3 Bondage Club pose API facts

From current Bondage Club `BondageClub/Scripts/Pose.js` and `BondageClub/Assets/Female3DCG.js`:

```js
PoseSetActive(C, poseName, ForceChange = false, RefreshDialog = true)
PoseAvailable(C, category, poseName)
PoseCategoryAvailable(C, category)
PoseRefresh(C)
```

- `PoseSetActive`:
  - Invalid/null pose resets the mapping to `{ BodyLower: "BaseLower", BodyUpper: "BaseUpper" }`.
  - A `BodyFull` pose or `ForceChange=true` replaces the whole `ActivePoseMapping` with only that category/pose.
  - With `ForceChange=false`, it clears invalid, non-menu and `BodyFull` entries, sets the requested category, removes `BodyUpper`/`BodyLower` whenever `BodyFull` is present, and fills missing individual categories with `BaseUpper`/`BaseLower`.
  - Calls `CharacterRefresh(C, false)` only when the mapping changed.
  - Refreshes the open Pose dialog when `RefreshDialog` is true and that dialog is open for the same character.
  - **Do not use `ForceChange=true` for normal upper/lower changes.**
- `PoseAvailable(C, category, poseName)` returns `C.AllowedActivePoseMapping[category]?.includes(poseName) ?? true` — when a category has no restriction list, any pose name returns `true`. It is not by itself proof that the pose exists in the current catalogue.
- `PoseCategoryAvailable(C, category)` returns false only when `AllowedActivePoseMapping[category]` exists and is empty.
- `PoseRefresh` builds `AllowedActivePoseMapping` from item `AllowActivePose`; an item allowing `BodyUpper` or `BodyLower` without `BodyFull` forces `BodyFull = []`. It prioritises `BodyFull` over individual categories when both are eligible, then defaults to `BaseUpper`/`BaseLower`.
- `AllFours` requires `Player.AllowedActivePose` to include `"AllFours"` and `PoseAvailable(Player, "BodyFull", "AllFours")`. It requires supporting items.
- `PoseCanChangeUnaidedStatus(C, poseName)` returns `NEVER (0)`, `NEVER_WITHOUT_AID (1)`, `ALWAYS_WITH_STRUGGLE (2)` or `ALWAYS (3)`; `NEVER_WITHOUT_AID` includes the room-owner `BlockChangePose` presence rule.
- Client-to-server sync is `ServerSend("ChatRoomCharacterPoseUpdate", { Pose: C.ActivePose })` while `CurrentScreen === "ChatRoom"`; `CharacterLoadCanvas(Player)` updates the rendered character.

## 3. Verified pose mapping table

Mapping verified from current Bondage Club `PoseFemale3DCG` (`BondageClub/Assets/Female3DCG.js`), `Pose.js`, the pose menu flags, and the official pose silhouette icons/layers used only as visual reference. No Bondage Club image assets are copied into Puppet Client.

### 3.1 Upper Body — `BodyUpper`

| UI option (order) | Actual pose name | Actual category | Availability verified | Notes / corrected icon |
|---|---|---|---|---|
| Arms Down | `BaseUpper` | `BodyUpper` | Yes, `AllowMenu: true` | Neutral upper-body pose; arms down at the sides. Previous icon was close and is retained. |
| Yoked | `Yoked` | `BodyUpper` | Yes, `AllowMenu: true` | **Corrected.** Real pose has upper arms out at shoulder height, elbows bent and hands raised beside the head (goalpost). Previous T-pose icon and “Arms Spread” label were wrong. |
| Arms Over Head | `OverTheHead` | `BodyUpper` | Yes, `AllowMenu: true` | Both arms raised above the head. Icon redrawn with taller overhead arms. |
| Box Tie | `BackBoxTie` | `BodyUpper` | Yes, `AllowMenu: true` | Upper arms at the sides with forearms bent behind the back and elbows out. Icon redrawn to show the box tie clearly. |
| Elbows Together | `BackElbowTouch` | `BodyUpper` | Yes, `AllowMenu: true` | Elbows drawn together behind the back with arms folded close. Previous hands-on-hips/akimbo icon was wrong. |
| Back Cuffs | `BackCuffs` | `BodyUpper` | Yes, `AllowMenu: true` | Elbows bent with wrists brought together behind the lower back. Previous straight-down arms icon was wrong. |

Legacy keys from the old compact model migrate as: `down → BaseUpper`, `yoked → Yoked`, `up → OverTheHead`, `back → BackBoxTie`, `elbows → BackElbowTouch`, `wrists → BackCuffs`.

### 3.2 Lower Body — `BodyLower`

| UI option (order) | Actual pose name | Actual category | Availability verified | Notes / icon |
|---|---|---|---|---|
| Standing | `BaseLower` | `BodyLower` | Yes, `AllowMenu: true` | Standing with legs slightly apart. Existing icon retained. |
| Legs Closed | `LegsClosed` | `BodyLower` | Yes, `AllowMenu: true` | Standing with legs together. Icon redrawn with legs touching. |
| Kneeling | `Kneel` | `BodyLower` | Yes, `AllowMenu: true` | Kneeling with knees and lower legs close together. Previous icon looked knees-apart and was redrawn. |
| Knees Spread | `KneelingSpread` | `BodyLower` | Yes, `AllowMenu: true` | Kneeling with knees spread wide. Existing spread icon retained/refined. |

- `Spread` is also a `BodyLower` name in Bondage Club, but it has no `AllowMenu` flag and is not a normal menu-selectable pose, so it is **intentionally excluded** from the compact four-option lower selector.
- Legacy keys from the old compact model migrate as: `stand → BaseLower`, `closed → LegsClosed`, `kneel → Kneel`, `kneelspread → KneelingSpread`.
- The displayed lower order (`BaseLower`, `LegsClosed`, `Kneel`, `KneelingSpread`) is intentional to preserve the required reference state: second upper option (`Yoked`) plus third lower option (`Kneel`). Every listed value is a real `BodyLower` menu pose; no value is guessed.

### 3.3 Full Pose — `BodyFull`

| UI option | Actual pose name | Actual category | Availability verified | Notes |
|---|---|---|---|---|
| All Fours | `AllFours` | `BodyFull` | Yes, `AllowMenuTransient: true`; also requires `Player.AllowedActivePose` to include `"AllFours"` and `PoseAvailable(Player, "BodyFull", "AllFours")` | The one special combined Full Pose shortcut. Do not construct All Fours from an arbitrary upper + lower pair. |

Other `PoseFemale3DCG` entries not exposed here:

- `Hogtied` — `BodyFull`, no menu flag; it is **not** substituted for All Fours.
- `TapedHands` — `BodyHands`; not selectable here.
- `Suspension` — `BodyAddon`; not selectable here.
- `Spread` — `BodyLower`, no menu flag; excluded from the lower selector.

## 4. Corrected state and payload contract

Control ID: `position-controller`; alias: `positionController`. Presence key: `positionController`. Commands remain persistent `positionController.set` and `positionController.clear`, plus relationship-checked non-persistent `positionController.get`.

Canonical control state and payload uses **actual game pose names**, not invented arm/leg keys:

```json
{
  "upperPose": "BaseUpper",
  "lowerPose": "BaseLower",
  "fullPose": null,
  "lockEnabled": false,
  "lastUpperPose": "BaseUpper",
  "lastLowerPose": "BaseLower"
}
```

- `upperPose` is a supported `BodyUpper` pose name.
- `lowerPose` is a supported `BodyLower` pose name.
- `fullPose` is `null` for individual mode or `"AllFours"` for the Full Pose override.
- When `fullPose === "AllFours"`, `upperPose` and `lowerPose` are both `null`; stale individual selections are never shown as active.
- `lastUpperPose` and `lastLowerPose` are inactive preferences used when leaving All Fours. They are only restored if valid and available.
- `lockEnabled` is the persisted Position Lock field (existing control-state convention); the snapshot exposes `locked: lockEnabled === true`. `effectiveEnabled` is true only for enabled locks, so unlocked one-shot poses never replay on reload.
- `mode`, `armPosition`, `legPosition`, `lastArmPosition` and `lastLegPosition` are **not emitted** in new commands or snapshots. They are accepted only by lenient stored-record migration.
- Control revision, operation ID, acknowledgements and idempotency stay in the existing control-state and command architecture; no second transport or revision system is added.

### 4.1 Partial commands and authoritative other component

- Upper selection: `{ upperPose: "Yoked", lockEnabled }`.
- Lower selection: `{ lowerPose: "Kneel", lockEnabled }`.
- All Fours: `{ fullPose: "AllFours", lockEnabled }`.
- Lock toggle: `{ lockEnabled }`.

When the Puppet is already in individual mode:

- An upper-only change preserves the Puppet's authoritative current `BodyLower` from `Player.ActivePoseMapping` / `PoseMapping`; it never trusts a stale lower value from the Puppeteer.
- A lower-only change preserves the Puppet's authoritative current `BodyUpper` in the same way.
- If both are supplied, both are validated and applied together.

When leaving All Fours with only one component supplied, the other component comes from `lastLowerPose` (for an upper selection) or `lastUpperPose` (for a lower selection). If that preference is unavailable or rejected by the game, the command fails honestly and preserves All Fours; it never applies a stale or invalid pose.

### 4.2 Strict validation and legacy migration

- New commands accept only `upperPose`, `lowerPose`, `fullPose`, `lockEnabled`, `lastUpperPose`, `lastLowerPose`.
- Strict validation rejects old `mode`/`armPosition`/`legPosition` fields, unknown keys, wrong-category pose strings, unsupported pose names, null upper/lower poses unless a valid Full Pose is selected in the same request, and combining a non-null `fullPose` with non-null upper or lower poses.
- The Puppet validates the actual pose name and category locally. It does not trust a category or pose claim from the Puppeteer.
- Legacy migration in `sanitisePayload()` accepts:
  - Old combination IDs `{ positionId: "kneel-yoked" | "allfours", lockEnabled }` → actual pose names (`Yoked` + `Kneel`, or `fullPose: "AllFours"`).
  - Previous compact records `{ mode, armPosition, legPosition, lastArmPosition, lastLegPosition, lockEnabled }` → `upperPose`/`lowerPose`/`fullPose` and inactive preferences.
  - `locked` / `lock` aliases for `lockEnabled`.
- Unsupported or invalid stored data falls back safely on sanitisation or fails closed on restore. Unlocked legacy selections are not replayed; only a valid enabled lock restores.
- `PoseFemale3DCG` is checked at runtime when present: `validateCategoryPose()` requires the pose to exist with the exact expected category and `validateCatalogue()` verifies all configured options against the filtered `BodyUpper`/`BodyLower`/`BodyFull` lists. Without a catalogue object, the verified static mapping in section 3 is used and reported honestly as the source.

## 5. Corrected pose application sequence

1. Validate the command schema, actual pose names/categories against the shared model and current game catalogue, `lockEnabled` type and sender/session/relationship/revision/operation ID.
2. Resolve the target state using authoritative Puppet-side current components where a partial command omits the other component, or remembered valid preferences when leaving All Fours.
3. Check capabilities: `PoseSetActive`, `PoseAvailable`, `PoseCategoryAvailable` (`categoryApi`), sync API and lock enforcement when locking. Availability reports missing APIs honestly.
4. In `applyTarget()`:
   - If the effective mapping already matches the target, return a confirmed no-op without another pose call or sync.
   - Snapshot the previous mapping for rollback.
   - Call `CharacterRefresh(Player, false)` once before applying (LSCG order), when the game API is present.
   - Re-check availability: `PoseCategoryAvailable(Player, category)` and `PoseAvailable(Player, category, pose)` for the requested category; for All Fours also require `Player.AllowedActivePose.includes("AllFours")`; reject unaided status `0`/`1` and room-owner `BlockChangePose` restrictions.
   - Apply with the verified default signature `PoseSetActive(Player, poseName)` (`ForceChange` omitted/false, `RefreshDialog` default true). Never use `ForceChange=true` for upper/lower changes.
   - Verify the effective `Player.PoseMapping` (and `Player.ActivePose`/mapping) matches the full target before acknowledging.
   - In `ChatRoom`, send one `ServerSend("ChatRoomCharacterPoseUpdate", { Pose: Player.ActivePose })` and call `CharacterLoadCanvas(Player)` when available. Do not send repeated updates on re-render, presence or reconciliation.
   - On validation, application, verification or sync failure, restore the previous mapping where possible and report the error without updating confirmed state or lock.
5. Update confirmed state and lock target only after verification and successful sync.

### 5.1 Transition rules

- **Individual upper change:** when already individual, apply only the new `BodyUpper` pose with `ForceChange=false`; the authoritative `BodyLower` stays intact. If the game altered the other component, restore and fail honestly.
- **Individual lower change:** when already individual, apply only the new `BodyLower` pose with `ForceChange=false`; the authoritative `BodyUpper` stays intact.
- **Individual to All Fours:** verify category/pose availability and `AllowedActivePose`; apply only `AllFours`; `BodyFull` overrides both individual categories. Confirmed state has `fullPose: "AllFours"`, `upperPose: null`, `lowerPose: null`; inactive preferences are retained; UI clears both individual highlights and highlights All Fours.
- **All Fours to individual:** no `ForceChange=true`. Apply lower first, then upper, using the requested pose plus the remembered valid other component; verify `Player.PoseMapping` has no `BodyFull` and matches both target components; sync once. If either step or final verification fails, restore the previous All Fours pose where possible and fail honestly.
- **Both components supplied from individual/unknown mapping:** apply lower then upper in LSCG order, skipping a component that already matches; verify the full final mapping.
- **Already active target:** confirmed no-op; no duplicate pose call, refresh or sync.

### 5.2 Availability snapshot

The snapshot reports:

```js
{
  upperPose, lowerPose, fullPose, lastUpperPose, lastLowerPose,
  lockEnabled, locked, lockState, revision, available, reason,
  pose: { active, mapping },
  availability: {
    upper: { BaseUpper: { available, code, message }, ... },
    lower: { BaseLower: { available, code, message }, ... },
    full: { AllFours: { available, code, message } },
    categories: {
      BodyUpper: { available, code, message },
      BodyLower: { available, code, message },
      BodyFull: { available, code, message }
    }
  },
  capabilities: { poseApi, availabilityApi, categoryApi, catalogueApi, syncApi, lockEnforcement, ready },
  lastResult
}
```

`catalogueApi` reports whether `PoseFemale3DCG` is available for runtime catalogue checking; when absent, the verified static table is used. If the current effective mapping is an unsupported item-set pose (for example `Spread` or `Hogtied`), the snapshot reports no matching active individual/All Fours selection honestly.

## 6. Position Lock integration (corrected model)

Position Lock is enforced locally on the Puppet by `Features/Executors/Position-Controller.js`; greying out the Puppeteer UI is not enforcement.

Six owned Mod SDK hooks are installed once and removed on cleanup:

1. `DialogSelfMenuMapping.Pose._ClickButton` — blocks manual pose-menu selection for the locked Player.
2. `ChatRoomToggleKneel` — blocks the Kneel/Stand top-menu action for the locked Player.
3. `ChatRoomAttemptStandMinigameEnd` — prevents minigame completion from moving the locked Player.
4. `ChatRoomKneelStandAssist` — blocks assistance targeting the locked Player; other characters pass through.
5. `CharacterRefresh` — event-driven reconciliation after legitimate game refresh, room sync or item changes.
6. `ChatRoomSafewordRevert` — native Safeword release of Position Lock.

`PoseSetActive` is not blanket-blocked because game sync, Safeword, dialog/NPC scripts, item transitions and other extensions legitimately call it. Direct extension calls are detected on `CharacterRefresh` and reconciled; live hook ordering with BCX/LSCG is **NOT TESTED**.

### 6.1 Lock behaviour

- When OFF: manual upper/lower/All Fours changes work; Puppeteer commands still apply.
- When ON in individual mode: both the confirmed `upperPose` (`BodyUpper`) and `lowerPose` (`BodyLower`) are locked independently. Changing the upper remotely preserves the lower lock; changing the lower remotely preserves the upper lock.
- When ON in All Fours: the `BodyFull` `AllFours` pose is locked; unauthorised manual transitions out of Full Pose are prevented.
- Authorised Puppeteer commands bypass enforcement internally and remain atomic.
- The lock target is stored in the corrected state model (`fullPose === "AllFours"` or the individual `upperPose`/`lowerPose` pair) and is validated against the real categories before enforcement.

### 6.2 Game-driven reconciliation

`CharacterRefresh` observes the Player's effective pose while locked:

- If the locked target is still available and the pose differs, the executor reapplies the confirmed target once through the internal bypass, verifies it and sends one pose sync when in a chat room.
- If the locked target is unavailable because of restraints/items/room rules/missing API/category restriction, it does not loop or fight the game. It reports `temporarily-unavailable` (or `failed`) with the reason and stops claiming the lock is active. It rechecks only on later refresh events, with a reentrancy/throttle guard and no polling loop.
- Direct extension `PoseSetActive` calls trigger the same safe reconciliation rather than a blanket block.

### 6.3 Atomic locked changes

1. Validate the new option, category, availability and capabilities while the old lock remains installed and enforced.
2. Apply the target through the internal bypass with the lock still active; verify the effective `Player.PoseMapping`.
3. Update confirmed state and lock target only after successful application and verification.
4. If validation, application, verification, sync or persistence fails, restore the previous pose and previous valid lock (or previous unlocked pose) before returning an error. Position Lock is never silently disabled and there is no unlocked window between positions.
5. Disabling Position Lock sends `{ lockEnabled: false }` with the current state; the unlock path does not require reapplying an unavailable pose and immediately makes enforcement hooks inert/permits normal pose selection.

### 6.4 Native Safeword release

When Bondage Club runs its native Safeword flow, `ChatRoomSafewordRevert` releases Position Lock immediately, persists a disabled tombstone at the next revision and suppresses reconciliation during the native restore. If tombstone persistence fails, the executor removes the old enabled record so reload cannot restore the lock. `CharacterRefresh` cannot reapply the locked pose after Safeword, and normal manual pose selection returns even if the game pose cannot be restored. Safeword remains independent and is never blocked by Position Lock.

## 7. Permissions, session and safety

Position Controller uses the existing `PUPPET/1` command and control-state architecture; it adds no second transport or permission system.

- **Authorised Puppeteer only:** `Core/Puppet-Core.js` verifies `authorizePuppeteer` on receive and execution. Persistent controls validate `Core/Control-State.js` `imposedRelationshipFor` (current parent, exact bond ID, correct Puppet, not sealed, not Dom-blocked). Non-persistent `positionController.get` checks the same relationship and fails closed.
- **Revisions and replay protection:** persistent `set` and `clear` use monotonic control revisions and operation IDs. Stale revisions, same-revision conflicts, duplicate operations and duplicate `(sender, requestId)` packets are rejected or return the cached result without a second game application.
- **Cross-Puppet isolation:** commands and stored records are keyed by the exact Puppet account and tether relationship. A command for another Puppet or a previous tether fails validation.
- **Unknown/wrong-category/unsupported/restrained targets:** rejected locally on the Puppet without changing confirmed state or lock state. No success is reported before the game state is applied and verified.
- **Untether / release / transfer / Dom block / account switch:** existing Session cleanup cancels queued controls and clears Position Controller records and runtime state before old relationships are removed. Late commands fail relationship/revision checks. Hooks check current relationship validity and become inert immediately when the tether is invalid. `Puppet-Features.stop()` removes hooks, commands, presence and listeners.
- **Safeword:** Safeword remains independent and is never blocked by Position Lock. Existing Safeword handling clears Position Lock, pending commands and queued control records; the native `ChatRoomSafewordRevert` hook and disabled tombstone ensure reconciliation cannot restore the lock.
- **Safemode removal:** Position Controller does not depend on Safemode or Forced Speech permissions. Independent protections (Block Tether Requests, `allowRequests`, `blockedMembers`, Dom blocking, sender authentication, relationship checks and Safeword) remain in the core architecture.
- **Other features:** Blindness, Timed Blindness, Sedate, Speech Controls, Text Overlay, Watermark and Orgasm Controller are not altered by Position Controller. Overlays do not prevent `PoseSetActive`; Sedate does not block position transport.

## 8. Persistence and reconnect

- Control payload/state is the canonical object in section 4. Only `lockEnabled === true` makes a record effective for restore; unlocked one-shot selections are saved as status/history but not replayed.
- On reload/reconnect, `Core/Puppet-Core.js` restores persisted commands only when the record's relationship ID, Puppet account and Puppeteer account still match the current verified tether. Expired or previous-tether locks are ignored.
- Restore validates the canonical state (including legacy `positionId` and old compact migration), option support, actual categories, availability and capabilities before re-enabling enforcement. If the locked target cannot be restored (unavailable/restricted/missing API), the executor marks the control inactive so `Puppet-Core` persists a disabled record at a newer revision; it never claims the lock is active or forces an impossible pose.
- Restore applies the locked Full Pose or individual upper/lower target once if needed (lower then upper when both differ) and does not repeatedly send pose updates. Presence carries the confirmed snapshot and revision to the Puppeteer.
- A failed persistence save rolls back the runtime change for both unlocked and locked changes before returning `PERSISTENCE_FAILED`. If both the Safeword disabled tombstone write and fallback record removal fail (for example account storage completely unavailable), the in-memory lock still releases for the current session, but a stale enabled record could remain for a later reload. This edge is logged and documented.

## 9. UI and visual layout

The workspace follows Puppet Client's charcoal/pink design tokens and existing control workspace conventions. CSS is scoped and removed on cleanup. The required compact layout uses the supplied screenshot as the functional and visual reference; no screenshot file is present in this workspace, so the exact option order follows the verified catalogue and the required state is documented below.

- **Left column — Upper Body:** six `BodyUpper` options in order `BaseUpper`, `Yoked`, `OverTheHead`, `BackBoxTie`, `BackElbowTouch`, `BackCuffs`, as compact square icon tiles. Tile attributes use `data-upper-pose="<pose>"`.
- **Middle column — Lower Body:** four `BodyLower` options in order `BaseLower`, `LegsClosed`, `Kneel`, `KneelingSpread`, as compact square icon tiles. Tile attributes use `data-lower-pose="<pose>"`.
- **Top-right — Full Body:** one visually distinct **All Fours** button (`data-full-pose="AllFours"`).
- Column titles and ARIA labels say **Upper Body**, **Lower Body** and **Full Body** (not “Arms / Hands” or “Legs”), because `BodyUpper`/`BodyLower` are the game's pose categories and may affect more than individual arm or leg joints.
- No unnecessary tabs, categories, search bars, pose descriptions or dozens of full-body combinations.
- Each tile has an original inline SVG silhouette checked against the real pose appearance (the official pose icons/layers were used only as visual reference; no BC image assets are copied). Each tile has a readable label, tooltip/accessible name, `aria-pressed`, and unselected/selected/pending/unavailable/failed states.
- Corrected icon meanings:
  - `BaseUpper`: arms down at the sides.
  - `Yoked`: upper arms out, elbows bent, hands raised beside the head (goalpost, not a T-pose).
  - `OverTheHead`: both arms raised above the head.
  - `BackBoxTie`: upper arms at the sides, forearms bent behind the back/elbows out.
  - `BackElbowTouch`: elbows together behind the back, arms folded close.
  - `BackCuffs`: elbows bent with wrists brought together behind the lower back.
  - `BaseLower`: standing with a slight gap.
  - `LegsClosed`: standing legs touching.
  - `Kneel`: kneeling with knees/lower legs close together.
  - `KneelingSpread`: kneeling with knees spread wide.
  - `AllFours`: side-view quadruped silhouette.
- Active upper and lower highlights are independent and come only from the Puppet's confirmed snapshot. Before confirmation the UI shows pending state and does not optimistically move the highlight.
- In All Fours mode, individual active highlights are cleared and All Fours is highlighted. Selecting an upper or lower option leaves All Fours and restores independent highlights only after Puppet confirmation.
- Compact feedback shows current mode (`Individual`/`All Fours`), active upper pose, active lower pose, Position Lock status, pending command state and Puppet connection state, plus rejection/unavailability reasons. In All Fours, active upper/lower summary values show that they are cleared by Full Pose rather than showing stale selections.
- Position Lock is a clear confirmed-only ON/OFF toggle. Pending lock changes show a pending state and revert on rejection. The UI never reports lock active or a pose changed before a matching Puppet confirmation.

**Mandatory screenshot acceptance state:** second upper-body option (`Yoked`) highlighted, third lower-body option (`Kneel`) highlighted, All Fours not highlighted, in individual mode. This corresponds to legacy combination ID `kneel-yoked` during migration.

**Icon verification record:** each upper/lower option is mapped one-to-one to a verified game pose name and category; no two options share a pose; no option uses a wrong-category or invented pose string; the source catalogue order and intentional lower display order are documented in section 3. Real in-game visual appearance is **NOT TESTED** until checked in live Bondage Club; visual reference was the current official pose silhouettes/layers.

## 10. BCX and LSCG reference findings

- **BCX** (`https://github.com/jomshir98/bondage-club-extended`) is **GPL-3.0**. **LSCG** (`https://github.com/littlesera/LSCG`) is **LGPL-3.0-or-later**. Both were read-only references for API/compatibility research. No code or assets were copied.
- BCX command definitions/rules confirm `PoseSetActive`, `AllFours` requiring `Player.AllowedActivePose.includes("AllFours")`, `PoseCanChangeUnaidedStatus`/`block_restrict_allowed_poses` usage, `ServerSend("ChatRoomCharacterPoseUpdate", { Pose: Player.ActivePose })`, and manual pose/rule interception points. BCX also hooks `DialogSelfMenuMapping.Pose._ClickButton` and uses rules before calling `PoseSetActive`.
- LSCG's **Assume Pose** is the primary reference for the corrected category model: `PoseSelection` has `upper`/`lower`/`full`; selectors derive from `PoseFemale3DCG.filter(p => p.Category == category).map(p => p.Name)`; selecting Full clears and disables Upper/Lower; `ForcePose()` checks `PoseCategoryAvailable` and applies Full alone or Lower before Upper; it refreshes before applying and syncs with `Player.ActivePose` plus `CharacterLoadCanvas(Player)` in a chat room. Most of LSCG's code is not copied; Puppet Client implements the category-correct behaviour in its own architecture with local validation, verification and rollback.
- LSCG's magical kneel command effect calls `PoseSetActive(Player, "Kneel", true)`; this project does not copy that code and does not use `ForceChange=true` for normal upper/lower changes.
- Live coexistence, hook priority interactions and rule conflicts with BCX/LSCG/other pose extensions are **NOT TESTED**. Position Lock is local enforcement and can be bypassed by a player who controls their browser/userscript or calls game functions outside hooked manual paths.

## 11. Known limitations and compatibility

- **Live game not verified:** real Bondage Club login, actual pose menu, `PoseSetActive`, `PoseAvailable`, `PoseCategoryAvailable`, `PoseFemale3DCG`, sync packets, mod hooks, multi-account flow and UI layout are **NOT TESTED**. APIs and pose names are verified from current BC source and can change in future updates; missing APIs are detected and reported unsupported/degraded.
- **Local enforcement boundary:** a player who edits the userscript or uses a script outside the hooked manual paths can bypass Position Lock. Direct extension `PoseSetActive` calls are reconciled after refresh rather than blocked at call time, so a brief incorrect-pose window is possible.
- **Item-set poses:** `Spread` (BodyLower, non-menu), `Hogtied` (BodyFull, non-menu), `TapedHands` (BodyHands) and `Suspension` (BodyAddon) are not direct options. Restraints/items/room rules can reject an option or make a locked pose temporarily unavailable; the executor does not force impossible poses.
- **Component preservation:** if Bondage Club filters a requested pose or changes the other component, the executor restores the previous mapping where possible and rejects honestly. Live edge cases for item interactions are **NOT TESTED**.
- **Refresh timing:** reconciliation is event-driven; a game transition can briefly show a changed pose before the refresh hook restores an available locked pose. No high-frequency polling or repeated pose sync is introduced.
- **Catalogue validation fallback:** when `PoseFemale3DCG` is absent, the verified static category table is used and `catalogueApi` reports that honestly; wrong-category values are still rejected by the static category table.
- **No performance benchmark:** no before/after benchmark was run for Position Controller. Design avoids polling, per-render network messages, repeated reapply loops, unbounded listeners and high-frequency storage writes; hooks are installed once and cleaned up.

## 12. Testing and verification boundary

Automated coverage uses Node VM with mocked Bondage Club pose APIs (including a faithful `PoseSetActive`/`PoseAvailable`/`PoseCategoryAvailable`/`PoseFemale3DCG` fake), Mod SDK hook chain, fake DOM, deterministic timers and real core state/transport modules. Coverage includes:

- Catalogue validation for every option: only six `BodyUpper` poses in the upper selector, only four supported menu `BodyLower` poses in the lower selector, only verified `BodyFull` `AllFours` for Full Pose; no duplicates, no wrong-category/invented values; icon metadata maps one-to-one to verified poses.
- Every upper option applied individually, confirmed through the resulting `ActivePose`/mapping with the expected upper pose and unchanged lower pose; every lower option applied individually with unchanged upper pose; exact `PoseSetActive` pose/order/`ForceChange=false` arguments.
- Upper/lower independence sequence, authoritative Puppet-side other component, entering/leaving All Fours through upper and lower, remembered preference validation, unavailable/restraint/room/category rejections, failed verification and rollback, wrong-category payload rejection, no stale highlights.
- Position Lock with the corrected state: lock individual and All Fours, all four manual pathways blocked, authorised upper/lower/full changes while locked, failed locked change preserves pose and lock, game-driven refresh reconciliation, unavailable locked pose reporting, no repeated loops/sync, Safeword/unether/transfer/Dom-block/account-switch cleanup, reload/reconnect lock-only restore, stale/duplicate commands, persistence rollback, cleanup and no duplicate hooks.
- UI: registration, compact Upper Body/Lower Body/Full Body columns and tile order, independent highlights, screenshot acceptance state (second upper `Yoked`, third lower `Kneel`, All Fours unselected), confirmed-only pending/error/disconnected/unavailable states, lock toggle, target switching and cleanup.
- Legacy migration: old `positionId` combinations and old compact `mode`/`armPosition`/`legPosition` records convert to canonical pose names; unlocked records never replay; invalid stored values fail closed or default safely.
- Build/regression: full existing suite, production build and generated `dist/` integrity; independent audit and staged commits.

Additional live-state safeguards verified by regression tests:

- An upper-only or lower-only command uses the Puppet's live individual mapping as authoritative even when the saved configuration still says `fullPose: "AllFours"` (for example, the game changed to an individual pose while unlocked). It preserves the live other category instead of overwriting it with a stale remembered preference.
- If the unlocked live game mapping is an unsupported item-set/full pose (`Hogtied`, `Spread`, etc.), snapshot and UI report no active upper/lower/full selection, `available: false` with `UNSUPPORTED_GAME_POSE`, show the reason, and disable locking. Saved `BaseUpper`/`BaseLower` defaults are never presented as the actual live pose.
- Re-entering All Fours while the saved configuration is already Full Pose but the live game has moved to individual poses captures those live individual components as the new remembered preferences, so leaving All Fours later applies the live values instead of older stale preferences.

**Real-game verification status: NOT TESTED.** Automated tests are Node VM/mocked tests; they prove the model against the verified catalogue and faithful mocks, not that the visible character appearance matches in the live game. Remaining manual live checks with two accounts: select every upper option and every lower option and confirm the visible pose matches the icon/label; enter and leave All Fours; verify independent upper/lower changes; enable Position Lock and test manual escapes and authorised changes; fail a locked change and confirm rollback; reload/reconnect; trigger Safeword; untether/transfer/Dom block; check BCX/LSCG coexistence. Record any future live result with date, domain, browser, userscript manager, accounts and exact pass/fail notes.
