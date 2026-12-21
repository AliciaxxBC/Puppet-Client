/* Puppet Client Orgasm Controller executor: authoritative Puppet-side lock,
 * forced orgasm, automatic timer, and permission-request state machine.
 *
 * Bondage Club integration uses only verified game APIs:
 * - ActivityOrgasmPrepare(C, Bypass) begins an orgasm attempt.
 * - ActivityOrgasmStart(C) actually starts the orgasm after the timer.
 * - ActivityOrgasmStop(C, Progress) stops an active orgasm.
 * - ActivitySetArousal(C, Progress) sets the arousal meter.
 * The lock is enforced locally through Mod SDK hooks; the game has no stored
 * OrgasmLock field. Missing APIs are reported honestly through capabilities.
 */
(() => {
  "use strict";

  const ROOT = window;
  if (!ROOT.PuppetClientPuppetFeatures) {
    console.error("[Puppet Client Orgasm Controller] Puppet composer is unavailable.");
    return;
  }
  const SHARED = ROOT.PuppetClientOrgasmShared;
  if (!SHARED) {
    console.error("[Puppet Client Orgasm Controller] Shared Orgasm Controller model is unavailable.");
    return;
  }

  const CONTROL_ID = SHARED.CONTROL_ID;
  const LAYERS = ROOT.PuppetClientLayers || {};
  const POPUP_Z = Number(LAYERS.POPUP) || 2147483400;
  const HOOK_PRIORITY = 100;
  const MAX_RECENT_RESULTS = 100;
  const FORCED_BYPASS_WINDOW_MS = 25000;

  function clone(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  ROOT.PuppetClientPuppetFeatures.registerModule({
    id: CONTROL_ID,

    register(Puppet) {
      const setTimer = typeof ROOT.setTimeout === "function"
        ? ROOT.setTimeout
        : (typeof setTimeout === "function" ? setTimeout : null);
      const clearTimer = typeof ROOT.clearTimeout === "function"
        ? ROOT.clearTimeout
        : (typeof clearTimeout === "function" ? clearTimeout : null);

      let config = SHARED.sanitiseConfig(SHARED.defaultConfig());
      let timerNextRunAt = null;
      let timerRemainingMs = null;
      let timerHandle = null;
      let timerToken = 0;
      let pendingTimeout = null;
      let pending = null;
      let lastResult = null;
      let activePuppeteerId = null;
      let currentRevision = null;
      let closed = false;
      let forcedPrepareBypass = false;
      let forcedStartBypassUntil = 0;

      const recentResults = new Map();
      const hookRemovers = [];
      const unregisterCommands = [];
      let stopPresence = null;
      let popupEl = null;
      let popupStyleEl = null;
      let popupButtons = [];
      let popupRequestId = null;
      let noticeEl = null;
      let noticeTimer = null;
      let activeRelationshipId = null;

      let capabilities = detectCapabilities();

      try {
        const store = ROOT.PuppetClientAccountStore;
        const record = store && typeof store.getRelationshipRecord === "function"
          ? store.getRelationshipRecord() : null;
        const parent = record && record.parent && record.parent.memberNumber;
        if (parent) activePuppeteerId = String(parent);
      } catch {}

      function detectCapabilities() {
        const modApi = ROOT.PuppetClientModSDK && ROOT.PuppetClientModSDK.api;
        const hookAvailable = !!(modApi && typeof modApi.hookFunction === "function");
        const playerAvailable = !!(ROOT.Player && typeof ROOT.Player === "object");
        const prepareAvailable = typeof ROOT.ActivityOrgasmPrepare === "function";
        const startAvailable = typeof ROOT.ActivityOrgasmStart === "function";
        const setArousalAvailable = typeof ROOT.ActivitySetArousal === "function";
        return {
          lock: !!(hookAvailable && playerAvailable && prepareAvailable && startAvailable),
          forced: !!(playerAvailable && prepareAvailable && setArousalAvailable)
        };
      }

      function updateActivePuppeteer(context) {
        if (context && context.puppeteerId) {
          activePuppeteerId = String(context.puppeteerId);
        }
      }

      function storedPayload() {
        return {
          lockEnabled: config.lockEnabled === true,
          permissionMode: config.permissionMode,
          timer: {
            enabled: config.timer.enabled === true,
            intervalMs: config.timer.intervalMs,
            status: config.timer.status,
            nextRunAt: Number.isFinite(timerNextRunAt) ? timerNextRunAt : null,
            remainingMs: Number.isFinite(timerRemainingMs) ? timerRemainingMs : null
          }
        };
      }

      function writeControlPayload(context, payload) {
        const target = context && context.controlPayload;
        if (!target || typeof target !== "object") return;
        for (const key of Object.keys(target)) delete target[key];
        Object.assign(target, clone(payload));
      }

      function pendingSummary() {
        if (!pending) return null;
        return {
          requestId: pending.requestId,
          operationId: pending.operationId,
          status: pending.status,
          source: pending.source,
          permissionMode: pending.permissionMode,
          createdAt: pending.createdAt,
          expiresAt: pending.expiresAt
        };
      }

      function snapshot() {
        return {
          controlId: CONTROL_ID,
          lockEnabled: config.lockEnabled === true,
          permissionMode: config.permissionMode,
          timer: {
            enabled: config.timer.enabled === true,
            intervalMs: config.timer.intervalMs,
            status: config.timer.status,
            nextRunAt: Number.isFinite(timerNextRunAt) ? timerNextRunAt : null,
            remainingMs: Number.isFinite(timerRemainingMs) ? timerRemainingMs : null
          },
          revision: currentRevision,
          capabilities: { lock: capabilities.lock, forced: capabilities.forced },
          pending: pendingSummary(),
          lastResult: lastResult ? clone(lastResult) : null,
          requestTimeoutMs: SHARED.LIMITS.PERMISSION_TIMEOUT_MS
        };
      }

      function announce() {
        if (!activePuppeteerId || typeof Puppet.announce !== "function") return;
        try {
          Puppet.announce({}, activePuppeteerId);
        } catch (error) {
          console.warn("[Puppet Client Orgasm Controller] Presence announcement failed.", error);
        }
      }

      function rememberResult(result) {
        const copy = clone(result);
        lastResult = copy;
        if (copy && copy.operationId) {
          recentResults.set(copy.operationId, {
            relationshipId: activeRelationshipId || null,
            result: copy
          });
          while (recentResults.size > MAX_RECENT_RESULTS) {
            recentResults.delete(recentResults.keys().next().value);
          }
        }
        return copy;
      }

      function isPlayerCharacter(character) {
        if (!character || typeof character !== "object") return false;
        if (ROOT.Player && character === ROOT.Player) return true;
        if (typeof character.IsPlayer === "function") {
          try { return character.IsPlayer() === true; }
          catch { return false; }
        }
        return false;
      }

      function isOrgasmInProgress() {
        const settings = ROOT.Player && ROOT.Player.ArousalSettings;
        const timer = Number(settings && settings.OrgasmTimer);
        if (!Number.isFinite(timer) || timer <= 0) return false;
        const now = Number.isFinite(Number(ROOT.CurrentTime))
          ? Number(ROOT.CurrentTime) : Date.now();
        return timer > now;
      }

      function executeOrgasmNow() {
        if (!capabilities.forced) {
          return {
            ok: false,
            code: "GAME_API_UNAVAILABLE",
            message: "The Bondage Club orgasm API is unavailable on this client."
          };
        }
        const player = ROOT.Player;
        if (!player || typeof player !== "object") {
          return {
            ok: false,
            code: "GAME_API_UNAVAILABLE",
            message: "The game player object is unavailable on this client."
          };
        }
        if (isOrgasmInProgress()) {
          return {
            ok: false,
            code: "ALREADY_IN_PROGRESS",
            message: "An orgasm is already in progress on the Puppet."
          };
        }
        const wasLocked = config.lockEnabled === true;
        const settings = player.ArousalSettings;
        const beforeTimer = Number(settings && settings.OrgasmTimer) || 0;
        let bypassSet = false;
        try {
          forcedPrepareBypass = true;
          if (wasLocked) {
            forcedStartBypassUntil = Date.now() + FORCED_BYPASS_WINDOW_MS;
            bypassSet = true;
          }
          ROOT.ActivitySetArousal(player, 99);
          try { ROOT.ActivityOrgasmGameResistCount = 496.5; } catch {}
          ROOT.ActivityOrgasmPrepare(player);
          const afterTimer = Number(settings && settings.OrgasmTimer) || 0;
          const started = Number.isFinite(afterTimer) && afterTimer > 0 &&
            afterTimer !== beforeTimer;
          if (!started) {
            if (bypassSet) forcedStartBypassUntil = 0;
            return {
              ok: false,
              code: "ORGASM_NOT_STARTED",
              message: "Bondage Club did not start an orgasm; denial, edging or the current game state blocked it."
            };
          }
          return { ok: true };
        } catch (error) {
          if (bypassSet) forcedStartBypassUntil = 0;
          return {
            ok: false,
            code: "GAME_API_FAILED",
            message: "The game could not trigger the orgasm: " +
              (error && error.message ? error.message : String(error))
          };
        } finally {
          forcedPrepareBypass = false;
        }
      }

      // ---- Puppet-side permission popup -----------------------------------

      function removePopupDom() {
        if (popupEl) {
          try { popupEl.remove(); } catch {}
        }
        if (popupStyleEl) {
          try { popupStyleEl.remove(); } catch {}
        }
        popupEl = null;
        popupStyleEl = null;
        popupButtons = [];
        popupRequestId = null;
      }

      function closePopup() {
        removePopupDom();
      }

      function disablePopupButtons() {
        for (const button of popupButtons) {
          try { button.disabled = true; } catch {}
        }
      }

      function closeNotice() {
        if (noticeTimer !== null && clearTimer) {
          try { clearTimer(noticeTimer); } catch {}
        }
        noticeTimer = null;
        if (noticeEl) {
          try { noticeEl.remove(); } catch {}
        }
        noticeEl = null;
      }

      function showPuppetNotice(message) {
        const text = String(message || "");
        if (!text) return;
        closeNotice();
        const doc = ROOT.document;
        if (!doc || !doc.body || typeof doc.createElement !== "function") return;
        const node = doc.createElement("div");
        node.id = "pc-orgasm-notice";
        node.className = "pc-orgasm-notice";
        node.setAttribute("role", "status");
        node.textContent = text;
        node.style.cssText =
          "position:fixed;left:50%;top:16px;transform:translateX(-50%);" +
          "z-index:" + (POPUP_Z + 2) + ";max-width:min(420px,92vw);box-sizing:border-box;" +
          "background:linear-gradient(180deg,rgba(251,220,233,.06),rgba(251,220,233,0) 46%),radial-gradient(120% 140% at 0% 0%,rgba(194,52,123,.12),transparent 60%),linear-gradient(180deg,#27212d,#18151e);color:#f4eff6;border:1px solid #c05f8c;border-radius:11px;" +
          "padding:10px 14px;box-shadow:0 38px 104px rgba(5,3,10,.82),0 8px 24px rgba(5,3,10,.56),inset 0 1px 0 rgba(251,220,233,.08);" +
          "font:600 12px/1.45 system-ui,sans-serif;";
        doc.body.appendChild(node);
        noticeEl = node;
        if (setTimer) {
          noticeTimer = setTimer(() => {
            noticeTimer = null;
            if (noticeEl === node) {
              try { node.remove(); } catch {}
              noticeEl = null;
            }
          }, 5000);
        }
      }

      function makePopupButton(doc, label, primary, handler) {
        const button = doc.createElement("button");
        button.type = "button";
        button.className = "pc-button" + (primary ? " pc-button--primary" : "");
        button.textContent = label;
        button.style.cssText =
          "appearance:none;border:1px solid " + (primary ? "#a52368" : "#91859b") + ";" +
          "background:" + (primary ? "linear-gradient(180deg,#b83076,#9c2761)" : "linear-gradient(180deg,#211d27,#18151e)") + ";" +
          "color:" + (primary ? "#fffafc" : "#f4eff6") + ";" +
          "font:600 12px/1.2 system-ui,sans-serif;padding:9px 14px;min-height:36px;border-radius:8px;cursor:pointer;box-shadow:" + (primary ? "inset 0 1px 0 rgba(251,220,233,.26),0 6px 18px -4px rgba(126,22,82,.58),0 2px 4px rgba(5,3,10,.35)" : "inset 0 1px 0 rgba(251,220,233,.08),0 1px 2px rgba(5,3,10,.25)") + ";";
        button.style.transition = "background .14s cubic-bezier(.2,.6,.2,1),border-color .14s cubic-bezier(.2,.6,.2,1),color .14s cubic-bezier(.2,.6,.2,1),box-shadow .14s cubic-bezier(.2,.6,.2,1),transform .14s cubic-bezier(.2,.6,.2,1)";
        button.addEventListener("click", handler);
        return button;
      }

      function showPuppetPopup() {
        if (!pending) return;
        removePopupDom();
        const doc = ROOT.document;
        if (!doc || !doc.body || typeof doc.createElement !== "function") return;
        const requestId = pending.requestId;
        const isPuppetAsks = pending.permissionMode === "puppet-asks";

        let stacked = false;
        try {
          const tether = typeof doc.getElementById === "function"
            ? doc.getElementById("pc-tether-popup") : null;
          stacked = !!(tether && tether.hidden !== true);
        } catch {}
        const root = doc.createElement("div");
        root.id = "pc-orgasm-popup";
        root.className = "pc-orgasm-popup pc-orgasm-exec-popup";
        root.setAttribute("role", "dialog");
        root.setAttribute("aria-modal", "false");
        root.setAttribute("aria-label", "Orgasm request");
        root.style.cssText =
          "position:fixed;left:50%;top:" + (stacked ? "calc(50% + 180px)" : "50%") +
          ";transform:translate(-50%,-50%);" +
          "z-index:" + (POPUP_Z + 1) + ";width:min(360px,92vw);box-sizing:border-box;" +
          "max-height:" + (stacked ? "calc(50vh - 150px)" : "88vh") + ";overflow:auto;" +
          "background:linear-gradient(180deg,rgba(251,220,233,.06),rgba(251,220,233,0) 42%),radial-gradient(120% 100% at 50% 0%,rgba(194,52,123,.12),transparent 58%),linear-gradient(180deg,#27212d,#18151e);color:#f4eff6;border:1px solid #c05f8c;border-radius:15px;" +
          "padding:18px;box-shadow:0 38px 104px rgba(5,3,10,.82),0 8px 24px rgba(5,3,10,.56),inset 0 1px 0 rgba(251,220,233,.08);" +
          "font:13px/1.45 system-ui,sans-serif;";

        const kicker = doc.createElement("div");
        kicker.textContent = "ORGASM CONTROLLER";
        kicker.style.cssText =
          "font-size:10.5px;letter-spacing:.1em;font-weight:600;color:#f4aecd;margin-bottom:5px;text-transform:uppercase;";
        const title = doc.createElement("div");
        title.textContent = "Orgasm requested";
        title.style.cssText = "font-size:17.5px;font-weight:700;letter-spacing:-.016em;line-height:1.3;color:#f4eff6;margin-bottom:6px;";
        const message = doc.createElement("p");
        message.textContent = isPuppetAsks
          ? "An orgasm was requested. Ask your Puppeteer for permission, or deny it."
          : "Your Puppeteer requested an orgasm. Accept or deny it.";
        message.style.cssText = "margin:0 0 8px;font-size:12.5px;line-height:1.5;color:#d5ced9;";
        const expiry = doc.createElement("p");
        expiry.textContent = "This request expires in " +
          Math.round(SHARED.LIMITS.PERMISSION_TIMEOUT_MS / 1000) +
          " seconds without an answer.";
        expiry.style.cssText = "margin:0 0 14px;font-size:11.5px;line-height:1.5;color:#afa7b6;";
        const actions = doc.createElement("div");
        actions.style.cssText = "display:flex;gap:8px;flex-wrap:wrap;";

        const guard = () => !closed && pending && pending.requestId === requestId;

        if (isPuppetAsks) {
          const ask = makePopupButton(doc, "Ask Puppeteer", true, () => {
            if (!guard() || pending.status !== "pending-approval") return;
            disablePopupButtons();
            pending.status = "awaiting-puppeteer";
            pending.awaitingPuppeteer = true;
            closePopup();
            announce();
          });
          const deny = makePopupButton(doc, "Deny", false, () => {
            if (!guard()) return;
            disablePopupButtons();
            finishPending("denied", "The Puppet denied the orgasm request.");
          });
          actions.append(ask, deny);
        } else {
          const accept = makePopupButton(doc, "Accept", true, () => {
            if (!guard() || pending.status !== "pending-approval") return;
            disablePopupButtons();
            const exec = executeOrgasmNow();
            finishPending(
              exec.ok ? "completed" : "failed",
              exec.ok ? "Orgasm triggered on the Puppet." : exec.message
            );
          });
          const deny = makePopupButton(doc, "Deny", false, () => {
            if (!guard()) return;
            disablePopupButtons();
            finishPending("denied", "The Puppet denied the orgasm request.");
          });
          actions.append(accept, deny);
        }

        root.append(kicker, title, message, expiry, actions);
        const styleEl = doc.createElement("style");
        styleEl.textContent =
          ".pc-orgasm-exec-popup{animation:pc-orgasm-exec-in 120ms ease-out}" +
          "@keyframes pc-orgasm-exec-in{from{opacity:0}to{opacity:1}}" +
          ".pc-orgasm-exec-popup .pc-button{transition:background .14s cubic-bezier(.2,.6,.2,1),border-color .14s cubic-bezier(.2,.6,.2,1),color .14s cubic-bezier(.2,.6,.2,1),box-shadow .14s cubic-bezier(.2,.6,.2,1),transform .14s cubic-bezier(.2,.6,.2,1)}" +
          ".pc-orgasm-exec-popup .pc-button:hover:not(:disabled){border-color:#91859b!important;background:linear-gradient(180deg,#2a2531,#211d27)!important;box-shadow:inset 0 1px 0 rgba(251,220,233,.10),0 2px 4px rgba(5,3,10,.35)!important}" +
          ".pc-orgasm-exec-popup .pc-button--primary:hover:not(:disabled){border-color:#c83b84!important;background:linear-gradient(180deg,#be357d,#a32b6c)!important;color:#fffafc!important;box-shadow:inset 0 1px 0 rgba(251,220,233,.28),0 8px 20px -4px rgba(126,22,82,.62)!important}" +
          ".pc-orgasm-exec-popup .pc-button:active:not(:disabled){transform:translateY(1px)!important;background:linear-gradient(180deg,#3d3546,#211d27)!important;box-shadow:inset 0 2px 4px rgba(5,3,10,.45)!important}" +
          ".pc-orgasm-exec-popup .pc-button--primary:active:not(:disabled){border-color:#79194f!important;background:linear-gradient(180deg,#9c2761,#79194f)!important;box-shadow:inset 0 2px 4px rgba(5,3,10,.45)!important}" +
          ".pc-orgasm-exec-popup .pc-button:disabled{opacity:1!important;cursor:not-allowed!important;background:#18151e!important;border-color:#3a3242!important;color:#8b8292!important;box-shadow:none!important}" +
          "@media(prefers-reduced-motion:reduce){.pc-orgasm-exec-popup{animation:none}.pc-orgasm-exec-popup .pc-button{transition:none!important}.pc-orgasm-exec-popup .pc-button:active:not(:disabled){transform:none!important}}" +
          "@media(forced-colors:active){.pc-orgasm-exec-popup .pc-button:focus-visible{outline:2px solid Highlight!important;outline-offset:2px!important;box-shadow:none!important}}";
        const styleHost = doc.head || doc.documentElement || doc.body;
        if (styleHost) {
          styleHost.appendChild(styleEl);
          popupStyleEl = styleEl;
        }
        doc.body.appendChild(root);
        popupEl = root;
        popupRequestId = requestId;
        popupButtons = [...actions.children];
      }

      // ---- Pending request lifecycle --------------------------------------

      function clearPendingTimeout() {
        if (pendingTimeout !== null && clearTimer) {
          try { clearTimer(pendingTimeout); } catch {}
        }
        pendingTimeout = null;
      }

      function schedulePendingExpiry(requestId) {
        clearPendingTimeout();
        if (!setTimer) return;
        pendingTimeout = setTimer(() => {
          pendingTimeout = null;
          if (!pending || pending.requestId !== requestId) return;
          finishPending("expired", "The orgasm request expired before approval.");
        }, SHARED.LIMITS.PERMISSION_TIMEOUT_MS);
      }

      function finishPending(status, message) {
        if (!pending) return null;
        const request = pending;
        pending = null;
        clearPendingTimeout();
        closePopup();
        const result = rememberResult({
          requestId: request.requestId,
          operationId: request.operationId,
          source: request.source,
          status,
          at: Date.now(),
          message: message || status
        });
        if (request.permissionMode === "puppet-asks" &&
            (request.awaitingPuppeteer === true || status === "cancelled")) {
          let noticeText;
          if (status === "completed") {
            noticeText = "Your Puppeteer approved. The orgasm was triggered.";
          } else if (status === "denied") {
            noticeText = "Your Puppeteer denied the orgasm request.";
          } else if (status === "expired") {
            noticeText = "No decision arrived from your Puppeteer. The request expired.";
          } else if (status === "cancelled") {
            noticeText = "The orgasm request was cancelled.";
          } else if (status === "failed") {
            noticeText = "Your Puppeteer approved, but the orgasm could not be started: " +
              (message || "the game refused it.");
          } else {
            noticeText = message || "The orgasm request finished.";
          }
          showPuppetNotice(noticeText);
        }
        announce();
        return clone(result);
      }

      function newRequestId() {
        let id = SHARED.createRequestId();
        let guard = 0;
        while ((pending && pending.requestId === id) && guard < 10) {
          id = SHARED.createRequestId();
          guard += 1;
        }
        return id;
      }

      function beginRequest(requestId, operationId, source) {
        if (pending) return { busy: true };
        const mode = config.permissionMode;
        if (mode === "none") {
          const exec = executeOrgasmNow();
          const result = rememberResult({
            requestId,
            operationId,
            source,
            status: exec.ok ? "completed" : "failed",
            at: Date.now(),
            message: exec.ok ? "Orgasm triggered on the Puppet." : exec.message
          });
          announce();
          return clone(result);
        }
        pending = {
          requestId,
          operationId,
          source,
          permissionMode: mode,
          status: "pending-approval",
          awaitingPuppeteer: false,
          createdAt: Date.now(),
          expiresAt: Date.now() + SHARED.LIMITS.PERMISSION_TIMEOUT_MS,
          puppeteerId: activePuppeteerId
        };
        schedulePendingExpiry(requestId);
        showPuppetPopup();
        announce();
        return clone(pendingSummary());
      }

      // ---- Authoritative timer --------------------------------------------

      function clearTimerSchedule() {
        timerToken += 1;
        if (timerHandle !== null && clearTimer) {
          try { clearTimer(timerHandle); } catch {}
        }
        timerHandle = null;
      }

      function scheduleTimer() {
        clearTimerSchedule();
        if (closed || !setTimer) return;
        if (!config.timer.enabled || config.timer.status !== "running" ||
            !Number.isFinite(timerNextRunAt)) return;
        const token = timerToken;
        const delay = Math.max(0, timerNextRunAt - Date.now());
        timerHandle = setTimer(() => onTimerFired(token), delay);
      }

      function onTimerFired(token) {
        timerHandle = null;
        if (closed || token !== timerToken) return;
        if (!config.timer.enabled || config.timer.status !== "running") return;
        const now = Date.now();
        const interval = config.timer.intervalMs;
        let due = Number.isFinite(timerNextRunAt) ? timerNextRunAt : now;
        let next = due + interval;
        while (next <= now) next += interval;
        timerNextRunAt = next;
        timerRemainingMs = null;

        if (!pending) {
          const requestId = newRequestId();
          beginRequest(requestId, "timer-" + requestId, "timer");
        }
        announce();
        scheduleTimer();
      }

      function computeTimerTransition(previous, next, restore, nextRuntime) {
        const now = Date.now();
        const interval = next.intervalMs;
        if (!next.enabled || next.status === "stopped") {
          return { status: "stopped", nextRunAt: null, remainingMs: null };
        }
        if (next.status === "paused") {
          let remaining;
          if (restore && Number.isFinite(nextRuntime.remainingMs)) {
            remaining = nextRuntime.remainingMs;
          } else if (previous.enabled && previous.status === "paused" &&
                     previous.intervalMs === interval &&
                     Number.isFinite(previous.remainingMs)) {
            remaining = previous.remainingMs;
          } else if (previous.enabled && previous.status === "running" &&
                     Number.isFinite(previous.nextRunAt)) {
            remaining = Math.max(0, previous.nextRunAt - now);
          } else {
            remaining = interval;
          }
          remaining = Math.max(0, Math.min(interval, Math.round(remaining)));
          return { status: "paused", nextRunAt: null, remainingMs: remaining };
        }
        // Running.
        if (restore) {
          let due = Number.isFinite(nextRuntime.nextRunAt)
            ? nextRuntime.nextRunAt : null;
          if (due === null) {
            const savedRemaining = Number.isFinite(nextRuntime.remainingMs)
              ? nextRuntime.remainingMs : interval;
            due = now + Math.max(0, Math.min(interval, savedRemaining));
          }
          if (due <= now) {
            const missed = Math.floor((now - due) / interval) + 1;
            due += missed * interval;
          }
          return { status: "running", nextRunAt: due, remainingMs: null };
        }
        let due;
        if (previous.enabled && previous.status === "running" &&
            previous.intervalMs === interval &&
            Number.isFinite(previous.nextRunAt)) {
          due = previous.nextRunAt;
          if (due <= now) {
            const missed = Math.floor((now - due) / interval) + 1;
            due += missed * interval;
          }
        } else if (previous.enabled && previous.status === "paused" &&
                   previous.intervalMs === interval &&
                   Number.isFinite(previous.remainingMs)) {
          due = now + Math.max(0, previous.remainingMs);
        } else {
          due = now + interval;
        }
        return { status: "running", nextRunAt: due, remainingMs: null };
      }

      function relationshipError(code, message) {
        const error = new Error(message);
        error.code = code;
        return error;
      }

      function reject(context, code, message) {
        if (context && typeof context.respond === "function") {
          context.respond("error", null, { code, message });
          return null;
        }
        throw relationshipError(code, message);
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
        const relation = Controls.imposedRelationshipFor(
          store,
          actorRaw,
          store.memberNumber
        );
        if (!relation.ok) {
          const messages = {
            NOT_TETHERED: "Only the verified Puppeteer of an active tether can use the Orgasm Controller.",
            WRONG_PUPPET: "This Orgasm Controller command targets another Puppet account.",
            SEALED: "Puppeteer controls are sealed on this account.",
            DOM_BLOCKED: "The Dom Client is blocked on this account.",
            INVALID_RELATIONSHIP: "The saved tether has no valid relationship identifier."
          };
          return {
            ok: false,
            code: relation.code || "NOT_TETHERED",
            message: messages[relation.code] || "The tether is not valid for the Orgasm Controller."
          };
        }
        return { ok: true, relationshipId: relation.relationshipId };
      }

      // ---- Game hooks -----------------------------------------------------

      function addHook(path, callback) {
        const modApi = ROOT.PuppetClientModSDK && ROOT.PuppetClientModSDK.api;
        const remove = modApi.hookFunction(path, HOOK_PRIORITY, callback);
        if (typeof remove !== "function") {
          throw new Error("The hook for " + path + " did not return a cleanup function.");
        }
        hookRemovers.push(remove);
      }

      function installHooks() {
        if (!capabilities.lock) return;
        try {
          addHook("ActivityOrgasmPrepare", (args, next) => {
            if (closed) return next(args);
            const character = args && args[0];
            if (!isPlayerCharacter(character)) return next(args);
            if (config.lockEnabled === true && !forcedPrepareBypass) {
              try {
                if (character.ArousalSettings) character.ArousalSettings.Progress = 95;
              } catch {}
              return;
            }
            return next(args);
          });
          addHook("ActivityOrgasmStart", (args, next) => {
            if (closed) return next(args);
            const character = args && args[0];
            if (!isPlayerCharacter(character)) return next(args);
            if (config.lockEnabled === true) {
              if (forcedStartBypassUntil && Date.now() <= forcedStartBypassUntil) {
                forcedStartBypassUntil = 0;
              } else {
                try {
                  if (typeof ROOT.ActivityOrgasmStop === "function") {
                    ROOT.ActivityOrgasmStop(character, 95);
                  } else if (character.ArousalSettings) {
                    character.ArousalSettings.OrgasmTimer = 0;
                    character.ArousalSettings.OrgasmStage = 0;
                    character.ArousalSettings.Progress = 95;
                  }
                } catch (error) {
                  console.warn("[Puppet Client Orgasm Controller] Could not stop locked orgasm.", error);
                }
                return;
              }
            }
            return next(args);
          });
        } catch (error) {
          console.warn("[Puppet Client Orgasm Controller] Game hooks could not be installed; Orgasm Lock is unavailable.", error);
          for (let index = hookRemovers.length - 1; index >= 0; index -= 1) {
            try { hookRemovers[index](); } catch {}
          }
          hookRemovers.length = 0;
          capabilities = { ...capabilities, lock: false };
        }
      }

      // ---- Commands -------------------------------------------------------

      function onSet(payload, context) {
        updateActivePuppeteer(context);
        const restoreMode = !!(context && context.isRestore);
        let nextConfig;
        if (restoreMode) {
          nextConfig = SHARED.sanitiseConfig(payload);
        } else {
          const checked = SHARED.validateConfig(payload);
          if (!checked.ok) {
            throw new RangeError(checked.errors[0] || "Orgasm Controller settings are invalid.");
          }
          nextConfig = checked.config;
        }
        if (nextConfig.lockEnabled && !capabilities.lock) {
          throw new Error("Orgasm Lock cannot be enforced because the Bondage Club orgasm API is unavailable on this client.");
        }
        if (nextConfig.timer.enabled && !capabilities.forced) {
          throw new Error("Automatic Orgasm Timer cannot run because the Bondage Club orgasm API is unavailable on this client.");
        }

        const andRuntimeNext = restoreMode
          ? {
              nextRunAt: nextConfig.timer.nextRunAt,
              remainingMs: nextConfig.timer.remainingMs
            }
          : { nextRunAt: null, remainingMs: null };
        const previous = {
          enabled: config.timer.enabled === true,
          status: config.timer.status,
          intervalMs: config.timer.intervalMs,
          nextRunAt: timerNextRunAt,
          remainingMs: timerRemainingMs
        };
        const transition = computeTimerTransition(
          previous,
          nextConfig.timer,
          restoreMode,
          andRuntimeNext
        );

        config = {
          lockEnabled: nextConfig.lockEnabled === true,
          permissionMode: nextConfig.permissionMode,
          timer: {
            enabled: nextConfig.timer.enabled === true,
            intervalMs: nextConfig.timer.intervalMs,
            status: transition.status
          }
        };
        timerNextRunAt = transition.nextRunAt;
        timerRemainingMs = transition.remainingMs;
        if (context && context.controlRevision !== undefined &&
            context.controlRevision !== null) {
          currentRevision = context.controlRevision;
        }
        const timerPendingCancel = !restoreMode && !!pending &&
          pending.source === "timer" &&
          (config.timer.enabled !== true || config.timer.status !== "running" ||
            config.timer.intervalMs !== previous.intervalMs);
        if (restoreMode) {
          pending = null;
          lastResult = null;
          recentResults.clear();
          clearPendingTimeout();
          closePopup();
          closeNotice();
        }
        writeControlPayload(context, storedPayload());
        scheduleTimer();
        if (timerPendingCancel) {
          finishPending("cancelled", "The automatic timer changed before the request was approved.");
        } else {
          announce();
        }
        return snapshot();
      }

      function onClear(payload, context) {
        updateActivePuppeteer(context);
        if (pending) finishPending("cancelled", "The orgasm request was cancelled.");
        clearPendingTimeout();
        closePopup();
        clearTimerSchedule();
        config = SHARED.sanitiseConfig(SHARED.defaultConfig());
        timerNextRunAt = null;
        timerRemainingMs = null;
        forcedPrepareBypass = false;
        forcedStartBypassUntil = 0;
        lastResult = null;
        recentResults.clear();
        closeNotice();
        currentRevision = null;
        writeControlPayload(context, storedPayload());
        return snapshot();
      }

      function onForce(payload, context) {
        updateActivePuppeteer(context);
        const relation = checkRelationship(context, context && context.puppeteerId);
        if (!relation.ok) return reject(context, relation.code, relation.message);
        activeRelationshipId = relation.relationshipId;
        const checked = SHARED.validateForcePayload(payload);
        if (!checked.ok) return reject(context, "INVALID_PAYLOAD", checked.errors[0]);
        const operationId = checked.payload.operationId;

        if (pending && pending.operationId === operationId) {
          return { ...pendingSummary(), duplicate: true };
        }
        const cached = recentResults.get(operationId);
        if (cached && cached.relationshipId === activeRelationshipId) {
          return { ...clone(cached.result), duplicate: true };
        }
        if (cached) recentResults.delete(operationId);
        if (!capabilities.forced) {
          return reject(
            context,
            "GAME_API_UNAVAILABLE",
            "The Bondage Club orgasm API is unavailable on this client; the request was not executed."
          );
        }
        if (pending) {
          return reject(context, "BUSY", "Another orgasm request is already awaiting a decision.");
        }
        const requestId = newRequestId();
        return beginRequest(requestId, operationId, "manual");
      }

      function onDecide(payload, context) {
        updateActivePuppeteer(context);
        const relation = checkRelationship(context, context && context.puppeteerId);
        if (!relation.ok) return reject(context, relation.code, relation.message);
        activeRelationshipId = relation.relationshipId;
        const checked = SHARED.validateDecisionPayload(payload);
        if (!checked.ok) return reject(context, "INVALID_PAYLOAD", checked.errors[0]);
        const requestId = checked.payload.requestId;
        const decision = checked.payload.decision;
        if (!pending || pending.requestId !== requestId) {
          return reject(context, "STALE_REQUEST", "This orgasm request is no longer pending.");
        }
        if (Date.now() >= pending.expiresAt) {
          finishPending("expired", "The orgasm request expired before approval.");
          return reject(context, "STALE_REQUEST", "The orgasm request expired before a decision.");
        }
        if (pending.status !== "awaiting-puppeteer") {
          return reject(context, "INVALID_STATE", "This orgasm request is not waiting for the Puppeteer.");
        }
        disablePopupButtons();
        if (decision === "deny") {
          return finishPending("denied", "The Puppeteer denied the orgasm request.");
        }
        const exec = executeOrgasmNow();
        return finishPending(
          exec.ok ? "completed" : "failed",
          exec.ok ? "Orgasm triggered on the Puppet." : exec.message
        );
      }

      function onCancel(payload, context) {
        updateActivePuppeteer(context);
        const relation = checkRelationship(context, context && context.puppeteerId);
        if (!relation.ok) return reject(context, relation.code, relation.message);
        activeRelationshipId = relation.relationshipId;
        const checked = SHARED.validateCancelPayload(payload);
        if (!checked.ok) return reject(context, "INVALID_PAYLOAD", checked.errors[0]);
        const requestId = checked.payload.requestId;
        if (!pending || pending.requestId !== requestId) {
          return reject(context, "STALE_REQUEST", "This orgasm request is no longer pending.");
        }
        if (Date.now() >= pending.expiresAt) {
          finishPending("expired", "The orgasm request expired before cancellation.");
          return reject(context, "STALE_REQUEST", "The orgasm request already expired.");
        }
        return finishPending("cancelled", "The Puppeteer cancelled the orgasm request.");
      }

      try {
        installHooks();
        unregisterCommands.push(Puppet.registerCommand("orgasmController.set", onSet, {
          controlId: CONTROL_ID,
          action: "set",
          defaultPayload: SHARED.defaultConfig()
        }));
        unregisterCommands.push(Puppet.registerCommand("orgasmController.clear", onClear, {
          controlId: CONTROL_ID,
          action: "clear"
        }));
        unregisterCommands.push(Puppet.registerCommand("orgasmController.get", () => snapshot(), {
          controlId: CONTROL_ID,
          action: "get"
        }));
        unregisterCommands.push(Puppet.registerCommand("orgasmController.force", onForce, {}));
        unregisterCommands.push(Puppet.registerCommand("orgasmController.decide", onDecide, {}));
        unregisterCommands.push(Puppet.registerCommand("orgasmController.cancel", onCancel, {}));
        if (typeof Puppet.registerPresenceProvider === "function") {
          stopPresence = Puppet.registerPresenceProvider(() => ({
            orgasmController: snapshot()
          }));
        }
      } catch (error) {
        cleanup();
        throw error;
      }

      function cleanup() {
        if (closed) return;
        closed = true;
        clearTimerSchedule();
        clearPendingTimeout();
        closePopup();
        closeNotice();
        pending = null;
        forcedPrepareBypass = false;
        forcedStartBypassUntil = 0;
        for (let index = hookRemovers.length - 1; index >= 0; index -= 1) {
          try { hookRemovers[index](); }
          catch (error) {
            console.warn("[Puppet Client Orgasm Controller] Hook cleanup failed:", error);
          }
        }
        hookRemovers.length = 0;
        try { stopPresence?.(); } catch {}
        stopPresence = null;
        for (let index = unregisterCommands.length - 1; index >= 0; index -= 1) {
          try { unregisterCommands[index]?.(); }
          catch (error) {
            console.warn("[Puppet Client Orgasm Controller] Command cleanup failed:", error);
          }
        }
        unregisterCommands.length = 0;
      }

      return cleanup;
    }
  });

  console.info("[Puppet Client Orgasm Controller] Puppet executor registered.");
})();
