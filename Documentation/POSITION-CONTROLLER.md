# Position Controller

Status: implementation in progress. Live Bondage Club behaviour is **NOT TESTED** in this environment. Automated tests use Node VM mocks for Bondage Club, the Mod SDK and the DOM.

## Verified Bondage Club pose API (source research, 2026-12-20)

The current Bondage Club source (`gitgud.io/BondageProjects/Bondage-College`, `master`) uses `PoseSetActive`, not the deprecated `CharacterSetActivePose` alias:

```js
PoseSetActive(C, poseName, ForceChange = false, RefreshDialog = true)
```

- `BondageClub/Scripts/Pose.js`: applies `poseName` to `C.ActivePoseMapping` for its category, then calls `CharacterRefresh(C, false)`. `BodyFull` replaces arm/leg mapping; `null` resets to base pose.
- `PoseSetActive` does not check availability. `PoseRefresh` resolves `C.PoseMapping` from the requested active pose and worn-item restrictions (`AllowActivePose`, `SetPose`).
- `PoseAvailable(C, category, poseName)` checks `C.AllowedActivePoseMapping[category]`. It returns true if no item restricts that category.
- `BodyFull` pose `AllFours` requires an additional check that `C.AllowedActivePose` includes `"AllFours"` (matching BCX).
- `PoseCanChangeUnaidedStatus(C, poseName)` returns `NEVER (0)`, `NEVER_WITHOUT_AID (1)`, `ALWAYS_WITH_STRUGGLE (2)` or `ALWAYS (3)`.
- Client-to-server sync: `ServerSend("ChatRoomCharacterPoseUpdate", { Pose: C.ActivePose })`, sent by BC only while `CurrentScreen === "ChatRoom"`.
- Server-to-client: `ChatRoomSyncPose` sets `character.ActivePose` and calls `CharacterRefresh`; character sync and item changes also call `CharacterRefresh`.
- Verified selectable pose menu entries (`AllowMenu` / `AllowMenuTransient`):
  - `BodyUpper`: `BaseUpper`, `BackBoxTie`, `BackCuffs`, `BackElbowTouch`, `OverTheHead`, `Yoked`
  - `BodyLower`: `BaseLower`, `Kneel`, `KneelingSpread`, `LegsClosed`
  - `BodyFull`: `AllFours`
- Non-menu pose types (`Spread`, `Hogtied`, `Suspension`, `TapedHands`) are item-set/forced poses and are not exposed as direct tiles.

Licensing: BCX is GPL-3.0; LSCG is LGPL-3.0-or-later. Their code and BC pose images are not copied. Puppet Client uses an independent implementation and original SVG silhouettes.

## Supported positions

Bondage Club composes arm poses and leg/stance poses. The controller therefore exposes complete valid combinations from the six verified arm poses and four verified stance poses, plus the verified full-body pose:

- **Standing** (`BaseLower`): 6 arm combinations (`stand-*`).
- **Standing, legs closed** (`LegsClosed`): 6 arm combinations (`closed-*`).
- **Kneeling** (`Kneel`): 6 arm combinations (`kneel-*`).
- **Kneeling, legs spread** (`KneelingSpread`): 6 arm combinations (`kneelspread-*`).
- **Full body** (`AllFours`): `allfours`.

Not directly selectable: `Spread`, `Hogtied`, `Suspension`, `TapedHands` (item/game-set poses, not normal menu positions).

## Stage 0 architecture report

1. **Commands:** `UI/Control-Panel.js` controls call `context.sendCommand`, which reaches `Core/Puppeteer-Core.js` `sendCommand`. It validates the selected, verified Puppet, creates a pending requested control record with a monotonic revision and operation ID, and queues a `PUPPET/1` command packet. `Core/Session.js` sends it through the existing transport.
2. **Permissions:** `Core/Puppet-Core.js` checks `authorizePuppeteer` on receive and in `executeCommand`. Persistent controls call `Core/Control-State.js` `imposedRelationshipFor`, which verifies the current parent Puppet, bond ID, seal and Dom block. Non-persistent `get` must check the same relationship in its handler.
3. **Acknowledgements:** `Core/Puppet-Core.js` returns a response with the handler result, control revision and relationship ID. Stale revisions are rejected; duplicate operation IDs return cached results without applying twice. `Core/Puppeteer-Core.js` matches responses to the pending request, peer, command and revision, then saves the requested record and notifies the UI.
4. **State and storage:** persistent controls use `saveImposedControl`/`saveRequestedControl` in `Core/Storage.js` (schema 3, no new schema needed). `effectiveEnabled` in `Core/Control-State.js` and `Core/Puppet-Core.js` decides whether a record is restored. `clearPeerControls` in `Core/Session.js` runs clear handlers and removes per-peer records on release, Safeword, Dom block, swap and ended bonds.
5. **Pose changes:** no existing puppet feature changes the game pose. Position Controller applies verified poses with `PoseSetActive` and synchronises with `ServerSend("ChatRoomCharacterPoseUpdate", ...)` while in a chat room.
6. **Manual pose changes:** verified manual paths are `DialogSelfMenuMapping.Pose._ClickButton`, `ChatRoomToggleKneel`, `ChatRoomAttemptStandMinigameEnd` and `ChatRoomKneelStandAssist`. The executor uses owned Mod SDK hooks to block only these Player-targeted manual paths while Position Lock is active. `CharacterRefresh` is observed to reconcile game-driven changes safely. `PoseSetActive` is not blanket-blocked because game sync, Safeword and other mods legitimately call it.
7. **Installer and cleanup:** executors register with `Core/Puppet-Features.js` `registerModule`, register commands and a presence provider, and return cleanup. `Core/Puppet-Core.js` `resetPuppetControls` and `Puppet-Features.stop` call cleanup on untether/Safeword/account detach. Hooks are installed once and made inert when the lock is off; cleanup removes all hooks, commands and presence registration.
8. **UI registration:** `Features/Controls/Position-Controller.js` registers `position-controller` through `PuppetClientControlPanel.registerControl`. It is placed in deferred `runtime-3`; shared and executor modules are placed in `runtime-2`.

## Integration contract

- Control ID: `position-controller`; alias `positionController` in `Core/Control-State.js`.
- Commands: `positionController.set` (persistent), `positionController.clear` (persistent), `positionController.get` (non-persistent, relationship-checked).
- Payload: `{ positionId: string, lockEnabled: boolean }`. Invalid/unsupported IDs are rejected. Only `lockEnabled === true` is restored on reload/reconnect.
- Presence key: `positionController`; carries confirmed snapshot, revision, capabilities, lock state and last result.
- Snapshot: `controlId`, `revision`, `positionId`, `lockEnabled`, `lockedPositionId`, `lockState`, `available`, `reason`, `pose`, `capabilities`, `lastResult`.
- Lock states: `disabled`, `enabling`, `awaiting-confirmation`, `active`, `updating`, `temporarily-unavailable`, `failed`, `disconnected`, `cancelled`. Puppet-side snapshots use confirmed runtime states; pending/confirmation states are UI states.
- Locked-position change is atomic: validate and apply the new pose with the lock still installed; replace the locked position only after the game's resolved `PoseMapping` confirms it. On failure keep the previous pose and lock and return an error.
- Safeword, release, Dom block, transfer and untether clear the lock through existing `clearPeerControls`; `clear` never depends on pose API success.
- Reload/reconnect restores only an enabled lock whose relationship and revision still match. If the locked pose is unavailable at restore, the record is marked inactive instead of claiming the lock is active.
- Live limitations: local browser/other-script bypasses are possible; BCX/LSCG coexistence is not live-tested; item-set poses are reported as an unlisted current pose rather than forced into the catalogue.
