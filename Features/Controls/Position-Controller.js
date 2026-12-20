/* Puppet Client Position Controller workspace.
 * Compact category-accurate Upper Body (BodyUpper), Lower Body (BodyLower) and
 * combined Full Body (BodyFull All Fours) controls plus Position Lock. Every
 * display value comes from the Puppet's confirmed snapshot; the workspace never
 * claims a change before confirmation.
 */
(() => {
  "use strict";

  const ROOT = window;
  if (!ROOT.PuppetClientControlPanel) {
    console.error("[Puppet Client Position Controller] Control panel is unavailable.");
    return;
  }

  const CONTROL_ID = "position-controller";
  const SHARED = ROOT.PuppetClientPositionShared || null;
  if (!SHARED) {
    console.error("[Puppet Client Position Controller] Shared position model is unavailable.");
    return;
  }

  const LOCK_STATES = SHARED.LOCK_STATES || Object.freeze([
    "disabled", "enabling", "awaiting-confirmation", "active", "updating",
    "temporarily-unavailable", "failed", "disconnected", "cancelled"
  ]);
  const UPPER = SHARED.UPPER_POSES.slice();
  const LOWER = SHARED.LOWER_POSES.slice();
  const ALL_FOURS = SHARED.ALL_FOURS;
  const UPPER_KEYS = new Set(UPPER.map(item => item.pose));
  const LOWER_KEYS = new Set(LOWER.map(item => item.pose));

  function isObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }

  function clone(value) {
    try { return value == null ? value : JSON.parse(JSON.stringify(value)); }
    catch { return null; }
  }

  function finiteNumber(value) {
    if (value === null || value === undefined || value === "") return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }

  function supportedUpper(value) {
    return typeof value === "string" && UPPER_KEYS.has(value) ? value : null;
  }

  function supportedLower(value) {
    return typeof value === "string" && LOWER_KEYS.has(value) ? value : null;
  }

  function supportedFull(value) {
    return typeof value === "string" && value === ALL_FOURS.pose ? value : null;
  }

  // Tile captions come directly from the verified shared pose catalogue; the
  // accessible name and tooltip also carry the exact game pose name and category.
  function tileLabel(item) {
    return item.label;
  }

  function upperLabel(pose) {
    return typeof SHARED.upperLabel === "function" ? SHARED.upperLabel(pose)
      : ((UPPER.find(item => item.pose === pose) || {}).label || "None");
  }

  function lowerLabel(pose) {
    return typeof SHARED.lowerLabel === "function" ? SHARED.lowerLabel(pose)
      : ((LOWER.find(item => item.pose === pose) || {}).label || "None");
  }

  function fullLabel(pose) {
    return typeof SHARED.fullLabel === "function" ? SHARED.fullLabel(pose)
      : ALL_FOURS.label;
  }

  function reasonObject(raw) {
    if (!raw) return null;
    if (typeof raw === "string") return { code: "", message: raw };
    if (!isObject(raw)) return null;
    const code = typeof raw.code === "string" ? raw.code : "";
    const message = typeof raw.message === "string" ? raw.message : "";
    if (!code && !message) return null;
    return { code, message };
  }

  function reasonText(reason, fallback = "") {
    if (isObject(reason) && typeof reason.message === "string" && reason.message) return reason.message;
    if (typeof reason === "string" && reason) return reason;
    return fallback;
  }

  function normaliseLastResult(raw) {
    if (!isObject(raw)) return null;
    const at = finiteNumber(raw.at);
    const hasPosition = ["upperPose", "lowerPose", "fullPose", "positionId",
      "armPosition", "legPosition", "mode"].some(key => key in raw);
    const state = hasPosition ? SHARED.sanitisePayload(raw) : null;
    return {
      ok: raw.ok === true,
      code: typeof raw.code === "string" ? raw.code : "",
      message: typeof raw.message === "string" ? raw.message : "",
      upperPose: state ? state.upperPose : supportedUpper(raw.upperPose),
      lowerPose: state ? state.lowerPose : supportedLower(raw.lowerPose),
      fullPose: state ? state.fullPose : supportedFull(raw.fullPose),
      lockEnabled: typeof raw.lockEnabled === "boolean" ? raw.lockEnabled
        : (typeof raw.locked === "boolean" ? raw.locked : null),
      at: at === null ? null : Math.round(at),
      operationId: typeof raw.operationId === "string" ? raw.operationId : null
    };
  }

  function normaliseAvailabilityEntry(value) {
    if (typeof value === "boolean") return { available: value, code: "", message: "" };
    if (!isObject(value)) return { available: true, code: "", message: "" };
    return {
      available: value.available !== false,
      code: typeof value.code === "string" ? value.code : "",
      message: typeof value.message === "string" ? value.message : ""
    };
  }

  function normaliseAvailability(raw) {
    const result = {
      upper: {},
      lower: {},
      full: { [ALL_FOURS.pose]: { available: true, code: "", message: "" } },
      categories: {
        BodyUpper: { available: true, code: "", message: "" },
        BodyLower: { available: true, code: "", message: "" },
        BodyFull: { available: true, code: "", message: "" }
      }
    };
    if (!isObject(raw)) return result;
    if (isObject(raw.upper)) {
      for (const item of UPPER) {
        if (item.pose in raw.upper) result.upper[item.pose] = normaliseAvailabilityEntry(raw.upper[item.pose]);
      }
    }
    if (isObject(raw.lower)) {
      for (const item of LOWER) {
        if (item.pose in raw.lower) result.lower[item.pose] = normaliseAvailabilityEntry(raw.lower[item.pose]);
      }
    }
    if (isObject(raw.full) && ALL_FOURS.pose in raw.full) {
      result.full[ALL_FOURS.pose] = normaliseAvailabilityEntry(raw.full[ALL_FOURS.pose]);
    } else if (raw.full !== undefined) {
      result.full[ALL_FOURS.pose] = normaliseAvailabilityEntry(raw.full);
    }
    if (isObject(raw.categories)) {
      for (const category of ["BodyUpper", "BodyLower", "BodyFull"]) {
        if (category in raw.categories) {
          result.categories[category] = normaliseAvailabilityEntry(raw.categories[category]);
        }
      }
    }
    // Defensive compatibility when an older snapshot with arms/legs/allfours
    // reaches the UI after an in-place update.
    if (raw.upper === undefined && raw.arms !== undefined && isObject(raw.arms)) {
      for (const [key, value] of Object.entries(raw.arms)) {
        const pose = SHARED.isUpperPose(key) ? key
          : (SHARED.LEGACY_UPPER_KEY_TO_POSE && SHARED.LEGACY_UPPER_KEY_TO_POSE[key]);
        if (pose) result.upper[pose] = normaliseAvailabilityEntry(value);
      }
    }
    if (raw.lower === undefined && raw.legs !== undefined && isObject(raw.legs)) {
      for (const [key, value] of Object.entries(raw.legs)) {
        const pose = SHARED.isLowerPose(key) ? key
          : (SHARED.LEGACY_LOWER_KEY_TO_POSE && SHARED.LEGACY_LOWER_KEY_TO_POSE[key]);
        if (pose) result.lower[pose] = normaliseAvailabilityEntry(value);
      }
    }
    if (raw.full === undefined && raw.allfours !== undefined) {
      result.full[ALL_FOURS.pose] = normaliseAvailabilityEntry(raw.allfours);
    }
    return result;
  }

  function normaliseCapabilities(raw, fallback) {
    const base = {
      poseApi: fallback && typeof fallback.poseApi === "boolean" ? fallback.poseApi : null,
      availabilityApi: fallback && typeof fallback.availabilityApi === "boolean" ? fallback.availabilityApi : null,
      categoryApi: fallback && typeof fallback.categoryApi === "boolean" ? fallback.categoryApi : null,
      catalogueApi: fallback && typeof fallback.catalogueApi === "boolean" ? fallback.catalogueApi : null,
      syncApi: fallback && typeof fallback.syncApi === "boolean" ? fallback.syncApi : null,
      lockEnforcement: fallback && typeof fallback.lockEnforcement === "boolean" ? fallback.lockEnforcement : null,
      ready: fallback && typeof fallback.ready === "boolean" ? fallback.ready : null
    };
    if (!isObject(raw)) return base;
    for (const key of Object.keys(base)) {
      if (typeof raw[key] === "boolean") base[key] = raw[key];
    }
    if (base.ready === null) {
      if (base.poseApi === false || base.availabilityApi === false || base.categoryApi === false) base.ready = false;
      else if (base.poseApi === true) base.ready = true;
    }
    if (base.ready === false && base.lockEnforcement === null) base.lockEnforcement = false;
    return base;
  }

  function defaultSnapshot() {
    return {
      controlId: CONTROL_ID,
      revision: null,
      upperPose: null,
      lowerPose: null,
      fullPose: null,
      lastUpperPose: SHARED.DEFAULT_UPPER_POSE,
      lastLowerPose: SHARED.DEFAULT_LOWER_POSE,
      lockEnabled: false,
      locked: false,
      lockState: "disabled",
      available: true,
      reason: null,
      pose: { active: [], mapping: {} },
      availability: normaliseAvailability(null),
      capabilities: {
        poseApi: null, availabilityApi: null, categoryApi: null, catalogueApi: null,
        syncApi: null, lockEnforcement: null, ready: null
      },
      lastResult: null
    };
  }

  function normaliseSnapshot(raw, fallback = defaultSnapshot()) {
    const base = clone(fallback) || defaultSnapshot();
    if (!isObject(raw)) return base;
    const source = isObject(raw.positionController) ? raw.positionController
      : (isObject(raw.state) && raw.state.controlId ? raw.state : raw);
    if (source.controlId && source.controlId !== CONTROL_ID) return base;

    const hasPosition = ["upperPose", "lowerPose", "fullPose", "positionId",
      "armPosition", "legPosition", "mode"].some(key => key in source);
    if (hasPosition) {
      const hasCanonical = "upperPose" in source || "lowerPose" in source || "fullPose" in source;
      const hasLegacy = ["positionId", "armPosition", "legPosition", "mode",
        "lastArmPosition", "lastLegPosition"].some(key => key in source);
      const unknownCanonical = hasCanonical && !hasLegacy &&
        source.upperPose === null && source.lowerPose === null &&
        (source.fullPose === null || source.fullPose === undefined);
      if (unknownCanonical) {
        // An unsupported live game mapping (for example Hogtied) is reported as
        // no active selection, never converted into BaseUpper/BaseLower defaults.
        base.upperPose = null;
        base.lowerPose = null;
        base.fullPose = null;
        base.lastUpperPose = supportedUpper(source.lastUpperPose) || SHARED.DEFAULT_UPPER_POSE;
        base.lastLowerPose = supportedLower(source.lastLowerPose) || SHARED.DEFAULT_LOWER_POSE;
      } else {
        const clean = SHARED.sanitisePayload(source);
        base.upperPose = clean.fullPose ? null : clean.upperPose;
        base.lowerPose = clean.fullPose ? null : clean.lowerPose;
        base.fullPose = clean.fullPose || null;
        base.lastUpperPose = clean.lastUpperPose;
        base.lastLowerPose = clean.lastLowerPose;
      }
    }
    const lockValue = typeof source.lockEnabled === "boolean" ? source.lockEnabled
      : (typeof source.locked === "boolean" ? source.locked : null);
    if (lockValue !== null) {
      base.lockEnabled = lockValue;
      base.locked = lockValue;
    }
    if (typeof source.lockState === "string" && LOCK_STATES.includes(source.lockState)) {
      base.lockState = source.lockState;
    }
    if (typeof source.available === "boolean") base.available = source.available;
    if ("reason" in source) base.reason = reasonObject(source.reason);

    if (isObject(source.pose)) {
      base.pose = {
        active: Array.isArray(source.pose.active) ? source.pose.active.map(String) : [],
        mapping: isObject(source.pose.mapping) ? clone(source.pose.mapping) : {}
      };
    }
    if (isObject(source.availability)) base.availability = normaliseAvailability(source.availability);
    if (isObject(source.capabilities)) base.capabilities = normaliseCapabilities(source.capabilities, base.capabilities);
    if (source.revision !== undefined) {
      const rev = finiteNumber(source.revision);
      if (rev !== null) base.revision = Math.max(0, Math.round(rev));
    }
    if ("lastResult" in source) base.lastResult = normaliseLastResult(source.lastResult);
    base.locked = base.lockEnabled === true;
    return base;
  }

  // Original silhouettes matching the verified Bondage Club pose shapes. No
  // Bondage Club image assets are copied.
  function upperPath(pose) {
    switch (pose) {
      case "Yoked":
        // Goalpost: upper arms out, elbows bent, hands raised beside head.
        return '<path d="M28 22 L16 22 L16 10 M36 22 L48 22 L48 10"/>';
      case "OverTheHead":
        // Both arms arched up above the head with hands near the top.
        return '<path d="M28 22 C25 16 23 11 24 5 L29 7 M36 22 C39 16 41 11 40 5 L35 7"/>';
      case "BackBoxTie":
        // Upper arms at the sides, forearms bent behind the back.
        return '<path d="M28 22 L21 31 L27 34 M36 22 L43 31 L37 34"/>';
      case "BackElbowTouch":
        // Elbows drawn together behind the back with arms folded close.
        return '<path d="M28 22 L24 29 L30 30 M36 22 L40 29 L34 30"/><path d="M30 30 L34 30" opacity=".7"/>';
      case "BackCuffs":
        // Elbows bent, wrists brought together and cuffed behind the lower back.
        return '<path d="M28 22 L21 29 L28 35 M36 22 L43 29 L36 35"/><path d="M28 35 L36 35"/><circle cx="32" cy="35" r="2.4" fill="#ffd9ec" stroke="none"/>';
      case "BaseUpper":
      default:
        return '<path d="M28 22 L22 36 M36 22 L42 36"/>';
    }
  }

  function lowerPath(pose) {
    switch (pose) {
      case "LegsClosed":
        return '<path d="M30 38 L30 57 M34 38 L34 57"/>';
      case "Kneel":
        return '<path d="M30 38 L28 49 L24 55 M34 38 L36 49 L40 55"/>';
      case "KneelingSpread":
        return '<path d="M28 38 L17 48 L9 51 M36 38 L47 48 L55 51"/>';
      case "BaseLower":
      default:
        return '<path d="M30 38 L26 57 M34 38 L38 57"/>';
    }
  }

  function svgUri(body) {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" fill="none">' +
      '<g stroke="#ffd9ec" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round">' +
      body + '</g></svg>';
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  }

  function svgForUpper(pose) {
    return svgUri('<circle cx="32" cy="12" r="5" fill="#ffd9ec" stroke="none"/>' +
      '<path d="M32 22 L32 38"/>' + upperPath(pose) +
      '<path d="M30 38 L29 56 M34 38 L35 56" opacity=".35"/>');
  }

  function svgForLower(pose) {
    return svgUri('<circle cx="32" cy="12" r="5" fill="#ffd9ec" stroke="none" opacity=".45"/>' +
      '<path d="M32 22 L32 38" opacity=".35"/>' +
      '<path d="M28 22 L22 36 M36 22 L42 36" opacity=".35"/>' + lowerPath(pose));
  }

  function svgForAllFours() {
    return svgUri(
      '<circle cx="14" cy="26" r="5" fill="#ffd9ec" stroke="none"/>' +
      '<path d="M21 28 L42 34"/>' +
      '<path d="M23 31 L23 51 M31 32 L31 51"/>' +
      '<path d="M41 34 L49 52 M47 35 L57 45"/>');
  }

  ROOT.PuppetClientControlPanel.registerControl({
    id: CONTROL_ID,
    title: "Position Controller",
    description: "Choose Upper Body, Lower Body and Full Body All Fours poses, or lock the Puppet's position.",
    keywords: ["position", "pose", "stance", "kneel", "stand", "upper body", "lower body", "arms", "legs", "all fours", "lock", "position lock"],

    mount(context, workspace) {
      let selectedId = null;
      let selectedBonded = false;
      let connectionState = "disconnected";
      let confirmed = defaultSnapshot();
      let remoteKnown = false;
      let getLoading = false;
      let actionStatus = "";
      let actionTone = "";
      let failedTarget = null;
      let destroyed = false;
      const pendingOps = new Map();

      const make = (tag, className, value) => {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (value !== undefined) node.textContent = String(value);
        return node;
      };

      const style = make("style");
      style.textContent = `
        .pc-position{display:grid;gap:8px;min-width:0;color:var(--pc-text)}
        .pc-position .pc-control-target{min-height:28px;padding:5px 8px;font-size:10px;line-height:1.3}
        .pos-summary-bar{display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-width:0}
        .pos-summary-chip{display:inline-flex;align-items:center;gap:4px;min-height:22px;padding:2px 7px;background:var(--pc-surface-2);border:1px solid var(--pc-border);border-radius:6px;font-size:10px;line-height:1.25;color:var(--pc-text-2);min-width:0}
        .pos-summary-chip b{color:var(--pc-text);font-weight:700}
        .pos-summary-chip .pos-chip-value{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:140px}
        .pos-board{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr) minmax(92px,.8fr);gap:8px;align-items:start;min-width:0}
        .pos-col{display:grid;gap:6px;align-content:start;min-width:0;padding:8px;background:var(--pc-surface-1);border:1px solid var(--pc-border);border-radius:var(--pc-radius-md)}
        .pos-col-title{font-size:9.5px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--pc-text-3);margin:0;line-height:1.2}
        .pos-upper-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;min-width:0}
        .pos-lower-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;min-width:0}
        .pos-allfours-col{grid-template-rows:auto 1fr;border-color:var(--pc-border-accent);background:var(--pc-surface-2)}
        .pc-position-tile{position:relative;display:grid;grid-template-rows:minmax(0,1fr) auto;align-items:center;justify-items:center;gap:3px;aspect-ratio:1/1;min-width:0;padding:6px 4px 5px;background:var(--pc-surface-2);color:var(--pc-text);border:1px solid var(--pc-border);border-radius:8px;cursor:pointer;font:inherit;transition:background var(--pc-ease),border-color var(--pc-ease),box-shadow var(--pc-ease),opacity var(--pc-ease)}
        .pc-position-tile:hover:not(:disabled){background:var(--pc-surface-3);border-color:var(--pc-border-accent)}
        .pc-position-tile:focus-visible{outline:none;border-color:var(--pc-accent);box-shadow:var(--pc-ring)}
        .pc-position-tile[aria-pressed="true"],.pc-position-tile--selected{border-color:var(--pc-accent);background:var(--pc-surface-active);box-shadow:inset 0 0 0 1px var(--pc-border-accent)}
        .pc-position-tile--pending{border-color:var(--pc-warning);background:var(--pc-warning-bg)}
        .pc-position-tile--failed{border-color:var(--pc-danger-border);background:var(--pc-danger-bg)}
        .pc-position-tile:disabled{opacity:.42;cursor:not-allowed}
        .pc-position-tile--unavailable{opacity:.3}
        .pc-position-icon{width:38px;height:38px;max-width:100%;max-height:100%;object-fit:contain;display:block;pointer-events:none;user-select:none}
        .pc-position-icon[hidden]{display:none}
        .pc-position-fallback{display:grid;place-items:center;width:38px;height:38px;border:1px dashed var(--pc-border-strong);border-radius:7px;color:var(--pc-accent-text);font-size:8px;font-weight:700;line-height:1.1;text-align:center;overflow:hidden;padding:2px;box-sizing:border-box}
        .pc-position-fallback[hidden]{display:none}
        .pos-tile-label{font-size:8.5px;font-weight:600;line-height:1.15;text-align:center;color:var(--pc-text-2);overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
        .pc-position-tile[aria-pressed="true"] .pos-tile-label{color:var(--pc-accent-text)}
        .pos-allfours{width:100%;aspect-ratio:1/1;min-height:88px;grid-template-rows:minmax(0,1fr) auto;padding:8px 5px 7px;background:var(--pc-surface-3);border-color:var(--pc-accent);color:var(--pc-text)}
        .pos-allfours .pc-position-icon{width:48px;height:48px}
        .pos-allfours .pos-tile-label{font-size:9.5px;color:var(--pc-accent-text)}
        .pos-allfours[aria-pressed="true"]{background:var(--pc-surface-active);box-shadow:inset 0 0 0 1px var(--pc-accent)}
        .pos-lock-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;background:var(--pc-surface-2);border:1px solid var(--pc-border);border-radius:8px;cursor:pointer}
        .pos-lock-row:has(.pc-toggle:checked){border-color:var(--pc-border-accent);background:var(--pc-surface-active)}
        .pos-lock-copy{display:flex;align-items:baseline;gap:7px;min-width:0;flex-wrap:wrap}
        .pos-lock-title{font-size:11px;font-weight:700;color:var(--pc-text)}
        .pos-lock-state{font-size:9.5px;font-weight:700;letter-spacing:.03em;color:var(--pc-accent-text)}
        .pos-lock-status{font-size:10px;line-height:1.4;color:var(--pc-text-2);margin:0;min-height:1.3em}
        .pos-lock-status[data-tone="ok"]{color:var(--pc-success)}
        .pos-lock-status[data-tone="warn"]{color:var(--pc-warning)}
        .pos-lock-status[data-tone="error"]{color:var(--pc-danger)}
        .pos-reason-notice{margin:0;font-size:10px;padding:6px 8px}
        .pos-action-status{font-size:10px;line-height:1.4;color:var(--pc-text-2);margin:0;min-height:1.3em}
        .pos-action-status[data-tone="ok"]{color:var(--pc-success)}
        .pos-action-status[data-tone="warn"]{color:var(--pc-warning)}
        .pos-action-status[data-tone="error"]{color:var(--pc-danger)}
        @media(max-width:560px){
          .pos-board{grid-template-columns:minmax(0,1fr) minmax(0,1fr) minmax(84px,.75fr);gap:6px}
          .pos-col{padding:6px;gap:5px}
          .pc-position-icon{width:32px;height:32px}
          .pos-allfours{min-height:76px}
        }
        @media(max-width:380px){
          .pos-board{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}
          .pos-allfours-col{grid-column:1 / -1;grid-template-columns:auto 1fr;grid-template-rows:auto;align-items:center}
          .pos-allfours-col .pos-col-title{grid-column:1;grid-row:1}
          .pos-allfours-col .pos-allfours{grid-column:2;grid-row:1;min-height:64px;aspect-ratio:auto;display:grid;grid-template-columns:36px 1fr;grid-template-rows:auto;align-items:center;gap:6px;padding:6px 8px}
          .pos-allfours .pc-position-icon{width:34px;height:34px}
        }
      `;

      const shell = make("div", "pc-feature pc-position");
      const target = make("div", "pc-control-target", "No Puppet selected.");
      const summaryBar = make("div", "pos-summary-bar");
      const modeChip = make("span", "pos-summary-chip pos-mode-chip");
      const modeValueEl = make("span", "pos-chip-value pos-mode-value", "Waiting");
      modeChip.append(make("span", "", "Mode"), modeValueEl);
      const upperChip = make("span", "pos-summary-chip pos-upper-chip");
      const upperValueEl = make("span", "pos-chip-value pos-upper-value", "None");
      upperChip.append(make("span", "", "Upper"), upperValueEl);
      const lowerChip = make("span", "pos-summary-chip pos-lower-chip");
      const lowerValueEl = make("span", "pos-chip-value pos-lower-value", "None");
      lowerChip.append(make("span", "", "Lower"), lowerValueEl);
      const lockPill = make("span", "pc-pill pc-pill--muted pos-lock-pill", "Position Lock OFF");
      const pendingPill = make("span", "pc-pill pc-pill--muted pos-pending-pill", "Waiting");
      const connectionChip = make("span", "pos-summary-chip pos-connection-chip");
      const connectionValueEl = make("span", "pos-chip-value pos-connection-value", "No Puppet");
      connectionChip.append(make("span", "", "Connection"), connectionValueEl);
      summaryBar.append(modeChip, upperChip, lowerChip, lockPill, pendingPill, connectionChip);

      const reasonNotice = make("div", "pc-notice pc-notice--warning pos-reason-notice", "");
      reasonNotice.hidden = true;
      reasonNotice.setAttribute("role", "status");

      const board = make("div", "pos-board");
      const tileEntries = new Map();
      let allFoursEntry = null;

      function buildOptionTile(kind, item) {
        const isUpper = kind === "upper";
        const tile = make("button", "pc-position-tile pos-tile");
        tile.type = "button";
        if (isUpper) tile.setAttribute("data-upper-pose", item.pose);
        else tile.setAttribute("data-lower-pose", item.pose);
        tile.setAttribute("aria-label", (isUpper ? "Upper body: " : "Lower body: ") +
          item.pose + " — " + item.label);
        tile.setAttribute("aria-pressed", "false");
        tile.title = item.tooltip || item.label;
        const icon = make("img", "pc-position-icon");
        icon.setAttribute("alt", "");
        icon.setAttribute("aria-hidden", "true");
        const fallback = make("span", "pc-position-fallback", tileLabel(item).slice(0, 10));
        fallback.setAttribute("aria-hidden", "true");
        fallback.hidden = true;
        const iconSrc = isUpper ? svgForUpper(item.pose) : svgForLower(item.pose);
        icon.setAttribute("src", iconSrc);
        icon.src = iconSrc;
        icon.addEventListener("error", () => {
          icon.hidden = true;
          icon.setAttribute("data-fallback", "true");
          fallback.hidden = false;
        });
        const labelEl = make("span", "pos-tile-label", tileLabel(item));
        tile.append(icon, fallback, labelEl);
        tile.addEventListener("click", () => {
          if (destroyed) return;
          if (isUpper) requestUpper(item.pose);
          else requestLower(item.pose);
        });
        tileEntries.set(kind + ":" + item.pose, { tile, icon, fallback, labelEl, kind, item });
        return tile;
      }

      const upperCol = make("section", "pos-col pos-upper-col");
      upperCol.setAttribute("aria-label", "Upper body poses");
      upperCol.appendChild(make("h3", "pos-col-title", "Upper Body"));
      const upperGrid = make("div", "pos-upper-grid");
      for (const item of UPPER) upperGrid.appendChild(buildOptionTile("upper", item));
      upperCol.appendChild(upperGrid);

      const lowerCol = make("section", "pos-col pos-lower-col");
      lowerCol.setAttribute("aria-label", "Lower body poses");
      lowerCol.appendChild(make("h3", "pos-col-title", "Lower Body"));
      const lowerGrid = make("div", "pos-lower-grid");
      for (const item of LOWER) lowerGrid.appendChild(buildOptionTile("lower", item));
      lowerCol.appendChild(lowerGrid);

      const allCol = make("section", "pos-col pos-allfours-col");
      allCol.setAttribute("aria-label", "Combined full-body pose");
      allCol.appendChild(make("h3", "pos-col-title", "Full Body"));
      const allTile = make("button", "pc-position-tile pos-tile pos-allfours");
      allTile.type = "button";
      allTile.setAttribute("data-full-pose", ALL_FOURS.pose);
      allTile.setAttribute("aria-label", "All Fours");
      allTile.setAttribute("aria-pressed", "false");
      allTile.title = ALL_FOURS.tooltip || "All Fours";
      const allIcon = make("img", "pc-position-icon");
      allIcon.setAttribute("alt", "");
      allIcon.setAttribute("aria-hidden", "true");
      const allFallback = make("span", "pc-position-fallback", "All Fours");
      allFallback.setAttribute("aria-hidden", "true");
      allFallback.hidden = true;
      const allSrc = svgForAllFours();
      allIcon.setAttribute("src", allSrc);
      allIcon.src = allSrc;
      allIcon.addEventListener("error", () => {
        allIcon.hidden = true;
        allIcon.setAttribute("data-fallback", "true");
        allFallback.hidden = false;
      });
      const allLabel = make("span", "pos-tile-label", ALL_FOURS.label);
      allTile.append(allIcon, allFallback, allLabel);
      allTile.addEventListener("click", () => {
        if (!destroyed) requestAllFours();
      });
      allFoursEntry = { tile: allTile, icon: allIcon, fallback: allFallback, labelEl: allLabel };
      allCol.appendChild(allTile);
      board.append(upperCol, lowerCol, allCol);

      const lockRow = make("label", "pos-lock-row");
      const lockCopy = make("span", "pos-lock-copy");
      const lockTitleEl = make("span", "pos-lock-title", "Position Lock");
      const lockStateEl = make("span", "pos-lock-state", "OFF");
      lockCopy.append(lockTitleEl, lockStateEl);
      const lockToggle = make("input", "pc-toggle");
      lockToggle.type = "checkbox";
      lockToggle.setAttribute("aria-label", "Position Lock on or off");
      lockRow.append(lockCopy, lockToggle);
      const lockStatus = make("p", "pos-lock-status", "Waiting for Puppet state…");
      lockStatus.setAttribute("data-tone", "");
      lockStatus.setAttribute("aria-live", "polite");

      const actionStatusEl = make("p", "pos-action-status", "");
      actionStatusEl.setAttribute("aria-live", "polite");
      actionStatusEl.setAttribute("data-tone", "");

      shell.append(target, summaryBar, board, lockRow, lockStatus, reasonNotice, actionStatusEl);
      workspace.append(style, shell);

      // ---- Helpers ---------------------------------------------------------
      function isConnected(peer) {
        if (!peer || peer.bonded !== true) return "disconnected";
        try {
          const connections = ROOT.PuppetBondSession &&
            typeof ROOT.PuppetBondSession.getPeerConnections === "function"
            ? ROOT.PuppetBondSession.getPeerConnections() : null;
          const entry = connections && connections[String(peer.id)];
          if (entry && entry.state === "unavailable") return "disconnected";
          if (entry && entry.state === "reconnecting") return "reconnecting";
        } catch {}
        return "connected";
      }

      function readPeer() {
        try { return context.getSelectedParticipant() || null; }
        catch { return null; }
      }

      function errorMessage(error) {
        if (!error) return "";
        if (typeof error === "string") return error;
        if (typeof error.message === "string") return error.message;
        return String(error);
      }

      function messageError(message) {
        return errorMessage(message && message.error) || String(message && message.status || "unknown error");
      }

      function hasPendingBlocking() {
        for (const op of pendingOps.values()) {
          if (!op.timedOut && op.kind !== "get") return true;
        }
        return false;
      }

      function blockingOp() {
        for (const op of pendingOps.values()) {
          if (!op.timedOut && op.kind !== "get") return op;
        }
        return null;
      }

      function setAction(text, tone = "") {
        actionStatus = text || "";
        actionTone = tone || "";
      }

      function capabilityBlocked() {
        return confirmed.capabilities.ready === false ||
          confirmed.capabilities.poseApi === false ||
          confirmed.capabilities.availabilityApi === false ||
          confirmed.capabilities.categoryApi === false;
      }

      function lockCapabilityBlocked() {
        return capabilityBlocked() || confirmed.capabilities.lockEnforcement === false;
      }

      function upperUnavailable(pose) {
        const categories = confirmed.availability && confirmed.availability.categories;
        const category = categories && categories.BodyUpper;
        if (category && category.available === false) return category;
        const entry = confirmed.availability && confirmed.availability.upper
          ? confirmed.availability.upper[pose] : null;
        return entry && entry.available === false ? entry : null;
      }

      function lowerUnavailable(pose) {
        const categories = confirmed.availability && confirmed.availability.categories;
        const category = categories && categories.BodyLower;
        if (category && category.available === false) return category;
        const entry = confirmed.availability && confirmed.availability.lower
          ? confirmed.availability.lower[pose] : null;
        return entry && entry.available === false ? entry : null;
      }

      function allFoursUnavailable() {
        const categories = confirmed.availability && confirmed.availability.categories;
        const category = categories && categories.BodyFull;
        if (category && category.available === false) return category;
        const entry = confirmed.availability && confirmed.availability.full
          ? confirmed.availability.full[ALL_FOURS.pose] : null;
        return entry && entry.available === false ? entry : null;
      }

      function currentTargetUnavailable() {
        if (confirmed.fullPose) return allFoursUnavailable();
        if (confirmed.upperPose) {
          const upper = upperUnavailable(confirmed.upperPose);
          if (upper) return upper;
        }
        if (confirmed.lowerPose) {
          const lower = lowerUnavailable(confirmed.lowerPose);
          if (lower) return lower;
        }
        return null;
      }

      function lockStateText(snapshot) {
        if (snapshot.lockEnabled !== true) {
          return snapshot.lockState === "failed" ? "Failed" : "OFF";
        }
        switch (snapshot.lockState) {
          case "active": return "Active — locked";
          case "temporarily-unavailable": return "Temporarily unavailable";
          case "failed": return "Failed";
          case "enabling": return "Enabling";
          case "awaiting-confirmation": return "Awaiting confirmation";
          case "updating": return "Updating";
          case "disconnected": return "Puppet disconnected";
          case "cancelled": return "Cancelled";
          case "disabled": return "OFF";
          default: return "Awaiting confirmation";
        }
      }

      function lockStatusView() {
        if (!selectedId) return { text: "Choose a Puppet to use Position Lock.", tone: "" };
        if (selectedBonded !== true) {
          return { text: "Puppet disconnected — no changes can be sent. Last confirmed Position Lock state: " + (confirmed.lockEnabled ? "ON" : "OFF") + ".", tone: "warn" };
        }
        if (connectionState === "reconnecting") {
          return { text: "Reconnecting to the Puppet — waiting for a verified state.", tone: "warn" };
        }
        if (connectionState !== "connected") {
          return { text: "Puppet disconnected — last confirmed Position Lock state: " + (confirmed.lockEnabled ? "ON" : "OFF") + ".", tone: "warn" };
        }
        if (lockCapabilityBlocked()) {
          return { text: "Position Lock cannot be enforced: the Puppet's game API or hook API is unavailable or unverified.", tone: "error" };
        }
        const pending = blockingOp();
        if (pending && pending.kind === "lock") {
          if (pending.timedOut) {
            return { text: "Position Lock update is waiting for Puppet confirmation. The last confirmed state is unchanged.", tone: "warn" };
          }
          return { text: (pending.lockEnabled ? "Enabling Position Lock" : "Disabling Position Lock") + " — Awaiting Puppet Confirmation…", tone: "warn" };
        }
        if (!remoteKnown && !getLoading) {
          return { text: "Waiting for the Puppet's confirmed Position Lock state…", tone: "" };
        }
        if (confirmed.lockEnabled) {
          if (confirmed.lockState === "active") {
            return { text: "Position Lock is ON — the Puppet confirmed the lock is active.", tone: "ok" };
          }
          if (confirmed.lockState === "temporarily-unavailable") {
            return { text: "Position Lock could not be maintained: " + reasonText(confirmed.reason, "the locked position is currently unavailable."), tone: "warn" };
          }
          if (confirmed.lockState === "failed") {
            return { text: "Position Lock failed: " + reasonText(confirmed.reason, "the Puppet could not maintain the lock."), tone: "error" };
          }
          return { text: "Position Lock state: " + lockStateText(confirmed) + ".", tone: "warn" };
        }
        if (confirmed.lockState === "failed") {
          return { text: "Position Lock failed: " + reasonText(confirmed.reason, reasonText(confirmed.lastResult && confirmed.lastResult.message, "the Puppet rejected the lock.")), tone: "error" };
        }
        return { text: "Position Lock is OFF — the Puppet can change positions normally.", tone: "" };
      }

      function currentPositionText(snapshot) {
        if (snapshot.fullPose) return fullLabel(snapshot.fullPose);
        if (snapshot.upperPose && snapshot.lowerPose) {
          return upperLabel(snapshot.upperPose) + " · " + lowerLabel(snapshot.lowerPose);
        }
        return "";
      }

      function pendingTargetText(op) {
        if (!op) return "";
        if (op.kind === "lock") return "Position Lock " + (op.lockEnabled ? "ON" : "OFF");
        if (op.kind === "full") return "All Fours";
        if (op.kind === "upper") return "Upper Body: " + upperLabel(op.upperPose);
        if (op.kind === "lower") return "Lower Body: " + lowerLabel(op.lowerPose);
        return "Position";
      }

      function failedFor(kind, pose) {
        return failedTarget && failedTarget.kind === kind && failedTarget.pose === pose;
      }

      function render() {
        if (destroyed) return;
        const peer = readPeer();
        if (peer && peer.id != null && selectedId === String(peer.id)) {
          selectedBonded = peer.bonded === true;
          connectionState = isConnected(peer);
        }
        const connected = selectedId !== null && selectedBonded === true && connectionState === "connected";
        const busy = hasPendingBlocking();
        const pending = blockingOp();
        const capsBlocked = capabilityBlocked();
        const lockBlocked = lockCapabilityBlocked();
        const cannotCommand = !connected || busy || getLoading;

        target.textContent = selectedId
          ? "Controlling: " + ((peer && (peer.label || peer.id)) || selectedId) +
            " · ID " + selectedId + " · " + (connected ? "Connected" : connectionState === "reconnecting" ? "Reconnecting" : "Disconnected")
          : "No Puppet selected. Choose one on Dashboard or press Open Control in Tethering.";

        const confirmedPosText = currentPositionText(confirmed);
        modeValueEl.textContent = !remoteKnown || getLoading
          ? "Waiting"
          : (confirmed.fullPose ? "All Fours"
            : ((!confirmed.upperPose && !confirmed.lowerPose && confirmed.available === false)
              ? "Unknown" : "Individual"));
        upperValueEl.textContent = confirmed.fullPose
          ? "Cleared"
          : (confirmed.upperPose ? upperLabel(confirmed.upperPose) : (!remoteKnown ? "Waiting" : "None"));
        lowerValueEl.textContent = confirmed.fullPose
          ? "Cleared"
          : (confirmed.lowerPose ? lowerLabel(confirmed.lowerPose) : (!remoteKnown ? "Waiting" : "None"));
        connectionValueEl.textContent = !selectedId ? "No Puppet selected"
          : !selectedBonded ? "Puppet disconnected"
          : connectionState === "connected" ? "Connected"
          : connectionState === "reconnecting" ? "Reconnecting" : "Puppet disconnected";

        // Pills.
        lockPill.textContent = confirmed.lockEnabled
          ? (confirmed.lockState === "active" ? "Position Lock ON" : "Position Lock: " + lockStateText(confirmed))
          : "Position Lock OFF";
        lockPill.className = "pc-pill pos-lock-pill " + (confirmed.lockEnabled
          ? (confirmed.lockState === "active" ? "pc-pill--accent" : "pc-pill--warn")
          : "pc-pill--muted");

        let pendingPillText = "Confirmed";
        let pendingPillClass = "pc-pill pos-pending-pill pc-pill--ok";
        if (pending && pending.timedOut) {
          pendingPillText = "No confirmation yet";
          pendingPillClass = "pc-pill pos-pending-pill pc-pill--warn";
        } else if (busy && pending) {
          pendingPillText = "Pending: " + pendingTargetText(pending);
          pendingPillClass = "pc-pill pos-pending-pill pc-pill--warn";
        } else if (!selectedId) {
          pendingPillText = "No target";
          pendingPillClass = "pc-pill pos-pending-pill pc-pill--muted";
        } else if (!selectedBonded || connectionState !== "connected") {
          pendingPillText = "Puppet disconnected";
          pendingPillClass = "pc-pill pos-pending-pill pc-pill--warn";
        } else if (getLoading || !remoteKnown) {
          pendingPillText = "Waiting";
          pendingPillClass = "pc-pill pos-pending-pill pc-pill--muted";
        } else if (confirmed.lockEnabled && confirmed.lockState === "failed") {
          pendingPillText = "Failed";
          pendingPillClass = "pc-pill pos-pending-pill pc-pill--danger";
        } else if (confirmed.lockEnabled && confirmed.lockState === "active") {
          pendingPillText = "Confirmed · Locked";
          pendingPillClass = "pc-pill pos-pending-pill pc-pill--accent";
        } else if (!confirmedPosText) {
          pendingPillText = "Unknown";
          pendingPillClass = "pc-pill pos-pending-pill pc-pill--warn";
        }
        pendingPill.textContent = pendingPillText;
        pendingPill.className = pendingPillClass;

        // Reason notice for lock integrity or capability failures.
        const unhealthy = confirmed.lockEnabled &&
          (confirmed.lockState === "temporarily-unavailable" || confirmed.lockState === "failed");
        if (unhealthy) {
          reasonNotice.hidden = false;
          reasonNotice.className = "pc-notice " +
            (confirmed.lockState === "failed" ? "pc-notice--error" : "pc-notice--warning") +
            " pos-reason-notice";
          reasonNotice.textContent = (confirmed.lockState === "failed"
            ? "Position Lock failed: "
            : "Position Lock could not be maintained: ") +
            reasonText(confirmed.reason, "the locked position is currently unavailable.");
        } else if (capsBlocked && remoteKnown) {
          reasonNotice.hidden = false;
          reasonNotice.className = "pc-notice pc-notice--error pos-reason-notice";
          reasonNotice.textContent = "Position Controller is unavailable: the Puppet's game pose API could not be verified.";
        } else if (confirmed.available === false && confirmed.reason) {
          reasonNotice.hidden = false;
          reasonNotice.className = "pc-notice pc-notice--warning pos-reason-notice";
          reasonNotice.textContent = "Position state unavailable: " +
            reasonText(confirmed.reason, "the Puppet's current game pose is not supported.");
        } else {
          reasonNotice.hidden = true;
          reasonNotice.textContent = "";
        }

        // Lock controls.
        const unavailableTarget = remoteKnown ? currentTargetUnavailable() : null;
        lockToggle.checked = confirmed.lockEnabled === true;
        if (cannotCommand || !remoteKnown) lockToggle.disabled = true;
        else if (confirmed.lockEnabled) lockToggle.disabled = false;
        else lockToggle.disabled = lockBlocked || !!unavailableTarget ||
          confirmed.available === false ||
          (!confirmed.fullPose && (!confirmed.upperPose || !confirmed.lowerPose));
        lockStateEl.textContent = confirmed.lockEnabled
          ? (confirmed.lockState === "active" ? "ON — locked" : "ON — " + lockStateText(confirmed))
          : "OFF";
        const lockView = lockStatusView();
        lockStatus.textContent = lockView.text;
        lockStatus.setAttribute("data-tone", lockView.tone || "");

        // Option tiles.
        const pendingUpper = pending && !pending.timedOut && pending.kind === "upper" ? pending.upperPose : null;
        const pendingLower = pending && !pending.timedOut && pending.kind === "lower" ? pending.lowerPose : null;
        const pendingAll = pending && !pending.timedOut && pending.kind === "full" ? pending.fullPose : null;
        for (const entry of tileEntries.values()) {
          const isUpper = entry.kind === "upper";
          const pose = entry.item.pose;
          const unavailable = isUpper ? upperUnavailable(pose) : lowerUnavailable(pose);
          const selected = remoteKnown && !capsBlocked && !confirmed.fullPose &&
            (isUpper ? confirmed.upperPose === pose : confirmed.lowerPose === pose);
          const pendingTile = isUpper ? pendingUpper === pose : pendingLower === pose;
          const failed = failedFor(entry.kind, pose);
          const classes = ["pc-position-tile", "pos-tile"];
          if (selected) classes.push("pc-position-tile--selected", "pos-tile--selected");
          if (pendingTile) classes.push("pc-position-tile--pending", "pos-tile--pending");
          if (unavailable) classes.push("pc-position-tile--unavailable", "pos-tile--unavailable");
          if (failed) classes.push("pc-position-tile--failed", "pos-tile--failed");
          entry.tile.className = classes.join(" ");
          entry.tile.setAttribute("aria-pressed", selected ? "true" : "false");
          entry.tile.disabled = cannotCommand || capsBlocked || !!unavailable;
          let title = entry.item.tooltip || entry.item.label;
          if (unavailable) title += " — " + (unavailable.message || "This position is unavailable with the Puppet's current restraints.");
          else if (pendingTile) title += " — awaiting Puppet confirmation";
          else if (selected) title += " — currently active";
          entry.tile.title = title;
        }

        const allSelected = remoteKnown && !capsBlocked && confirmed.fullPose === ALL_FOURS.pose;
        const allUnavailable = allFoursUnavailable();
        const allFailed = failedFor("full", ALL_FOURS.pose);
        const allClasses = ["pc-position-tile", "pos-tile", "pos-allfours"];
        if (allSelected) allClasses.push("pc-position-tile--selected", "pos-tile--selected");
        if (pendingAll) allClasses.push("pc-position-tile--pending", "pos-tile--pending");
        if (allUnavailable) allClasses.push("pc-position-tile--unavailable", "pos-tile--unavailable");
        if (allFailed) allClasses.push("pc-position-tile--failed", "pos-tile--failed");
        allFoursEntry.tile.className = allClasses.join(" ");
        allFoursEntry.tile.setAttribute("aria-pressed", allSelected ? "true" : "false");
        allFoursEntry.tile.disabled = cannotCommand || capsBlocked || !!allUnavailable;
        let allTitle = ALL_FOURS.tooltip || "All Fours";
        if (allUnavailable) allTitle += " — " + (allUnavailable.message || "All Fours is unavailable with the Puppet's current restraints.");
        else if (pendingAll) allTitle += " — awaiting Puppet confirmation";
        else if (allSelected) allTitle += " — currently active";
        allFoursEntry.tile.title = allTitle;

        actionStatusEl.textContent = actionStatus || "";
        actionStatusEl.setAttribute("data-tone", actionTone || "");
      }

      // ---- Commands --------------------------------------------------------
      function sendSet(kind, payload, extra) {
        if (destroyed) return false;
        const peer = readPeer();
        if (!peer || peer.id == null || peer.bonded !== true || isConnected(peer) !== "connected") {
          setAction("The Puppet is disconnected. No change was sent.", "error");
          render();
          return false;
        }
        if (hasPendingBlocking()) {
          setAction("Wait for the current position update to finish.", "warn");
          render();
          return false;
        }
        if (getLoading) {
          setAction("Waiting for the Puppet's current state before sending a change.", "warn");
          render();
          return false;
        }
        if (capabilityBlocked()) {
          setAction("Position Controller is unavailable: the Puppet's game pose API could not be verified.", "error");
          render();
          return false;
        }
        try {
          failedTarget = null;
          const requestId = context.sendCommand("positionController.set", payload, peer.id);
          pendingOps.set(String(requestId), {
            kind,
            requestId: String(requestId),
            peerId: String(peer.id),
            upperPose: payload.upperPose,
            lowerPose: payload.lowerPose,
            fullPose: payload.fullPose,
            lockEnabled: payload.lockEnabled,
            timedOut: false,
            ...(extra || {})
          });
          if (kind === "lock") {
            setAction((payload.lockEnabled ? "Enabling Position Lock" : "Disabling Position Lock") + " — Awaiting Puppet Confirmation…", "warn");
          } else if (kind === "full") {
            setAction("Setting All Fours — Awaiting Puppet Confirmation…", "warn");
          } else if (kind === "upper") {
            setAction((confirmed.lockEnabled ? "Updating Locked Upper Body" : "Updating Upper Body") + " — Awaiting Puppet Confirmation…", "warn");
          } else if (kind === "lower") {
            setAction((confirmed.lockEnabled ? "Updating Locked Lower Body" : "Updating Lower Body") + " — Awaiting Puppet Confirmation…", "warn");
          } else {
            setAction("Sending Position — Awaiting Puppet Confirmation…", "warn");
          }
          render();
          return true;
        } catch (error) {
          setAction("Could not send the position update: " + errorMessage(error), "error");
          render();
          return false;
        }
      }

      function peerReadyForCommand(message) {
        const peer = readPeer();
        if (!selectedId || !peer || peer.id == null || String(peer.id) !== selectedId ||
            peer.bonded !== true || isConnected(peer) !== "connected") {
          setAction(message || "The Puppet is disconnected. No change was sent.", "error");
          render();
          return false;
        }
        if (hasPendingBlocking() || getLoading) {
          setAction("Wait for the current position update to finish.", "warn");
          render();
          return false;
        }
        if (capabilityBlocked()) {
          setAction("Position Controller is unavailable: the Puppet's game pose API could not be verified.", "error");
          render();
          return false;
        }
        return true;
      }

      function requestUpper(pose) {
        if (destroyed) return false;
        const upper = supportedUpper(pose);
        if (!upper) {
          setAction("Unsupported Upper Body pose. No command was sent.", "error");
          render();
          return false;
        }
        if (!peerReadyForCommand("The Puppet is disconnected. No Upper Body pose was sent.")) return false;
        const unavailable = upperUnavailable(upper);
        if (unavailable) {
          setAction(unavailable.message || "This Upper Body pose is unavailable with the Puppet's current restraints.", "error");
          render();
          return false;
        }
        if (!confirmed.fullPose && confirmed.upperPose === upper) {
          setAction("Upper Body pose already active: " + upperLabel(upper) + ".", "ok");
          render();
          return false;
        }
        const payload = { upperPose: upper, lockEnabled: confirmed.lockEnabled === true };
        return sendSet("upper", payload, { upperPose: upper });
      }

      function requestLower(pose) {
        if (destroyed) return false;
        const lower = supportedLower(pose);
        if (!lower) {
          setAction("Unsupported Lower Body pose. No command was sent.", "error");
          render();
          return false;
        }
        if (!peerReadyForCommand("The Puppet is disconnected. No Lower Body pose was sent.")) return false;
        const unavailable = lowerUnavailable(lower);
        if (unavailable) {
          setAction(unavailable.message || "This Lower Body pose is unavailable with the Puppet's current restraints.", "error");
          render();
          return false;
        }
        if (!confirmed.fullPose && confirmed.lowerPose === lower) {
          setAction("Lower Body pose already active: " + lowerLabel(lower) + ".", "ok");
          render();
          return false;
        }
        const payload = { lowerPose: lower, lockEnabled: confirmed.lockEnabled === true };
        return sendSet("lower", payload, { lowerPose: lower });
      }

      function requestAllFours() {
        if (destroyed) return false;
        if (!peerReadyForCommand("The Puppet is disconnected. No position was sent.")) return false;
        const unavailable = allFoursUnavailable();
        if (unavailable) {
          setAction(unavailable.message || "All Fours is unavailable with the Puppet's current restraints.", "error");
          render();
          return false;
        }
        if (confirmed.fullPose === ALL_FOURS.pose) {
          setAction("All Fours already active.", "ok");
          render();
          return false;
        }
        return sendSet("full", { fullPose: ALL_FOURS.pose, lockEnabled: confirmed.lockEnabled === true }, { fullPose: ALL_FOURS.pose });
      }

      function requestLock(nextEnabled) {
        if (destroyed) return false;
        if (!peerReadyForCommand("The Puppet is disconnected. No Position Lock change was sent.")) return false;
        if (!remoteKnown) {
          setAction("Waiting for the Puppet's confirmed position state before changing Position Lock.", "warn");
          render();
          return false;
        }
        if (nextEnabled && lockCapabilityBlocked()) {
          setAction("Position Lock cannot be enforced: the Puppet's game API or hook API is unavailable or unverified.", "error");
          render();
          return false;
        }
        if (nextEnabled && (confirmed.available === false ||
            (!confirmed.fullPose && (!confirmed.upperPose || !confirmed.lowerPose)))) {
          setAction(reasonText(confirmed.reason,
            "The Puppet's current position is not supported and cannot be locked."), "error");
          render();
          return false;
        }
        if (nextEnabled) {
          const unavailable = currentTargetUnavailable();
          if (unavailable) {
            setAction(unavailable.message || "This position is unavailable with the Puppet's current restraints.", "error");
            render();
            return false;
          }
        }
        return sendSet("lock", { lockEnabled: nextEnabled === true });
      }

      function requestState(peer) {
        if (destroyed || !peer || peer.id == null || peer.bonded !== true || isConnected(peer) !== "connected") return false;
        const peerId = String(peer.id);
        for (const op of pendingOps.values()) {
          if (op.kind === "get" && op.peerId === peerId && !op.timedOut) return false;
        }
        try {
          const requestId = context.sendCommand("positionController.get", {}, peer.id);
          pendingOps.set(String(requestId), { kind: "get", requestId: String(requestId), peerId, timedOut: false });
          getLoading = true;
          return true;
        } catch (error) {
          getLoading = false;
          setAction("Could not request the Puppet's Position Controller state: " + errorMessage(error), "error");
          return false;
        }
      }

      // ---- Response handling ----------------------------------------------
      function applySnapshot(result) {
        const next = normaliseSnapshot(result, confirmed);
        const nextRevision = finiteNumber(next.revision);
        const currentRevision = finiteNumber(confirmed.revision);
        if (nextRevision !== null && currentRevision !== null && nextRevision < currentRevision) return false;
        confirmed = next;
        remoteKnown = true;
        if (confirmed.lockEnabled && confirmed.lockState === "disabled") confirmed.lockState = "active";
        if (!confirmed.lockEnabled && confirmed.lockState === "active") confirmed.lockState = "disabled";
        return true;
      }

      function deleteOp(requestId) {
        const key = String(requestId);
        const op = pendingOps.get(key);
        if (!op) return null;
        pendingOps.delete(key);
        return op;
      }

      function handleGetResponse(message) {
        deleteOp(message.requestId);
        getLoading = false;
        if (message.status === "ok") {
          applySnapshot(message.result);
          setAction("Received the Puppet's current Position Controller state.", "");
          render();
          return;
        }
        if (message.status === "queued" || message.status === "pending" || message.status === "timeout") {
          setAction("No confirmation from the Puppet yet. The last confirmed state is unchanged.", "warn");
          render();
          return;
        }
        if (message.status === "unsupported") {
          confirmed.capabilities = {
            ...confirmed.capabilities,
            poseApi: false, availabilityApi: false, categoryApi: false, catalogueApi: false,
            lockEnforcement: false, ready: false
          };
          setAction("This Puppet's client does not support the Position Controller yet. Update Puppet Client on the Puppet's account.", "error");
          render();
          return;
        }
        setAction("Could not read the Position Controller state: " + messageError(message), "error");
        render();
      }

      function handleSetResponse(op, message) {
        if (message.status === "queued" || message.status === "pending") {
          op.timedOut = false;
          setAction("Saved and queued — Awaiting Puppet Confirmation…", "warn");
          render();
          return;
        }
        if (message.status === "timeout") {
          op.timedOut = true;
          setAction(op.kind === "lock"
            ? "Position Lock update was sent — no confirmation yet. The last confirmed state is unchanged."
            : "Position update was sent — no confirmation yet. The last confirmed state is unchanged.", "warn");
          render();
          return;
        }
        deleteOp(message.requestId);
        if (message.status !== "ok") {
          const reason = messageError(message);
          if (op.kind === "lock") setAction("Position Lock was rejected: " + reason, "error");
          else setAction("The position update was rejected: " + reason, "error");
          failedTarget = op.kind === "upper" ? { kind: "upper", pose: op.upperPose }
            : op.kind === "lower" ? { kind: "lower", pose: op.lowerPose }
            : op.kind === "full" ? { kind: "full", pose: op.fullPose }
            : null;
          render();
          return;
        }
        const applied = applySnapshot(message.result);
        if (!applied) {
          setAction("A stale Puppet state update was ignored. The last confirmed state is unchanged.", "warn");
          render();
          return;
        }
        const appliedText = currentPositionText(confirmed) || "position";
        if (confirmed.lockEnabled) {
          if (confirmed.lockState === "temporarily-unavailable") {
            setAction("Position Lock could not be maintained: " + reasonText(confirmed.reason, "the locked position is currently unavailable."), "warn");
          } else if (confirmed.lockState === "failed") {
            setAction("Position Lock failed: " + reasonText(confirmed.reason, "the Puppet could not maintain the lock."), "error");
          } else if (op.kind === "lock" && confirmed.lockState === "active") {
            setAction("Position Locked: " + appliedText + ".", "ok");
          } else if (confirmed.lockState === "active") {
            setAction("Position Active: " + appliedText + " · Position Lock active.", "ok");
          } else {
            setAction("Position Active: " + appliedText + ".", "ok");
          }
        } else if (op.kind === "lock") {
          setAction("Lock Released — the Puppet can change positions normally.", "ok");
        } else {
          setAction("Position Active: " + appliedText + ".", "ok");
        }
        render();
      }

      function applyPresence(meta) {
        if (!isObject(meta)) return;
        if (hasPendingBlocking()) return;
        const incoming = normaliseSnapshot(meta, confirmed);
        const incomingRev = finiteNumber(incoming.revision);
        const currentRev = finiteNumber(confirmed.revision);
        if (incomingRev !== null && currentRev !== null && incomingRev < currentRev) return;
        confirmed = incoming;
        remoteKnown = true;
        getLoading = false;
        render();
      }

      function payloadHasState(payload) {
        if (!isObject(payload)) return false;
        if (SHARED.isUpperPose(payload.upperPose) || SHARED.isLowerPose(payload.lowerPose) ||
            SHARED.isFullPose(payload.fullPose)) return true;
        if (payload.mode === "individual" || payload.mode === "allfours") return true;
        if (typeof payload.armPosition === "string" || typeof payload.legPosition === "string") return true;
        return typeof payload.positionId === "string" && !!SHARED.isSupportedPosition(payload.positionId);
      }

      function readControlRecord(peer) {
        if (!peer || peer.id == null || typeof context.getControlState !== "function") return;
        if (hasPendingBlocking()) return;
        let record = null;
        try { record = context.getControlState(CONTROL_ID, peer.id); }
        catch { record = null; }
        if (!record || typeof record !== "object") return;
        const rev = finiteNumber(record.revision);
        const confirmedStatus = ["confirmed", "active", "disabled"].includes(record.status);
        const payload = isObject(record.payload) ? record.payload : null;
        if (confirmedStatus && payloadHasState(payload) &&
            (remoteKnown === false || confirmed.revision === null || rev === null || rev >= confirmed.revision)) {
          const lock = payload.lockEnabled === true || payload.locked === true;
          const snapshot = {
            ...payload,
            controlId: CONTROL_ID,
            revision: rev === null ? confirmed.revision : Math.round(rev),
            lockEnabled: lock,
            locked: lock,
            lockState: lock ? "active" : "disabled",
            available: true,
            reason: null,
            pose: confirmed.pose,
            availability: confirmed.availability,
            capabilities: confirmed.capabilities,
            lastResult: confirmed.lastResult
          };
          confirmed = normaliseSnapshot(snapshot, confirmed);
          remoteKnown = true;
        }
        if (record.status === "pending" && !hasPendingBlocking()) {
          setAction("Saved locally — pending delivery to the Puppet.", "warn");
        } else if (record.status === "failed" && record.lastError && !hasPendingBlocking()) {
          setAction("Last saved change failed: " + String(record.lastError), "error");
        }
      }

      // ---- Selection and status -------------------------------------------
      function selectPeer(peer, initial) {
        if (destroyed) return;
        const newId = peer && peer.id != null ? String(peer.id) : null;
        const changed = newId !== selectedId;
        if (changed || initial) {
          selectedId = newId;
          selectedBonded = !!(peer && peer.bonded === true);
          connectionState = isConnected(peer);
          confirmed = defaultSnapshot();
          remoteKnown = false;
          getLoading = false;
          failedTarget = null;
          pendingOps.clear();
          actionStatus = "";
          actionTone = "";
          if (peer && peer.id != null) {
            readControlRecord(peer);
            if (peer.metadata && peer.metadata.positionController) applyPresence(peer.metadata.positionController);
            if (peer.bonded === true && connectionState === "connected") {
              if (!remoteKnown) setAction("Requesting the Puppet's Position Controller state…", "");
              requestState(peer);
            } else if (peer.bonded !== true) {
              setAction("Puppet disconnected — last confirmed state is shown; controls are disabled.", "warn");
            } else if (connectionState === "reconnecting") {
              setAction("Reconnecting to the Puppet — waiting for a verified state.", "warn");
            } else {
              setAction("Puppet disconnected — no changes can be sent.", "warn");
            }
          } else {
            setAction("Choose a verified Puppet tether on Dashboard or in Tethering.", "");
          }
          render();
          return;
        }
        selectedBonded = !!(peer && peer.bonded === true);
        const wasConnected = connectionState === "connected";
        connectionState = isConnected(peer);
        if (peer && peer.id != null) {
          if (connectionState !== "connected") getLoading = false;
          readControlRecord(peer);
          if (peer.metadata && peer.metadata.positionController) applyPresence(peer.metadata.positionController);
          if (peer.bonded === true && connectionState === "connected" && !wasConnected) requestState(peer);
        }
        render();
      }

      // ---- Listeners -------------------------------------------------------
      const offSelection = typeof context.onSelectionChange === "function"
        ? context.onSelectionChange(peer => selectPeer(peer, false))
        : () => {};
      const offStatus = typeof context.onParticipantStatus === "function"
        ? context.onParticipantStatus(peer => {
            if (destroyed || !peer) return;
            const id = peer.id != null ? String(peer.id) : null;
            if (!id || id !== selectedId) return;
            if (typeof peer.bonded === "boolean") selectedBonded = peer.bonded;
            const wasConnected = connectionState === "connected";
            connectionState = isConnected(peer);
            if (connectionState !== "connected") getLoading = false;
            readControlRecord(peer);
            if (peer.metadata && peer.metadata.positionController) applyPresence(peer.metadata.positionController);
            if (!wasConnected && connectionState === "connected" && peer.bonded === true) requestState(peer);
            render();
          })
        : () => {};
      const offResponse = typeof context.onResponse === "function"
        ? context.onResponse(message => {
            if (destroyed || !message) return;
            if (selectedId === null || String(message.from) !== String(selectedId)) return;
            const requestId = message.requestId == null ? "" : String(message.requestId);
            const op = pendingOps.get(requestId);
            if (!op) return;
            const command = String(message.command || "");
            if (op.kind === "get" && command === "positionController.get") handleGetResponse(message);
            else if (op.kind !== "get" && command === "positionController.set") handleSetResponse(op, message);
          })
        : () => {};

      lockToggle.addEventListener("change", () => {
        if (destroyed) return;
        const next = lockToggle.checked === true;
        // Re-render immediately so the switch never claims an unconfirmed state.
        lockToggle.checked = confirmed.lockEnabled === true;
        requestLock(next);
      });

      syncInitial();
      selectPeer(readPeer(), true);

      function syncInitial() {
        lockToggle.checked = confirmed.lockEnabled === true;
        render();
      }

      return () => {
        destroyed = true;
        try { offSelection && offSelection(); } catch {}
        try { offStatus && offStatus(); } catch {}
        try { offResponse && offResponse(); } catch {}
        pendingOps.clear();
        selectedId = null;
        remoteKnown = false;
        getLoading = false;
        failedTarget = null;
        try { style.remove(); } catch {}
        try { shell.remove(); } catch {}
      };
    }
  });

  console.info("[Puppet Client Position Controller] browser interface control registered.");
})();
