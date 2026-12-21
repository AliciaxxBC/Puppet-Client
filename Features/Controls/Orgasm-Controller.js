/* Puppet Client Orgasm Controller control: orgasm lock, forced orgasm,
 * automatic timer and permission modes for the selected Puppet. Every control
 * reflects confirmed Puppet state; nothing is sent when a Puppet is selected.
 */
(() => {
  "use strict";

  const ROOT = window;
  if (!ROOT.PuppetClientControlPanel) {
    console.error("[Puppet Client Orgasm Controller] Control panel is unavailable.");
    return;
  }

  const CONTROL_ID = "orgasm-controller";
  const PERMISSION_MODES = Object.freeze(["none", "ask-puppet", "puppet-asks"]);
  const TIMER_STATUSES = Object.freeze(["stopped", "running", "paused"]);
  const SHARED = ROOT.PuppetClientOrgasmShared || null;
  const LIMITS = Object.freeze({
    MIN_INTERVAL_MS: 1000,
    MAX_INTERVAL_MS: 24 * 60 * 60 * 1000,
    DEFAULT_INTERVAL_MS: 300000,
    PERMISSION_TIMEOUT_MS: 30000,
    ...(SHARED && SHARED.LIMITS && typeof SHARED.LIMITS === "object" ? SHARED.LIMITS : {})
  });

  function clone(value) {
    try { return value == null ? value : JSON.parse(JSON.stringify(value)); }
    catch { return null; }
  }

  function defaultConfig() {
    return {
      lockEnabled: false,
      permissionMode: "none",
      timer: {
        enabled: false,
        intervalMs: LIMITS.DEFAULT_INTERVAL_MS,
        status: "stopped",
        nextRunAt: null,
        remainingMs: null
      }
    };
  }

  function finiteNumber(value) {
    if (value === null || value === undefined || value === "") return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }

  function clampInterval(value) {
    const n = finiteNumber(value);
    if (n === null) return LIMITS.DEFAULT_INTERVAL_MS;
    return Math.max(LIMITS.MIN_INTERVAL_MS, Math.min(LIMITS.MAX_INTERVAL_MS, Math.round(n)));
  }

  // Lenient parser for confirmed Puppet state, control records and replies.
  function sanitiseConfig(raw) {
    const base = defaultConfig();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;
    const timerRaw = raw.timer && typeof raw.timer === "object" && !Array.isArray(raw.timer)
      ? raw.timer : {};
    const enabled = timerRaw.enabled === true;
    let status = TIMER_STATUSES.includes(timerRaw.status) ? timerRaw.status : "stopped";
    if (!enabled) status = "stopped";
    if (enabled && status === "stopped") status = "running";
    const nextRunAt = finiteNumber(timerRaw.nextRunAt);
    const remainingMs = finiteNumber(timerRaw.remainingMs);
    return {
      lockEnabled: raw.lockEnabled === true,
      permissionMode: PERMISSION_MODES.includes(raw.permissionMode)
        ? raw.permissionMode : "none",
      timer: {
        enabled,
        intervalMs: clampInterval(timerRaw.intervalMs),
        status,
        nextRunAt: nextRunAt === null ? null : Math.max(0, Math.round(nextRunAt)),
        remainingMs: remainingMs === null ? null : Math.max(0, Math.round(remainingMs))
      }
    };
  }

  // Strict validation for outbound configuration.
  function validateOutgoing(input) {
    const errors = [];
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return { ok: false, errors: ["Orgasm Controller settings must be an object."], config: null };
    }
    if (typeof input.lockEnabled !== "boolean") {
      errors.push("Orgasm Lock must be on or off.");
    }
    if (!PERMISSION_MODES.includes(input.permissionMode)) {
      errors.push("Choose a supported permission mode.");
    }
    if (!input.timer || typeof input.timer !== "object" || Array.isArray(input.timer)) {
      errors.push("Automatic timer settings must be an object.");
    } else {
      if (typeof input.timer.enabled !== "boolean") {
        errors.push("Automatic timer enabled must be true or false.");
      }
      if (!Number.isFinite(input.timer.intervalMs) ||
          !Number.isInteger(input.timer.intervalMs) ||
          input.timer.intervalMs < LIMITS.MIN_INTERVAL_MS ||
          input.timer.intervalMs > LIMITS.MAX_INTERVAL_MS) {
        errors.push("Timer interval must be a whole number of milliseconds from " +
          LIMITS.MIN_INTERVAL_MS + " to " + LIMITS.MAX_INTERVAL_MS + ".");
      }
      if (!TIMER_STATUSES.includes(input.timer.status)) {
        errors.push("Timer status is not supported.");
      }
      if (typeof input.timer.enabled === "boolean" && input.timer.enabled === false &&
          input.timer.status !== "stopped") {
        errors.push("A session timer prevents an invalid timer state.");
      }
    }
    if (errors.length) return { ok: false, errors, config: null };
    const config = {
      lockEnabled: input.lockEnabled,
      permissionMode: input.permissionMode,
      timer: {
        enabled: input.timer.enabled,
        intervalMs: Math.round(input.timer.intervalMs),
        status: input.timer.enabled ? input.timer.status : "stopped"
      }
    };
    if (SHARED && typeof SHARED.validateConfig === "function") {
      try {
        const checked = SHARED.validateConfig(config);
        if (checked && checked.ok === false) {
          return { ok: false, errors: Array.isArray(checked.errors) && checked.errors.length
            ? checked.errors.map(String) : ["Check the Orgasm Controller settings."], config: null };
        }
      } catch (error) {
        return { ok: false, errors: [String(error && error.message || error)], config: null };
      }
    }
    return { ok: true, errors: [], config };
  }

  function formatRemaining(ms) {
    if (SHARED && typeof SHARED.formatRemaining === "function") {
      try {
        const value = SHARED.formatRemaining(ms);
        if (typeof value === "string" && value) return value;
      } catch {}
    }
    const value = Number.isFinite(ms) ? ms : 0;
    const totalSeconds = Math.max(0, Math.ceil(value / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    const pad = number => String(number).padStart(2, "0");
    return hours > 0
      ? hours + ":" + pad(minutes) + ":" + pad(seconds)
      : pad(minutes) + ":" + pad(seconds);
  }

  function formatNextEvent(ms) {
    if (!Number.isFinite(ms)) return "No scheduled event";
    if (ms <= 0) return "Due now";
    return "in " + formatRemaining(ms);
  }

  function newOperationId() {
    return "or-force-" + Date.now().toString(36) + "-" +
      Math.random().toString(36).slice(2, 10);
  }

  ROOT.PuppetClientControlPanel.registerControl({
    id: CONTROL_ID,
    title: "Orgasm Controller",
    description: "Control orgasm lock, forced orgasms, timers and permissions.",
    keywords: ["orgasm", "lock", "forced", "timer", "automatic", "permission", "ask", "approval", "arousal"],

    mount(context, workspace) {
      let selectedId = null;
      let selectedBonded = false;
      let connectionState = "disconnected";
      let confirmed = defaultConfig();
      let confirmedRevision = null;
      let remoteKnown = false;
      let capabilities = { lock: null, forced: null };
      let pendingSummary = null;
      let lastResult = null;
      let pendingOps = new Map();
      let actionStatus = "";
      let forceState = {
        status: "idle",
        message: "",
        requestId: null,
        operationId: null,
        active: false,
        expiresAt: null
      };
      let intervalUnit = "minutes";
      let statusTicker = null;
      let destroyed = false;

      const make = (tag, className, value) => {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (value !== undefined) node.textContent = String(value);
        return node;
      };

      const style = make("style");
      style.textContent = `
        .pc-orgasm{display:grid;gap:12px;min-width:0;color:var(--pc-text)}
        .oc-card{position:relative;overflow:hidden;display:grid;gap:12px;min-width:0;background:var(--pc-card-bg);border-color:var(--pc-border);box-shadow:inset 0 1px 0 var(--pc-highlight),var(--pc-shadow-card)}
        .oc-card::before{content:"";position:absolute;left:0;right:0;top:0;height:1px;background:linear-gradient(90deg,transparent,var(--pc-highlight-strong) 18%,rgba(var(--pc-accent-rgb),.32) 50%,var(--pc-highlight-strong) 82%,transparent);pointer-events:none}
        .oc-head{display:grid;gap:4px;min-width:0;padding-bottom:10px;border-bottom:1px solid var(--pc-border-soft)}
        .oc-title{display:flex;align-items:center;gap:8px;font-size:14.5px;font-weight:700;letter-spacing:-.008em;color:var(--pc-text);margin:0;line-height:1.3}
        .oc-title::before{content:"";flex:0 0 auto;width:3px;height:13px;border-radius:99px;background:linear-gradient(180deg,var(--pc-accent-text),var(--pc-accent));box-shadow:0 0 0 1px rgba(var(--pc-accent-rgb),.16)}
        .oc-desc{font-size:12px;line-height:1.5;color:var(--pc-text-3);margin:0}
        .oc-toggle-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:11px 12px 11px 14px;background:linear-gradient(180deg,var(--pc-surface-1),var(--pc-well));border:1px solid var(--pc-border);border-radius:var(--pc-radius-sm);cursor:pointer;box-shadow:inset 0 1px 0 rgba(var(--pc-soft-rgb),.05);transition:border-color var(--pc-ease),background var(--pc-ease),box-shadow var(--pc-ease)}
        .oc-toggle-row:hover:not(:has(input:disabled)){border-color:var(--pc-border-strong);background:linear-gradient(180deg,var(--pc-surface-2),var(--pc-surface-1));box-shadow:inset 0 1px 0 var(--pc-highlight),0 2px 6px -2px rgba(var(--pc-ink-rgb),.55)}
        .oc-toggle-row:has(input:disabled){cursor:not-allowed;opacity:.86}
        .oc-toggle-row:has(.pc-toggle:checked){border-color:var(--pc-border-accent);background:radial-gradient(120% 140% at 0% 0%,rgba(var(--pc-accent-rgb),.12),transparent 56%),var(--pc-selected-bg);box-shadow:inset 3px 0 0 var(--pc-accent),inset 0 1px 0 var(--pc-highlight-strong),0 4px 12px -8px rgba(var(--pc-ink-rgb),.7)}
        .oc-toggle-row:has(.pc-toggle:checked):hover:not(:has(input:disabled)){border-color:var(--pc-border-accent);background:radial-gradient(120% 140% at 0% 0%,rgba(var(--pc-accent-rgb),.16),transparent 56%),linear-gradient(180deg,var(--pc-selected-hover-from),var(--pc-selected-to))}
        .oc-toggle-row:has(input:focus-visible),.oc-toggle-row:hover:has(input:focus-visible){border-color:var(--pc-accent);box-shadow:var(--pc-ring)}
        .oc-toggle-row:has(.pc-toggle:checked):has(input:focus-visible),.oc-toggle-row:has(.pc-toggle:checked):hover:has(input:focus-visible){box-shadow:var(--pc-ring),inset 3px 0 0 var(--pc-accent)}
        .oc-toggle-copy{display:grid;gap:2px;min-width:0}
        .oc-toggle-title{font-size:13px;font-weight:600;letter-spacing:-.002em;line-height:1.35;color:var(--pc-text)}.oc-toggle-row:has(.pc-toggle:checked) .oc-toggle-title{color:var(--pc-accent-soft)}
        .oc-caption{font-size:11.5px;line-height:1.45;color:var(--pc-text-3);margin:0}.oc-toggle-row:has(.pc-toggle:checked) .oc-caption{color:var(--pc-text-2)}
        .oc-status{font-size:12px;line-height:1.45;color:var(--pc-text-2);margin:0;min-height:1.45em}
        .oc-status:not(:empty)::before{content:"";display:inline-block;width:6px;height:6px;border-radius:50%;margin-right:7px;vertical-align:1px;background:currentColor;opacity:.78}
        .oc-status[data-tone="ok"]{color:var(--pc-success)}
        .oc-status[data-tone="warn"]{color:var(--pc-warning)}
        .oc-status[data-tone="error"]{color:var(--pc-danger)}
        .oc-actions{display:flex;flex-wrap:wrap;gap:8px;min-width:0}
        .oc-actions .pc-button{flex:0 1 auto;min-width:128px;min-height:34px}
        .oc-actions .pc-button--primary{font-weight:700;letter-spacing:.005em}
        .oc-actions [hidden]{display:none!important}
        .oc-actions--four{display:grid;grid-template-columns:repeat(4,minmax(0,1fr))}
        .oc-actions--four .pc-button{width:100%;min-width:0}
        .oc-interval{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);gap:8px;min-width:0}
        .oc-interval .pc-control-field{display:grid;gap:5px;min-width:0}
        .oc-interval .pc-control-field>span{font-size:10.5px;font-weight:700;letter-spacing:.075em;text-transform:uppercase;color:var(--pc-text-3)}
        .oc-interval .pc-input,.oc-interval .pc-select{width:100%;min-width:0}
        .oc-readout{display:grid;gap:4px;padding:11px 12px 11px 14px;background:radial-gradient(100% 140% at 0% 0%,rgba(var(--pc-accent-rgb),.07),transparent 60%),var(--pc-well-bg);border:1px solid var(--pc-border);border-left:3px solid var(--pc-accent);border-radius:var(--pc-radius-sm);min-width:0;box-shadow:var(--pc-shadow-inset)}
        .oc-next{font-size:15px;font-weight:700;letter-spacing:-.01em;color:var(--pc-accent-text);font-variant-numeric:tabular-nums;margin:0;line-height:1.35}
        .oc-readout .oc-status{font-size:11.5px}
        .oc-permissions{display:grid;gap:8px;min-width:0}
        .oc-permission{position:relative;display:grid;grid-template-columns:auto minmax(0,1fr);gap:11px;align-items:start;padding:11px 12px 11px 14px;background:linear-gradient(180deg,var(--pc-surface-1),var(--pc-well));border:1px solid var(--pc-border);border-radius:var(--pc-radius-sm);cursor:pointer;box-shadow:inset 0 1px 0 rgba(var(--pc-soft-rgb),.05);transition:border-color var(--pc-ease),background var(--pc-ease),box-shadow var(--pc-ease)}
        .oc-permission:hover:not(:has(input:disabled)){border-color:var(--pc-border-strong);background:linear-gradient(180deg,var(--pc-surface-2),var(--pc-surface-1));box-shadow:inset 0 1px 0 var(--pc-highlight),0 2px 6px -2px rgba(var(--pc-ink-rgb),.55)}
        .oc-permission:has(input:disabled){cursor:not-allowed;opacity:.86}
        .oc-permission[data-checked="true"]{border-color:var(--pc-border-accent);background:radial-gradient(120% 140% at 0% 0%,rgba(var(--pc-accent-rgb),.13),transparent 56%),var(--pc-selected-bg);box-shadow:inset 3px 0 0 var(--pc-accent),inset 0 1px 0 var(--pc-highlight-strong),0 4px 12px -8px rgba(var(--pc-ink-rgb),.7)}
        .oc-permission[data-checked="true"]:hover:not(:has(input:disabled)){border-color:var(--pc-border-accent);background:radial-gradient(120% 140% at 0% 0%,rgba(var(--pc-accent-rgb),.17),transparent 56%),linear-gradient(180deg,var(--pc-selected-hover-from),var(--pc-selected-to));box-shadow:inset 3px 0 0 var(--pc-accent),inset 0 1px 0 var(--pc-highlight-strong),0 4px 12px -8px rgba(var(--pc-ink-rgb),.7)}
        .oc-permission:has(input:focus-visible),.oc-permission:hover:has(input:focus-visible){border-color:var(--pc-accent);box-shadow:var(--pc-ring)}
        .oc-permission[data-checked="true"]:has(input:focus-visible),.oc-permission[data-checked="true"]:hover:has(input:focus-visible){border-color:var(--pc-accent);box-shadow:var(--pc-ring),inset 3px 0 0 var(--pc-accent)}
        .oc-permission input{appearance:none;-webkit-appearance:none;width:16px;height:16px;margin:1px 0 0;flex:0 0 16px;border-radius:50%;border:1.5px solid var(--pc-border-strong);background:radial-gradient(circle at 35% 28%,rgba(var(--pc-soft-rgb),.11),transparent 60%),var(--pc-well);box-shadow:inset 0 1px 2px rgba(var(--pc-ink-rgb),.4);cursor:pointer;transition:border-color var(--pc-ease),background var(--pc-ease),box-shadow var(--pc-ease)}
        .oc-permission:hover:not(:has(input:disabled)) input:not(:checked){border-color:var(--pc-border-accent);box-shadow:inset 0 1px 2px rgba(var(--pc-ink-rgb),.35),0 0 0 3px rgba(var(--pc-accent-rgb),.12)}
        .oc-permission input:checked{border-color:var(--pc-accent);background:radial-gradient(circle at 50% 50%,var(--pc-accent-ink) 0 3.2px,transparent 3.7px),linear-gradient(180deg,var(--pc-accent-grad-from),var(--pc-accent-grad-to));box-shadow:inset 0 1px 0 rgba(var(--pc-soft-rgb),.28),0 1px 3px rgba(var(--pc-ink-rgb),.45)}
        #pc-puppeteer .oc-permission input:focus-visible{box-shadow:inset 0 1px 2px rgba(var(--pc-ink-rgb),.35)}
        #pc-puppeteer .oc-permission input:checked:focus-visible{box-shadow:inset 0 1px 0 rgba(var(--pc-soft-rgb),.28),0 1px 3px rgba(var(--pc-ink-rgb),.45)}
        #pc-puppeteer .oc-permission input:disabled{opacity:.5;cursor:not-allowed}
        @media(forced-colors:active){
          .oc-permission input{appearance:auto;-webkit-appearance:auto;width:16px;height:16px;border:initial;border-radius:initial;background:initial;box-shadow:none}
          .oc-permission input:checked{background:initial;border-color:initial;box-shadow:none}
          #pc-puppeteer .oc-permission input:focus-visible,#pc-puppeteer .oc-permission input:checked:focus-visible{box-shadow:none}
          .oc-permission:has(input:focus-visible){outline:2px solid Highlight;outline-offset:2px}
        }
        .oc-permission-title{display:block;font-size:13px;font-weight:600;letter-spacing:-.002em;color:var(--pc-text);line-height:1.35}
        .oc-permission[data-checked="true"] .oc-permission-title{color:var(--pc-accent-soft)}
        .oc-permission-desc{display:block;font-size:12px;line-height:1.45;color:var(--pc-text-3);margin-top:2px}
        .oc-permission[data-checked="true"] .oc-permission-desc{color:var(--pc-text-2)}
        .oc-capability{font-size:11.5px;line-height:1.45;color:var(--pc-danger-soft);margin:0}
        .oc-capability:not(:empty){padding:8px 10px;border:1px solid var(--pc-danger-border);border-radius:var(--pc-radius-sm);background:linear-gradient(180deg,var(--pc-danger-bg),var(--pc-danger-grad-to));font-weight:600;box-shadow:inset 0 1px 0 rgba(var(--pc-danger-rgb),.12)}
        .oc-capability:empty{display:none}
        .oc-statusbar{padding:0 1px;min-height:18px}
        .oc-statusbar .oc-status{font-weight:600}
        @media(prefers-reduced-motion:reduce){
          .oc-toggle-row,.oc-permission,.oc-permission input{transition:none}
        }
        @media(max-width:420px){
          .oc-actions--four{grid-template-columns:repeat(2,minmax(0,1fr))}
          .oc-interval{grid-template-columns:1fr}
        }
      `;

      const shell = make("div", "pc-feature pc-orgasm");
      const target = make("div", "pc-control-target", "No Puppet selected.");
      const status = make("p", "oc-status", "");
      status.setAttribute("aria-live", "polite");

      // ---- Orgasm Lock -----------------------------------------------------
      const lockCard = make("section", "pc-feature-card oc-card");
      const lockHead = make("div", "oc-head");
      lockHead.append(
        make("h2", "oc-title", "Orgasm Lock"),
        make("p", "oc-desc", "Block orgasms while enabled.")
      );
      const lockToggleRow = make("label", "oc-toggle-row");
      const lockToggleCopy = make("span", "oc-toggle-copy");
      lockToggleCopy.append(
        make("span", "oc-toggle-title", "Enable Orgasm Lock"),
        make("span", "oc-caption", "Takes effect after Puppet confirmation.")
      );
      const lockToggle = make("input", "pc-toggle");
      lockToggle.type = "checkbox";
      lockToggle.setAttribute("aria-label", "Orgasm Lock on or off");
      lockToggleRow.append(lockToggleCopy, lockToggle);
      const lockStatus = make("p", "oc-status", "Waiting for Puppet state…");
      lockStatus.setAttribute("data-tone", "");
      lockStatus.setAttribute("aria-live", "polite");
      lockCard.append(lockHead, lockToggleRow, lockStatus);

      // ---- Forced Orgasm ---------------------------------------------------
      const forceCard = make("section", "pc-feature-card oc-card");
      const forceHead = make("div", "oc-head");
      forceHead.append(
        make("h2", "oc-title", "Forced Orgasm"),
        make("p", "oc-desc", "Trigger one orgasm on the Puppet.")
      );
      const forceButton = make("button", "pc-button pc-button--primary", "Force Orgasm");
      forceButton.type = "button";
      const cancelButton = make("button", "pc-button pc-button--danger pc-button--compact", "Cancel Pending Request");
      cancelButton.type = "button";
      cancelButton.hidden = true;
      cancelButton.title = "Cancel the pending orgasm request";
      const forceActions = make("div", "oc-actions");
      forceActions.append(forceButton, cancelButton);
      const forceStatus = make("p", "oc-status", "Nothing sent yet.");
      forceStatus.setAttribute("data-tone", "");
      forceStatus.setAttribute("aria-live", "polite");
      const forceCapability = make("p", "oc-capability", "");
      forceCapability.hidden = true;
      forceCard.append(forceHead, forceActions, forceStatus, forceCapability);

      // ---- Automatic Timer -------------------------------------------------
      const timerCard = make("section", "pc-feature-card oc-card");
      const timerHead = make("div", "oc-head");
      timerHead.append(
        make("h2", "oc-title", "Automatic Timer"),
        make("p", "oc-desc", "Run orgasms on a repeating schedule.")
      );
      const timerToggleRow = make("label", "oc-toggle-row");
      const timerToggleCopy = make("span", "oc-toggle-copy");
      timerToggleCopy.append(
        make("span", "oc-toggle-title", "Enable automatic timer"),
        make("span", "oc-caption", "Stopping the timer cancels future events.")
      );
      const timerToggle = make("input", "pc-toggle");
      timerToggle.type = "checkbox";
      timerToggle.setAttribute("aria-label", "Enable automatic orgasm timer");
      timerToggleRow.append(timerToggleCopy, timerToggle);

      const intervalGrid = make("div", "oc-interval");
      const intervalNumberField = make("label", "pc-control-field");
      intervalNumberField.appendChild(make("span", "", "Interval"));
      const intervalNumber = make("input", "pc-input");
      intervalNumber.type = "number";
      intervalNumber.min = "1";
      intervalNumber.max = "86400";
      intervalNumber.step = "any";
      intervalNumber.value = "5";
      intervalNumber.setAttribute("aria-label", "Orgasm timer interval");
      intervalNumberField.appendChild(intervalNumber);
      const intervalUnitField = make("label", "pc-control-field");
      intervalUnitField.appendChild(make("span", "", "Unit"));
      const intervalUnitSelect = make("select", "pc-select");
      intervalUnitSelect.setAttribute("aria-label", "Orgasm timer interval unit");
      for (const [value, label] of [["minutes", "Minutes"], ["seconds", "Seconds"]]) {
        const option = make("option", "", label);
        option.value = value;
        intervalUnitSelect.appendChild(option);
      }
      intervalUnitSelect.value = "minutes";
      intervalUnitField.appendChild(intervalUnitSelect);
      intervalGrid.append(intervalNumberField, intervalUnitField);

      const timerActions = make("div", "oc-actions oc-actions--four");
      const startButton = make("button", "pc-button pc-button--primary pc-button--compact", "Start");
      startButton.type = "button";
      const pauseButton = make("button", "pc-button pc-button--compact", "Pause");
      pauseButton.type = "button";
      const resumeButton = make("button", "pc-button pc-button--compact", "Resume");
      resumeButton.type = "button";
      const stopButton = make("button", "pc-button pc-button--danger pc-button--compact", "Stop");
      stopButton.type = "button";
      timerActions.append(startButton, pauseButton, resumeButton, stopButton);

      const timerReadout = make("div", "oc-readout");
      const nextEvent = make("p", "oc-next", "No scheduled event");
      const timerStatus = make("p", "oc-status", "Automatic timer is disabled.");
      timerStatus.setAttribute("data-tone", "");
      timerStatus.setAttribute("aria-live", "polite");
      timerReadout.append(nextEvent, timerStatus);
      timerCard.append(timerHead, timerToggleRow, intervalGrid, timerActions, timerReadout);

      // ---- Permission Settings --------------------------------------------
      const permissionCard = make("section", "pc-feature-card oc-card");
      const permissionHead = make("div", "oc-head");
      permissionHead.append(
        make("h2", "oc-title", "Permissions"),
        make("p", "oc-desc", "Choose who approves a forced or scheduled orgasm.")
      );
      const permissionList = make("div", "oc-permissions");
      permissionList.setAttribute("role", "radiogroup");
      permissionList.setAttribute("aria-label", "Orgasm approval mode");
      const permissionRadios = [];
      const permissionRadioName = "pc-orgasm-permission-" + Math.random().toString(36).slice(2, 8);
      for (const [value, title, description] of [
        ["none", "No approval needed", "Runs immediately."],
        ["ask-puppet", "Ask Puppet Before Orgasm", "The Puppet accepts or denies first."],
        ["puppet-asks", "Puppet Asks Puppeteer", "The Puppet can ask you. You decide in a second popup."]
      ]) {
        const row = make("label", "oc-permission");
        row.setAttribute("data-checked", "false");
        const radio = make("input", "pc-checkbox");
        radio.type = "radio";
        radio.name = permissionRadioName;
        radio.value = value;
        radio.setAttribute("aria-label", title);
        const copy = make("span", "oc-toggle-copy");
        copy.append(make("span", "oc-permission-title", title), make("span", "oc-permission-desc", description));
        row.append(radio, copy);
        radio.addEventListener("change", () => {
          if (!radio.checked) return;
          sendConfig(buildConfig({ permissionMode: value }),
            "Sending permission mode — awaiting Puppet confirmation…");
        });
        permissionRadios.push({ value, radio, row });
        permissionList.appendChild(row);
      }
      permissionCard.append(permissionHead, permissionList);

      const statusBar = make("div", "oc-statusbar");
      statusBar.appendChild(status);
      shell.append(target, lockCard, forceCard, timerCard, permissionCard, statusBar);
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
        try { return context.getSelectedParticipant(); }
        catch { return null; }
      }

      function hasPendingBlocking() {
        for (const op of pendingOps.values()) {
          if (!op.timedOut && (op.kind === "config" || op.kind === "force")) return true;
        }
        return false;
      }

      function forceIsActive() {
        return forceState.active === true ||
          ["sending", "awaiting-confirm", "pending-approval", "awaiting-puppeteer"].includes(forceState.status);
      }

      function capabilityLockUnavailable() {
        return capabilities.lock === false;
      }

      function capabilityForceUnavailable() {
        return capabilities.forced === false;
      }

      function intervalToDisplay(ms, unit) {
        const value = unit === "minutes" ? ms / 60000 : ms / 1000;
        return Number(value.toFixed(3));
      }

      function readIntervalInput() {
        const raw = Number(intervalNumber.value);
        if (!Number.isFinite(raw) || raw <= 0) return null;
        const ms = Math.round(raw * (intervalUnit === "minutes" ? 60000 : 1000));
        if (ms < LIMITS.MIN_INTERVAL_MS || ms > LIMITS.MAX_INTERVAL_MS) return null;
        return ms;
      }

      function syncInputsFromConfirmed() {
        lockToggle.checked = confirmed.lockEnabled === true;
        intervalUnitSelect.value = intervalUnit;
        intervalNumber.value = String(intervalToDisplay(confirmed.timer.intervalMs, intervalUnit));
        timerToggle.checked = confirmed.timer.enabled === true;
        for (const item of permissionRadios) {
          item.radio.checked = confirmed.permissionMode === item.value;
          item.row.setAttribute("data-checked", String(confirmed.permissionMode === item.value));
        }
      }

      function currentPermissionPayload() {
        return {
          lockEnabled: confirmed.lockEnabled === true,
          permissionMode: PERMISSION_MODES.includes(confirmed.permissionMode)
            ? confirmed.permissionMode : "none",
          timer: {
            enabled: confirmed.timer.enabled === true,
            intervalMs: confirmed.timer.intervalMs,
            status: confirmed.timer.status
          }
        };
      }

      function buildConfig(patch = {}) {
        const base = currentPermissionPayload();
        const next = {
          lockEnabled: typeof patch.lockEnabled === "boolean" ? patch.lockEnabled : base.lockEnabled,
          permissionMode: PERMISSION_MODES.includes(patch.permissionMode)
            ? patch.permissionMode : base.permissionMode,
          timer: {
            enabled: typeof patch.timerEnabled === "boolean" ? patch.timerEnabled : base.timer.enabled,
            intervalMs: Number.isFinite(patch.intervalMs) ? patch.intervalMs : base.timer.intervalMs,
            status: typeof patch.timerStatus === "string" ? patch.timerStatus : base.timer.status
          }
        };
        if (!next.timer.enabled) next.timer.status = "stopped";
        else if (next.timer.status === "stopped") next.timer.status = "running";
        return next;
      }

      function sendConfig(nextConfig, statusMessage) {
        if (destroyed) return false;
        const peer = readPeer();
        if (!peer || peer.bonded !== true || isConnected(peer) !== "connected") {
          actionStatus = "The Puppet is disconnected. No change was sent.";
          renderControls();
          return false;
        }
        if (hasPendingBlocking()) {
          actionStatus = "Wait for the current Orgasm Controller request to finish.";
          renderControls();
          return false;
        }
        const checked = validateOutgoing(nextConfig);
        if (!checked.ok) {
          actionStatus = checked.errors[0] || "Check the Orgasm Controller settings.";
          renderControls();
          return false;
        }
        for (const [key, op] of pendingOps) {
          if (op.kind === "config" && op.timedOut) pendingOps.delete(key);
        }
        try {
          const requestId = context.sendCommand("orgasmController.set", checked.config, peer.id);
          pendingOps.set(String(requestId), {
            kind: "config",
            requestId: String(requestId),
            peerId: String(peer.id),
            timedOut: false
          });
          actionStatus = statusMessage || "Sending Orgasm Controller settings — awaiting Puppet confirmation…";
          renderControls();
          return true;
        } catch (error) {
          actionStatus = "Could not send Orgasm Controller settings: " +
            (error && error.message ? error.message : String(error));
          renderControls();
          return false;
        }
      }

      function requestState(peer) {
        if (!peer || peer.bonded !== true || isConnected(peer) !== "connected") return false;
        for (const op of pendingOps.values()) {
          if (op.kind === "get" && op.peerId === String(peer.id) && !op.timedOut) return false;
        }
        try {
          const requestId = context.sendCommand("orgasmController.get", {}, peer.id);
          const key = String(requestId);
          pendingOps.set(key, {
            kind: "get",
            requestId: key,
            peerId: String(peer.id),
            timedOut: false
          });
          // Non-persistent read requests do not block controls, but clean up
          // if the transport drops the response.
          const timer = typeof setTimeout === "function" ? setTimeout : null;
          if (timer) {
            const clear = typeof clearTimeout === "function" ? clearTimeout : null;
            const timeout = timer(() => {
              const op = pendingOps.get(key);
              if (op && op.kind === "get") pendingOps.delete(key);
            }, 15000);
            if (timeout && typeof timeout.unref === "function") timeout.unref();
            if (timeout && clear) {
              const existing = pendingOps.get(key);
              if (existing) existing.cleanupTimer = () => clear(timeout);
            }
          }
          return true;
        } catch (error) {
          actionStatus = "Could not request the Puppet's Orgasm Controller state: " +
            (error && error.message ? error.message : String(error));
          return false;
        }
      }

      function readControlRecord(peer) {
        if (!peer || !peer.id || typeof context.getControlState !== "function") return;
        let record = null;
        try { record = context.getControlState(CONTROL_ID, peer.id); }
        catch { record = null; }
        if (!record || typeof record !== "object") return;
        const rev = Number(record.revision);
        const isConfirmed = ["confirmed", "active", "disabled"].includes(record.status);
        const payload = record.payload && typeof record.payload === "object" && !Array.isArray(record.payload)
          ? record.payload : null;
        if (isConfirmed && payload &&
            (remoteKnown === false || !Number.isFinite(confirmedRevision) ||
             !Number.isFinite(rev) || rev >= confirmedRevision)) {
          const hasConfig = "lockEnabled" in payload || "permissionMode" in payload || "timer" in payload;
          if (hasConfig || !Object.keys(payload).length) {
            confirmed = sanitiseConfig(payload);
            if (Number.isFinite(rev)) confirmedRevision = rev;
            remoteKnown = true;
            syncInputsFromConfirmed();
          }
        }
        if (record.status === "pending" && !pendingOps.size) {
          actionStatus = "Saved locally — pending delivery to the Puppet.";
        } else if (record.status === "failed" && record.lastError && !pendingOps.size) {
          actionStatus = "Last saved change failed: " + String(record.lastError);
        }
      }

      function sanitisePending(value) {
        if (!value || typeof value !== "object" || Array.isArray(value)) return null;
        const requestId = typeof value.requestId === "string" ? value.requestId : "";
        if (!requestId) return null;
        const status = typeof value.status === "string" ? value.status : "";
        const expiresAt = finiteNumber(value.expiresAt);
        return {
          requestId,
          status,
          source: typeof value.source === "string" ? value.source : "manual",
          expiresAt: expiresAt === null ? null : Math.round(expiresAt)
        };
      }

      function sanitiseResult(value) {
        if (!value || typeof value !== "object" || Array.isArray(value)) return null;
        const requestId = typeof value.requestId === "string" ? value.requestId : null;
        const operationId = typeof value.operationId === "string" ? value.operationId : null;
        const status = typeof value.status === "string" ? value.status : "";
        if (!status && !requestId && !operationId) return null;
        const at = finiteNumber(value.at);
        return {
          requestId,
          operationId,
          source: typeof value.source === "string" ? value.source : null,
          status,
          message: typeof value.message === "string" ? value.message : "",
          at: at === null ? null : Math.round(at),
          expiresAt: (() => {
            const expires = finiteNumber(value.expiresAt);
            return expires === null ? null : Math.round(expires);
          })()
        };
      }

      function applyConfigFields(source) {
        if (!source || typeof source !== "object") return;
        const hasConfig = "lockEnabled" in source || "permissionMode" in source || "timer" in source;
        if (!hasConfig) return;
        const rev = finiteNumber(source.revision);
        if (Number.isFinite(rev) && Number.isFinite(confirmedRevision) && rev < confirmedRevision) return;
        confirmed = sanitiseConfig({
          lockEnabled: source.lockEnabled,
          permissionMode: source.permissionMode,
          timer: source.timer
        });
        if (Number.isFinite(rev)) confirmedRevision = rev;
        remoteKnown = true;
        syncInputsFromConfirmed();
      }

      function applyCapabilities(source) {
        if (!source || !source.capabilities || typeof source.capabilities !== "object") return;
        capabilities = {
          lock: source.capabilities.lock === true ? true : source.capabilities.lock === false ? false : capabilities.lock,
          forced: source.capabilities.forced === true ? true : source.capabilities.forced === false ? false : capabilities.forced
        };
      }

      function extractSnapshot(result) {
        if (!result || typeof result !== "object" || Array.isArray(result)) return {};
        const snapshot = {};
        for (const key of ["lockEnabled", "permissionMode", "timer", "revision", "pending", "lastResult", "capabilities"]) {
          if (key in result) snapshot[key] = result[key];
        }
        for (const wrapper of [result.config, result.state, result.confirmed]) {
          if (wrapper && typeof wrapper === "object" && !Array.isArray(wrapper)) {
            for (const key of ["lockEnabled", "permissionMode", "timer", "revision", "pending", "lastResult", "capabilities"]) {
              if (key in wrapper) snapshot[key] = wrapper[key];
            }
          }
        }
        return snapshot;
      }

      function applySnapshot(result) {
        const snapshot = extractSnapshot(result);
        applyConfigFields(snapshot);
        applyCapabilities(snapshot);
        if ("pending" in snapshot) pendingSummary = sanitisePending(snapshot.pending);
        if ("lastResult" in snapshot) {
          lastResult = sanitiseResult(snapshot.lastResult);
          if (lastResult) applyForceResult(lastResult);
        }
        applyPendingToForce();
      }

      function setForceStatus(status, message, extras = {}) {
        const finalStates = ["completed", "denied", "expired", "cancelled", "failed", "busy", "idle"];
        if (extras.requestId) forceState.requestId = extras.requestId;
        if (extras.operationId) forceState.operationId = extras.operationId;
        const expires = finiteNumber(extras.expiresAt);
        if (expires !== null) forceState.expiresAt = Math.round(expires);
        forceState.status = status;
        forceState.message = message || "";
        forceState.active = !finalStates.includes(status);
        if (finalStates.includes(status) && status !== "idle") {
          // A final result ends this attempt; keep the outcome visible.
          forceState.active = false;
        }
      }

      function applyForceResult(result) {
        if (!result || typeof result !== "object") return;
        const current = forceState;
        const matchesRequest = !!(current.requestId && result.requestId &&
          String(result.requestId) === String(current.requestId));
        const matchesOperation = !!(current.operationId && result.operationId &&
          String(result.operationId) === String(current.operationId));
        if (!matchesRequest && !matchesOperation) return;
        if (!current.requestId && result.requestId) current.requestId = result.requestId;
        if (!current.operationId && result.operationId) current.operationId = result.operationId;
        setForceStatus(result.status || "failed", result.message ||
          (result.status === "completed" ? "The Puppet confirmed the orgasm executed." : ""), {
          requestId: result.requestId || current.requestId,
          operationId: result.operationId || current.operationId,
          expiresAt: result.expiresAt
        });
      }

      function applyPendingToForce() {
        if (!pendingSummary) {
          if (forceState.active && forceState.expiresAt !== null &&
              Date.now() >= forceState.expiresAt) {
            setForceStatus("expired", "The request expired without approval.");
          }
          return;
        }
        if (pendingSummary.source === "timer" && !forceState.active) return;
        if (lastResult && lastResult.requestId &&
            lastResult.requestId === pendingSummary.requestId &&
            ["completed", "denied", "expired", "cancelled", "failed", "busy"].includes(lastResult.status)) {
          return;
        }
        if (forceState.requestId && pendingSummary.requestId !== forceState.requestId) return;
        if (!forceState.requestId) forceState.requestId = pendingSummary.requestId;
        if (pendingSummary.status === "awaiting-puppeteer") {
          setForceStatus("awaiting-puppeteer",
            "The Puppet asks you for permission. Use the permission popup to Accept or Deny.",
            { requestId: pendingSummary.requestId, expiresAt: pendingSummary.expiresAt });
        } else if (pendingSummary.status === "pending-approval") {
          setForceStatus("pending-approval",
            "Waiting for the Puppet to Accept or Deny the orgasm request.",
            { requestId: pendingSummary.requestId, expiresAt: pendingSummary.expiresAt });
        } else {
          setForceStatus("awaiting-confirm", "Waiting for the Puppet's approval result.",
            { requestId: pendingSummary.requestId, expiresAt: pendingSummary.expiresAt });
        }
      }

      function applyPresence(meta) {
        if (!meta || typeof meta !== "object" || Array.isArray(meta)) return;
        applyConfigFields(meta);
        applyCapabilities(meta);
        if ("pending" in meta) pendingSummary = sanitisePending(meta.pending);
        if ("lastResult" in meta) {
          lastResult = sanitiseResult(meta.lastResult);
          if (lastResult) applyForceResult(lastResult);
        }
        applyPendingToForce();
      }

      function pendingCancelRequestId() {
        if (pendingSummary && pendingSummary.requestId) return pendingSummary.requestId;
        if (forceState.active && forceState.requestId) return forceState.requestId;
        return null;
      }

      function hasCancelOperation() {
        for (const op of pendingOps.values()) {
          if (op.kind === "cancel" && !op.timedOut) return true;
        }
        return false;
      }

      function sendCancel() {
        if (destroyed) return;
        const peer = readPeer();
        if (!peer || peer.bonded !== true || isConnected(peer) !== "connected") {
          actionStatus = "The Puppet is disconnected. Cancellation was not sent.";
          renderControls();
          return;
        }
        if (hasPendingBlocking()) {
          actionStatus = "Wait for the current Orgasm Controller request to finish before cancelling.";
          renderControls();
          return;
        }
        const requestId = pendingCancelRequestId();
        if (!requestId) {
          actionStatus = "There is no pending orgasm request to cancel.";
          renderControls();
          return;
        }
        if (hasCancelOperation()) return;
        try {
          const commandRequestId = context.sendCommand("orgasmController.cancel", { requestId }, peer.id);
          pendingOps.set(String(commandRequestId), {
            kind: "cancel",
            requestId: String(commandRequestId),
            peerId: String(peer.id),
            targetRequestId: requestId,
            timedOut: false
          });
          actionStatus = "Cancelling the orgasm request — awaiting Puppet confirmation…";
          renderControls();
        } catch (error) {
          actionStatus = "Could not cancel the orgasm request: " +
            (error && error.message ? error.message : String(error));
          renderControls();
        }
      }

      function sendForce() {
        if (destroyed) return;
        const peer = readPeer();
        if (!peer || peer.bonded !== true || isConnected(peer) !== "connected") {
          actionStatus = "The Puppet is disconnected. The forced orgasm was not sent.";
          renderControls();
          return;
        }
        if (hasPendingBlocking() || forceIsActive()) {
          actionStatus = "Wait for the current orgasm request to finish before sending another.";
          renderControls();
          return;
        }
        if (capabilityForceUnavailable()) {
          actionStatus = "Forced orgasm is unavailable: the Puppet's game API could not be verified.";
          renderControls();
          return;
        }
        const operationId = newOperationId();
        try {
          const requestId = context.sendCommand("orgasmController.force", { operationId }, peer.id);
          forceState = {
            status: "awaiting-confirm",
            message: "Sending the forced orgasm request — awaiting Puppet confirmation…",
            requestId: null,
            operationId,
            active: true,
            expiresAt: null
          };
          pendingOps.set(String(requestId), {
            kind: "force",
            requestId: String(requestId),
            operationId,
            peerId: String(peer.id),
            timedOut: false
          });
          actionStatus = "Forced orgasm request sent — awaiting Puppet confirmation…";
          renderControls();
        } catch (error) {
          forceState = {
            status: "failed",
            message: error && error.message ? error.message : String(error),
            requestId: null,
            operationId,
            active: false,
            expiresAt: null
          };
          actionStatus = "Could not send the forced orgasm request: " + forceState.message;
          renderControls();
        }
      }

      // ---- Rendering -------------------------------------------------------
      function lockStatusView() {
        if (!selectedId) return { text: "Choose a Puppet to configure Orgasm Lock.", tone: "" };
        if (connectionState === "reconnecting") return { text: "Reconnecting to the Puppet — waiting for a confirmed state.", tone: "warn" };
        if (connectionState !== "connected") return { text: "Puppet disconnected — last confirmed Orgasm Lock state: " + (confirmed.lockEnabled ? "ON" : "OFF") + ".", tone: "warn" };
        if (capabilityLockUnavailable()) {
          return { text: "Orgasm Lock cannot be enforced: the Puppet's game API is unavailable or unverified.", tone: "error" };
        }
        if (!remoteKnown) return { text: "Waiting for the Puppet's confirmed Orgasm Lock state…", tone: "" };
        return confirmed.lockEnabled
          ? { text: "Puppet confirmed: Orgasm Lock is ON.", tone: "ok" }
          : { text: "Puppet confirmed: Orgasm Lock is OFF.", tone: "" };
      }

      function forceStatusView() {
        if (!selectedId) return { text: "Choose a Puppet to send a forced orgasm request.", tone: "" };
        if (forceState.status === "sending" || forceState.status === "awaiting-confirm") {
          if (connectionState !== "connected") {
            return { text: "Puppet disconnected while waiting for confirmation. The last status is unchanged.", tone: "warn" };
          }
        }
        switch (forceState.status) {
          case "idle": return { text: "Nothing sent yet.", tone: "" };
          case "sending": return { text: "Sending forced orgasm request…", tone: "" };
          case "awaiting-confirm": return { text: forceState.message || "Awaiting confirmation from the Puppet…", tone: "warn" };
          case "pending-approval": return { text: forceState.message || "Waiting for the Puppet to Accept or Deny.", tone: "warn" };
          case "awaiting-puppeteer": return { text: forceState.message || "Waiting for your Accept or Deny decision in the popup.", tone: "warn" };
          case "completed": return { text: "Puppet confirmed: forced orgasm completed.", tone: "ok" };
          case "denied": return { text: forceState.message ? (/denied by the puppet/i.test(forceState.message) ? forceState.message : "Denied by the Puppet. " + forceState.message) : "Denied by the Puppet. Nothing executed.", tone: "warn" };
          case "expired": return { text: forceState.message || "Expired — no approval arrived in time. Nothing executed.", tone: "warn" };
          case "cancelled": return { text: forceState.message || "Cancelled. Nothing executed.", tone: "warn" };
          case "busy": return { text: forceState.message || "An orgasm request is already pending.", tone: "warn" };
          case "failed": return { text: "Failed: " + (forceState.message || "the Puppet could not execute the action."), tone: "error" };
          default: return { text: "Waiting for the Puppet's confirmation…", tone: "warn" };
        }
      }

      function timerStatusView() {
        if (!selectedId) return { text: "Choose a Puppet to configure the automatic timer.", tone: "" };
        if (connectionState === "reconnecting") return { text: "Reconnecting — showing the last confirmed timer state.", tone: "warn" };
        if (connectionState !== "connected") return { text: "Puppet disconnected — last confirmed timer state: " + timerLabel(confirmed.timer), tone: "warn" };
        if (capabilityForceUnavailable()) return { text: "Automatic timer cannot run: the Puppet's game API is unavailable or unverified.", tone: "error" };
        if (!remoteKnown) return { text: "Waiting for the Puppet's confirmed timer state…", tone: "" };
        if (pendingSummary && pendingSummary.source === "timer") {
          const mode = pendingSummary.status === "awaiting-puppeteer"
            ? "waiting for your decision in the popup" : "waiting for Puppet approval";
          return { text: "Waiting for permission — a scheduled orgasm is " + mode + ".", tone: "warn" };
        }
        if (lastResult && lastResult.source === "timer" && lastResult.status === "failed") {
          return { text: "Failed — the last scheduled orgasm could not execute: " + (lastResult.message || "Puppet reported an error."), tone: "error" };
        }
        if (lastResult && lastResult.source === "timer" &&
            ["denied", "expired", "cancelled"].includes(lastResult.status)) {
          const label = lastResult.status === "denied" ? "denied" : lastResult.status === "expired" ? "expired" : "cancelled";
          return { text: "Last scheduled orgasm was " + label + " — the timer continues with the next interval.", tone: "warn" };
        }
        if (!confirmed.timer.enabled || confirmed.timer.status === "stopped") {
          return { text: "Disabled — no automatic orgasm is scheduled.", tone: "" };
        }
        if (confirmed.timer.status === "paused") {
          const remaining = finiteNumber(confirmed.timer.remainingMs);
          return { text: "Paused" + (remaining !== null ? " · " + formatRemaining(remaining) + " remaining" : "") + ".", tone: "warn" };
        }
        if (confirmed.timer.status === "running") {
          return { text: "Running · checks and executes on the Puppet" + (confirmed.permissionMode === "none" ? "" : " with permission required") + ".", tone: "ok" };
        }
        return { text: "Waiting for Puppet confirmation…", tone: "" };
      }

      function timerLabel(timer) {
        if (!timer || timer.enabled !== true || timer.status === "stopped") return "Disabled";
        if (timer.status === "paused") return "Paused";
        return "Running";
      }

      function nextEventText() {
        if (!selectedId || connectionState !== "connected") return "No scheduled event";
        if (capabilityForceUnavailable()) return "No scheduled event";
        if (!confirmed.timer.enabled || confirmed.timer.status === "stopped") return "No scheduled event";
        if (pendingSummary && pendingSummary.source === "timer") {
          const expires = finiteNumber(pendingSummary.expiresAt);
          return expires !== null
            ? "Waiting for approval · expires " + formatNextEvent(expires - Date.now())
            : "Waiting for approval";
        }
        if (confirmed.timer.status === "paused") {
          const remaining = finiteNumber(confirmed.timer.remainingMs);
          return remaining !== null ? "Paused · " + formatRemaining(remaining) + " remaining" : "Paused";
        }
        if (confirmed.timer.status === "running") {
          const next = finiteNumber(confirmed.timer.nextRunAt);
          if (next === null) return "Next scheduled event: waiting for Puppet schedule";
          return "Next scheduled event " + formatNextEvent(next - Date.now());
        }
        return "No scheduled event";
      }

      function renderControls() {
        if (destroyed) return;
        const peer = readPeer();
        if (!peer || !peer.id) {
          selectedId = null;
          selectedBonded = false;
          connectionState = "disconnected";
        } else {
          selectedId = String(peer.id);
          selectedBonded = peer.bonded === true;
          connectionState = isConnected(peer);
        }
        target.textContent = peer && peer.id
          ? "Controlling: " + (peer.label || peer.id) + " · ID " + peer.id
          : "No Puppet selected. Choose one on Dashboard or in Tethering.";

        const connected = connectionState === "connected";
        const busy = hasPendingBlocking();
        const lockBlocked = capabilityLockUnavailable();
        const forceBlocked = capabilityForceUnavailable();

        lockToggle.checked = confirmed.lockEnabled === true;
        lockToggle.disabled = !connected || busy || lockBlocked;
        for (const item of permissionRadios) {
          item.radio.checked = confirmed.permissionMode === item.value;
          item.radio.disabled = !connected || busy;
          item.row.setAttribute("data-checked", String(confirmed.permissionMode === item.value));
        }

        timerToggle.checked = confirmed.timer.enabled === true;
        timerToggle.disabled = !connected || busy || forceBlocked;
        intervalNumber.disabled = !connected || busy || forceBlocked;
        intervalUnitSelect.disabled = !connected || busy || forceBlocked;
        startButton.disabled = !connected || busy || forceBlocked ||
          (confirmed.timer.enabled && confirmed.timer.status !== "stopped");
        pauseButton.disabled = !connected || busy || forceBlocked ||
          !confirmed.timer.enabled || confirmed.timer.status !== "running";
        resumeButton.disabled = !connected || busy || forceBlocked ||
          !confirmed.timer.enabled || confirmed.timer.status !== "paused";
        stopButton.disabled = !connected || busy || forceBlocked ||
          (!confirmed.timer.enabled && confirmed.timer.status === "stopped");

        forceButton.disabled = !connected || busy || forceBlocked || forceIsActive();
        const cancelId = pendingCancelRequestId();
        const cancelBusy = hasCancelOperation();
        cancelButton.hidden = !cancelId;
        cancelButton.disabled = !connected || busy || !cancelId || cancelBusy;
        cancelButton.textContent = cancelBusy ? "Cancelling…" : "Cancel Pending Request";
        forceCapability.hidden = !forceBlocked;
        forceCapability.textContent = forceBlocked
          ? "Forced orgasm and the automatic timer are unavailable: the Puppet's game API could not be verified. Nothing was sent."
          : "";

        const lockView = lockStatusView();
        lockStatus.textContent = lockView.text;
        lockStatus.setAttribute("data-tone", lockView.tone || "");

        if (forceState.active && forceState.expiresAt !== null &&
            Date.now() >= forceState.expiresAt &&
            (forceState.status === "pending-approval" || forceState.status === "awaiting-puppeteer")) {
          setForceStatus("expired", "The request expired without approval. Nothing executed.", {
            requestId: forceState.requestId, operationId: forceState.operationId
          });
        }
        const forceView = forceStatusView();
        forceStatus.textContent = forceView.text;
        forceStatus.setAttribute("data-tone", forceView.tone || "");

        const timerView = timerStatusView();
        timerStatus.textContent = timerView.text;
        timerStatus.setAttribute("data-tone", timerView.tone || "");
        nextEvent.textContent = nextEventText();

        status.textContent = actionStatus || "";
      }

      function render() {
        renderControls();
      }

      // ---- Event handlers --------------------------------------------------
      lockToggle.addEventListener("change", () => {
        const next = lockToggle.checked === true;
        // Re-render immediately so the switch never claims an unconfirmed state.
        lockToggle.checked = confirmed.lockEnabled === true;
        sendConfig(buildConfig({ lockEnabled: next }),
          "Sending Orgasm Lock state — awaiting Puppet confirmation…");
      });

      forceButton.addEventListener("click", sendForce);
      cancelButton.addEventListener("click", sendCancel);

      timerToggle.addEventListener("change", () => {
        const next = timerToggle.checked === true;
        timerToggle.checked = confirmed.timer.enabled === true;
        const interval = confirmed.timer.intervalMs;
        sendConfig(buildConfig({
          timerEnabled: next,
          intervalMs: interval,
          timerStatus: next ? "running" : "stopped"
        }), next
          ? "Sending automatic timer start — awaiting Puppet confirmation…"
          : "Sending automatic timer stop — awaiting Puppet confirmation…");
      });

      intervalNumber.addEventListener("change", () => {
        const ms = readIntervalInput();
        if (ms === null) {
          actionStatus = "Enter a whole interval from 1 second to 24 hours.";
          syncInputsFromConfirmed();
          renderControls();
          return;
        }
        if (ms === confirmed.timer.intervalMs) {
          syncInputsFromConfirmed();
          renderControls();
          return;
        }
        sendConfig(buildConfig({
          intervalMs: ms,
          timerEnabled: confirmed.timer.enabled,
          timerStatus: confirmed.timer.status
        }), "Sending timer interval — awaiting Puppet confirmation…");
      });

      intervalUnitSelect.addEventListener("change", () => {
        const previousUnit = intervalUnit;
        const raw = Number(intervalNumber.value);
        const nextUnit = intervalUnitSelect.value === "seconds" ? "seconds" : "minutes";
        let ms = confirmed.timer.intervalMs;
        if (Number.isFinite(raw) && raw > 0) {
          const typed = Math.round(raw * (previousUnit === "minutes" ? 60000 : 1000));
          if (typed >= LIMITS.MIN_INTERVAL_MS && typed <= LIMITS.MAX_INTERVAL_MS) ms = typed;
        }
        intervalUnit = nextUnit;
        intervalUnitSelect.value = nextUnit;
        intervalNumber.value = String(intervalToDisplay(ms, nextUnit));
        renderControls();
      });

      function timerAction(status, message) {
        const ms = readIntervalInput();
        if (ms === null) {
          actionStatus = "Enter a whole interval from 1 second to 24 hours before starting the timer.";
          syncInputsFromConfirmed();
          renderControls();
          return;
        }
        const enabled = status !== "stopped";
        sendConfig(buildConfig({
          intervalMs: ms,
          timerEnabled: enabled,
          timerStatus: status
        }), message);
      }

      startButton.addEventListener("click", () => {
        timerAction("running", "Sending timer start — awaiting Puppet confirmation…");
      });
      pauseButton.addEventListener("click", () => {
        timerAction("paused", "Sending timer pause — awaiting Puppet confirmation…");
      });
      resumeButton.addEventListener("click", () => {
        timerAction("running", "Sending timer resume — awaiting Puppet confirmation…");
      });
      stopButton.addEventListener("click", () => {
        sendConfig(buildConfig({
          timerEnabled: false,
          intervalMs: confirmed.timer.intervalMs,
          timerStatus: "stopped"
        }), "Sending timer stop — awaiting Puppet confirmation…");
      });

      function selectPeer(peer, forceSync) {
        if (destroyed) return;
        const newId = peer && peer.id ? String(peer.id) : null;
        const changed = newId !== selectedId;
        if (changed) {
          selectedId = newId;
          selectedBonded = !!(peer && peer.bonded === true);
          connectionState = isConnected(peer);
          confirmed = defaultConfig();
          confirmedRevision = null;
          remoteKnown = false;
          capabilities = { lock: null, forced: null };
          pendingSummary = null;
          lastResult = null;
          for (const op of pendingOps.values()) {
            if (typeof op.cleanupTimer === "function") { try { op.cleanupTimer(); } catch {} }
          }
          pendingOps = new Map();
          forceState = {
            status: "idle",
            message: "",
            requestId: null,
            operationId: null,
            active: false,
            expiresAt: null
          };
          intervalUnit = "minutes";
          actionStatus = "";
          syncInputsFromConfirmed();
          if (peer && peer.id) {
            readControlRecord(peer);
            const meta = peer.metadata && peer.metadata.orgasmController;
            if (meta) applyPresence(meta);
            if (peer.bonded === true && connectionState === "connected") {
              if (!remoteKnown) actionStatus = "Requesting the Puppet's Orgasm Controller state…";
              requestState(peer);
            } else if (peer.bonded !== true) {
              actionStatus = "Puppet disconnected — last confirmed state is shown; controls are disabled.";
            } else {
              actionStatus = connectionState === "reconnecting"
                ? "Reconnecting to the Puppet — waiting for verified state…"
                : "Puppet disconnected — no changes can be sent.";
            }
          } else {
            actionStatus = "Choose a verified Puppet tether on Dashboard or Tethering.";
          }
          render();
          return;
        }
        selectedBonded = !!(peer && peer.bonded === true);
        connectionState = isConnected(peer);
        if (peer && peer.id) {
          readControlRecord(peer);
          const meta = peer.metadata && peer.metadata.orgasmController;
          if (meta) applyPresence(meta);
        }
        render();
        if (forceSync && peer && peer.bonded === true && connectionState === "connected" && !remoteKnown) {
          requestState(peer);
        }
      }

      function deleteOp(requestId) {
        const op = pendingOps.get(String(requestId));
        if (!op) return null;
        if (typeof op.cleanupTimer === "function") { try { op.cleanupTimer(); } catch {} }
        pendingOps.delete(String(requestId));
        return op;
      }

      function handleConfigResponse(op, message) {
        const kind = message.status;
        if (kind === "queued" || kind === "pending") {
          op.timedOut = false;
          actionStatus = "Saved and queued — waiting for the Puppet to confirm. Delivery retries automatically.";
          renderControls();
          return;
        }
        if (kind === "timeout") {
          op.timedOut = true;
          actionStatus = "Saved and queued — no confirmation yet. The last confirmed state is unchanged; delivery retries automatically.";
          renderControls();
          return;
        }
        deleteOp(message.requestId);
        if (kind !== "ok") {
          actionStatus = "The Puppet could not apply the Orgasm Controller settings: " +
            (message.error && message.error.message ? message.error.message : (kind || "unknown error"));
          renderControls();
          return;
        }
        applySnapshot(message.result);
        actionStatus = "Puppet confirmed: Orgasm Controller settings updated.";
        renderControls();
      }

      function handleGetResponse(op, message) {
        deleteOp(message.requestId);
        if (message.status === "ok") {
          applySnapshot(message.result);
          remoteKnown = true;
          actionStatus = "Received the Puppet's current Orgasm Controller state.";
          renderControls();
          return;
        }
        if (message.status === "timeout" || message.status === "queued" || message.status === "pending") {
          actionStatus = "No confirmation from the Puppet yet. The last confirmed state is unchanged.";
          renderControls();
          return;
        }
        if (message.status === "unsupported") {
          actionStatus = "This Puppet's client does not support the Orgasm Controller yet. Update Puppet Client on the Puppet's account.";
        } else {
          actionStatus = "Could not read the Orgasm Controller state: " +
            (message.error && message.error.message ? message.error.message : (message.status || "unknown error"));
        }
        renderControls();
      }

      function handleForceResponse(op, message) {
        if (message.status === "queued" || message.status === "pending") {
          op.timedOut = false;
          forceState.active = true;
          forceState.status = "awaiting-confirm";
          forceState.message = "Awaiting confirmation from the Puppet…";
          actionStatus = "Forced orgasm request is pending Puppet confirmation.";
          renderControls();
          return;
        }
        if (message.status === "timeout") {
          op.timedOut = true;
          forceState.active = true;
          forceState.status = "awaiting-confirm";
          forceState.message = "No confirmation from the Puppet yet. The request may still be pending; wait for a status update.";
          actionStatus = "Forced orgasm request timed out without a response. Nothing is shown as completed.";
          renderControls();
          return;
        }
        deleteOp(message.requestId);
        if (message.status !== "ok") {
          const code = message.error && message.error.code;
          if (code === "GAME_API_UNAVAILABLE") {
            capabilities = { ...capabilities, forced: false };
          }
          const text = message.error && message.error.message ? message.error.message : (message.status || "unknown error");
          if (code === "BUSY") {
            setForceStatus("busy", text, { operationId: op.operationId });
          } else {
            setForceStatus("failed", text, { operationId: op.operationId });
          }
          actionStatus = "The Puppet rejected the forced orgasm request: " + text;
          renderControls();
          return;
        }
        const result = message.result && typeof message.result === "object" ? message.result : {};
        const resultStatus = typeof result.status === "string" ? result.status : "";
        if (result.requestId) forceState.requestId = String(result.requestId);
        if (result.operationId) forceState.operationId = String(result.operationId);
        if (result.expiresAt !== undefined) {
          const expires = finiteNumber(result.expiresAt);
          forceState.expiresAt = expires === null ? null : Math.round(expires);
        }
        if (resultStatus === "completed" || result.completed === true) {
          setForceStatus("completed", result.message || "The Puppet confirmed the orgasm executed.", {
            requestId: result.requestId, operationId: result.operationId || op.operationId,
            expiresAt: result.expiresAt
          });
          actionStatus = "Puppet confirmed: forced orgasm completed.";
        } else if (resultStatus === "pending-approval") {
          setForceStatus("pending-approval",
            "Waiting for the Puppet to Accept or Deny the orgasm request.",
            { requestId: result.requestId, operationId: result.operationId || op.operationId, expiresAt: result.expiresAt });
          actionStatus = "The Puppet must approve the forced orgasm before it can execute.";
        } else if (resultStatus === "awaiting-puppeteer") {
          setForceStatus("awaiting-puppeteer",
            "The Puppet asks you for permission. Use the permission popup to Accept or Deny.",
            { requestId: result.requestId, operationId: result.operationId || op.operationId, expiresAt: result.expiresAt });
          actionStatus = "Waiting for your decision in the permission popup.";
        } else if (["denied", "expired", "cancelled", "failed", "busy"].includes(resultStatus)) {
          setForceStatus(resultStatus, result.message || "", {
            requestId: result.requestId, operationId: result.operationId || op.operationId, expiresAt: result.expiresAt
          });
          actionStatus = resultStatus === "denied"
            ? "The Puppet denied the orgasm request. Nothing executed."
            : resultStatus === "expired"
              ? "The orgasm request expired without approval. Nothing executed."
              : resultStatus === "cancelled"
                ? "The orgasm request was cancelled."
                : "Forced orgasm failed: " + (result.message || "the Puppet reported an error.");
        } else {
          // The Puppet accepted the command but the final outcome is still pending.
          setForceStatus("awaiting-confirm",
            "Puppet accepted the request — waiting for the final result…",
            { requestId: result.requestId, operationId: result.operationId || op.operationId, expiresAt: result.expiresAt });
          actionStatus = "Forced orgasm request accepted — waiting for the Puppet's final confirmation.";
        }
        renderControls();
      }

      function handleCancelResponse(op, message) {
        if (message.status === "queued" || message.status === "pending") {
          op.timedOut = false;
          actionStatus = "Cancellation is queued — waiting for Puppet confirmation.";
          renderControls();
          return;
        }
        if (message.status === "timeout") {
          op.timedOut = true;
          actionStatus = "No confirmation of cancellation arrived yet. Wait for the Puppet's next status.";
          renderControls();
          return;
        }
        deleteOp(message.requestId);
        if (message.status !== "ok") {
          const text = message.error && message.error.message
            ? message.error.message : (message.status || "unknown error");
          actionStatus = "Could not cancel the orgasm request: " + text;
          renderControls();
          return;
        }
        const result = message.result && typeof message.result === "object" ? message.result : {};
        const nextResult = sanitiseResult(result);
        if (nextResult) {
          lastResult = nextResult;
          applyForceResult(nextResult);
        }
        if (result.status === "cancelled") pendingSummary = null;
        if (!forceState.message) {
          setForceStatus("cancelled", "The orgasm request was cancelled. Nothing executed.", {
            requestId: result.requestId || forceState.requestId,
            operationId: result.operationId || forceState.operationId
          });
        }
        actionStatus = "Puppet confirmed: the orgasm request was cancelled.";
        renderControls();
      }

      const offSelection = context.onSelectionChange(peer => selectPeer(peer, false));
      const offStatus = context.onParticipantStatus(peer => {
        if (destroyed || !peer) return;
        const id = peer.id != null ? String(peer.id) : null;
        if (!id || id !== selectedId) return;
        if (typeof peer.bonded === "boolean") selectedBonded = peer.bonded;
        const nextConnection = isConnected(peer);
        const wasConnected = connectionState === "connected";
        connectionState = nextConnection;
        readControlRecord(peer);
        if (peer.metadata && peer.metadata.orgasmController) {
          applyPresence(peer.metadata.orgasmController);
        } else if (peer.status === "confirmed" || peer.applied === true) {
          // Control snapshot merges may notify with fresh metadata only.
        }
        if (!wasConnected && nextConnection === "connected" && !remoteKnown) {
          requestState(peer);
        }
        render();
      });
      const offResponse = context.onResponse(message => {
        if (destroyed || !message) return;
        if (String(message.from) !== String(selectedId)) return;
        const requestId = message.requestId == null ? "" : String(message.requestId);
        const op = pendingOps.get(requestId);
        if (!op) return;
        const command = String(message.command || "");
        if (op.kind === "config" && command === "orgasmController.set") {
          handleConfigResponse(op, message);
        } else if (op.kind === "get" && command === "orgasmController.get") {
          handleGetResponse(op, message);
        } else if (op.kind === "force" && command === "orgasmController.force") {
          handleForceResponse(op, message);
        } else if (op.kind === "cancel" && command === "orgasmController.cancel") {
          handleCancelResponse(op, message);
        }
      });

      // Local display ticker only. No network message is sent on a tick.
      if (typeof setInterval === "function") {
        statusTicker = setInterval(() => {
          if (destroyed) return;
          renderControls();
        }, 1000);
        if (statusTicker && typeof statusTicker.unref === "function") statusTicker.unref();
      }

      syncInputsFromConfirmed();
      selectPeer(readPeer(), true);

      return () => {
        destroyed = true;
        try { offSelection && offSelection(); } catch {}
        try { offStatus && offStatus(); } catch {}
        try { offResponse && offResponse(); } catch {}
        if (statusTicker !== null && typeof clearInterval === "function") {
          clearInterval(statusTicker);
        }
        statusTicker = null;
        for (const op of pendingOps.values()) {
          if (typeof op.cleanupTimer === "function") { try { op.cleanupTimer(); } catch {} }
        }
        pendingOps.clear();
        try { style.remove(); } catch {}
      };
    }
  });

  console.info("[Puppet Client Orgasm Controller] browser interface control registered.");
})();
