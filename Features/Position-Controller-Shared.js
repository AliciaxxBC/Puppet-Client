/* Puppet Client Position Controller shared model.
 * Category-accurate model matching LSCG's Assume Pose and the real Bondage
 * Club pose catalogue:
 * - BodyUpper: BaseUpper, Yoked, OverTheHead, BackBoxTie, BackElbowTouch, BackCuffs
 * - BodyLower: BaseLower, LegsClosed, Kneel, KneelingSpread (Spread is not a
 *   normal menu pose and is intentionally excluded)
 * - BodyFull: AllFours (the one Full Pose shortcut; Hogtied is not substituted)
 *
 * Canonical state uses actual game pose names:
 *   { upperPose, lowerPose, fullPose, lockEnabled, lastUpperPose, lastLowerPose }
 * When fullPose is "AllFours", upperPose and lowerPose are null. Legacy
 * positionId and armPosition/legPosition/mode records migrate here; those old
 * fields are never emitted in new commands or snapshots.
 *
 * Pure helpers only: no DOM, network, timers or game globals.
 */
(() => {
  "use strict";

  const ROOT = typeof window !== "undefined" ? window : globalThis;
  const CONTROL_ID = "position-controller";
  const LOCK_STATES = Object.freeze([
    "disabled", "enabling", "awaiting-confirmation", "active", "updating",
    "temporarily-unavailable", "failed", "disconnected", "cancelled"
  ]);
  const CATEGORIES = Object.freeze({
    UPPER: "BodyUpper",
    LOWER: "BodyLower",
    FULL: "BodyFull"
  });

  // Order is intentional and verified against the current BC menu catalogue.
  // The compact workspace keeps Arms Down, Yoked, OverTheHead, Box Tie,
  // Elbows Together, Back Cuffs on the upper side, and Standing, Legs Closed,
  // Kneeling, Knees Spread on the lower side so the reference state remains
  // second upper pose (Yoked) + third lower pose (Kneel).
  const UPPER_POSES = Object.freeze([
    Object.freeze({
      pose: "BaseUpper", key: "BaseUpper", category: "BodyUpper", icon: "base-upper",
      label: "Arms Down", shortLabel: "Arms Down",
      description: "Neutral upper-body pose with arms down.",
      tooltip: "BaseUpper (BodyUpper) — Arms Down"
    }),
    Object.freeze({
      pose: "Yoked", key: "Yoked", category: "BodyUpper", icon: "yoked",
      label: "Yoked", shortLabel: "Yoked",
      description: "Upper arms out, elbows bent, hands raised beside the head.",
      tooltip: "Yoked (BodyUpper) — Arms out, hands up"
    }),
    Object.freeze({
      pose: "OverTheHead", key: "OverTheHead", category: "BodyUpper", icon: "over-the-head",
      label: "Arms Over Head", shortLabel: "Over Head",
      description: "Both arms raised above the head.",
      tooltip: "OverTheHead (BodyUpper) — Arms raised over head"
    }),
    Object.freeze({
      pose: "BackBoxTie", key: "BackBoxTie", category: "BodyUpper", icon: "back-box-tie",
      label: "Box Tie", shortLabel: "Box Tie",
      description: "Upper arms at the sides with forearms bent behind the back.",
      tooltip: "BackBoxTie (BodyUpper) — Hands behind back, elbows out"
    }),
    Object.freeze({
      pose: "BackElbowTouch", key: "BackElbowTouch", category: "BodyUpper", icon: "back-elbow-touch",
      label: "Elbows Together", shortLabel: "Elbows",
      description: "Elbows drawn together behind the back with arms folded close.",
      tooltip: "BackElbowTouch (BodyUpper) — Elbows together behind back"
    }),
    Object.freeze({
      pose: "BackCuffs", key: "BackCuffs", category: "BodyUpper", icon: "back-cuffs",
      label: "Back Cuffs", shortLabel: "Back Cuffs",
      description: "Elbows bent with wrists brought together behind the lower back.",
      tooltip: "BackCuffs (BodyUpper) — Wrists cuffed behind back"
    })
  ]);

  const LOWER_POSES = Object.freeze([
    Object.freeze({
      pose: "BaseLower", key: "BaseLower", category: "BodyLower", icon: "base-lower",
      label: "Standing", title: "Standing", shortLabel: "Standing",
      description: "Standing with legs slightly apart.",
      tooltip: "BaseLower (BodyLower) — Standing"
    }),
    Object.freeze({
      pose: "LegsClosed", key: "LegsClosed", category: "BodyLower", icon: "legs-closed",
      label: "Legs Closed", title: "Legs Closed", shortLabel: "Legs Closed",
      description: "Standing with legs together.",
      tooltip: "LegsClosed (BodyLower) — Legs closed"
    }),
    Object.freeze({
      pose: "Kneel", key: "Kneel", category: "BodyLower", icon: "kneel",
      label: "Kneeling", title: "Kneeling", shortLabel: "Kneeling",
      description: "Kneeling with knees and lower legs close together.",
      tooltip: "Kneel (BodyLower) — Kneeling"
    }),
    Object.freeze({
      pose: "KneelingSpread", key: "KneelingSpread", category: "BodyLower", icon: "kneeling-spread",
      label: "Knees Spread", title: "Kneeling · Knees Spread", shortLabel: "Knees Spread",
      description: "Kneeling with knees spread wide.",
      tooltip: "KneelingSpread (BodyLower) — Kneeling, knees spread"
    })
  ]);

  const ALL_FOURS = Object.freeze({
    id: "allfours",
    key: "AllFours",
    pose: "AllFours",
    category: "BodyFull",
    icon: "all-fours",
    label: "All Fours",
    shortLabel: "All Fours",
    kind: "full",
    title: "All Fours",
    description: "Combined full-body pose that overrides the upper and lower poses.",
    tooltip: "AllFours (BodyFull) — All Fours; requires supporting items and AllowedActivePose"
  });

  const FULL_POSES = Object.freeze([ALL_FOURS]);
  const DEFAULT_UPPER_POSE = "BaseUpper";
  const DEFAULT_LOWER_POSE = "BaseLower";

  const UPPER_BY_POSE = new Map(UPPER_POSES.map(item => [item.pose, item]));
  const LOWER_BY_POSE = new Map(LOWER_POSES.map(item => [item.pose, item]));
  const FULL_BY_POSE = new Map(FULL_POSES.map(item => [item.pose, item]));

  // Legacy UI keys from the old compact model. Migration only; never emitted.
  const LEGACY_UPPER_KEY_TO_POSE = Object.freeze({
    down: "BaseUpper",
    yoked: "Yoked",
    up: "OverTheHead",
    back: "BackBoxTie",
    elbows: "BackElbowTouch",
    wrists: "BackCuffs"
  });
  const LEGACY_LOWER_KEY_TO_POSE = Object.freeze({
    stand: "BaseLower",
    closed: "LegsClosed",
    kneel: "Kneel",
    kneelspread: "KneelingSpread"
  });
  const LEGACY_UPPER_POSE_TO_KEY = Object.freeze(Object.fromEntries(
    Object.entries(LEGACY_UPPER_KEY_TO_POSE).map(([key, pose]) => [pose, key])
  ));
  const LEGACY_LOWER_POSE_TO_KEY = Object.freeze(Object.fromEntries(
    Object.entries(LEGACY_LOWER_KEY_TO_POSE).map(([key, pose]) => [pose, key])
  ));

  function isObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }

  function clone(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  function hasOwn(object, key) {
    return Object.prototype.hasOwnProperty.call(object, key);
  }

  function isUpperPose(value) {
    return typeof value === "string" && UPPER_BY_POSE.has(value);
  }

  function isLowerPose(value) {
    return typeof value === "string" && LOWER_BY_POSE.has(value);
  }

  function isFullPose(value) {
    return typeof value === "string" && FULL_BY_POSE.has(value);
  }

  function getUpperPose(value) {
    return isUpperPose(value) ? UPPER_BY_POSE.get(value) : null;
  }

  function getLowerPose(value) {
    return isLowerPose(value) ? LOWER_BY_POSE.get(value) : null;
  }

  function getFullPose(value) {
    return isFullPose(value) ? FULL_BY_POSE.get(value) : null;
  }

  function listUpperPoses() {
    return UPPER_POSES.slice();
  }

  function listLowerPoses() {
    return LOWER_POSES.slice();
  }

  function listFullPoses() {
    return FULL_POSES.slice();
  }

  // Lenient resolvers used only while reading legacy stored records.
  function resolveUpperValue(value) {
    if (isUpperPose(value)) return value;
    if (typeof value === "string" && hasOwn(LEGACY_UPPER_KEY_TO_POSE, value)) {
      return LEGACY_UPPER_KEY_TO_POSE[value];
    }
    return null;
  }

  function resolveLowerValue(value) {
    if (isLowerPose(value)) return value;
    if (typeof value === "string" && hasOwn(LEGACY_LOWER_KEY_TO_POSE, value)) {
      return LEGACY_LOWER_KEY_TO_POSE[value];
    }
    return null;
  }

  function resolveFullValue(value) {
    if (value === "allfours") return "AllFours";
    return isFullPose(value) ? value : null;
  }

  function defaultPayload() {
    return {
      upperPose: DEFAULT_UPPER_POSE,
      lowerPose: DEFAULT_LOWER_POSE,
      fullPose: null,
      lockEnabled: false,
      lastUpperPose: DEFAULT_UPPER_POSE,
      lastLowerPose: DEFAULT_LOWER_POSE
    };
  }

  function parseLegacyPositionId(id) {
    if (typeof id !== "string" || !id) return null;
    if (id === "allfours") {
      return { upperPose: null, lowerPose: null, fullPose: "AllFours" };
    }
    const match = /^([a-z]+)-([a-z]+)$/.exec(id);
    if (!match) return null;
    if (!hasOwn(LEGACY_LOWER_KEY_TO_POSE, match[1]) ||
        !hasOwn(LEGACY_UPPER_KEY_TO_POSE, match[2])) {
      return null;
    }
    return {
      upperPose: LEGACY_UPPER_KEY_TO_POSE[match[2]],
      lowerPose: LEGACY_LOWER_KEY_TO_POSE[match[1]],
      fullPose: null
    };
  }

  function legacyPositionIdFromState(state) {
    const clean = sanitisePayload(state);
    if (clean.fullPose) return "allfours";
    const lowerKey = LEGACY_LOWER_POSE_TO_KEY[clean.lowerPose];
    const upperKey = LEGACY_UPPER_POSE_TO_KEY[clean.upperPose];
    return lowerKey && upperKey ? lowerKey + "-" + upperKey : "";
  }

  function getPosition(id) {
    const parsed = parseLegacyPositionId(id);
    if (!parsed) return null;
    if (parsed.fullPose) {
      return {
        id: "allfours",
        label: ALL_FOURS.label,
        shortLabel: ALL_FOURS.shortLabel,
        kind: "full",
        upperPose: null,
        lowerPose: null,
        fullPose: parsed.fullPose,
        tooltip: ALL_FOURS.tooltip
      };
    }
    const upper = getUpperPose(parsed.upperPose);
    const lower = getLowerPose(parsed.lowerPose);
    return {
      id,
      label: lower.title + ", " + upper.label,
      shortLabel: upper.label + " + " + lower.label,
      kind: "individual",
      upperPose: upper.pose,
      lowerPose: lower.pose,
      fullPose: null,
      tooltip: lower.title + ", " + upper.label +
        " (" + upper.pose + " + " + lower.pose + ")"
    };
  }

  function isSupportedPosition(id) {
    return !!getPosition(id);
  }

  // Strict validation for new commands. Legacy fields are rejected here and
  // are accepted only by sanitisePayload() for stored-record migration.
  function validatePayload(input) {
    if (!isObject(input)) {
      return { ok: false, errors: ["Position Controller settings must be an object."], payload: null };
    }
    const allowed = new Set([
      "upperPose", "lowerPose", "fullPose", "lockEnabled",
      "lastUpperPose", "lastLowerPose"
    ]);
    const errors = [];
    const keys = Object.keys(input);
    for (const key of keys) {
      if (!allowed.has(key)) errors.push("Unknown Position Controller field: " + key + ".");
    }
    if (!keys.some(key => key === "upperPose" || key === "lowerPose" ||
        key === "fullPose" || key === "lockEnabled")) {
      errors.push("Choose an upper-body pose, lower-body pose, All Fours or Position Lock.");
    }

    const hasUpper = hasOwn(input, "upperPose");
    const hasLower = hasOwn(input, "lowerPose");
    const hasFull = hasOwn(input, "fullPose");
    const fullRequested = hasFull && input.fullPose !== null && input.fullPose !== undefined;

    if (hasFull) {
      if (input.fullPose !== null && !isFullPose(input.fullPose)) {
        errors.push("Choose the supported BodyFull All Fours pose, or null for individual poses.");
      }
    }
    if (hasUpper) {
      if (input.upperPose === null) {
        if (!fullRequested) errors.push("Choose a supported BodyUpper pose.");
      } else if (!isUpperPose(input.upperPose)) {
        errors.push("Choose a supported BodyUpper pose.");
      }
    }
    if (hasLower) {
      if (input.lowerPose === null) {
        if (!fullRequested) errors.push("Choose a supported BodyLower pose.");
      } else if (!isLowerPose(input.lowerPose)) {
        errors.push("Choose a supported BodyLower pose.");
      }
    }
    if (fullRequested) {
      if ((hasUpper && input.upperPose !== null) || (hasLower && input.lowerPose !== null)) {
        errors.push("Full Pose overrides Upper and Lower; do not combine All Fours with individual poses.");
      }
    }
    if (hasFull && input.fullPose === null && !hasUpper && !hasLower && !hasOwn(input, "lockEnabled")) {
      errors.push("Choose an upper-body pose, lower-body pose, All Fours or Position Lock.");
    }
    if (input.lockEnabled !== undefined && typeof input.lockEnabled !== "boolean") {
      errors.push("Position Lock must be on or off.");
    }
    if (input.lastUpperPose !== undefined && !isUpperPose(input.lastUpperPose)) {
      errors.push("Saved Upper Body preference must be a supported BodyUpper pose.");
    }
    if (input.lastLowerPose !== undefined && !isLowerPose(input.lastLowerPose)) {
      errors.push("Saved Lower Body preference must be a supported BodyLower pose.");
    }
    if (errors.length) return { ok: false, errors, payload: null };
    const payload = {};
    for (const key of keys) payload[key] = input[key];
    return { ok: true, errors: [], payload };
  }

  // Lenient parser for stored records, restore and legacy migration:
  // - v1/v2: { positionId: "kneel-yoked" | "allfours", lockEnabled }
  // - old compact: { mode, armPosition, legPosition, lastArmPosition,
  //   lastLegPosition, lockEnabled }
  // - new: { upperPose, lowerPose, fullPose, lockEnabled, lastUpperPose,
  //   lastLowerPose }
  function sanitisePayload(input) {
    const result = defaultPayload();
    if (!isObject(input)) return result;

    const legacy = typeof input.positionId === "string"
      ? parseLegacyPositionId(input.positionId) : null;

    const oldArm = resolveUpperValue(input.armPosition);
    const oldLeg = resolveLowerValue(input.legPosition);
    const oldLastArm = resolveUpperValue(input.lastArmPosition);
    const oldLastLeg = resolveLowerValue(input.lastLegPosition);
    const directUpper = resolveUpperValue(input.upperPose);
    const directLower = resolveLowerValue(input.lowerPose);
    const directLastUpper = resolveUpperValue(input.lastUpperPose);
    const directLastLower = resolveLowerValue(input.lastLowerPose);

    const legacyPrefUpper = legacy ? legacy.upperPose : null;
    const legacyPrefLower = legacy ? legacy.lowerPose : null;
    const lastUpper = directLastUpper || oldLastArm || directUpper || oldArm ||
      legacyPrefUpper || DEFAULT_UPPER_POSE;
    const lastLower = directLastLower || oldLastLeg || directLower || oldLeg ||
      legacyPrefLower || DEFAULT_LOWER_POSE;

    // Full Pose overrides both individual categories. A non-null, unsupported
    // fullPose is ignored here and rejected by recognisedStoredPayload/restore.
    let fullPose = null;
    if (hasOwn(input, "fullPose")) {
      fullPose = resolveFullValue(input.fullPose);
    } else if (input.mode === "allfours") {
      fullPose = "AllFours";
    } else if (legacy && legacy.fullPose) {
      fullPose = legacy.fullPose;
    }

    if (fullPose) {
      result.upperPose = null;
      result.lowerPose = null;
      result.fullPose = fullPose;
      result.lastUpperPose = lastUpper;
      result.lastLowerPose = lastLower;
    } else {
      const upper = directUpper || oldArm || legacyPrefUpper || lastUpper || DEFAULT_UPPER_POSE;
      const lower = directLower || oldLeg || legacyPrefLower || lastLower || DEFAULT_LOWER_POSE;
      result.upperPose = upper;
      result.lowerPose = lower;
      result.fullPose = null;
      result.lastUpperPose = lastUpper;
      result.lastLowerPose = lastLower;
    }

    if (typeof input.lockEnabled === "boolean") result.lockEnabled = input.lockEnabled;
    else if (typeof input.locked === "boolean") result.lockEnabled = input.locked;
    else if (typeof input.lock === "boolean") result.lockEnabled = input.lock;
    return result;
  }

  // Resolve a canonical active state (actual pose names and category rules only).
  function resolveState(target) {
    if (typeof target === "string") {
      const parsed = parseLegacyPositionId(target);
      if (!parsed) return null;
      return resolveState(parsed);
    }
    if (!isObject(target)) return null;
    const lastUpper = isUpperPose(target.lastUpperPose)
      ? target.lastUpperPose : DEFAULT_UPPER_POSE;
    const lastLower = isLowerPose(target.lastLowerPose)
      ? target.lastLowerPose : DEFAULT_LOWER_POSE;
    if (hasOwn(target, "fullPose") && target.fullPose !== null && target.fullPose !== undefined) {
      if (!isFullPose(target.fullPose)) return null;
      if (target.upperPose !== null && target.upperPose !== undefined) return null;
      if (target.lowerPose !== null && target.lowerPose !== undefined) return null;
      return {
        upperPose: null,
        lowerPose: null,
        fullPose: target.fullPose,
        lastUpperPose: lastUpper,
        lastLowerPose: lastLower,
        lockEnabled: target.lockEnabled === true
      };
    }
    if (!isUpperPose(target.upperPose) || !isLowerPose(target.lowerPose)) return null;
    return {
      upperPose: target.upperPose,
      lowerPose: target.lowerPose,
      fullPose: null,
      lastUpperPose: lastUpper,
      lastLowerPose: lastLower,
      lockEnabled: target.lockEnabled === true
    };
  }

  function expectedPoseMapping(target) {
    const state = resolveState(target);
    if (!state) return null;
    if (state.fullPose) return { BodyFull: state.fullPose };
    return {
      BodyUpper: state.upperPose,
      BodyLower: state.lowerPose
    };
  }

  function componentsFromMapping(mapping) {
    if (!isObject(mapping)) return null;
    if (mapping.BodyFull) {
      if (!isFullPose(mapping.BodyFull)) return null;
      return { upperPose: null, lowerPose: null, fullPose: mapping.BodyFull };
    }
    const upper = mapping.BodyUpper || DEFAULT_UPPER_POSE;
    const lower = mapping.BodyLower || DEFAULT_LOWER_POSE;
    if (!isUpperPose(upper) || !isLowerPose(lower)) return null;
    return { upperPose: upper, lowerPose: lower, fullPose: null };
  }

  function matchesTarget(mapping, target) {
    const state = resolveState(target);
    if (!state || !isObject(mapping)) return false;
    if (state.fullPose) return mapping.BodyFull === state.fullPose;
    if (mapping.BodyFull) return false;
    const upper = mapping.BodyUpper || DEFAULT_UPPER_POSE;
    const lower = mapping.BodyLower || DEFAULT_LOWER_POSE;
    return upper === state.upperPose && lower === state.lowerPose;
  }

  function matchPosition(mapping) {
    return componentsFromMapping(mapping);
  }

  // Runtime catalogue validation. When the current Bondage Club catalogue is
  // supplied, the requested pose must exist in it with the exact category and
  // every controller option is validated against it. Without a catalogue the
  // verified static category table is used.
  function findGamePose(poseName, gameCatalogue) {
    if (!Array.isArray(gameCatalogue) || typeof poseName !== "string") return null;
    return gameCatalogue.find(entry => entry && entry.Name === poseName && typeof entry.Category === "string") || null;
  }

  function validateCategoryPose(poseName, category, gameCatalogue) {
    if (typeof poseName !== "string" || category !== CATEGORIES.UPPER &&
        category !== CATEGORIES.LOWER && category !== CATEGORIES.FULL) {
      return { ok: false, code: "UNSUPPORTED_POSE", message: "Choose a supported pose category and pose." };
    }
    const staticCategory = isUpperPose(poseName) ? CATEGORIES.UPPER
      : (isLowerPose(poseName) ? CATEGORIES.LOWER
        : (isFullPose(poseName) ? CATEGORIES.FULL : null));
    if (!staticCategory) {
      return { ok: false, code: "UNSUPPORTED_POSE", message: poseName + " is not a supported Position Controller pose." };
    }
    if (staticCategory !== category) {
      return {
        ok: false,
        code: "WRONG_CATEGORY",
        message: poseName + " belongs to " + staticCategory + ", not " + category + "."
      };
    }
    if (Array.isArray(gameCatalogue)) {
      const entry = findGamePose(poseName, gameCatalogue);
      if (!entry) {
        return {
          ok: false,
          code: "POSE_NOT_IN_CATALOGUE",
          message: poseName + " is not in the current Bondage Club pose catalogue."
        };
      }
      if (entry.Category !== category) {
        return {
          ok: false,
          code: "WRONG_CATEGORY",
          message: poseName + " belongs to " + entry.Category + " in the current game catalogue, not " + category + "."
        };
      }
      return { ok: true, code: null, message: null, source: "game-catalogue" };
    }
    return { ok: true, code: null, message: null, source: "verified-static" };
  }

  function validateCatalogue(gameCatalogue) {
    if (!Array.isArray(gameCatalogue)) {
      return {
        ok: true,
        errors: [],
        source: "verified-static",
        upper: UPPER_POSES.slice(),
        lower: LOWER_POSES.slice(),
        full: FULL_POSES.slice()
      };
    }
    const errors = [];
    const list = category => gameCatalogue
      .filter(entry => entry && entry.Category === category && typeof entry.Name === "string")
      .map(entry => entry.Name);
    const gameUpper = list(CATEGORIES.UPPER);
    const gameLower = list(CATEGORIES.LOWER);
    const gameFull = list(CATEGORIES.FULL);
    for (const entry of UPPER_POSES) {
      if (!gameUpper.includes(entry.pose)) errors.push("Upper pose missing from current BodyUpper catalogue: " + entry.pose);
    }
    for (const entry of LOWER_POSES) {
      if (!gameLower.includes(entry.pose)) errors.push("Lower pose missing from current BodyLower catalogue: " + entry.pose);
    }
    for (const entry of FULL_POSES) {
      if (!gameFull.includes(entry.pose)) errors.push("Full pose missing from current BodyFull catalogue: " + entry.pose);
    }
    return {
      ok: errors.length === 0,
      errors,
      source: "game-catalogue",
      upper: UPPER_POSES.slice(),
      lower: LOWER_POSES.slice(),
      full: FULL_POSES.slice(),
      game: { upper: gameUpper, lower: gameLower, full: gameFull }
    };
  }

  function upperLabel(pose) {
    const entry = getUpperPose(pose);
    return entry ? entry.label : (pose == null ? "None" : String(pose));
  }

  function lowerLabel(pose) {
    const entry = getLowerPose(pose);
    return entry ? entry.label : (pose == null ? "None" : String(pose));
  }

  function fullLabel(pose) {
    const entry = getFullPose(pose);
    return entry ? entry.label : (pose == null ? "None" : String(pose));
  }

  function labelForPosition(value) {
    if (typeof value === "string") {
      if (value === "allfours" || isFullPose(value)) return ALL_FOURS.label;
      if (isUpperPose(value)) return upperLabel(value);
      if (isLowerPose(value)) return lowerLabel(value);
      const legacy = getPosition(value);
      return legacy ? legacy.label : value;
    }
    if (isObject(value)) {
      const state = sanitisePayload(value);
      if (state.fullPose) return fullLabel(state.fullPose);
      return lowerLabel(state.lowerPose) + ", " + upperLabel(state.upperPose);
    }
    return "";
  }

  ROOT.PuppetClientPositionShared = Object.freeze({
    CONTROL_ID,
    LOCK_STATES,
    CATEGORIES,
    UPPER_POSES,
    LOWER_POSES,
    FULL_POSES,
    ALL_FOURS,
    DEFAULT_UPPER_POSE,
    DEFAULT_LOWER_POSE,
    LEGACY_UPPER_KEY_TO_POSE,
    LEGACY_LOWER_KEY_TO_POSE,
    clone,
    isUpperPose,
    isLowerPose,
    isFullPose,
    getUpperPose,
    getLowerPose,
    getFullPose,
    listUpperPoses,
    listLowerPoses,
    listFullPoses,
    parseLegacyPositionId,
    legacyPositionIdFromState,
    getPosition,
    isSupportedPosition,
    defaultPayload,
    validatePayload,
    sanitisePayload,
    resolveState,
    expectedPoseMapping,
    componentsFromMapping,
    matchesTarget,
    matchPosition,
    findGamePose,
    validateCategoryPose,
    validateCatalogue,
    upperLabel,
    lowerLabel,
    fullLabel,
    labelForPosition
  });
  console.info("[Puppet Client Position Controller] Shared model ready.");
})();
