/* Puppet Client Position Controller shared model.
 * Independent arm/hand and leg positions plus one combined All Fours state.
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
  const MODES = Object.freeze(["individual", "allfours"]);

  const ARM_POSITIONS = Object.freeze([
    Object.freeze({ key: "down", pose: "BaseUpper", label: "Arms Down", shortLabel: "Down" }),
    Object.freeze({ key: "yoked", pose: "Yoked", label: "Arms Spread", shortLabel: "Spread" }),
    Object.freeze({ key: "up", pose: "OverTheHead", label: "Arms Up", shortLabel: "Up" }),
    Object.freeze({ key: "back", pose: "BackBoxTie", label: "Hands Behind Back", shortLabel: "Behind Back" }),
    Object.freeze({ key: "elbows", pose: "BackElbowTouch", label: "Elbows Behind Back", shortLabel: "Elbows" }),
    Object.freeze({ key: "wrists", pose: "BackCuffs", label: "Wrists Behind Back", shortLabel: "Wrists" })
  ]);

  const LEG_POSITIONS = Object.freeze([
    Object.freeze({ key: "stand", pose: "BaseLower", title: "Standing", label: "Standing" }),
    Object.freeze({ key: "closed", pose: "LegsClosed", title: "Standing · Legs Closed", label: "Legs Closed" }),
    Object.freeze({ key: "kneel", pose: "Kneel", title: "Kneeling", label: "Kneeling" }),
    Object.freeze({ key: "kneelspread", pose: "KneelingSpread", title: "Kneeling · Legs Spread", label: "Knees Spread" })
  ]);

  const ALL_FOURS = Object.freeze({
    id: "allfours",
    key: "allfours",
    pose: "AllFours",
    label: "All Fours",
    shortLabel: "All Fours",
    kind: "full",
    tooltip: "All Fours (BodyFull AllFours; requires supporting items)"
  });

  const DEFAULT_ARM_POSITION = "down";
  const DEFAULT_LEG_POSITION = "stand";
  const ARM_BY_KEY = new Map(ARM_POSITIONS.map(item => [item.key, item]));
  const LEG_BY_KEY = new Map(LEG_POSITIONS.map(item => [item.key, item]));
  const ARM_BY_POSE = new Map(ARM_POSITIONS.map(item => [item.pose, item]));
  const LEG_BY_POSE = new Map(LEG_POSITIONS.map(item => [item.pose, item]));

  // Backwards-compatible export name for older callers.
  const LOWER_POSES = LEG_POSITIONS;

  function isObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }

  function clone(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  function isArmKey(value) {
    return typeof value === "string" && ARM_BY_KEY.has(value);
  }

  function isLegKey(value) {
    return typeof value === "string" && LEG_BY_KEY.has(value);
  }

  function getArmPosition(key) {
    return isArmKey(key) ? ARM_BY_KEY.get(key) : null;
  }

  function getLegPosition(key) {
    return isLegKey(key) ? LEG_BY_KEY.get(key) : null;
  }

  function listArmPositions() {
    return ARM_POSITIONS.slice();
  }

  function listLegPositions() {
    return LEG_POSITIONS.slice();
  }

  function defaultPayload() {
    return {
      mode: "individual",
      armPosition: DEFAULT_ARM_POSITION,
      legPosition: DEFAULT_LEG_POSITION,
      lockEnabled: false,
      lastArmPosition: DEFAULT_ARM_POSITION,
      lastLegPosition: DEFAULT_LEG_POSITION
    };
  }

  function legacyPositionIdFromState(state) {
    const clean = sanitisePayload(state);
    if (clean.mode === "allfours") return "allfours";
    return clean.legPosition + "-" + clean.armPosition;
  }

  function parseLegacyPositionId(id) {
    if (typeof id !== "string") return null;
    if (id === "allfours") {
      return { mode: "allfours", armPosition: null, legPosition: null };
    }
    const match = /^([a-z]+)-([a-z]+)$/.exec(id);
    if (!match) return null;
    if (!isLegKey(match[1]) || !isArmKey(match[2])) return null;
    return { mode: "individual", armPosition: match[2], legPosition: match[1] };
  }

  function getPosition(id) {
    const parsed = parseLegacyPositionId(id);
    if (!parsed) return null;
    if (parsed.mode === "allfours") {
      return {
        id: "allfours",
        label: ALL_FOURS.label,
        shortLabel: ALL_FOURS.shortLabel,
        kind: "full",
        fullPose: ALL_FOURS.pose,
        tooltip: ALL_FOURS.tooltip
      };
    }
    const arm = getArmPosition(parsed.armPosition);
    const leg = getLegPosition(parsed.legPosition);
    return {
      id,
      label: leg.title + ", " + arm.label,
      shortLabel: arm.label,
      kind: "combo",
      armKey: arm.key,
      legKey: leg.key,
      armPose: arm.pose,
      lowerPose: leg.pose,
      tooltip: leg.title + ", " + arm.label + " (" + arm.pose + " + " + leg.pose + ")"
    };
  }

  function isSupportedPosition(id) {
    return !!getPosition(id);
  }

  function validatePayload(input) {
    if (!isObject(input)) {
      return { ok: false, errors: ["Position Controller settings must be an object."], payload: null };
    }
    const allowed = new Set([
      "mode", "armPosition", "legPosition", "lockEnabled",
      "lastArmPosition", "lastLegPosition"
    ]);
    const errors = [];
    const keys = Object.keys(input);
    for (const key of keys) {
      if (!allowed.has(key)) errors.push("Unknown Position Controller field: " + key + ".");
    }
    if (!keys.some(key => key === "mode" || key === "armPosition" ||
        key === "legPosition" || key === "lockEnabled")) {
      errors.push("Choose an arm position, leg position, All Fours or Position Lock.");
    }
    if (input.mode !== undefined && !MODES.includes(input.mode)) {
      errors.push("Position mode must be individual or allfours.");
    }
    const hasArm = Object.prototype.hasOwnProperty.call(input, "armPosition");
    const hasLeg = Object.prototype.hasOwnProperty.call(input, "legPosition");
    if (hasArm) {
      if (input.armPosition === null) {
        if (input.mode !== "allfours") {
          errors.push("Choose an arm position, or select All Fours.");
        }
      } else if (!isArmKey(input.armPosition)) {
        errors.push("Choose a supported arm/hand position.");
      }
    }
    if (hasLeg) {
      if (input.legPosition === null) {
        if (input.mode !== "allfours") {
          errors.push("Choose a leg position, or select All Fours.");
        }
      } else if (!isLegKey(input.legPosition)) {
        errors.push("Choose a supported leg position.");
      }
    }
    if (input.mode === "allfours" &&
        ((hasArm && input.armPosition !== null) || (hasLeg && input.legPosition !== null))) {
      errors.push("All Fours cannot be combined with an individual arm or leg position.");
    }
    if (input.lockEnabled !== undefined && typeof input.lockEnabled !== "boolean") {
      errors.push("Position Lock must be on or off.");
    }
    if (input.lastArmPosition !== undefined && !isArmKey(input.lastArmPosition)) {
      errors.push("Saved arm/hand preference is invalid.");
    }
    if (input.lastLegPosition !== undefined && !isLegKey(input.lastLegPosition)) {
      errors.push("Saved leg preference is invalid.");
    }
    if (errors.length) return { ok: false, errors, payload: null };
    const payload = {};
    for (const key of keys) payload[key] = input[key];
    return { ok: true, errors: [], payload };
  }

  // Lenient parser for stored records, restore and legacy positionId migration.
  function sanitisePayload(input) {
    const result = defaultPayload();
    if (!isObject(input)) return result;

    let legacy = null;
    if (typeof input.positionId === "string") {
      legacy = parseLegacyPositionId(input.positionId);
    }
    const legacyMode = legacy ? legacy.mode : null;
    const legacyArm = legacy && legacy.armPosition ? legacy.armPosition : null;
    const legacyLeg = legacy && legacy.legPosition ? legacy.legPosition : null;

    const inputMode = input.mode === "allfours" || input.mode === "individual"
      ? input.mode : null;
    const mode = inputMode || legacyMode || "individual";
    const inputArm = isArmKey(input.armPosition) ? input.armPosition : null;
    const inputLeg = isLegKey(input.legPosition) ? input.legPosition : null;
    const lastArm = isArmKey(input.lastArmPosition)
      ? input.lastArmPosition : (inputArm || legacyArm || DEFAULT_ARM_POSITION);
    const lastLeg = isLegKey(input.lastLegPosition)
      ? input.lastLegPosition : (inputLeg || legacyLeg || DEFAULT_LEG_POSITION);

    result.mode = mode;
    if (mode === "allfours") {
      result.armPosition = null;
      result.legPosition = null;
      result.lastArmPosition = lastArm;
      result.lastLegPosition = lastLeg;
    } else {
      const arm = inputArm || legacyArm || lastArm || DEFAULT_ARM_POSITION;
      const leg = inputLeg || legacyLeg || lastLeg || DEFAULT_LEG_POSITION;
      result.armPosition = arm;
      result.legPosition = leg;
      result.lastArmPosition = arm;
      result.lastLegPosition = leg;
    }
    if (typeof input.lockEnabled === "boolean") result.lockEnabled = input.lockEnabled;
    else if (typeof input.locked === "boolean") result.lockEnabled = input.locked;
    return result;
  }

  // Resolve a canonical active state (arm/leg key validation, no defaults).
  function resolveState(target) {
    if (typeof target === "string") {
      const parsed = parseLegacyPositionId(target);
      if (!parsed) return null;
      return {
        mode: parsed.mode,
        armPosition: parsed.armPosition,
        legPosition: parsed.legPosition,
        lastArmPosition: parsed.armPosition || DEFAULT_ARM_POSITION,
        lastLegPosition: parsed.legPosition || DEFAULT_LEG_POSITION
      };
    }
    if (!isObject(target) || !MODES.includes(target.mode)) return null;
    if (target.mode === "allfours") {
      return {
        mode: "allfours",
        armPosition: null,
        legPosition: null,
        lastArmPosition: isArmKey(target.lastArmPosition) ? target.lastArmPosition : DEFAULT_ARM_POSITION,
        lastLegPosition: isLegKey(target.lastLegPosition) ? target.lastLegPosition : DEFAULT_LEG_POSITION
      };
    }
    if (!isArmKey(target.armPosition) || !isLegKey(target.legPosition)) return null;
    return {
      mode: "individual",
      armPosition: target.armPosition,
      legPosition: target.legPosition,
      lastArmPosition: isArmKey(target.lastArmPosition) ? target.lastArmPosition : target.armPosition,
      lastLegPosition: isLegKey(target.lastLegPosition) ? target.lastLegPosition : target.legPosition
    };
  }

  function expectedPoseMapping(target) {
    const state = resolveState(target);
    if (!state) return null;
    if (state.mode === "allfours") return { BodyFull: ALL_FOURS.pose };
    return {
      BodyUpper: getArmPosition(state.armPosition).pose,
      BodyLower: getLegPosition(state.legPosition).pose
    };
  }

  function componentsFromMapping(mapping) {
    if (!isObject(mapping)) return null;
    if (mapping.BodyFull) {
      if (mapping.BodyFull !== ALL_FOURS.pose) return null;
      return { mode: "allfours", armPosition: null, legPosition: null };
    }
    const arm = ARM_BY_POSE.get(mapping.BodyUpper || "BaseUpper");
    const leg = LEG_BY_POSE.get(mapping.BodyLower || "BaseLower");
    if (!arm || !leg) return null;
    return { mode: "individual", armPosition: arm.key, legPosition: leg.key };
  }

  function matchesTarget(mapping, target) {
    const state = resolveState(target);
    if (!state || !isObject(mapping)) return false;
    if (state.mode === "allfours") return mapping.BodyFull === ALL_FOURS.pose;
    if (mapping.BodyFull) return false;
    const upper = mapping.BodyUpper || "BaseUpper";
    const lower = mapping.BodyLower || "BaseLower";
    return upper === getArmPosition(state.armPosition).pose &&
      lower === getLegPosition(state.legPosition).pose;
  }

  function matchPosition(mapping) {
    const components = componentsFromMapping(mapping);
    if (!components) return null;
    return {
      mode: components.mode,
      armPosition: components.armPosition,
      legPosition: components.legPosition
    };
  }

  function armLabel(key) {
    const arm = getArmPosition(key);
    return arm ? arm.label : String(key == null ? "" : key);
  }

  function legLabel(key) {
    const leg = getLegPosition(key);
    return leg ? leg.label : String(key == null ? "" : key);
  }

  function labelForPosition(value) {
    if (typeof value === "string") {
      if (value === "allfours") return ALL_FOURS.label;
      if (isArmKey(value)) return armLabel(value);
      if (isLegKey(value)) return legLabel(value);
      const legacy = getPosition(value);
      return legacy ? legacy.label : value;
    }
    if (isObject(value)) {
      const state = sanitisePayload(value);
      if (state.mode === "allfours") return ALL_FOURS.label;
      return legLabel(state.legPosition) + ", " + armLabel(state.armPosition);
    }
    return "";
  }

  ROOT.PuppetClientPositionShared = Object.freeze({
    CONTROL_ID,
    LOCK_STATES,
    MODES,
    ARM_POSITIONS,
    LEG_POSITIONS,
    LOWER_POSES,
    ALL_FOURS,
    DEFAULT_ARM_POSITION,
    DEFAULT_LEG_POSITION,
    clone,
    isArmKey,
    isLegKey,
    getArmPosition,
    getLegPosition,
    listArmPositions,
    listLegPositions,
    getPosition,
    isSupportedPosition,
    defaultPayload,
    validatePayload,
    sanitisePayload,
    resolveState,
    legacyPositionIdFromState,
    expectedPoseMapping,
    componentsFromMapping,
    matchesTarget,
    matchPosition,
    armLabel,
    legLabel,
    labelForPosition
  });
  console.info("[Puppet Client Position Controller] Shared model ready.");
})();
