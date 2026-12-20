/* Puppet Client Position Controller shared model: verified pose catalogue,
 * strict payload validation, pose mapping matching and display labels.
 * Pure helpers only: no DOM, network, timers or game globals.
 *
 * Verified Bondage Club pose names:
 * - BodyUpper: BaseUpper, Yoked, OverTheHead, BackBoxTie, BackElbowTouch, BackCuffs
 * - BodyLower: BaseLower, LegsClosed, Kneel, KneelingSpread
 * - BodyFull: AllFours (requires supporting items / AllowedActivePose)
 */
(() => {
  "use strict";

  const ROOT = typeof window !== "undefined" ? window : globalThis;
  const CONTROL_ID = "position-controller";
  const LOCK_STATES = Object.freeze([
    "disabled", "enabling", "awaiting-confirmation", "active", "updating",
    "temporarily-unavailable", "failed", "disconnected", "cancelled"
  ]);

  const ARM_POSES = Object.freeze([
    Object.freeze({ key: "down", pose: "BaseUpper", label: "Arms Down" }),
    Object.freeze({ key: "yoked", pose: "Yoked", label: "Arms Spread" }),
    Object.freeze({ key: "up", pose: "OverTheHead", label: "Arms Up" }),
    Object.freeze({ key: "back", pose: "BackBoxTie", label: "Hands Behind Back" }),
    Object.freeze({ key: "elbows", pose: "BackElbowTouch", label: "Elbows Behind Back" }),
    Object.freeze({ key: "wrists", pose: "BackCuffs", label: "Wrists Behind Back" })
  ]);

  const LOWER_POSES = Object.freeze([
    Object.freeze({ key: "stand", pose: "BaseLower", title: "Standing" }),
    Object.freeze({ key: "closed", pose: "LegsClosed", title: "Standing · Legs Closed" }),
    Object.freeze({ key: "kneel", pose: "Kneel", title: "Kneeling" }),
    Object.freeze({ key: "kneelspread", pose: "KneelingSpread", title: "Kneeling · Legs Spread" })
  ]);

  const GROUP_ORDER = Object.freeze([
    Object.freeze({ key: "stand", lowerKey: "stand" }),
    Object.freeze({ key: "closed", lowerKey: "closed" }),
    Object.freeze({ key: "kneel", lowerKey: "kneel" }),
    Object.freeze({ key: "kneelspread", lowerKey: "kneelspread" }),
    Object.freeze({ key: "full", lowerKey: null })
  ]);

  function isObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }

  function clone(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  const positions = [];
  for (const group of GROUP_ORDER) {
    if (group.key === "full") {
      positions.push(Object.freeze({
        id: "allfours",
        label: "All Fours",
        shortLabel: "All Fours",
        group: "full",
        groupTitle: "Full body",
        kind: "full",
        fullPose: "AllFours",
        icon: "allfours",
        tooltip: "All Fours (BodyFull AllFours; requires supporting items)"
      }));
      continue;
    }
    const lower = LOWER_POSES.find(item => item.key === group.lowerKey);
    for (const arm of ARM_POSES) {
      const id = group.key + "-" + arm.key;
      positions.push(Object.freeze({
        id,
        label: lower.title + ", " + arm.label,
        shortLabel: arm.label,
        group: group.key,
        groupTitle: lower.title,
        kind: "combo",
        armPose: arm.pose,
        lowerPose: lower.pose,
        icon: id,
        tooltip: lower.title + ", " + arm.label + " (" + arm.pose + " + " + lower.pose + ")"
      }));
    }
  }
  const POSITIONS = Object.freeze(positions);
  const DEFAULT_POSITION_ID = "stand-down";
  const POSITION_BY_ID = new Map(POSITIONS.map(position => [position.id, position]));

  const GROUPS = Object.freeze(GROUP_ORDER.map(group => {
    const groupPositions = POSITIONS.filter(position => position.group === group.key);
    return Object.freeze({
      key: group.key,
      title: groupPositions.length ? groupPositions[0].groupTitle : group.key,
      positions: Object.freeze(groupPositions)
    });
  }));

  function getPosition(id) {
    return typeof id === "string" ? (POSITION_BY_ID.get(id) || null) : null;
  }

  function isSupportedPosition(id) {
    return !!getPosition(id);
  }

  function listPositions() {
    return POSITIONS.slice();
  }

  function listGroups() {
    return GROUPS.map(group => ({
      key: group.key,
      title: group.title,
      positions: group.positions.slice()
    }));
  }

  function defaultPayload() {
    return { positionId: DEFAULT_POSITION_ID, lockEnabled: false };
  }

  function validatePayload(input) {
    if (!isObject(input)) {
      return { ok: false, errors: ["Position Controller settings must be an object."], payload: null };
    }
    const errors = [];
    if (typeof input.positionId !== "string" || !isSupportedPosition(input.positionId)) {
      errors.push("Choose a supported Bondage Club position.");
    }
    if (typeof input.lockEnabled !== "boolean") {
      errors.push("Position Lock must be on or off.");
    }
    if (errors.length) return { ok: false, errors, payload: null };
    return {
      ok: true,
      errors: [],
      payload: { positionId: input.positionId, lockEnabled: input.lockEnabled }
    };
  }

  // Lenient read for stored records and restore. Unknown positions fall back to
  // the verified default; the executor separately rejects invalid restored IDs.
  function sanitisePayload(input) {
    const result = defaultPayload();
    if (!isObject(input)) return result;
    if (typeof input.positionId === "string" && isSupportedPosition(input.positionId)) {
      result.positionId = input.positionId;
    }
    if (typeof input.lockEnabled === "boolean") result.lockEnabled = input.lockEnabled;
    return result;
  }

  function resolvePosition(target) {
    if (typeof target === "string") return getPosition(target);
    if (isObject(target) && typeof target.id === "string") return getPosition(target.id);
    return null;
  }

  function expectedPoseMapping(target) {
    const position = resolvePosition(target);
    if (!position) return null;
    if (position.kind === "full") return { BodyFull: position.fullPose };
    return { BodyUpper: position.armPose, BodyLower: position.lowerPose };
  }

  function matchesTarget(mapping, target) {
    const position = resolvePosition(target);
    if (!position || !isObject(mapping)) return false;
    if (position.kind === "full") return mapping.BodyFull === position.fullPose;
    if (mapping.BodyFull) return false;
    const upper = mapping.BodyUpper || "BaseUpper";
    const lower = mapping.BodyLower || "BaseLower";
    return upper === position.armPose && lower === position.lowerPose;
  }

  function matchPosition(mapping) {
    if (!isObject(mapping)) return null;
    for (const position of POSITIONS) {
      if (matchesTarget(mapping, position)) return position.id;
    }
    return null;
  }

  function labelForPosition(id) {
    const position = getPosition(id);
    return position ? position.label : String(id == null ? "" : id);
  }

  ROOT.PuppetClientPositionShared = Object.freeze({
    CONTROL_ID,
    LOCK_STATES,
    POSITIONS,
    GROUPS,
    DEFAULT_POSITION_ID,
    ARM_POSES,
    LOWER_POSES,
    clone,
    getPosition,
    isSupportedPosition,
    listPositions,
    listGroups,
    defaultPayload,
    validatePayload,
    sanitisePayload,
    expectedPoseMapping,
    matchesTarget,
    matchPosition,
    labelForPosition
  });
  console.info("[Puppet Client Position Controller] Shared model ready.");
})();
