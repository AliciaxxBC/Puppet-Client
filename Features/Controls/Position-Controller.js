/* Puppet Client Position Controller workspace.
 * Visual pose selection and Position Lock for the selected Puppet.
 * Every displayed position comes from the shared verified catalogue; the
 * interface never claims a position or lock change before Puppet confirmation.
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
  if (!SHARED || typeof SHARED.listGroups !== "function" ||
      typeof SHARED.getPosition !== "function") {
    console.error("[Puppet Client Position Controller] Shared position catalogue is unavailable.");
    return;
  }

  const LOCK_STATES = Object.freeze([
    "disabled", "enabling", "awaiting-confirmation", "active", "updating",
    "temporarily-unavailable", "failed", "disconnected", "cancelled"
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

  function supportedId(value) {
    if (typeof value !== "string" || !value) return null;
    try {
      if (typeof SHARED.isSupportedPosition === "function") {
        return SHARED.isSupportedPosition(value) === true ? value : null;
      }
      return SHARED.getPosition(value) ? value : null;
    } catch {
      return null;
    }
  }

  function positionLabel(id) {
    if (!id) return "None";
    try {
      if (typeof SHARED.labelForPosition === "function") {
        const label = SHARED.labelForPosition(id);
        if (label) return String(label);
      }
      const position = SHARED.getPosition(id);
      if (position && position.label) return String(position.label);
    } catch {}
    return String(id);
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
    if (isObject(reason) && typeof reason.message === "string" && reason.message) {
      return reason.message;
    }
    if (typeof reason === "string" && reason) return reason;
    return fallback;
  }

  function normaliseLastResult(raw) {
    if (!isObject(raw)) return null;
    const at = finiteNumber(raw.at);
    return {
      ok: raw.ok === true,
      code: typeof raw.code === "string" ? raw.code : "",
      message: typeof raw.message === "string" ? raw.message : "",
      positionId: supportedId(raw.positionId),
      lockEnabled: typeof raw.lockEnabled === "boolean" ? raw.lockEnabled : null,
      at: at === null ? null : Math.round(at),
      operationId: typeof raw.operationId === "string" ? raw.operationId : null
    };
  }

  function normaliseAvailability(raw) {
    const result = {};
    if (!isObject(raw)) return result;
    for (const [id, value] of Object.entries(raw)) {
      if (!supportedId(id)) continue;
      if (typeof value === "boolean") {
        result[id] = { available: value, code: "", message: "" };
      } else if (isObject(value)) {
        result[id] = {
          available: value.available !== false,
          code: typeof value.code === "string" ? value.code : "",
          message: typeof value.message === "string" ? value.message : ""
        };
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
      positionId: null,
      lockedPositionId: null,
      lockEnabled: false,
      lockState: "disabled",
      available: true,
      reason: null,
      pose: { active: [], mapping: {} },
      availability: {},
      capabilities: {
        poseApi: null,
        availabilityApi: null,
        syncApi: null,
        lockEnforcement: null,
        ready: null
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

    if ("positionId" in source) base.positionId = supportedId(source.positionId);
    if ("lockedPositionId" in source) base.lockedPositionId = supportedId(source.lockedPositionId);
    if (typeof source.lockEnabled === "boolean") base.lockEnabled = source.lockEnabled;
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
    if (isObject(source.availability)) {
      base.availability = normaliseAvailability(source.availability);
    }
    if (isObject(source.capabilities)) {
      base.capabilities = normaliseCapabilities(source.capabilities, base.capabilities);
    }
    if (source.revision !== undefined) {
      const rev = finiteNumber(source.revision);
      if (rev !== null) base.revision = Math.max(0, Math.round(rev));
    }
    if ("lastResult" in source) base.lastResult = normaliseLastResult(source.lastResult);

    if (base.lockEnabled && !base.lockedPositionId && base.positionId) {
      base.lockedPositionId = base.positionId;
    }
    return base;
  }

  // Original, parametric silhouette silhouettes. Each tile maps to a real
  // verified arm/lower combination or to the verified All Fours full pose.
  function shapeFor(position) {
    const id = String(position && position.id || "");
    const iconHint = String(position && position.icon || "");
    const tokenSource = id || iconHint;
    if (id === "allfours" || (position && (position.kind === "full" || position.fullPose === "AllFours")) ||
        /allfours/i.test(tokenSource)) {
      return { lower: "allfours", arm: "down" };
    }
    const parts = tokenSource.split("-");
    const arm = parts.length > 1 ? parts[parts.length - 1] : "down";
    let lower = parts.length > 1 ? parts.slice(0, -1).join("-") : "stand";
    if (/^kneelspread/i.test(tokenSource)) lower = "kneelspread";
    else if (/^kneel/i.test(tokenSource)) lower = "kneel";
    else if (/^closed/i.test(tokenSource)) lower = "closed";
    else if (/^stand/i.test(tokenSource)) lower = "stand";
    return { lower, arm };
  }

  function armPath(arm) {
    switch (arm) {
      case "yoked":
        return '<path d="M28 22 L14 22 M36 22 L50 22"/>';
      case "up":
        return '<path d="M28 22 C25 16 23 11 22 7 M36 22 C39 16 41 11 42 7"/>';
      case "back":
        return '<path d="M28 22 C24 25 25 30 29 31 M36 22 C40 25 39 30 35 31"/>';
      case "elbows":
        return '<path d="M28 22 L20 28 L27 34 M36 22 L44 28 L37 34"/>';
      case "wrists":
        return '<path d="M28 22 L23 31 L28 38 M36 22 L41 31 L36 38"/>';
      case "down":
      default:
        return '<path d="M28 22 L22 36 M36 22 L42 36"/>';
    }
  }

  function lowerPath(lower) {
    switch (lower) {
      case "closed":
        return '<path d="M30 38 L29 56 M34 38 L35 56"/>';
      case "kneel":
        return '<path d="M28 38 L25 48 L19 54 M36 38 L39 48 L45 54"/>';
      case "kneelspread":
        return '<path d="M28 38 L17 48 L9 51 M36 38 L47 48 L55 51"/>';
      case "stand":
      default:
        return '<path d="M28 38 L26 57 M36 38 L38 57"/>';
    }
  }

  function svgForPosition(position) {
    const shape = shapeFor(position);
    let body;
    if (shape.lower === "allfours") {
      body =
        '<circle cx="14" cy="26" r="5" fill="#ffd9ec" stroke="none"/>' +
        '<path d="M21 28 L42 34"/>' +
        '<path d="M23 31 L23 51 M31 32 L31 51"/>' +
        '<path d="M41 34 L49 52 M47 35 L57 45"/>';
    } else {
      body =
        '<circle cx="32" cy="12" r="5" fill="#ffd9ec" stroke="none"/>' +
        '<path d="M32 22 L32 38"/>' +
        armPath(shape.arm) +
        lowerPath(shape.lower);
    }
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" fill="none">' +
      '<g stroke="#ffd9ec" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round">' +
      body +
      '</g></svg>';
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  }

  ROOT.PuppetClientControlPanel.registerControl({
    id: CONTROL_ID,
    title: "Position Controller",
    description: "Choose the selected Puppet's position and enable Position Lock.",
    keywords: ["position", "pose", "stance", "kneel", "stand", "arms", "legs", "lock", "position lock"],

    mount(context, workspace) {
      let selectedId = null;
      let selectedBonded = false;
      let connectionState = "disconnected";
      let confirmed = defaultSnapshot();
      let remoteKnown = false;
      let getLoading = false;
      let actionStatus = "";
      let actionTone = "";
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
        .pc-position{display:grid;gap:10px;min-width:0;color:var(--pc-text)}
        .pos-card{display:grid;gap:9px;min-width:0}
        .pos-summary-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}
        .pos-summary-item{display:grid;gap:2px;padding:8px 9px;background:var(--pc-surface-2);border:1px solid var(--pc-border);border-radius:8px;min-width:0}
        .pos-summary-label{font-size:9px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--pc-text-3)}
        .pos-summary-value{font-size:11px;font-weight:600;line-height:1.4;color:var(--pc-text);overflow-wrap:anywhere}
        .pos-summary-pills{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
        .pos-caption{font-size:10.5px;line-height:1.5;color:var(--pc-text-3);margin:0}
        .pos-status{font-size:11px;line-height:1.5;color:var(--pc-text-2);margin:0;min-height:1.4em}
        .pos-status[data-tone="ok"]{color:var(--pc-success)}
        .pos-status[data-tone="warn"]{color:var(--pc-warning)}
        .pos-status[data-tone="error"]{color:var(--pc-danger)}
        .pos-group{display:grid;gap:6px;min-width:0}
        .pos-group-title{font-size:10px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:var(--pc-text-2);margin:0}
        .pos-group-desc{font-size:10px;line-height:1.4;color:var(--pc-text-3);margin:0}
        .pc-position-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(86px,1fr));gap:8px;min-width:0}
        .pc-position-tile{position:relative;display:grid;grid-template-rows:minmax(0,1fr) auto;align-items:center;justify-items:center;gap:4px;aspect-ratio:1/1;min-width:0;padding:8px 5px 7px;background:var(--pc-surface-2);color:var(--pc-text);border:1px solid var(--pc-border);border-radius:var(--pc-radius-md);cursor:pointer;font:inherit;transition:background var(--pc-ease),border-color var(--pc-ease),box-shadow var(--pc-ease),opacity var(--pc-ease)}
        .pc-position-tile:hover:not(:disabled){background:var(--pc-surface-3);border-color:var(--pc-border-accent)}
        .pc-position-tile:focus-visible{outline:none;border-color:var(--pc-accent);box-shadow:var(--pc-ring)}
        .pc-position-tile[aria-pressed="true"],.pc-position-tile--selected{border-color:var(--pc-accent);background:var(--pc-surface-active);box-shadow:inset 0 0 0 1px var(--pc-border-accent)}
        .pc-position-tile--pending{border-color:var(--pc-warning);background:var(--pc-warning-bg)}
        .pc-position-tile:disabled{opacity:.42;cursor:not-allowed}
        .pc-position-tile--unavailable{opacity:.34}
        .pc-position-icon{width:44px;height:44px;max-width:100%;max-height:100%;object-fit:contain;display:block;pointer-events:none;user-select:none}
        .pc-position-icon[hidden]{display:none}
        .pc-position-fallback{display:grid;place-items:center;width:44px;height:44px;border:1px dashed var(--pc-border-strong);border-radius:8px;color:var(--pc-accent-text);font-size:9px;font-weight:700;line-height:1.1;text-align:center;overflow:hidden;padding:2px;box-sizing:border-box}
        .pc-position-fallback[hidden]{display:none}
        .pos-tile-label{font-size:9.5px;font-weight:600;line-height:1.2;text-align:center;color:var(--pc-text-2);overflow-wrap:anywhere}
        .pc-position-tile[aria-pressed="true"] .pos-tile-label{color:var(--pc-accent-text)}
        .pos-toggle-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:11px 12px;background:var(--pc-surface-2);border:1px solid var(--pc-border);border-radius:8px;cursor:pointer}
        .pos-toggle-row:has(.pc-toggle:checked){border-color:var(--pc-border-accent);background:var(--pc-surface-active)}
        .pos-toggle-copy{display:grid;gap:3px;min-width:0}
        .pos-toggle-title{font-size:12px;font-weight:700;color:var(--pc-text)}
        .pos-toggle-state{font-size:10px;font-weight:700;letter-spacing:.04em;color:var(--pc-accent-text)}
        .pos-help-list{margin:0;padding-left:16px;display:grid;gap:4px;font-size:10.5px;line-height:1.5;color:var(--pc-text-3)}
        .pos-statusbar{padding:2px 1px 0}
        @media(max-width:560px){.pc-position-grid{grid-template-columns:repeat(auto-fill,minmax(76px,1fr))}.pos-summary-grid{grid-template-columns:1fr}}
        @media(max-width:380px){.pc-position-grid{grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}.pos-toggle-row{padding:10px}}
      `;

      const shell = make("div", "pc-feature pc-position");
      const target = make("div", "pc-control-target", "No Puppet selected.");
      const statusBar = make("div", "pos-statusbar");
      const actionStatusEl = make("p", "pos-status pos-action-status", "");
      actionStatusEl.setAttribute("aria-live", "polite");
      actionStatusEl.setAttribute("data-tone", "");
      statusBar.appendChild(actionStatusEl);

      // ---- Selected Position summary --------------------------------------
      const summaryCard = make("section", "pc-feature-card pos-card pos-summary-card");
      const summaryHead = make("div", "pc-feature-head");
      summaryHead.append(
        make("div", "pc-feature-kicker", "Puppet state"),
        make("h2", "pc-feature-title", "Selected Position"),
        make("p", "pc-feature-desc", "The Puppet confirms its actual position and lock state. This panel never moves the highlight before that confirmation.")
      );
      const summaryPills = make("div", "pos-summary-pills");
      const confirmedPill = make("span", "pc-pill pc-pill--muted", "Waiting");
      const lockPill = make("span", "pc-pill pc-pill--muted", "Position Lock OFF");
      summaryPills.append(confirmedPill, lockPill);
      const summaryGrid = make("div", "pos-summary-grid");
      const positionItem = make("div", "pos-summary-item");
      const positionValue = make("span", "pos-summary-value", "Waiting for Puppet state…");
      positionItem.append(make("span", "pos-summary-label", "Confirmed position"), positionValue);
      const requestedItem = make("div", "pos-summary-item");
      const requestedValue = make("span", "pos-summary-value", "None");
      requestedItem.append(make("span", "pos-summary-label", "Requested update"), requestedValue);
      const lockItem = make("div", "pos-summary-item");
      const lockStateValue = make("span", "pos-summary-value", "OFF");
      lockItem.append(make("span", "pos-summary-label", "Position Lock"), lockStateValue);
      const connectionItem = make("div", "pos-summary-item");
      const connectionValue = make("span", "pos-summary-value", "No Puppet selected");
      connectionItem.append(make("span", "pos-summary-label", "Puppet connection"), connectionValue);
      summaryGrid.append(positionItem, requestedItem, lockItem, connectionItem);
      const poseDetail = make("p", "pos-caption pos-pose-detail", "");
      const reasonNotice = make("div", "pc-notice pc-notice--warning pos-reason-notice", "");
      reasonNotice.hidden = true;
      reasonNotice.setAttribute("role", "status");
      summaryCard.append(summaryHead, summaryPills, summaryGrid, poseDetail, reasonNotice);

      // ---- Pose grid -------------------------------------------------------
      const gridCard = make("section", "pc-feature-card pos-card pos-grid-card");
      const gridHead = make("div", "pc-feature-head");
      gridHead.append(
        make("div", "pc-feature-kicker", "Visual pose control"),
        make("h2", "pc-feature-title", "Position"),
        make("p", "pc-feature-desc", "Choose a verified Bondage Club position for the selected Puppet. Tiles are generated from the shared pose catalogue and unavailable positions are disabled.")
      );
      const groupsHost = make("div", "pos-groups");
      gridCard.append(gridHead, groupsHost);

      const tileEntries = new Map();
      let groups = [];
      try {
        const listed = SHARED.listGroups();
        if (Array.isArray(listed)) groups = listed;
      } catch (error) {
        console.error("[Puppet Client Position Controller] Could not read position groups.", error);
      }
      if (!groups.length) {
        const empty = make("div", "pc-empty");
        empty.append(
          make("strong", "", "No positions available"),
          make("span", "", "The shared position catalogue did not provide any supported positions.")
        );
        groupsHost.appendChild(empty);
      } else {
        for (const group of groups) {
          if (!group || !Array.isArray(group.positions) || !group.positions.length) continue;
          const groupNode = make("div", "pos-group");
          groupNode.setAttribute("data-group", String(group.key || ""));
          groupNode.appendChild(make("h3", "pos-group-title", group.title || group.key || "Positions"));
          if (group.description) groupNode.appendChild(make("p", "pos-group-desc", group.description));
          const grid = make("div", "pc-position-grid");
          for (const position of group.positions) {
            const id = position && typeof position.id === "string" ? position.id : "";
            if (!id || !supportedId(id)) continue;
            const label = String(position.label || positionLabel(id));
            const shortLabel = String(position.shortLabel || label);
            const tile = make("button", "pc-position-tile");
            tile.type = "button";
            tile.setAttribute("data-position", id);
            tile.setAttribute("aria-label", label);
            tile.setAttribute("aria-pressed", "false");
            tile.title = label;
            const icon = make("img", "pc-position-icon");
            icon.setAttribute("alt", "");
            icon.setAttribute("aria-hidden", "true");
            const fallback = make("span", "pc-position-fallback", shortLabel.slice(0, 12));
            fallback.setAttribute("aria-hidden", "true");
            fallback.hidden = true;
            const src = svgForPosition(position);
            icon.setAttribute("src", src);
            icon.src = src;
            icon.addEventListener("error", () => {
              icon.hidden = true;
              icon.setAttribute("data-fallback", "true");
              fallback.hidden = false;
            });
            const labelEl = make("span", "pos-tile-label", shortLabel);
            tile.append(icon, fallback, labelEl);
            tile.addEventListener("click", () => {
              if (destroyed) return;
              requestPosition(id);
            });
            grid.appendChild(tile);
            tileEntries.set(id, { tile, icon, fallback, labelEl, position });
          }
          groupNode.appendChild(grid);
          groupsHost.appendChild(groupNode);
        }
      }

      // ---- Position Lock ---------------------------------------------------
      const lockCard = make("section", "pc-feature-card pos-card pos-lock-card");
      const lockHead = make("div", "pc-feature-head");
      lockHead.append(
        make("div", "pc-feature-kicker", "Enforcement lock"),
        make("h2", "pc-feature-title", "Position Lock"),
        make("p", "pc-feature-desc", "When ON, the Puppet's own client blocks manual pose changes and keeps the selected position. Authorised changes from this controller still work. Safeword and untethering always release the lock.")
      );
      const lockToggleRow = make("label", "pos-toggle-row");
      const lockToggleCopy = make("span", "pos-toggle-copy");
      const lockToggleTitle = make("span", "pos-toggle-title", "Position Lock ON / OFF");
      const lockToggleState = make("span", "pos-toggle-state", "OFF");
      lockToggleCopy.append(lockToggleTitle, lockToggleState);
      const lockToggle = make("input", "pc-toggle");
      lockToggle.type = "checkbox";
      lockToggle.setAttribute("aria-label", "Position Lock on or off");
      lockToggleRow.append(lockToggleCopy, lockToggle);
      const lockStatus = make("p", "pos-status pos-lock-status", "Waiting for Puppet state…");
      lockStatus.setAttribute("data-tone", "");
      lockStatus.setAttribute("aria-live", "polite");
      const lockCapability = make("p", "pos-caption pos-lock-capability", "");
      lockCapability.hidden = true;
      lockCard.append(lockHead, lockToggleRow, lockStatus, lockCapability);

      // ---- Help and limitations -------------------------------------------
      const helpCard = make("section", "pc-feature-card pos-card pos-help-card");
      const helpHead = make("div", "pc-feature-head");
      helpHead.append(
        make("div", "pc-feature-kicker", "Limits"),
        make("h2", "pc-feature-title", "How Position Lock works"),
        make("p", "pc-feature-desc", "The lock is enforced on the Puppet's client, not only in this workspace. Other scripts or browser edits can still bypass local enforcement.")
      );
      const helpList = make("ul", "pos-help-list");
      for (const line of [
        "Positions come from Bondage Club's verified arm, stance and full-body poses. Item-set poses such as Hogtied, Suspension and Taped Hands are not direct tiles.",
        "Worn restraints or room rules can make a position unavailable. Unavailable tiles stay disabled and report the reason.",
        "Changing position while locked keeps the old lock active until the Puppet confirms the new position. On failure the previous valid lock stays.",
        "Safeword, release, Dom blocking, control transfer and untethering clear Position Lock and remove enforcement."
      ]) {
        helpList.appendChild(make("li", "", line));
      }
      helpCard.append(helpHead, helpList);

      shell.append(target, summaryCard, gridCard, lockCard, helpCard, statusBar);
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
          if (!op.timedOut && (op.kind === "position" || op.kind === "lock")) return true;
        }
        return false;
      }

      function blockingOp() {
        for (const op of pendingOps.values()) {
          if (!op.timedOut && (op.kind === "position" || op.kind === "lock")) return op;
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

      function unavailableInfo(id) {
        const entry = confirmed.availability && confirmed.availability[id];
        if (entry && entry.available === false) return entry;
        return null;
      }

      function poseSummary(snapshot) {
        const mapping = isObject(snapshot.pose && snapshot.pose.mapping) ? snapshot.pose.mapping : {};
        const parts = [];
        if (mapping.BodyFull) {
          parts.push(String(mapping.BodyFull));
        } else {
          if (mapping.BodyUpper) parts.push(String(mapping.BodyUpper));
          if (mapping.BodyLower) parts.push(String(mapping.BodyLower));
        }
        if (!parts.length && Array.isArray(snapshot.pose && snapshot.pose.active)) {
          for (const value of snapshot.pose.active) {
            if (value) parts.push(String(value));
          }
        }
        return parts.join(" · ");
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
          return {
            text: (pending.lockEnabled ? "Enabling Position Lock" : "Disabling Position Lock") +
              " — Awaiting Puppet Confirmation…",
            tone: "warn"
          };
        }
        if (!remoteKnown && !getLoading) {
          return { text: "Waiting for the Puppet's confirmed Position Lock state…", tone: "" };
        }
        if (confirmed.lockEnabled) {
          if (confirmed.lockState === "active") {
            return { text: "Position Lock is ON — the Puppet confirmed the lock is active.", tone: "ok" };
          }
          if (confirmed.lockState === "temporarily-unavailable") {
            return {
              text: "Position Lock could not be maintained: " +
                reasonText(confirmed.reason, "the locked position is currently unavailable."),
              tone: "warn"
            };
          }
          if (confirmed.lockState === "failed") {
            return {
              text: "Position Lock failed: " +
                reasonText(confirmed.reason, "the Puppet could not maintain the lock."),
              tone: "error"
            };
          }
          return { text: "Position Lock state: " + lockStateText(confirmed) + ".", tone: "warn" };
        }
        if (confirmed.lockState === "failed") {
          return {
            text: "Position Lock failed: " +
              reasonText(confirmed.reason, reasonText(confirmed.lastResult && confirmed.lastResult.message, "the Puppet rejected the lock.")),
            tone: "error"
          };
        }
        return { text: "Position Lock is OFF — the Puppet can change positions normally.", tone: "" };
      }

      function actionToneFromText() {
        if (!actionStatus) return "";
        return actionTone;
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

        // Confirmed position summary.
        const summary = poseSummary(confirmed);
        let confirmedText;
        if (confirmed.positionId) {
          confirmedText = positionLabel(confirmed.positionId);
        } else if (summary) {
          confirmedText = "Unlisted current pose";
        } else if (!remoteKnown || getLoading) {
          confirmedText = "Waiting for Puppet state…";
        } else {
          confirmedText = "Unknown current pose";
        }
        positionValue.textContent = confirmedText;
        poseDetail.textContent = summary ? "Reported pose: " + summary : (confirmed.positionId ? "" : "");
        poseDetail.hidden = !poseDetail.textContent;

        let requestedText = "None";
        if (pending) {
          const targetId = pending.positionId || null;
          const targetLabel = targetId ? positionLabel(targetId) : "position";
          if (pending.timedOut) requestedText = targetLabel + " (no confirmation yet)";
          else if (pending.kind === "lock") requestedText = targetLabel + " · Position Lock " + (pending.lockEnabled ? "ON" : "OFF") + " (pending)";
          else requestedText = targetLabel + " (pending confirmation)";
        } else if (getLoading) {
          requestedText = "Refreshing Puppet state…";
        }
        requestedValue.textContent = requestedText;

        lockStateValue.textContent = lockStateText(confirmed);
        connectionValue.textContent = !selectedId ? "No Puppet selected"
          : !selectedBonded ? "Puppet disconnected"
          : connectionState === "connected" ? "Connected"
          : connectionState === "reconnecting" ? "Reconnecting" : "Puppet disconnected";

        // Pills.
        let confirmedPillText = "Waiting";
        let confirmedPillClass = "pc-pill pc-pill--muted";
        if (busy && pending && pending.kind === "position") {
          confirmedPillText = "Awaiting confirmation";
          confirmedPillClass = "pc-pill pc-pill--warn";
        } else if (!selectedId) {
          confirmedPillText = "No target";
          confirmedPillClass = "pc-pill pc-pill--muted";
        } else if (!selectedBonded || connectionState !== "connected") {
          confirmedPillText = "Puppet disconnected";
          confirmedPillClass = "pc-pill pc-pill--warn";
        } else if (confirmed.positionId) {
          confirmedPillText = confirmed.lockEnabled && confirmed.lockState === "active" ? "Locked" : "Confirmed";
          confirmedPillClass = "pc-pill pc-pill--ok";
        } else if (remoteKnown) {
          confirmedPillText = summary ? "Unlisted pose" : "Unknown";
          confirmedPillClass = "pc-pill pc-pill--warn";
        } else {
          confirmedPillText = "Waiting";
          confirmedPillClass = "pc-pill pc-pill--muted";
        }
        confirmedPill.textContent = confirmedPillText;
        confirmedPill.className = confirmedPillClass;
        lockPill.textContent = confirmed.lockEnabled
          ? (confirmed.lockState === "active" ? "Position Lock ON" : "Position Lock: " + lockStateText(confirmed))
          : "Position Lock OFF";
        lockPill.className = "pc-pill " + (confirmed.lockEnabled
          ? (confirmed.lockState === "active" ? "pc-pill--accent" : "pc-pill--warn")
          : "pc-pill--muted");

        // Reason notice for lock integrity failures.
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
        const targetPosition = confirmed.lockedPositionId || confirmed.positionId;
        const targetUnavailable = targetPosition ? unavailableInfo(targetPosition) : null;
        lockToggle.checked = confirmed.lockEnabled === true;
        if (cannotCommand) {
          lockToggle.disabled = true;
        } else if (confirmed.lockEnabled) {
          lockToggle.disabled = !targetPosition;
        } else {
          lockToggle.disabled = !targetPosition || lockBlocked || !!targetUnavailable;
        }
        lockToggleState.textContent = confirmed.lockEnabled
          ? (confirmed.lockState === "active" ? "ON — locked" : "ON — " + lockStateText(confirmed))
          : "OFF";

        const lockView = lockStatusView();
        lockStatus.textContent = lockView.text;
        lockStatus.setAttribute("data-tone", lockView.tone || "");

        const lockCapabilityText = lockBlocked
          ? "Position Lock is unavailable on this Puppet: the required pose API or hook API could not be verified."
          : "";
        lockCapability.hidden = !lockCapabilityText;
        lockCapability.textContent = lockCapabilityText;

        // Pose tiles.
        const pendingPositionId = pending && pending.kind === "position" && !pending.timedOut
          ? pending.positionId : null;
        for (const [id, entry] of tileEntries.entries()) {
          const unavailable = unavailableInfo(id);
          const selected = confirmed.positionId === id;
          const pendingTile = pendingPositionId === id;
          const classes = ["pc-position-tile"];
          if (selected) classes.push("pc-position-tile--selected");
          if (pendingTile) classes.push("pc-position-tile--pending");
          if (unavailable) classes.push("pc-position-tile--unavailable");
          entry.tile.className = classes.join(" ");
          entry.tile.setAttribute("aria-pressed", selected ? "true" : "false");
          entry.tile.disabled = cannotCommand || capsBlocked || !!unavailable;
          let title = positionLabel(id);
          if (unavailable) {
            title += " — " + (unavailable.message || "This position is unavailable with the Puppet's current restraints.");
          } else if (pendingTile) {
            title += " — awaiting Puppet confirmation";
          } else if (selected) {
            title += " — currently active";
          }
          entry.tile.title = title;
        }

        // Action status bar.
        actionStatusEl.textContent = actionStatus || "";
        actionStatusEl.setAttribute("data-tone", actionToneFromText() || "");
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
          const requestId = context.sendCommand("positionController.set", payload, peer.id);
          pendingOps.set(String(requestId), {
            kind,
            requestId: String(requestId),
            peerId: String(peer.id),
            positionId: payload.positionId,
            lockEnabled: payload.lockEnabled,
            timedOut: false,
            ...(extra || {})
          });
          if (kind === "lock") {
            setAction((payload.lockEnabled ? "Enabling Position Lock" : "Disabling Position Lock") +
              " — Awaiting Puppet Confirmation…", "warn");
          } else if (confirmed.lockEnabled) {
            setAction("Updating Locked Position — Awaiting Puppet Confirmation…", "warn");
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

      function requestPosition(positionId) {
        if (destroyed) return false;
        const position = supportedId(positionId);
        if (!position) {
          setAction("Unsupported position. No command was sent.", "error");
          render();
          return false;
        }
        const peer = readPeer();
        if (!selectedId || !peer || peer.id == null || String(peer.id) !== selectedId ||
            peer.bonded !== true || isConnected(peer) !== "connected") {
          setAction("The Puppet is disconnected. No position was sent.", "error");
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
        const unavailable = unavailableInfo(position);
        if (unavailable) {
          setAction(unavailable.message || "This position is unavailable with the Puppet's current restraints.", "error");
          render();
          return false;
        }
        if (confirmed.positionId === position) {
          setAction("Position already active: " + positionLabel(position) + ".", "ok");
          render();
          return false;
        }
        return sendSet("position", { positionId: position, lockEnabled: confirmed.lockEnabled === true });
      }

      function requestLock(nextEnabled) {
        if (destroyed) return false;
        const peer = readPeer();
        if (!selectedId || !peer || peer.id == null || String(peer.id) !== selectedId ||
            peer.bonded !== true || isConnected(peer) !== "connected") {
          setAction("The Puppet is disconnected. No Position Lock change was sent.", "error");
          render();
          return false;
        }
        if (hasPendingBlocking() || getLoading) {
          setAction("Wait for the current position update to finish.", "warn");
          render();
          return false;
        }
        const target = confirmed.lockedPositionId || confirmed.positionId;
        if (!target) {
          setAction("Select a supported position first.", "error");
          render();
          return false;
        }
        if (nextEnabled && lockCapabilityBlocked()) {
          setAction("Position Lock cannot be enforced: the Puppet's game API or hook API is unavailable or unverified.", "error");
          render();
          return false;
        }
        if (nextEnabled) {
          const unavailable = unavailableInfo(target);
          if (unavailable) {
            setAction(unavailable.message || "This position is unavailable with the Puppet's current restraints.", "error");
            render();
            return false;
          }
        }
        return sendSet("lock", { positionId: target, lockEnabled: nextEnabled === true });
      }

      function requestState(peer) {
        if (destroyed || !peer || peer.id == null || peer.bonded !== true || isConnected(peer) !== "connected") {
          return false;
        }
        const peerId = String(peer.id);
        for (const op of pendingOps.values()) {
          if (op.kind === "get" && op.peerId === peerId && !op.timedOut) return false;
        }
        try {
          const requestId = context.sendCommand("positionController.get", {}, peer.id);
          pendingOps.set(String(requestId), {
            kind: "get",
            requestId: String(requestId),
            peerId,
            timedOut: false
          });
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
        if (nextRevision !== null && currentRevision !== null && nextRevision < currentRevision) {
          return false;
        }
        confirmed = next;
        remoteKnown = true;
        if (confirmed.lockEnabled && confirmed.lockState === "disabled") {
          confirmed.lockState = "active";
        }
        if (!confirmed.lockEnabled && confirmed.lockState === "active") {
          confirmed.lockState = "disabled";
        }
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
          if (op.kind === "lock") {
            setAction("Position Lock was rejected: " + reason, "error");
          } else {
            setAction("The position update was rejected: " + reason, "error");
          }
          render();
          return;
        }
        const applied = applySnapshot(message.result);
        if (!applied) {
          setAction("A stale Puppet state update was ignored. The last confirmed state is unchanged.", "warn");
          render();
          return;
        }
        if (confirmed.lockEnabled) {
          if (confirmed.lockState === "temporarily-unavailable") {
            setAction("Position Lock could not be maintained: " +
              reasonText(confirmed.reason, "the locked position is currently unavailable."), "warn");
          } else if (confirmed.lockState === "failed") {
            setAction("Position Lock failed: " +
              reasonText(confirmed.reason, "the Puppet could not maintain the lock."), "error");
          } else if (op.kind === "lock" && confirmed.lockState === "active") {
            setAction("Position Locked: " + positionLabel(confirmed.lockedPositionId || confirmed.positionId) + ".", "ok");
          } else if (confirmed.lockState === "active") {
            setAction("Position Active: " + positionLabel(confirmed.positionId) + " · Position Lock active.", "ok");
          } else {
            setAction("Position Active: " + positionLabel(confirmed.positionId) + ".", "ok");
          }
        } else if (op.kind === "lock") {
          setAction("Lock Released — the Puppet can change positions normally.", "ok");
        } else {
          setAction("Position Active: " + positionLabel(confirmed.positionId) + ".", "ok");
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
        // A presence snapshot is authoritative; do not keep controls blocked
        // on a read request that may have been lost during reconnect.
        getLoading = false;
        render();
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
        if (confirmedStatus && payload) {
          const positionId = supportedId(payload.positionId);
          const lockEnabled = payload.lockEnabled === true;
          if (positionId && (typeof payload.lockEnabled === "boolean") &&
              (remoteKnown === false || confirmed.revision === null || rev === null || rev >= confirmed.revision)) {
            const snapshot = {
              controlId: CONTROL_ID,
              revision: rev === null ? confirmed.revision : Math.round(rev),
              positionId,
              lockedPositionId: lockEnabled ? positionId : null,
              lockEnabled,
              lockState: lockEnabled ? "active" : "disabled",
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
          pendingOps.clear();
          actionStatus = "";
          actionTone = "";
          if (peer && peer.id != null) {
            readControlRecord(peer);
            if (peer.metadata && peer.metadata.positionController) {
              applyPresence(peer.metadata.positionController);
            }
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
          if (peer.metadata && peer.metadata.positionController) {
            applyPresence(peer.metadata.positionController);
          }
          if (peer.bonded === true && connectionState === "connected" && !wasConnected) {
            requestState(peer);
          }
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
            if (peer.metadata && peer.metadata.positionController) {
              applyPresence(peer.metadata.positionController);
            }
            if (!wasConnected && connectionState === "connected" && peer.bonded === true) {
              requestState(peer);
            }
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
            if (op.kind === "get" && command === "positionController.get") {
              handleGetResponse(message);
            } else if ((op.kind === "position" || op.kind === "lock") &&
                       command === "positionController.set") {
              handleSetResponse(op, message);
            }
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
        try { style.remove(); } catch {}
        try { shell.remove(); } catch {}
      };
    }
  });

  console.info("[Puppet Client Position Controller] browser interface control registered.");
})();
