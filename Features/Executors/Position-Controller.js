/* Puppet Client Position Controller executor: applies independent arm/hand and
 * leg positions (or one combined All Fours pose), verifies the result, sends
 * one chat-room pose sync, and enforces Position Lock on the Puppet.
 *
 * Verified Bondage Club APIs:
 * - PoseSetActive(C, poseName, ForceChange = false, RefreshDialog = true)
 * - PoseAvailable(C, category, poseName)
 * - Player.AllowedActivePose (AllFours requirement)
 * - ServerSend("ChatRoomCharacterPoseUpdate", { Pose: C.ActivePose })
 * - Manual paths: DialogSelfMenuMapping.Pose._ClickButton, ChatRoomToggleKneel,
 *   ChatRoomAttemptStandMinigameEnd, ChatRoomKneelStandAssist
 * - CharacterRefresh(C, Push, RefreshDialog) for safe reconciliation
 * - ChatRoomSafewordRevert for native Safeword release
 *
 * PoseSetActive is not blanket-blocked because game sync, Safeword and other
 * extensions use it legitimately. Manual player paths are blocked only while
 * the lock is active; game-driven changes are reconciled by observation.
 */
(() => {
  "use strict";

  const ROOT = window;
  if (!ROOT.PuppetClientPuppetFeatures) {
    console.error("[Puppet Client Position Controller] Puppet composer is unavailable.");
    return;
  }
  const SHARED = ROOT.PuppetClientPositionShared;
  if (!SHARED) {
    console.error("[Puppet Client Position Controller] Shared Position Controller model is unavailable.");
    return;
  }

  const CONTROL_ID = SHARED.CONTROL_ID;
  const HOOK_PRIORITY = 100;
  const RECONCILE_THROTTLE_MS = 1000;

  function clone(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  function isObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }

  function failError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
  }

  function errorMessage(error) {
    return String(error && error.message ? error.message : error || "Unknown error.");
  }

  function sameActiveState(left, right) {
    const a = SHARED.resolveState(left);
    const b = SHARED.resolveState(right);
    if (!a || !b) return false;
    return a.mode === b.mode &&
      a.armPosition === b.armPosition &&
      a.legPosition === b.legPosition;
  }

  ROOT.PuppetClientPuppetFeatures.registerModule({
    id: CONTROL_ID,

    register(Puppet) {
      let config = SHARED.sanitisePayload(SHARED.defaultPayload());
      let runtimeLockState = "disabled";
      let reason = null;
      let lastResult = null;
      let activePuppeteerId = null;
      let activeRelationshipId = null;
      let currentRevision = null;
      let closed = false;
      let internalApply = false;
      let lockHookInstalled = false;
      let hookRemovers = [];
      let stopPresence = null;
      const unregisterCommands = [];
      let lastReconcileAt = 0;
      let lastReconcileFailure = null;
      let safewordRevertDepth = 0;
      let pendingRollback = null;

      // ---- Capabilities and game reads -----------------------------------

      function modApi() {
        const sdk = ROOT.PuppetClientModSDK;
        return sdk && sdk.api ? sdk.api : null;
      }

      function capabilitySnapshot() {
        const poseApi = typeof ROOT.PoseSetActive === "function";
        const availabilityApi = typeof ROOT.PoseAvailable === "function";
        const syncApi = typeof ROOT.ServerSend === "function";
        const lockEnforcement = !!(lockHookInstalled && poseApi);
        const missing = [];
        if (!poseApi) missing.push("poseApi");
        if (!availabilityApi) missing.push("availabilityApi");
        if (!syncApi) missing.push("syncApi");
        if (!lockEnforcement) missing.push("lockEnforcement");
        return {
          poseApi,
          availabilityApi,
          syncApi,
          lockEnforcement,
          ready: poseApi && availabilityApi,
          missing
        };
      }

      function playerCharacter() {
        return ROOT.Player && typeof ROOT.Player === "object" ? ROOT.Player : null;
      }

      function isPlayerCharacter(character) {
        if (!character || typeof character !== "object") return false;
        if (ROOT.Player && character === ROOT.Player) return true;
        if (typeof character.IsPlayer === "function") {
          try { return character.IsPlayer() === true; }
          catch (error) { return false; }
        }
        return false;
      }

      function activeMapping() {
        const player = playerCharacter();
        if (!player) return {};
        if (isObject(player.ActivePoseMapping)) return player.ActivePoseMapping;
        if (isObject(player.PoseMapping)) return player.PoseMapping;
        return {};
      }

      function effectiveMapping() {
        const player = playerCharacter();
        if (!player) return {};
        if (isObject(player.PoseMapping)) return player.PoseMapping;
        if (isObject(player.ActivePoseMapping)) return player.ActivePoseMapping;
        return {};
      }

      function mappingSignature(mapping) {
        if (!isObject(mapping)) return "";
        return Object.keys(mapping).sort()
          .filter(key => typeof mapping[key] === "string" && mapping[key])
          .map(key => key + "=" + mapping[key])
          .join("|");
      }

      function activePoseList() {
        const player = playerCharacter();
        if (player && Array.isArray(player.ActivePose)) return player.ActivePose.slice();
        return Object.values(activeMapping()).filter(value => typeof value === "string" && value);
      }

      function apiIssue() {
        if (typeof ROOT.PoseSetActive !== "function") {
          return {
            code: "GAME_API_UNAVAILABLE",
            message: "The Bondage Club pose API is unavailable on this client."
          };
        }
        if (typeof ROOT.PoseAvailable !== "function") {
          return {
            code: "GAME_API_UNAVAILABLE",
            message: "The Bondage Club pose availability API is unavailable on this client."
          };
        }
        if (!playerCharacter()) {
          return {
            code: "PLAYER_UNAVAILABLE",
            message: "The Bondage Club player character is unavailable on this client."
          };
        }
        return null;
      }

      function checkRoomAndUnaided(player, poseNames) {
        if (typeof ROOT.ChatRoomOwnerPresenceRule === "function") {
          let blocked = false;
          try { blocked = ROOT.ChatRoomOwnerPresenceRule("BlockChangePose", player) === true; }
          catch (error) { blocked = false; }
          if (blocked) {
            return {
              available: false,
              code: "POSITION_RESTRICTED",
              message: "Room rules prevent pose changes for this Puppet."
            };
          }
        }
        if (typeof ROOT.PoseCanChangeUnaidedStatus === "function") {
          for (const poseName of poseNames) {
            const status = ROOT.PoseCanChangeUnaidedStatus(player, poseName);
            if (status === 0) {
              return {
                available: false,
                code: "POSITION_RESTRICTED",
                message: "Bondage Club does not allow this position for the Puppet."
              };
            }
            if (status === 1) {
              return {
                available: false,
                code: "POSITION_RESTRICTED",
                message: "Room rules require aid to change this position."
              };
            }
          }
        }
        return { available: true, code: null, message: null };
      }

      function armAvailability(armKey) {
        const arm = SHARED.getArmPosition(armKey);
        if (!arm) {
          return { available: false, code: "UNSUPPORTED_POSITION", message: "This arm position is not supported." };
        }
        const issue = apiIssue();
        if (issue) return { available: false, ...issue };
        const player = playerCharacter();
        try {
          if (ROOT.PoseAvailable(player, "BodyUpper", arm.pose) === false) {
            return {
              available: false,
              code: "POSITION_UNAVAILABLE",
              message: arm.label + " is unavailable with the Puppet's current restraints and items."
            };
          }
          const restricted = checkRoomAndUnaided(player, [arm.pose]);
          if (!restricted.available) return restricted;
          return { available: true, code: null, message: null };
        } catch (error) {
          return {
            available: false,
            code: "AVAILABILITY_CHECK_FAILED",
            message: "The arm position could not be checked: " + errorMessage(error)
          };
        }
      }

      function legAvailability(legKey) {
        const leg = SHARED.getLegPosition(legKey);
        if (!leg) {
          return { available: false, code: "UNSUPPORTED_POSITION", message: "This leg position is not supported." };
        }
        const issue = apiIssue();
        if (issue) return { available: false, ...issue };
        const player = playerCharacter();
        try {
          if (ROOT.PoseAvailable(player, "BodyLower", leg.pose) === false) {
            return {
              available: false,
              code: "POSITION_UNAVAILABLE",
              message: leg.title + " is unavailable with the Puppet's current restraints and items."
            };
          }
          const restricted = checkRoomAndUnaided(player, [leg.pose]);
          if (!restricted.available) return restricted;
          return { available: true, code: null, message: null };
        } catch (error) {
          return {
            available: false,
            code: "AVAILABILITY_CHECK_FAILED",
            message: "The leg position could not be checked: " + errorMessage(error)
          };
        }
      }

      function allFoursAvailability() {
        const issue = apiIssue();
        if (issue) return { available: false, ...issue };
        const player = playerCharacter();
        try {
          const poseAvailable = ROOT.PoseAvailable(player, "BodyFull", SHARED.ALL_FOURS.pose) !== false;
          const allowed = Array.isArray(player.AllowedActivePose) &&
            player.AllowedActivePose.includes(SHARED.ALL_FOURS.pose);
          if (!poseAvailable || !allowed) {
            return {
              available: false,
              code: "POSITION_UNAVAILABLE",
              message: "All Fours is unavailable with the Puppet's current restraints and items."
            };
          }
          const restricted = checkRoomAndUnaided(player, [SHARED.ALL_FOURS.pose]);
          if (!restricted.available) return restricted;
          return { available: true, code: null, message: null };
        } catch (error) {
          return {
            available: false,
            code: "AVAILABILITY_CHECK_FAILED",
            message: "All Fours could not be checked: " + errorMessage(error)
          };
        }
      }

      function stateAvailability(stateOrInput) {
        const state = SHARED.resolveState(stateOrInput);
        if (!state) {
          return { available: false, code: "UNSUPPORTED_POSITION", message: "This position is not supported." };
        }
        if (state.mode === "allfours") return allFoursAvailability();
        const arm = armAvailability(state.armPosition);
        if (!arm.available) return arm;
        return legAvailability(state.legPosition);
      }

      function availabilityEntry(check) {
        return check.available
          ? { available: true }
          : { available: false, code: check.code, message: check.message };
      }

      function availabilityMapSnapshot() {
        const arms = {};
        const legs = {};
        const caps = capabilitySnapshot();
        if (!caps.poseApi || !caps.availabilityApi) {
          const code = "GAME_API_UNAVAILABLE";
          const message = "The Bondage Club pose API is unavailable on this client.";
          for (const arm of SHARED.ARM_POSITIONS) arms[arm.key] = { available: false, code, message };
          for (const leg of SHARED.LEG_POSITIONS) legs[leg.key] = { available: false, code, message };
          return { arms, legs, allfours: { available: false, code, message } };
        }
        if (!playerCharacter()) {
          const message = "The Bondage Club player character is unavailable on this client.";
          for (const arm of SHARED.ARM_POSITIONS) {
            arms[arm.key] = { available: false, code: "PLAYER_UNAVAILABLE", message };
          }
          for (const leg of SHARED.LEG_POSITIONS) {
            legs[leg.key] = { available: false, code: "PLAYER_UNAVAILABLE", message };
          }
          return { arms, legs, allfours: { available: false, code: "PLAYER_UNAVAILABLE", message } };
        }
        for (const arm of SHARED.ARM_POSITIONS) {
          arms[arm.key] = availabilityEntry(armAvailability(arm.key));
        }
        for (const leg of SHARED.LEG_POSITIONS) {
          legs[leg.key] = availabilityEntry(legAvailability(leg.key));
        }
        return { arms, legs, allfours: availabilityEntry(allFoursAvailability()) };
      }

      function syncPose() {
        if (ROOT.CurrentScreen !== "ChatRoom") return { ok: true, code: null, message: null };
        if (typeof ROOT.ServerSend !== "function") {
          return {
            ok: false,
            code: "GAME_API_UNAVAILABLE",
            message: "The Bondage Club server send API is unavailable; the pose was not synchronised."
          };
        }
        try {
          ROOT.ServerSend("ChatRoomCharacterPoseUpdate", { Pose: activePoseList() });
          return { ok: true, code: null, message: null };
        } catch (error) {
          return {
            ok: false,
            code: "SYNC_FAILED",
            message: "The position change could not be synchronised: " + errorMessage(error)
          };
        }
      }

      // ---- State helpers -------------------------------------------------

      function snapshotLockState() {
        if (config.lockEnabled === true) return runtimeLockState;
        if (runtimeLockState === "failed" || runtimeLockState === "temporarily-unavailable") {
          return runtimeLockState;
        }
        return "disabled";
      }

      function snapshot() {
        const caps = capabilitySnapshot();
        const availability = availabilityMapSnapshot();
        const lockedState = SHARED.sanitisePayload(config);
        const isLocked = config.lockEnabled === true;
        const mapped = SHARED.componentsFromMapping(effectiveMapping());
        let displayState = lockedState;
        if (!isLocked && mapped) {
          displayState = SHARED.sanitisePayload({
            mode: mapped.mode,
            armPosition: mapped.mode === "individual" ? mapped.armPosition : null,
            legPosition: mapped.mode === "individual" ? mapped.legPosition : null,
            lastArmPosition: lockedState.lastArmPosition,
            lastLegPosition: lockedState.lastLegPosition,
            lockEnabled: false
          });
        }
        const currentAvailability = stateAvailability(isLocked ? lockedState : displayState);
        const available = currentAvailability.available === true;
        const activeArm = displayState.mode === "individual"
          ? SHARED.getArmPosition(displayState.armPosition) : null;
        const activeLeg = displayState.mode === "individual"
          ? SHARED.getLegPosition(displayState.legPosition) : null;
        return {
          controlId: CONTROL_ID,
          revision: currentRevision,
          mode: displayState.mode,
          armPosition: displayState.mode === "individual" ? displayState.armPosition : null,
          legPosition: displayState.mode === "individual" ? displayState.legPosition : null,
          lastArmPosition: lockedState.lastArmPosition,
          lastLegPosition: lockedState.lastLegPosition,
          positionId: SHARED.legacyPositionIdFromState(displayState),
          armPose: activeArm ? activeArm.pose : null,
          legPose: activeLeg ? activeLeg.pose : null,
          lockedMode: isLocked ? lockedState.mode : null,
          lockedArmPosition: isLocked && lockedState.mode === "individual" ? lockedState.armPosition : null,
          lockedLegPosition: isLocked && lockedState.mode === "individual" ? lockedState.legPosition : null,
          lockEnabled: isLocked,
          locked: isLocked,
          lockState: snapshotLockState(),
          available,
          reason: reason ? clone(reason)
            : (!available ? { code: currentAvailability.code, message: currentAvailability.message } : null),
          pose: {
            active: activePoseList(),
            mapping: clone(effectiveMapping())
          },
          availability,
          capabilities: caps,
          lastResult: lastResult ? clone(lastResult) : null
        };
      }

      function writeControlPayload(context, payload) {
        const target = context && context.controlPayload;
        if (!target || typeof target !== "object") return;
        for (const key of Object.keys(target)) delete target[key];
        Object.assign(target, clone(payload));
      }

      function updateIdentity(context) {
        if (context && context.puppeteerId) activePuppeteerId = String(context.puppeteerId);
        if (context && context.relationshipId) activeRelationshipId = String(context.relationshipId);
      }

      function relationshipStillValid() {
        const store = ROOT.PuppetClientAccountStore;
        const Controls = ROOT.PuppetClientControls;
        if (!store || !Controls || typeof Controls.imposedRelationshipFor !== "function" ||
            !activePuppeteerId) {
          return false;
        }
        const relation = Controls.imposedRelationshipFor(store, activePuppeteerId, store.memberNumber);
        if (!relation.ok) return false;
        if (activeRelationshipId && relation.relationshipId !== activeRelationshipId) return false;
        return true;
      }

      function checkRelationship(context, actorRaw) {
        const store = ROOT.PuppetClientAccountStore;
        const Controls = ROOT.PuppetClientControls;
        if (!store || !Controls ||
            typeof store.getRelationshipRecord !== "function" ||
            typeof Controls.imposedRelationshipFor !== "function") {
          return {
            ok: false,
            code: "STORAGE_UNAVAILABLE",
            message: "The Puppet account store is unavailable; nothing was executed."
          };
        }
        const relation = Controls.imposedRelationshipFor(store, actorRaw, store.memberNumber);
        if (!relation.ok) {
          const messages = {
            NOT_TETHERED: "Only the verified Puppeteer of an active tether can use the Position Controller.",
            WRONG_PUPPET: "This Position Controller command targets another Puppet account.",
            SEALED: "Puppeteer controls are sealed on this account.",
            DOM_BLOCKED: "The Dom Client is blocked on this account.",
            INVALID_RELATIONSHIP: "The saved tether has no valid relationship identifier."
          };
          return {
            ok: false,
            code: relation.code || "NOT_TETHERED",
            message: messages[relation.code] || "The tether is not valid for the Position Controller."
          };
        }
        return { ok: true, relationshipId: relation.relationshipId };
      }

      function reject(context, code, message) {
        if (context && typeof context.respond === "function") {
          context.respond("error", null, { code, message });
          return null;
        }
        throw failError(code, message);
      }

      function resultFields(payload, lockOverride) {
        const state = SHARED.sanitisePayload(payload);
        return {
          mode: state.mode,
          armPosition: state.mode === "individual" ? state.armPosition : null,
          legPosition: state.mode === "individual" ? state.legPosition : null,
          positionId: SHARED.legacyPositionIdFromState(state),
          lockEnabled: typeof lockOverride === "boolean" ? lockOverride : state.lockEnabled === true
        };
      }

      function recordFailure(code, message, payload) {
        lastResult = {
          ok: false,
          code: String(code || "FAILED"),
          message: String(message || "The position command failed."),
          ...resultFields(payload || config, config.lockEnabled === true),
          at: Date.now(),
          operationId: null
        };
      }

      function recordSuccess(code, message, payload, context) {
        lastResult = {
          ok: true,
          code,
          message,
          ...resultFields(payload || config),
          at: Date.now(),
          operationId: context && context.requestId ? String(context.requestId) : null
        };
      }

      function announce() {
        if (closed || !activePuppeteerId || typeof Puppet.announce !== "function") return;
        try { Puppet.announce({}, activePuppeteerId); }
        catch (error) {
          console.warn("[Puppet Client Position Controller] Presence announcement failed.", error);
        }
      }

      function setRuntimeState(nextState, nextReason, shouldAnnounce) {
        const beforeState = snapshotLockState();
        const beforeReason = reason ? reason.code : null;
        runtimeLockState = nextState;
        reason = nextReason
          ? {
            code: String(nextReason.code || "LOCK_STATE"),
            message: String(nextReason.message || "Position Lock state changed.")
          }
          : null;
        if (!shouldAnnounce) return;
        const afterState = snapshotLockState();
        const afterReason = reason ? reason.code : null;
        if (afterState !== beforeState || afterReason !== beforeReason) announce();
      }

      // ---- Pose application ----------------------------------------------

      function restoreActiveMapping(previousActive) {
        const player = playerCharacter();
        if (!player || typeof ROOT.PoseSetActive !== "function" || !isObject(previousActive)) {
          return false;
        }
        const savedInternal = internalApply;
        internalApply = true;
        try {
          if (typeof previousActive.BodyFull === "string" && previousActive.BodyFull) {
            ROOT.PoseSetActive(player, previousActive.BodyFull, false, false);
          } else {
            const upper = typeof previousActive.BodyUpper === "string" && previousActive.BodyUpper
              ? previousActive.BodyUpper : "BaseUpper";
            const lower = typeof previousActive.BodyLower === "string" && previousActive.BodyLower
              ? previousActive.BodyLower : "BaseLower";
            ROOT.PoseSetActive(player, upper, false, false);
            ROOT.PoseSetActive(player, lower, false, false);
          }
          return true;
        } catch (error) {
          console.warn("[Puppet Client Position Controller] Previous pose could not be restored.", error);
          return false;
        } finally {
          internalApply = savedInternal;
        }
      }

      // Validates availability and applies the verified pose. Throws on failure
      // after attempting to restore the previous pose.
      function applyTarget(target) {
        const state = SHARED.resolveState(target);
        if (!state) {
          throw failError("UNSUPPORTED_POSITION", "This position is not supported.");
        }
        const player = playerCharacter();
        if (!player) {
          throw failError("PLAYER_UNAVAILABLE", "The Bondage Club player character is unavailable on this client.");
        }
        if (typeof ROOT.PoseSetActive !== "function") {
          throw failError("GAME_API_UNAVAILABLE", "The Bondage Club pose API is unavailable on this client; the position was not changed.");
        }
        if (ROOT.CurrentScreen === "ChatRoom" && typeof ROOT.ServerSend !== "function") {
          throw failError("GAME_API_UNAVAILABLE", "The Bondage Club server send API is unavailable; the pose was not changed.");
        }
        const checked = stateAvailability(state);
        if (!checked.available) throw failError(checked.code, checked.message);

        const previousActive = clone(activeMapping());
        const previousEffective = clone(effectiveMapping());
        const previousSignature = mappingSignature(previousEffective);
        if (SHARED.matchesTarget(previousEffective, state)) {
          return { applied: false, previousActive };
        }

        const savedInternal = internalApply;
        internalApply = true;
        try {
          if (state.mode === "allfours") {
            ROOT.PoseSetActive(player, SHARED.ALL_FOURS.pose, false, false);
          } else {
            const arm = SHARED.getArmPosition(state.armPosition);
            const leg = SHARED.getLegPosition(state.legPosition);
            const current = SHARED.componentsFromMapping(effectiveMapping());
            if (current && current.mode === "individual") {
              // Change only the requested component; the other confirmed
              // component stays untouched.
              if (current.armPosition !== state.armPosition) {
                ROOT.PoseSetActive(player, arm.pose, false, false);
              }
              if (current.legPosition !== state.legPosition) {
                ROOT.PoseSetActive(player, leg.pose, false, false);
              }
            } else {
              // Leaving All Fours or an unknown mapping: apply both verified
              // individual components with ForceChange=false.
              ROOT.PoseSetActive(player, arm.pose, false, false);
              ROOT.PoseSetActive(player, leg.pose, false, false);
            }
          }
          if (!SHARED.matchesTarget(effectiveMapping(), state)) {
            throw failError(
              "VERIFY_FAILED",
              "Bondage Club did not accept this position with the Puppet's current restraints."
            );
          }
          const sync = syncPose();
          if (!sync.ok) throw failError(sync.code, sync.message);
          return { applied: true, previousActive };
        } catch (error) {
          if (mappingSignature(effectiveMapping()) !== previousSignature) {
            restoreActiveMapping(previousActive);
          }
          throw error;
        } finally {
          internalApply = savedInternal;
        }
      }

      function storedRecord() {
        try {
          const store = ROOT.PuppetClientAccountStore;
          if (!store || !activePuppeteerId || typeof store.getImposedControl !== "function") return null;
          return store.getImposedControl(activePuppeteerId, CONTROL_ID) || null;
        } catch (error) {
          return null;
        }
      }

      function pendingRollbackMatchesStore(rollback) {
        if (!rollback) return false;
        const record = storedRecord();
        if (!record) return rollback.previousRevision === null;
        if (rollback.previousRevision === null) return false;
        if (record.revision !== rollback.previousRevision) return false;
        if (rollback.previousPayload &&
            JSON.stringify(record.payload) !== JSON.stringify(rollback.previousPayload)) {
          return false;
        }
        if (rollback.relationshipId && record.relationshipId &&
            record.relationshipId !== rollback.relationshipId) {
          return false;
        }
        return true;
      }

      // Native Bondage Club Safeword can restore its own saved pose while a
      // tether still exists. Release enforcement immediately, persist a
      // disabled tombstone when possible, and never reconcile the old lock back
      // over the emergency pose.
      function releaseForSafeword() {
        const didLock = config.lockEnabled === true;
        pendingRollback = null;
        const nextConfig = SHARED.sanitisePayload(config);
        nextConfig.lockEnabled = false;
        if (didLock) {
          const store = ROOT.PuppetClientAccountStore;
          try {
            const Controls = ROOT.PuppetClientControls;
            if (store && Controls && activePuppeteerId &&
                typeof store.getImposedControl === "function" &&
                typeof store.saveImposedControl === "function" &&
                typeof Controls.createRecord === "function") {
              const existing = store.getImposedControl(activePuppeteerId, CONTROL_ID);
              if (existing && existing.enabled === true &&
                  (!activeRelationshipId || existing.relationshipId === activeRelationshipId)) {
                const nextRevision = existing.revision + 1;
                const record = Controls.createRecord({
                  controlId: CONTROL_ID,
                  enabled: false,
                  puppetAccountId: store.memberNumber,
                  puppeteerAccountId: activePuppeteerId,
                  relationshipId: existing.relationshipId,
                  revision: nextRevision,
                  updatedAt: Date.now(),
                  updatedBy: activePuppeteerId,
                  source: "puppeteer",
                  status: "disabled",
                  payload: nextConfig,
                  applied: false,
                  appliedAt: null,
                  lastError: null,
                  operationId: "safeword-" + String(Date.now())
                });
                store.saveImposedControl(record);
                currentRevision = nextRevision;
              }
            }
          } catch (error) {
            console.warn("[Puppet Client Position Controller] Safeword lock release could not be persisted.", error);
            // Never leave an enabled lock record that could restore after reload.
            // Removing the old record is the safe fallback when tombstone persistence fails.
            try {
              if (store && activePuppeteerId &&
                  typeof store.removeImposedControl === "function" &&
                  store.removeImposedControl(activePuppeteerId, CONTROL_ID)) {
                currentRevision = null;
              }
            } catch (removeError) {
              console.warn("[Puppet Client Position Controller] Safeword lock release could not remove the stale stored lock.", removeError);
            }
          }
        }
        config = nextConfig;
        runtimeLockState = "disabled";
        reason = null;
        lastReconcileFailure = null;
        if (didLock) {
          lastResult = {
            ok: true,
            code: "SAFEWORD_RELEASED",
            message: "Position Lock released by Safeword.",
            ...resultFields(config, false),
            at: Date.now(),
            operationId: null
          };
          announce();
        }
      }

      // ---- Hooks ---------------------------------------------------------

      function isLockActiveForHooks() {
        if (closed || safewordRevertDepth > 0 || !lockHookInstalled ||
            config.lockEnabled !== true || internalApply) {
          return false;
        }
        return relationshipStillValid();
      }

      function hookCharacter(args, preferredIndex) {
        if (!args || typeof args.length !== "number") return null;
        if (preferredIndex >= 0 && preferredIndex < args.length && isPlayerCharacter(args[preferredIndex])) {
          return args[preferredIndex];
        }
        for (let index = 0; index < args.length; index += 1) {
          if (isPlayerCharacter(args[index])) return args[index];
        }
        return null;
      }

      function reconcileLockedPose() {
        if (closed || safewordRevertDepth > 0 || config.lockEnabled !== true || !lockHookInstalled) return;
        if (!relationshipStillValid()) return;
        const caps = capabilitySnapshot();
        if (!caps.poseApi || !caps.availabilityApi) {
          setRuntimeState("temporarily-unavailable", {
            code: "GAME_API_UNAVAILABLE",
            message: "Position Lock cannot be maintained because the Bondage Club pose API is unavailable."
          }, true);
          return;
        }
        const state = SHARED.resolveState(config);
        if (!state) {
          setRuntimeState("failed", {
            code: "UNSUPPORTED_POSITION",
            message: "Position Lock cannot be maintained because the locked position is unsupported."
          }, true);
          return;
        }
        // Fast path for routine refreshes while the lock is already valid.
        if (runtimeLockState === "active" && !reason &&
            SHARED.matchesTarget(effectiveMapping(), state)) {
          return;
        }
        const availability = stateAvailability(state);
        if (!availability.available) {
          lastReconcileFailure = availability.code || "POSITION_UNAVAILABLE";
          setRuntimeState("temporarily-unavailable", {
            code: availability.code,
            message: availability.message
          }, true);
          return;
        }
        if (SHARED.matchesTarget(effectiveMapping(), state)) {
          lastReconcileFailure = null;
          if (runtimeLockState !== "active" || reason) {
            setRuntimeState("active", null, true);
          }
          return;
        }
        const now = Date.now();
        if (lastReconcileFailure && lastReconcileAt && now - lastReconcileAt < RECONCILE_THROTTLE_MS) {
          return;
        }
        lastReconcileAt = now;
        try {
          applyTarget(state);
          lastReconcileFailure = null;
          setRuntimeState("active", null, true);
        } catch (error) {
          const code = error && error.code ? error.code : "RECONCILE_FAILED";
          const message = errorMessage(error);
          lastReconcileFailure = code;
          const runtimeState = code === "POSITION_UNAVAILABLE" || code === "POSITION_RESTRICTED"
            ? "temporarily-unavailable" : "failed";
          setRuntimeState(runtimeState, { code, message }, true);
        }
      }

      function installHooks() {
        const api = modApi();
        if (!api || typeof api.hookFunction !== "function") {
          lockHookInstalled = false;
          return;
        }
        const removers = [];
        const addHook = (path, callback) => {
          const remove = api.hookFunction(path, HOOK_PRIORITY, callback);
          if (typeof remove !== "function") {
            throw new Error("The hook for " + path + " did not return a cleanup function.");
          }
          removers.push(remove);
        };
        try {
          addHook("DialogSelfMenuMapping.Pose._ClickButton", (args, next) => {
            if (isLockActiveForHooks() && hookCharacter(args, 1)) return undefined;
            return next(args);
          });
          addHook("ChatRoomToggleKneel", (args, next) => {
            if (isLockActiveForHooks()) return undefined;
            return next(args);
          });
          addHook("ChatRoomAttemptStandMinigameEnd", (args, next) => {
            if (isLockActiveForHooks()) return undefined;
            return next(args);
          });
          addHook("ChatRoomKneelStandAssist", (args, next) => {
            if (isLockActiveForHooks() && hookCharacter(args, 0)) return undefined;
            return next(args);
          });
          addHook("CharacterRefresh", (args, next) => {
            const result = next(args);
            try {
              const character = args && args[0];
              if (isPlayerCharacter(character) && config.lockEnabled === true &&
                  !internalApply && !closed && safewordRevertDepth === 0) {
                reconcileLockedPose();
              }
            } catch (error) {
              console.warn("[Puppet Client Position Controller] Pose reconciliation failed.", error);
            }
            return result;
          });
          try {
            addHook("ChatRoomSafewordRevert", (args, next) => {
              safewordRevertDepth += 1;
              try {
                releaseForSafeword();
                return next(args);
              } finally {
                safewordRevertDepth -= 1;
              }
            });
          } catch (safewordHookError) {
            console.warn("[Puppet Client Position Controller] Native Safeword hook could not be installed; the relationship check and clear path still protect the lock.", safewordHookError);
          }
          hookRemovers = removers;
          lockHookInstalled = true;
        } catch (error) {
          for (let index = removers.length - 1; index >= 0; index -= 1) {
            try { removers[index](); } catch (cleanupError) { /* ignore */ }
          }
          hookRemovers = [];
          lockHookInstalled = false;
          console.warn("[Puppet Client Position Controller] Pose hooks could not be installed; Position Lock is unavailable.", error);
        }
      }

      // ---- Commands ------------------------------------------------------

      function recognisedStoredPayload(raw) {
        if (!isObject(raw)) return false;
        if (typeof raw.positionId === "string") return SHARED.isSupportedPosition(raw.positionId);
        if (raw.mode === "allfours") {
          return raw.armPosition === undefined || raw.armPosition === null;
        }
        if (raw.mode === "individual") {
          return SHARED.isArmKey(raw.armPosition) && SHARED.isLegKey(raw.legPosition);
        }
        if (raw.armPosition !== undefined || raw.legPosition !== undefined) {
          return SHARED.isArmKey(raw.armPosition) && SHARED.isLegKey(raw.legPosition);
        }
        return false;
      }

      function resolveDesiredState(patch, previousConfig) {
        const previousState = SHARED.resolveState(previousConfig) || SHARED.sanitisePayload(previousConfig);
        const authoritative = SHARED.componentsFromMapping(effectiveMapping());
        const previousActive = previousState.mode === "individual" ? previousState : null;
        const lastArm = previousState.lastArmPosition || SHARED.DEFAULT_ARM_POSITION;
        const lastLeg = previousState.lastLegPosition || SHARED.DEFAULT_LEG_POSITION;
        const hasArm = Object.prototype.hasOwnProperty.call(patch, "armPosition") &&
          typeof patch.armPosition === "string";
        const hasLeg = Object.prototype.hasOwnProperty.call(patch, "legPosition") &&
          typeof patch.legPosition === "string";
        const lockNext = typeof patch.lockEnabled === "boolean"
          ? patch.lockEnabled : previousState.lockEnabled === true;
        const patchHasActiveChange = hasArm || hasLeg || patch.mode !== undefined;
        if (!patchHasActiveChange) {
          // Lock-only change: capture the Puppet's actual confirmed pose when
          // available, otherwise keep the current confirmed configuration.
          if (authoritative) {
            return SHARED.sanitisePayload({
              mode: authoritative.mode,
              armPosition: authoritative.mode === "individual" ? authoritative.armPosition : null,
              legPosition: authoritative.mode === "individual" ? authoritative.legPosition : null,
              lastArmPosition: previousState.lastArmPosition,
              lastLegPosition: previousState.lastLegPosition,
              lockEnabled: lockNext
            });
          }
          return SHARED.sanitisePayload({
            ...previousState,
            lockEnabled: lockNext
          });
        }
        const requestedMode = patch.mode || (hasArm || hasLeg ? "individual" : previousState.mode);
        if (requestedMode === "allfours") {
          return SHARED.sanitisePayload({
            mode: "allfours",
            armPosition: null,
            legPosition: null,
            lastArmPosition: previousActive ? previousActive.armPosition : lastArm,
            lastLegPosition: previousActive ? previousActive.legPosition : lastLeg,
            lockEnabled: typeof patch.lockEnabled === "boolean"
              ? patch.lockEnabled : previousState.lockEnabled === true
          });
        }
        let arm;
        let leg;
        if (previousState.mode === "individual" && authoritative && authoritative.mode === "individual") {
          // Use the Puppet's authoritative unchanged component, never a stale
          // value from the Puppeteer UI.
          arm = hasArm ? patch.armPosition : (authoritative.armPosition || previousActive.armPosition);
          leg = hasLeg ? patch.legPosition : (authoritative.legPosition || previousActive.legPosition);
        } else if (previousState.mode === "individual") {
          arm = hasArm ? patch.armPosition : previousActive.armPosition;
          leg = hasLeg ? patch.legPosition : previousActive.legPosition;
        } else {
          // Leaving All Fours: requested component plus remembered preference
          // for the other component.
          arm = hasArm ? patch.armPosition : lastArm;
          leg = hasLeg ? patch.legPosition : lastLeg;
        }
        if (!SHARED.isArmKey(arm) || !SHARED.isLegKey(leg)) return null;
        return SHARED.sanitisePayload({
          mode: "individual",
          armPosition: arm,
          legPosition: leg,
          lastArmPosition: arm,
          lastLegPosition: leg,
          lockEnabled: typeof patch.lockEnabled === "boolean"
            ? patch.lockEnabled : previousState.lockEnabled === true
        });
      }

      function onSet(payload, context) {
        updateIdentity(context);
        const restoreMode = !!(context && context.isRestore);
        const raw = payload;
        let next;
        pendingRollback = null;

        if (restoreMode) {
          if (!recognisedStoredPayload(raw)) {
            config = SHARED.sanitisePayload(SHARED.defaultPayload());
            setRuntimeState("failed", {
              code: "INVALID_STORED_POSITION",
              message: "The saved Position Controller record has an unsupported position and was not restored."
            }, false);
            lastResult = {
              ok: false,
              code: "INVALID_STORED_POSITION",
              message: "The saved Position Controller record has an unsupported position and was not restored.",
              ...resultFields(config, false),
              at: Date.now(),
              operationId: context && context.requestId ? String(context.requestId) : null
            };
            if (context && context.controlRevision !== undefined && context.controlRevision !== null) {
              currentRevision = context.controlRevision;
            }
            writeControlPayload(context, config);
            if (context && typeof context.markControlInactive === "function") {
              context.markControlInactive("invalid-position");
            }
            return snapshot();
          }
          next = SHARED.sanitisePayload(raw);
        } else {
          const checked = SHARED.validatePayload(raw);
          if (!checked.ok) {
            const message = (checked.errors && checked.errors[0]) ||
              "The Position Controller settings are invalid.";
            recordFailure("INVALID_PAYLOAD", message, raw && typeof raw === "object" ? raw : null);
            if (config.lockEnabled !== true) {
              runtimeLockState = "failed";
              reason = { code: "INVALID_PAYLOAD", message };
            }
            throw failError("INVALID_PAYLOAD", message);
          }
          const previousConfig = clone(config);
          const patch = checked.payload;
          const hasComponentPatch = patch.mode !== undefined ||
            Object.prototype.hasOwnProperty.call(patch, "armPosition") ||
            Object.prototype.hasOwnProperty.call(patch, "legPosition");
          // Turning Position Lock off always succeeds for the current confirmed
          // position, even if the pose API or pose availability changed.
          if (!hasComponentPatch && patch.lockEnabled === false && config.lockEnabled === true) {
            const previousState = SHARED.resolveState(config) || SHARED.sanitisePayload(config);
            config = SHARED.sanitisePayload({ ...previousState, lockEnabled: false });
            setRuntimeState("disabled", null, false);
            lastReconcileFailure = null;
            if (context && context.controlRevision !== undefined && context.controlRevision !== null) {
              currentRevision = context.controlRevision;
            }
            recordSuccess("LOCK_DISABLED", "Position Lock disabled; normal pose selection restored.", config, context);
            writeControlPayload(context, config);
            return snapshot();
          }
          next = resolveDesiredState(patch, previousConfig);
          if (!next) {
            const message = "Choose a supported arm and leg position.";
            recordFailure("INVALID_PAYLOAD", message, checked.payload);
            if (config.lockEnabled !== true) {
              runtimeLockState = "failed";
              reason = { code: "INVALID_PAYLOAD", message };
            }
            throw failError("INVALID_PAYLOAD", message);
          }
        }

        if (restoreMode && next.lockEnabled !== true) {
          config = { ...next, lockEnabled: false };
          setRuntimeState("disabled", null, false);
          lastResult = null;
          if (context && context.controlRevision !== undefined && context.controlRevision !== null) {
            currentRevision = context.controlRevision;
          }
          writeControlPayload(context, config);
          return snapshot();
        }

        if (restoreMode && next.lockEnabled === true) {
          const target = SHARED.resolveState(next);
          const caps = capabilitySnapshot();
          if (!target || !caps.poseApi || !caps.availabilityApi || !caps.lockEnforcement) {
            const code = !target ? "UNSUPPORTED_POSITION" : "LOCK_ENFORCEMENT_UNAVAILABLE";
            const message = !target
              ? "The saved Position Controller position is unsupported and was not restored."
              : "Position Lock cannot be restored because the Bondage Club pose or hook API is unavailable.";
            config = { ...next, lockEnabled: false };
            setRuntimeState("failed", { code, message }, false);
            lastResult = {
              ok: false, code, message,
              ...resultFields(config, false),
              at: Date.now(), operationId: context && context.requestId ? String(context.requestId) : null
            };
            if (context && context.controlRevision !== undefined && context.controlRevision !== null) {
              currentRevision = context.controlRevision;
            }
            writeControlPayload(context, config);
            if (context && typeof context.markControlInactive === "function") context.markControlInactive(code);
            return snapshot();
          }
          const availability = stateAvailability(target);
          if (!availability.available) {
            config = { ...next, lockEnabled: false };
            setRuntimeState("temporarily-unavailable", {
              code: availability.code,
              message: availability.message
            }, false);
            lastResult = {
              ok: false, code: availability.code, message: availability.message,
              ...resultFields(config, false), at: Date.now(),
              operationId: context && context.requestId ? String(context.requestId) : null
            };
            if (context && context.controlRevision !== undefined && context.controlRevision !== null) {
              currentRevision = context.controlRevision;
            }
            writeControlPayload(context, config);
            if (context && typeof context.markControlInactive === "function") {
              context.markControlInactive(availability.code || "position-unavailable");
            }
            return snapshot();
          }
          try {
            if (!SHARED.matchesTarget(effectiveMapping(), target)) applyTarget(target);
          } catch (error) {
            const code = error && error.code ? error.code : "RESTORE_FAILED";
            const message = errorMessage(error);
            config = { ...next, lockEnabled: false };
            const runtimeState = code === "POSITION_UNAVAILABLE" || code === "POSITION_RESTRICTED"
              ? "temporarily-unavailable" : "failed";
            setRuntimeState(runtimeState, { code, message }, false);
            lastResult = {
              ok: false, code, message,
              ...resultFields(config, false),
              at: Date.now(), operationId: context && context.requestId ? String(context.requestId) : null
            };
            if (context && context.controlRevision !== undefined && context.controlRevision !== null) {
              currentRevision = context.controlRevision;
            }
            writeControlPayload(context, config);
            if (context && typeof context.markControlInactive === "function") context.markControlInactive(code);
            return snapshot();
          }
          config = { ...next, lockEnabled: true };
          setRuntimeState("active", null, false);
          lastResult = null;
          lastReconcileFailure = null;
          if (context && context.controlRevision !== undefined && context.controlRevision !== null) {
            currentRevision = context.controlRevision;
          }
          writeControlPayload(context, config);
          return snapshot();
        }

        const previousConfig = clone(config);
        const previousState = SHARED.resolveState(previousConfig) || SHARED.sanitisePayload(previousConfig);
        const desiredState = SHARED.resolveState(next);
        if (!desiredState) {
          const message = "Choose a supported arm and leg position.";
          recordFailure("UNSUPPORTED_POSITION", message, next);
          if (previousConfig.lockEnabled !== true) {
            runtimeLockState = "failed";
            reason = { code: "UNSUPPORTED_POSITION", message };
          }
          throw failError("UNSUPPORTED_POSITION", message);
        }

        // Disabling the lock with the same active position must always work,
        // even when the pose API is unavailable or the pose became unavailable.
        if (next.lockEnabled === false && previousConfig.lockEnabled === true &&
            sameActiveState(previousState, desiredState)) {
          config = { ...next, lockEnabled: false };
          setRuntimeState("disabled", null, false);
          lastReconcileFailure = null;
          if (context && context.controlRevision !== undefined && context.controlRevision !== null) {
            currentRevision = context.controlRevision;
          }
          recordSuccess("LOCK_DISABLED", "Position Lock disabled; normal pose selection restored.", config, context);
          writeControlPayload(context, config);
          return snapshot();
        }

        const caps = capabilitySnapshot();
        if (!caps.poseApi || !caps.availabilityApi) {
          const message = "The Bondage Club pose API is unavailable on this client; the position was not changed.";
          recordFailure("GAME_API_UNAVAILABLE", message, next);
          if (previousConfig.lockEnabled !== true) {
            runtimeLockState = "failed";
            reason = { code: "GAME_API_UNAVAILABLE", message };
          }
          throw failError("GAME_API_UNAVAILABLE", message);
        }
        if (next.lockEnabled === true && !caps.lockEnforcement) {
          const message = "Position Lock cannot be enforced because the Bondage Club hook API is unavailable on this client.";
          recordFailure("LOCK_ENFORCEMENT_UNAVAILABLE", message, next);
          if (previousConfig.lockEnabled !== true) {
            runtimeLockState = "failed";
            reason = { code: "LOCK_ENFORCEMENT_UNAVAILABLE", message };
          }
          throw failError("LOCK_ENFORCEMENT_UNAVAILABLE", message);
        }

        const availability = stateAvailability(desiredState);
        if (!availability.available) {
          recordFailure(availability.code, availability.message, next);
          if (previousConfig.lockEnabled !== true) {
            runtimeLockState = "failed";
            reason = { code: availability.code, message: availability.message };
          }
          throw failError(availability.code, availability.message);
        }

        const previousStored = storedRecord();
        const rollbackSnapshot = {
          previousRevision: previousStored ? previousStored.revision : null,
          previousPayload: previousStored ? clone(previousStored.payload) : null,
          relationshipId: activeRelationshipId || (previousStored && previousStored.relationshipId) || null,
          previousConfig: clone(previousConfig),
          previousActive: clone(activeMapping())
        };
        const alreadyCurrent = SHARED.matchesTarget(effectiveMapping(), desiredState);
        if (alreadyCurrent) {
          config = { ...next, lockEnabled: next.lockEnabled === true };
          setRuntimeState(config.lockEnabled ? "active" : "disabled", null, false);
          lastReconcileFailure = null;
          if (context && context.controlRevision !== undefined && context.controlRevision !== null) {
            currentRevision = context.controlRevision;
          }
          const lockChanged = previousConfig.lockEnabled !== config.lockEnabled;
          recordSuccess(
            config.lockEnabled ? "LOCK_ACTIVE" : (lockChanged ? "LOCK_DISABLED" : "ALREADY_ACTIVE"),
            config.lockEnabled
              ? "Position Lock is active for the current position."
              : (lockChanged ? "Position Lock disabled." : "The Puppet is already in this position."),
            config,
            context
          );
          pendingRollback = rollbackSnapshot;
          writeControlPayload(context, config);
          return snapshot();
        }

        try {
          applyTarget(desiredState);
        } catch (error) {
          const code = error && error.code ? error.code : "APPLY_FAILED";
          const message = errorMessage(error);
          recordFailure(code, message, next);
          if (previousConfig.lockEnabled !== true) {
            runtimeLockState = "failed";
            reason = { code, message };
          }
          throw failError(code, message);
        }

        config = { ...next, lockEnabled: next.lockEnabled === true };
        setRuntimeState(config.lockEnabled ? "active" : "disabled", null, false);
        lastReconcileFailure = null;
        if (context && context.controlRevision !== undefined && context.controlRevision !== null) {
          currentRevision = context.controlRevision;
        }
        recordSuccess(
          config.lockEnabled ? "LOCK_ACTIVE" : "POSITION_APPLIED",
          config.lockEnabled ? "Position applied. Position Lock is active." : "Position applied.",
          config,
          context
        );
        pendingRollback = rollbackSnapshot;
        writeControlPayload(context, config);
        return snapshot();
      }

      function onClear(payload, context) {
        updateIdentity(context);
        const rollbackContext = !!(context && context.isRestore && !context.puppeteerId);
        if (rollbackContext && pendingRollback && relationshipStillValid() &&
            pendingRollbackMatchesStore(pendingRollback)) {
          const previous = pendingRollback;
          pendingRollback = null;
          if (isObject(previous.previousActive) &&
              mappingSignature(effectiveMapping()) !== mappingSignature(previous.previousActive)) {
            if (restoreActiveMapping(previous.previousActive)) {
              if (ROOT.CurrentScreen === "ChatRoom" && typeof ROOT.ServerSend === "function") {
                try {
                  ROOT.ServerSend("ChatRoomCharacterPoseUpdate", { Pose: activePoseList() });
                } catch (error) {
                  console.warn("[Puppet Client Position Controller] Rolled-back pose sync failed.", error);
                }
              }
            }
          }
          config = SHARED.sanitisePayload(previous.previousConfig || SHARED.defaultPayload());
          setRuntimeState(config.lockEnabled ? "active" : "disabled", null, false);
          lastResult = null;
          lastReconcileFailure = null;
          currentRevision = previous.previousRevision !== null ? previous.previousRevision : null;
          writeControlPayload(context, config);
          return snapshot();
        }
        pendingRollback = null;
        config = SHARED.sanitisePayload(SHARED.defaultPayload());
        config.lockEnabled = false;
        setRuntimeState("disabled", null, false);
        lastResult = null;
        lastReconcileFailure = null;
        currentRevision = context && context.controlRevision !== undefined && context.controlRevision !== null
          ? context.controlRevision : null;
        writeControlPayload(context, config);
        return snapshot();
      }

      function onGet(payload, context) {
        const relation = checkRelationship(context, context && context.puppeteerId);
        if (!relation.ok) return reject(context, relation.code, relation.message);
        activePuppeteerId = context && context.puppeteerId ? String(context.puppeteerId) : activePuppeteerId;
        activeRelationshipId = relation.relationshipId;
        return snapshot();
      }

      function cleanup() {
        if (closed) return;
        closed = true;
        internalApply = false;
        for (let index = hookRemovers.length - 1; index >= 0; index -= 1) {
          try { hookRemovers[index](); }
          catch (error) {
            console.warn("[Puppet Client Position Controller] Hook cleanup failed:", error);
          }
        }
        hookRemovers = [];
        lockHookInstalled = false;
        try { stopPresence?.(); } catch (error) { /* ignore */ }
        stopPresence = null;
        for (let index = unregisterCommands.length - 1; index >= 0; index -= 1) {
          try { unregisterCommands[index]?.(); }
          catch (error) {
            console.warn("[Puppet Client Position Controller] Command cleanup failed:", error);
          }
        }
        unregisterCommands.length = 0;
        config = SHARED.sanitisePayload(SHARED.defaultPayload());
        runtimeLockState = "disabled";
        reason = null;
        lastResult = null;
        activePuppeteerId = null;
        activeRelationshipId = null;
        currentRevision = null;
        lastReconcileFailure = null;
        safewordRevertDepth = 0;
        pendingRollback = null;
      }

      try {
        installHooks();
        unregisterCommands.push(Puppet.registerCommand("positionController.set", onSet, {
          controlId: CONTROL_ID,
          action: "set",
          defaultPayload: SHARED.defaultPayload()
        }));
        unregisterCommands.push(Puppet.registerCommand("positionController.clear", onClear, {
          controlId: CONTROL_ID,
          action: "clear"
        }));
        unregisterCommands.push(Puppet.registerCommand("positionController.get", onGet, {
          controlId: CONTROL_ID,
          action: "get"
        }));
        if (typeof Puppet.registerPresenceProvider === "function") {
          stopPresence = Puppet.registerPresenceProvider(() => ({
            positionController: snapshot()
          }));
        }
      } catch (error) {
        cleanup();
        console.warn("[Puppet Client Position Controller] Registration failed.", error);
        return;
      }

      return cleanup;
    }
  });
  console.info("[Puppet Client Position Controller] executor registered.");
})();
