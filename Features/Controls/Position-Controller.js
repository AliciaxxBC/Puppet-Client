/* Puppet Client Position Controller workspace.
 * Compact independent arm and leg selection plus one combined All Fours
 * option and Position Lock. Every display value comes from the Puppet's
 * confirmed snapshot; the workspace never claims a change before confirmation.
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

  const LOCK_STATES = Object.freeze([
    "disabled", "enabling", "awaiting-confirmation", "active", "updating",
    "temporarily-unavailable", "failed", "disconnected", "cancelled"
  ]);

  const FALLBACK_ARM_POSITIONS = Object.freeze([
    Object.freeze({ key: "down", pose: "BaseUpper", label: "Arms Down" }),
    Object.freeze({ key: "yoked", pose: "Yoked", label: "Arms Spread" }),
    Object.freeze({ key: "up", pose: "OverTheHead", label: "Arms Up" }),
    Object.freeze({ key: "back", pose: "BackBoxTie", label: "Hands Behind Back" }),
    Object.freeze({ key: "elbows", pose: "BackElbowTouch", label: "Elbows Behind Back" }),
    Object.freeze({ key: "wrists", pose: "BackCuffs", label: "Wrists Behind Back" })
  ]);

  const FALLBACK_LEG_POSITIONS = Object.freeze([
    Object.freeze({ key: "stand", pose: "BaseLower", title: "Standing" }),
    Object.freeze({ key: "closed", pose: "LegsClosed", title: "Legs Closed" }),
    Object.freeze({ key: "kneel", pose: "Kneel", title: "Kneeling" }),
    Object.freeze({ key: "kneelspread", pose: "KneelingSpread", title: "Kneeling · Legs Spread" })
  ]);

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

  function optionKey(item) {
    return item && (typeof item.key === "string" ? item.key : (typeof item.id === "string" ? item.id : ""));
  }

  function armOptions() {
    const list = Array.isArray(SHARED.ARM_POSITIONS) ? SHARED.ARM_POSITIONS
      : (Array.isArray(SHARED.ARM_POSES) ? SHARED.ARM_POSES : FALLBACK_ARM_POSITIONS);
    return list.map(item => ({
      key: optionKey(item),
      pose: String(item && (item.pose || item.armPose) || ""),
      label: String(item && (item.label || item.title || item.name) || optionKey(item))
    })).filter(item => item.key);
  }

  function legOptions() {
    const list = Array.isArray(SHARED.LEG_POSITIONS) ? SHARED.LEG_POSITIONS
      : (Array.isArray(SHARED.LOWER_POSES) ? SHARED.LOWER_POSES : FALLBACK_LEG_POSITIONS);
    return list.map(item => ({
      key: optionKey(item),
      pose: String(item && (item.pose || item.lowerPose) || ""),
      label: String(item && (item.title || item.label || item.name) || optionKey(item))
    })).filter(item => item.key);
  }

  const ARMS = armOptions();
  const LEGS = legOptions();
  const ARM_KEYS = new Set(ARMS.map(item => item.key));
  const LEG_KEYS = new Set(LEGS.map(item => item.key));

  function supportedArm(value) {
    return typeof value === "string" && ARM_KEYS.has(value) ? value : null;
  }

  function supportedLeg(value) {
    return typeof value === "string" && LEG_KEYS.has(value) ? value : null;
  }

  function armLabel(key) {
    const item = ARMS.find(option => option.key === key);
    return item ? item.label : "None";
  }

  function legLabel(key) {
    const item = LEGS.find(option => option.key === key);
    return item ? item.label : "None";
  }

  function parseLegacyPosition(positionId) {
    if (typeof positionId !== "string" || !positionId) return null;
    if (positionId === "allfours") return { mode: "allfours", armPosition: null, legPosition: null };
    for (const leg of LEGS) {
      const prefix = leg.key + "-";
      if (positionId.startsWith(prefix)) {
        const arm = supportedArm(positionId.slice(prefix.length));
        if (arm) return { mode: "individual", armPosition: arm, legPosition: leg.key };
      }
    }
    return null;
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
    const mode = raw.mode === "allfours" || raw.mode === "individual" ? raw.mode : null;
    return {
      ok: raw.ok === true,
      code: typeof raw.code === "string" ? raw.code : "",
      message: typeof raw.message === "string" ? raw.message : "",
      mode,
      armPosition: supportedArm(raw.armPosition),
      legPosition: supportedLeg(raw.legPosition),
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
    const result = { arms: {}, legs: {}, allfours: { available: true, code: "", message: "" } };
    if (!isObject(raw)) return result;
    if (isObject(raw.arms) || isObject(raw.legs) || isObject(raw.allfours)) {
      if (isObject(raw.arms)) {
        for (const key of ARM_KEYS) {
          if (key in raw.arms) result.arms[key] = normaliseAvailabilityEntry(raw.arms[key]);
        }
      }
      if (isObject(raw.legs)) {
        for (const key of LEG_KEYS) {
          if (key in raw.legs) result.legs[key] = normaliseAvailabilityEntry(raw.legs[key]);
        }
      }
      if (raw.allfours !== undefined) result.allfours = normaliseAvailabilityEntry(raw.allfours);
      return result;
    }
    // Legacy flat availability from the old 25-position snapshot.
    for (const [key, value] of Object.entries(raw)) {
      if (key === "allfours") result.allfours = normaliseAvailabilityEntry(value);
      else if (ARM_KEYS.has(key)) result.arms[key] = normaliseAvailabilityEntry(value);
      else if (LEG_KEYS.has(key)) result.legs[key] = normaliseAvailabilityEntry(value);
      else {
        for (const leg of LEGS) {
          const prefix = leg.key + "-";
          if (key.startsWith(prefix)) {
            const arm = supportedArm(key.slice(prefix.length));
            if (arm) {
              const entry = normaliseAvailabilityEntry(value);
              if (!(arm in result.arms)) result.arms[arm] = entry;
              if (!(leg.key in result.legs)) result.legs[leg.key] = entry;
            }
          }
        }
      }
    }
    return result;
  }

  function normaliseCapabilities(raw, fallback) {
    const base = {
      poseApi: fallback && typeof fallback.poseApi === "boolean" ? fallback.poseApi : null,
      availabilityApi: fallback && typeof fallback.availabilityApi === "boolean" ? fallback.availabilityApi : null,
      syncApi: fallback && typeof fallback.syncApi === "boolean" ? fallback.syncApi : null,
      lockEnforcement: fallback && typeof fallback.lockEnforcement === "boolean" ? fallback.lockEnforcement : null,
      ready: fallback && typeof fallback.ready === "boolean" ? fallback.ready : null
    };
    if (!isObject(raw)) return base;
    for (const key of Object.keys(base)) {
      if (typeof raw[key] === "boolean") base[key] = raw[key];
    }
    if (base.ready === null && typeof raw.ready !== "boolean") {
      if (base.poseApi === false || base.availabilityApi === false) base.ready = false;
      else if (base.poseApi === true) base.ready = true;
    }
    if (base.ready === false && base.lockEnforcement === null) base.lockEnforcement = false;
    return base;
  }

  function defaultSnapshot() {
    return {
      controlId: CONTROL_ID,
      revision: null,
      mode: "individual",
      armPosition: null,
      legPosition: null,
      lockEnabled: false,
      locked: false,
      lockState: "disabled",
      available: true,
      reason: null,
      pose: { active: [], mapping: {} },
      availability: normaliseAvailability(null),
      capabilities: {
        poseApi: null, availabilityApi: null, syncApi: null, lockEnforcement: null, ready: null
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

    const legacy = parseLegacyPosition(source.positionId);
    let mode = source.mode === "allfours" || source.mode === "individual" ? source.mode : null;
    if (!mode && legacy) mode = legacy.mode;
    if (mode) base.mode = mode;
    if (legacy) {
      base.armPosition = legacy.armPosition;
      base.legPosition = legacy.legPosition;
    }
    if (source.armPosition !== undefined) {
      base.armPosition = source.armPosition === null ? null : (supportedArm(source.armPosition) || base.armPosition);
    }
    if (source.legPosition !== undefined) {
      base.legPosition = source.legPosition === null ? null : (supportedLeg(source.legPosition) || base.legPosition);
    }
    if (base.mode === "allfours") {
      base.armPosition = null;
      base.legPosition = null;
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

  // Original parametric silhouettes. Each tile shows an individual arm or leg
  // option, or the combined All Fours full-body pose.
  function armPath(arm) {
    switch (arm) {
      case "yoked": return '<path d="M28 22 L14 22 M36 22 L50 22"/>';
      case "up": return '<path d="M28 22 C25 16 23 11 22 7 M36 22 C39 16 41 11 42 7"/>';
      case "back": return '<path d="M28 22 C24 25 25 30 29 31 M36 22 C40 25 39 30 35 31"/>';
      case "elbows": return '<path d="M28 22 L20 28 L27 34 M36 22 L44 28 L37 34"/>';
      case "wrists": return '<path d="M28 22 L23 31 L28 38 M36 22 L41 31 L36 38"/>';
      case "down":
      default: return '<path d="M28 22 L22 36 M36 22 L42 36"/>';
    }
  }

  function lowerPath(lower) {
    switch (lower) {
      case "closed": return '<path d="M30 38 L29 56 M34 38 L35 56"/>';
      case "kneel": return '<path d="M28 38 L25 48 L19 54 M36 38 L39 48 L45 54"/>';
      case "kneelspread": return '<path d="M28 38 L17 48 L9 51 M36 38 L47 48 L55 51"/>';
      case "stand":
      default: return '<path d="M28 38 L26 57 M36 38 L38 57"/>';
    }
  }

  function svgUri(body) {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" fill="none">' +
      '<g stroke="#ffd9ec" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round">' +
      body + '</g></svg>';
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  }

  function svgForArm(arm) {
    return svgUri('<circle cx="32" cy="12" r="5" fill="#ffd9ec" stroke="none"/>' +
      '<path d="M32 22 L32 38"/>' + armPath(arm) +
      '<path d="M30 38 L29 56 M34 38 L35 56" opacity=".35"/>');
  }

  function svgForLeg(leg) {
    return svgUri('<circle cx="32" cy="12" r="5" fill="#ffd9ec" stroke="none" opacity=".45"/>' +
      '<path d="M32 22 L32 38" opacity=".35"/>' +
      '<path d="M28 22 L22 36 M36 22 L42 36" opacity=".35"/>' + lowerPath(leg));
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
    description: "Choose independent arm and leg positions, All Fours and Position Lock.",
    keywords: ["position", "pose", "stance", "kneel", "stand", "arms", "legs", "all fours", "lock", "position lock"],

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
        .pos-arm-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;min-width:0}
        .pos-leg-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;min-width:0}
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
      const armChip = make("span", "pos-summary-chip pos-arm-chip");
      const armValueEl = make("span", "pos-chip-value pos-arm-value", "None");
      armChip.append(make("span", "", "Arms"), armValueEl);
      const legChip = make("span", "pos-summary-chip pos-leg-chip");
      const legValueEl = make("span", "pos-chip-value pos-leg-value", "None");
      legChip.append(make("span", "", "Legs"), legValueEl);
      const lockPill = make("span", "pc-pill pc-pill--muted pos-lock-pill", "Position Lock OFF");
      const pendingPill = make("span", "pc-pill pc-pill--muted pos-pending-pill", "Waiting");
      const connectionChip = make("span", "pos-summary-chip pos-connection-chip");
      const connectionValueEl = make("span", "pos-chip-value pos-connection-value", "No Puppet");
      connectionChip.append(make("span", "", "Connection"), connectionValueEl);
      summaryBar.append(modeChip, armChip, legChip, lockPill, pendingPill, connectionChip);

      const reasonNotice = make("div", "pc-notice pc-notice--warning pos-reason-notice", "");
      reasonNotice.hidden = true;
      reasonNotice.setAttribute("role", "status");

      const board = make("div", "pos-board");
      const tileEntries = new Map();
      let allFoursEntry = null;

      function buildOptionTile(kind, item, iconSrc, fallbackText) {
        const tile = make("button", "pc-position-tile pos-tile");
        tile.type = "button";
        if (kind === "arm") tile.setAttribute("data-arm-position", item.key);
        else tile.setAttribute("data-leg-position", item.key);
        tile.setAttribute("aria-label", (kind === "arm" ? "Arm: " : "Leg: ") + item.label);
        tile.setAttribute("aria-pressed", "false");
        tile.title = item.label;
        const icon = make("img", "pc-position-icon");
        icon.setAttribute("alt", "");
        icon.setAttribute("aria-hidden", "true");
        const fallback = make("span", "pc-position-fallback", fallbackText);
        fallback.setAttribute("aria-hidden", "true");
        fallback.hidden = true;
        icon.setAttribute("src", iconSrc);
        icon.src = iconSrc;
        icon.addEventListener("error", () => {
          icon.hidden = true;
          icon.setAttribute("data-fallback", "true");
          fallback.hidden = false;
        });
        const labelEl = make("span", "pos-tile-label", item.label);
        tile.append(icon, fallback, labelEl);
        tile.addEventListener("click", () => {
          if (destroyed) return;
          if (kind === "arm") requestArm(item.key);
          else requestLeg(item.key);
        });
        tileEntries.set(kind + ":" + item.key, { tile, icon, fallback, labelEl, kind, item });
        return tile;
      }

      const armCol = make("section", "pos-col pos-arm-col");
      armCol.setAttribute("aria-label", "Arm and hand positions");
      armCol.appendChild(make("h3", "pos-col-title", "Arms / Hands"));
      const armGrid = make("div", "pos-arm-grid");
      for (const item of ARMS) armGrid.appendChild(buildOptionTile("arm", item, svgForArm(item.key), item.label.slice(0, 10)));
      armCol.appendChild(armGrid);

      const legCol = make("section", "pos-col pos-leg-col");
      legCol.setAttribute("aria-label", "Leg positions");
      legCol.appendChild(make("h3", "pos-col-title", "Legs"));
      const legGrid = make("div", "pos-leg-grid");
      for (const item of LEGS) legGrid.appendChild(buildOptionTile("leg", item, svgForLeg(item.key), item.label.slice(0, 10)));
      legCol.appendChild(legGrid);

      const allCol = make("section", "pos-col pos-allfours-col");
      allCol.setAttribute("aria-label", "Combined position");
      allCol.appendChild(make("h3", "pos-col-title", "Full Body"));
      const allTile = make("button", "pc-position-tile pos-tile pos-allfours");
      allTile.type = "button";
      allTile.setAttribute("data-all-fours", "true");
      allTile.setAttribute("aria-label", "All Fours");
      allTile.setAttribute("aria-pressed", "false");
      allTile.title = "All Fours";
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
      const allLabel = make("span", "pos-tile-label", "All Fours");
      allTile.append(allIcon, allFallback, allLabel);
      allTile.addEventListener("click", () => {
        if (!destroyed) requestAllFours();
      });
      allFoursEntry = { tile: allTile, icon: allIcon, fallback: allFallback, labelEl: allLabel };
      allCol.appendChild(allTile);
      board.append(armCol, legCol, allCol);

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
          confirmed.capabilities.availabilityApi === false;
      }

      function lockCapabilityBlocked() {
        return capabilityBlocked() || confirmed.capabilities.lockEnforcement === false;
      }

      function armUnavailable(key) {
        const entry = confirmed.availability && confirmed.availability.arms
          ? confirmed.availability.arms[key] : null;
        return entry && entry.available === false ? entry : null;
      }

      function legUnavailable(key) {
        const entry = confirmed.availability && confirmed.availability.legs
          ? confirmed.availability.legs[key] : null;
        return entry && entry.available === false ? entry : null;
      }

      function allFoursUnavailable() {
        const entry = confirmed.availability && confirmed.availability.allfours;
        return entry && entry.available === false ? entry : null;
      }

      function currentTargetUnavailable() {
        if (confirmed.mode === "allfours") return allFoursUnavailable();
        if (confirmed.armPosition && armUnavailable(confirmed.armPosition)) return armUnavailable(confirmed.armPosition);
        if (confirmed.legPosition && legUnavailable(confirmed.legPosition)) return legUnavailable(confirmed.legPosition);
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
        if (snapshot.mode === "allfours") return "All Fours";
        if (snapshot.mode === "individual" && snapshot.armPosition && snapshot.legPosition) {
          return armLabel(snapshot.armPosition) + " · " + legLabel(snapshot.legPosition);
        }
        return "";
      }

      function pendingTargetText(op) {
        if (!op) return "";
        if (op.kind === "lock") return "Position Lock " + (op.lockEnabled ? "ON" : "OFF");
        if (op.kind === "allfours") return "All Fours";
        if (op.kind === "arm") return "Arm: " + armLabel(op.armPosition);
        if (op.kind === "leg") return "Leg: " + legLabel(op.legPosition);
        return "Position";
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
          : (confirmed.mode === "allfours" ? "All Fours" : "Individual");
        armValueEl.textContent = confirmed.mode === "allfours"
          ? "Cleared"
          : (confirmed.armPosition ? armLabel(confirmed.armPosition) : (!remoteKnown ? "Waiting" : "None"));
        legValueEl.textContent = confirmed.mode === "allfours"
          ? "Cleared"
          : (confirmed.legPosition ? legLabel(confirmed.legPosition) : (!remoteKnown ? "Waiting" : "None"));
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
        } else {
          reasonNotice.hidden = true;
          reasonNotice.textContent = "";
        }

        // Lock controls.
        const unavailableTarget = remoteKnown ? currentTargetUnavailable() : null;
        lockToggle.checked = confirmed.lockEnabled === true;
        if (cannotCommand || !remoteKnown) lockToggle.disabled = true;
        else if (confirmed.lockEnabled) lockToggle.disabled = false;
        else lockToggle.disabled = lockBlocked || !!unavailableTarget;
        lockStateEl.textContent = confirmed.lockEnabled
          ? (confirmed.lockState === "active" ? "ON — locked" : "ON — " + lockStateText(confirmed))
          : "OFF";
        const lockView = lockStatusView();
        lockStatus.textContent = lockView.text;
        lockStatus.setAttribute("data-tone", lockView.tone || "");

        // Option tiles.
        const pendingArm = pending && !pending.timedOut && pending.kind === "arm" ? pending.armPosition : null;
        const pendingLeg = pending && !pending.timedOut && pending.kind === "leg" ? pending.legPosition : null;
        const pendingAll = pending && !pending.timedOut && pending.kind === "allfours";
        for (const entry of tileEntries.values()) {
          const key = entry.item.key;
          const isArm = entry.kind === "arm";
          const unavailable = isArm ? armUnavailable(key) : legUnavailable(key);
          const selected = remoteKnown && !capsBlocked && confirmed.mode === "individual" &&
            (isArm ? confirmed.armPosition === key : confirmed.legPosition === key);
          const pendingTile = isArm ? pendingArm === key : pendingLeg === key;
          const failed = failedTarget && failedTarget.kind === entry.kind && failedTarget.key === key;
          const classes = ["pc-position-tile", "pos-tile"];
          if (selected) classes.push("pc-position-tile--selected", "pos-tile--selected");
          if (pendingTile) classes.push("pc-position-tile--pending", "pos-tile--pending");
          if (unavailable) classes.push("pc-position-tile--unavailable", "pos-tile--unavailable");
          if (failed) classes.push("pc-position-tile--failed", "pos-tile--failed");
          entry.tile.className = classes.join(" ");
          entry.tile.setAttribute("aria-pressed", selected ? "true" : "false");
          entry.tile.disabled = cannotCommand || capsBlocked || !!unavailable;
          let title = entry.item.label;
          if (unavailable) title += " — " + (unavailable.message || "This position is unavailable with the Puppet's current restraints.");
          else if (pendingTile) title += " — awaiting Puppet confirmation";
          else if (selected) title += " — currently active";
          entry.tile.title = title;
        }

        const allSelected = remoteKnown && !capsBlocked && confirmed.mode === "allfours";
        const allUnavailable = allFoursUnavailable();
        const allFailed = failedTarget && failedTarget.kind === "allfours";
        const allClasses = ["pc-position-tile", "pos-tile", "pos-allfours"];
        if (allSelected) allClasses.push("pc-position-tile--selected", "pos-tile--selected");
        if (pendingAll) allClasses.push("pc-position-tile--pending", "pos-tile--pending");
        if (allUnavailable) allClasses.push("pc-position-tile--unavailable", "pos-tile--unavailable");
        if (allFailed) allClasses.push("pc-position-tile--failed", "pos-tile--failed");
        allFoursEntry.tile.className = allClasses.join(" ");
        allFoursEntry.tile.setAttribute("aria-pressed", allSelected ? "true" : "false");
        allFoursEntry.tile.disabled = cannotCommand || capsBlocked || !!allUnavailable;
        let allTitle = "All Fours";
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
            armPosition: payload.armPosition,
            legPosition: payload.legPosition,
            mode: payload.mode,
            lockEnabled: payload.lockEnabled,
            timedOut: false,
            ...(extra || {})
          });
          if (kind === "lock") {
            setAction((payload.lockEnabled ? "Enabling Position Lock" : "Disabling Position Lock") + " — Awaiting Puppet Confirmation…", "warn");
          } else if (kind === "allfours") {
            setAction("Setting All Fours — Awaiting Puppet Confirmation…", "warn");
          } else if (kind === "arm") {
            setAction((confirmed.lockEnabled ? "Updating Locked Arm" : "Updating Arm") + " — Awaiting Puppet Confirmation…", "warn");
          } else if (kind === "leg") {
            setAction((confirmed.lockEnabled ? "Updating Locked Legs" : "Updating Legs") + " — Awaiting Puppet Confirmation…", "warn");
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

      function requestArm(key) {
        if (destroyed) return false;
        const arm = supportedArm(key);
        if (!arm) {
          setAction("Unsupported arm position. No command was sent.", "error");
          render();
          return false;
        }
        if (!peerReadyForCommand("The Puppet is disconnected. No arm position was sent.")) return false;
        const unavailable = armUnavailable(arm);
        if (unavailable) {
          setAction(unavailable.message || "This arm position is unavailable with the Puppet's current restraints.", "error");
          render();
          return false;
        }
        if (confirmed.mode === "individual" && confirmed.armPosition === arm) {
          setAction("Arm position already active: " + armLabel(arm) + ".", "ok");
          render();
          return false;
        }
        const payload = { armPosition: arm, lockEnabled: confirmed.lockEnabled === true };
        if (confirmed.mode === "allfours") payload.mode = "individual";
        return sendSet("arm", payload, { armPosition: arm });
      }

      function requestLeg(key) {
        if (destroyed) return false;
        const leg = supportedLeg(key);
        if (!leg) {
          setAction("Unsupported leg position. No command was sent.", "error");
          render();
          return false;
        }
        if (!peerReadyForCommand("The Puppet is disconnected. No leg position was sent.")) return false;
        const unavailable = legUnavailable(leg);
        if (unavailable) {
          setAction(unavailable.message || "This leg position is unavailable with the Puppet's current restraints.", "error");
          render();
          return false;
        }
        if (confirmed.mode === "individual" && confirmed.legPosition === leg) {
          setAction("Leg position already active: " + legLabel(leg) + ".", "ok");
          render();
          return false;
        }
        const payload = { legPosition: leg, lockEnabled: confirmed.lockEnabled === true };
        if (confirmed.mode === "allfours") payload.mode = "individual";
        return sendSet("leg", payload, { legPosition: leg });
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
        if (confirmed.mode === "allfours") {
          setAction("All Fours already active.", "ok");
          render();
          return false;
        }
        return sendSet("allfours", { mode: "allfours", lockEnabled: confirmed.lockEnabled === true }, { mode: "allfours" });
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
          confirmed.capabilities = { ...confirmed.capabilities, poseApi: false, availabilityApi: false, lockEnforcement: false, ready: false };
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
          failedTarget = op.kind === "arm" ? { kind: "arm", key: op.armPosition }
            : op.kind === "leg" ? { kind: "leg", key: op.legPosition }
            : op.kind === "allfours" ? { kind: "allfours" }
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
        if (payload.mode === "individual" || payload.mode === "allfours") return true;
        if (typeof payload.armPosition === "string" && supportedArm(payload.armPosition)) return true;
        if (typeof payload.legPosition === "string" && supportedLeg(payload.legPosition)) return true;
        if (typeof payload.positionId === "string") return !!parseLegacyPosition(payload.positionId);
        return false;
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
          const snapshot = {
            ...payload,
            controlId: CONTROL_ID,
            revision: rev === null ? confirmed.revision : Math.round(rev),
            lockEnabled: payload.lockEnabled === true || payload.locked === true,
            locked: payload.lockEnabled === true || payload.locked === true,
            lockState: (payload.lockEnabled === true || payload.locked === true) ? "active" : "disabled",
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
