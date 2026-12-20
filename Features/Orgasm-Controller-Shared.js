/* Puppet Client Orgasm Controller shared model: configuration validation,
 * permission request validation, timer formatting and unique request IDs.
 * Pure helpers only: no DOM, network, timers or game globals.
 */
(() => {
  "use strict";

  const ROOT = typeof window !== "undefined" ? window : globalThis;
  const CONTROL_ID = "orgasm-controller";
  const PERMISSION_MODES = Object.freeze(["none", "ask-puppet", "puppet-asks"]);
  const TIMER_STATUSES = Object.freeze(["stopped", "running", "paused"]);
  const LIMITS = Object.freeze({
    MIN_INTERVAL_MS: 1000,
    MAX_INTERVAL_MS: 24 * 60 * 60 * 1000,
    DEFAULT_INTERVAL_MS: 5 * 60 * 1000,
    PERMISSION_TIMEOUT_MS: 30 * 1000
  });
  const OPERATION_ID_PATTERN = /^[A-Za-z0-9._:-]{1,160}$/;
  const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,120}$/;

  function isObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }

  function clone(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  function defaultConfig() {
    return {
      lockEnabled: false,
      permissionMode: "none",
      timer: {
        enabled: false,
        intervalMs: LIMITS.DEFAULT_INTERVAL_MS,
        status: "stopped"
      }
    };
  }

  function validInterval(value) {
    return typeof value === "number" && Number.isFinite(value) &&
      Number.isInteger(value) &&
      value >= LIMITS.MIN_INTERVAL_MS && value <= LIMITS.MAX_INTERVAL_MS;
  }

  // Strict validation for configuration sent by the Puppeteer. Runtime-only
  // timer fields (nextRunAt, remainingMs) are owned by the Puppet and are not
  // accepted as input here.
  function validateConfig(input) {
    if (!isObject(input)) {
      return { ok: false, errors: ["Orgasm Controller settings must be an object."], config: null };
    }
    const errors = [];
    const config = defaultConfig();

    if (input.lockEnabled !== undefined) {
      if (typeof input.lockEnabled !== "boolean") {
        errors.push("Orgasm Lock must be on or off.");
      } else {
        config.lockEnabled = input.lockEnabled;
      }
    }

    if (input.permissionMode !== undefined) {
      if (typeof input.permissionMode !== "string" ||
          !PERMISSION_MODES.includes(input.permissionMode)) {
        errors.push("Permission mode must be none, ask-puppet or puppet-asks.");
      } else {
        config.permissionMode = input.permissionMode;
      }
    }

    if (input.timer !== undefined) {
      if (!isObject(input.timer)) {
        errors.push("Timer settings must be an object.");
      } else {
        const timer = input.timer;
        if (timer.enabled !== undefined) {
          if (typeof timer.enabled !== "boolean") {
            errors.push("Automatic timer enabled must be true or false.");
          } else {
            config.timer.enabled = timer.enabled;
          }
        }
        if (timer.intervalMs !== undefined) {
          if (!validInterval(timer.intervalMs)) {
            errors.push("Timer interval must be a whole number of milliseconds between " +
              LIMITS.MIN_INTERVAL_MS + " and " + LIMITS.MAX_INTERVAL_MS + ".");
          } else {
            config.timer.intervalMs = timer.intervalMs;
          }
        }
        if (timer.status !== undefined) {
          if (typeof timer.status !== "string" ||
              !TIMER_STATUSES.includes(timer.status)) {
            errors.push("Timer status must be stopped, running or paused.");
          } else {
            config.timer.status = timer.status;
          }
        }
        if (!config.timer.enabled && config.timer.status !== "stopped") {
          errors.push("A disabled timer must be stopped.");
        }
      }
    }

    if (errors.length) return { ok: false, errors, config: null };
    return { ok: true, errors: [], config };
  }

  // Lenient read for stored records and restart restore. Invalid scalar fields
  // fall back to safe defaults; valid runtime timer fields are preserved.
  function sanitiseConfig(input) {
    const base = defaultConfig();
    const config = {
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
    if (!isObject(input)) return config;

    if (typeof input.lockEnabled === "boolean") config.lockEnabled = input.lockEnabled;
    if (typeof input.permissionMode === "string" &&
        PERMISSION_MODES.includes(input.permissionMode)) {
      config.permissionMode = input.permissionMode;
    }

    if (isObject(input.timer)) {
      const timer = input.timer;
      if (typeof timer.enabled === "boolean") config.timer.enabled = timer.enabled;
      if (typeof timer.intervalMs === "number" && Number.isFinite(timer.intervalMs)) {
        config.timer.intervalMs = Math.max(
          LIMITS.MIN_INTERVAL_MS,
          Math.min(LIMITS.MAX_INTERVAL_MS, Math.round(timer.intervalMs))
        );
      }
      if (typeof timer.status === "string" &&
          TIMER_STATUSES.includes(timer.status)) {
        config.timer.status = timer.status;
      }
      if (!config.timer.enabled) config.timer.status = "stopped";
      if (typeof timer.nextRunAt === "number" && Number.isFinite(timer.nextRunAt) &&
          timer.nextRunAt > 0) {
        config.timer.nextRunAt = Math.round(timer.nextRunAt);
      }
      if (typeof timer.remainingMs === "number" && Number.isFinite(timer.remainingMs) &&
          timer.remainingMs >= 0) {
        config.timer.remainingMs = Math.max(
          0,
          Math.min(config.timer.intervalMs, Math.round(timer.remainingMs))
        );
      }
    }
    if (!config.timer.enabled) config.timer.status = "stopped";
    return config;
  }

  function validateForcePayload(input) {
    if (!isObject(input)) {
      return { ok: false, errors: ["Forced Orgasm payload must be an object."], payload: null };
    }
    if (typeof input.operationId !== "string" ||
        !OPERATION_ID_PATTERN.test(input.operationId)) {
      return {
        ok: false,
        errors: ["A valid Forced Orgasm operation ID is required."],
        payload: null
      };
    }
    return { ok: true, errors: [], payload: { operationId: input.operationId } };
  }

  function validateDecisionPayload(input) {
    if (!isObject(input)) {
      return { ok: false, errors: ["Permission decision payload must be an object."], payload: null };
    }
    const errors = [];
    if (typeof input.requestId !== "string" ||
        !REQUEST_ID_PATTERN.test(input.requestId)) {
      errors.push("A valid permission request ID is required.");
    }
    if (input.decision !== "accept" && input.decision !== "deny") {
      errors.push("Decision must be accept or deny.");
    }
    if (errors.length) return { ok: false, errors, payload: null };
    return {
      ok: true,
      errors: [],
      payload: { requestId: input.requestId, decision: input.decision }
    };
  }

  function validateCancelPayload(input) {
    if (!isObject(input)) {
      return { ok: false, errors: ["Cancellation payload must be an object."], payload: null };
    }
    if (typeof input.requestId !== "string" ||
        !REQUEST_ID_PATTERN.test(input.requestId)) {
      return {
        ok: false,
        errors: ["A valid permission request ID is required."],
        payload: null
      };
    }
    return { ok: true, errors: [], payload: { requestId: input.requestId } };
  }

  function createRequestId() {
    return "or-" + Date.now().toString(36) + "-" +
      Math.random().toString(36).slice(2, 10);
  }

  function formatRemaining(remainingMs) {
    const value = Number.isFinite(remainingMs) ? remainingMs : 0;
    const totalSeconds = Math.max(0, Math.ceil(value / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    const pad = number => String(number).padStart(2, "0");
    return hours > 0
      ? hours + ":" + pad(minutes) + ":" + pad(seconds)
      : pad(minutes) + ":" + pad(seconds);
  }

  ROOT.PuppetClientOrgasmShared = Object.freeze({
    CONTROL_ID,
    PERMISSION_MODES,
    TIMER_STATUSES,
    LIMITS,
    OPERATION_ID_PATTERN,
    REQUEST_ID_PATTERN,
    clone,
    defaultConfig,
    validateConfig,
    sanitiseConfig,
    validateForcePayload,
    validateDecisionPayload,
    validateCancelPayload,
    createRequestId,
    formatRemaining
  });
  console.info("[Puppet Client Orgasm Controller] Shared model ready.");
})();
