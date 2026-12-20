/* Puppet Client shared control-state API.
 * One versioned schema for every imposed control. Executors register commands
 * through Puppet-Core; this module classifies them, builds validated records
 * and exposes a single facade for future controls.
 */
(() => {
  "use strict";
  const ROOT = window;
  const SCHEMA_VERSION = 1;
  const VALID_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
  const VALID_RELATIONSHIP = /^[A-Za-z0-9._:-]{1,200}$/;
  const MAX_PAYLOAD_CHARS = 16000;
  const ALIASES = {
    textOverlay: "text-overlay",
    "textOverlay.watermark": "text-overlay-watermark",
    orgasmController: "orgasm-controller",
    positionController: "position-controller"
  };
  const COMMAND_ALIASES = {
    "text-overlay": "textOverlay",
    "text-overlay-watermark": "textOverlay.watermark",
    "orgasm-controller": "orgasmController",
    "position-controller": "positionController"
  };
  let runtime = null;

  function validMember(value) {
    const n = Number(value);
    return Number.isSafeInteger(n) && n > 0 ? String(n) : null;
  }

  function canonicalControlId(value) {
    const raw = String(value || "");
    return ALIASES[raw] || raw;
  }

  function commandForControl(controlId, action = "set") {
    const id = canonicalControlId(controlId);
    const verb = ["set", "clear", "get"].includes(action) ? action : "set";
    if (!VALID_ID.test(id)) return null;
    return (COMMAND_ALIASES[id] || id) + "." + verb;
  }

  function classifyCommand(command, metadata = {}) {
    const name = typeof command === "string" ? command : "";
    if (!name) return null;
    let action = metadata && typeof metadata.action === "string" ? metadata.action : null;
    if (!action) {
      if (name.endsWith(".set")) action = "set";
      else if (name.endsWith(".clear")) action = "clear";
      else if (name.endsWith(".get")) action = "get";
      else return null;
    }
    if (!["set", "clear", "get"].includes(action)) return null;
    let controlId = metadata && metadata.controlId
      ? canonicalControlId(metadata.controlId)
      : canonicalControlId(name.replace(/\.(set|clear|get)$/i, ""));
    if (!VALID_ID.test(controlId)) return null;
    return Object.freeze({ controlId, action, command: name, persistent: action !== "get" });
  }

  function clone(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  function createRecord(input = {}) {
    const controlId = canonicalControlId(input.controlId);
    const puppetAccountId = validMember(input.puppetAccountId);
    const puppeteerAccountId = validMember(input.puppeteerAccountId);
    const relationshipId = String(input.relationshipId || "");
    const revision = Number(input.revision);
    const updatedAt = Number(input.updatedAt);
    const updatedBy = validMember(input.updatedBy || input.puppeteerAccountId);
    const payload = input.payload === undefined ? {} : clone(input.payload);
    if (!VALID_ID.test(controlId)) throw new TypeError("Invalid control identifier.");
    if (!puppetAccountId || !puppeteerAccountId || puppetAccountId === puppeteerAccountId) {
      throw new TypeError("Control records require distinct Puppet and Puppeteer accounts.");
    }
    if (!VALID_RELATIONSHIP.test(relationshipId)) {
      throw new TypeError("Control records require a valid relationship identifier.");
    }
    if (!Number.isSafeInteger(revision) || revision < 0) {
      throw new TypeError("Control revision must be a non-negative integer.");
    }
    if (!Number.isFinite(updatedAt) || !updatedBy) {
      throw new TypeError("Control record requires an update time and actor.");
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new TypeError("Control payload must be a plain object.");
    }
    if (JSON.stringify(payload).length > MAX_PAYLOAD_CHARS) {
      throw new RangeError("Control payload exceeds the safe storage size.");
    }
    const status = ["pending", "confirmed", "failed", "active", "disabled", "unapplied"].includes(input.status)
      ? input.status : "pending";
    const source = ["puppeteer", "restore", "migration"].includes(input.source)
      ? input.source : "puppeteer";
    return Object.freeze({
      schemaVersion: SCHEMA_VERSION,
      controlId,
      enabled: input.enabled === true,
      puppetAccountId,
      puppeteerAccountId,
      relationshipId,
      revision,
      updatedAt,
      updatedBy,
      source,
      status,
      payload,
      applied: input.applied === true,
      appliedAt: Number.isFinite(input.appliedAt) ? input.appliedAt : null,
      lastError: typeof input.lastError === "string" ? input.lastError.slice(0, 240) : null,
      operationId: typeof input.operationId === "string" && input.operationId
        ? input.operationId.slice(0, 200) : null
    });
  }

  // Sub-side relationship ownership from the persisted, reconciled record.
  function imposedRelationshipFor(store, puppeteerId, puppetId) {
    const puppeteer = validMember(puppeteerId);
    const own = store && typeof store.memberNumber === "string" ? validMember(store.memberNumber) : null;
    if (!store || !puppeteer || !own) return { ok: false, code: "STORAGE_UNAVAILABLE" };
    if (puppetId != null && validMember(puppetId) !== own) return { ok: false, code: "WRONG_PUPPET" };
    const record = store.getRelationshipRecord();
    if (!record || !record.parent || validMember(record.parent.memberNumber) !== puppeteer) {
      return { ok: false, code: "NOT_TETHERED" };
    }
    const relationshipId = String(record.parent.bondId || "");
    if (!VALID_RELATIONSHIP.test(relationshipId)) {
      return { ok: false, code: "INVALID_RELATIONSHIP" };
    }
    if (record.seal) return { ok: false, code: "SEALED" };
    if (record.domBlocked) return { ok: false, code: "DOM_BLOCKED" };
    return { ok: true, relationshipId, puppetAccountId: own, puppeteerAccountId: puppeteer };
  }

  // Puppeteer-side relationship ownership for a requested control record.
  function requestedRelationshipFor(store, puppetId) {
    const puppet = validMember(puppetId);
    const own = store && typeof store.memberNumber === "string" ? validMember(store.memberNumber) : null;
    if (!store || !puppet || !own) return { ok: false, code: "STORAGE_UNAVAILABLE" };
    const record = store.getRelationshipRecord();
    const child = (record && Array.isArray(record.children) ? record.children : [])
      .find(item => validMember(item && item.memberNumber) === puppet);
    if (!child) return { ok: false, code: "NOT_TETHERED" };
    const relationshipId = String(child.bondId || "");
    if (!VALID_RELATIONSHIP.test(relationshipId)) {
      return { ok: false, code: "INVALID_RELATIONSHIP" };
    }
    return { ok: true, relationshipId, puppetAccountId: puppet, puppeteerAccountId: own };
  }

  function effectiveEnabled(controlId, payload, action) {
    if (action === "clear") return false;
    const data = payload && typeof payload === "object" ? payload : {};
    if (controlId === "luck") return data.enabled === true;
    if (controlId === "blindness") return data.blurEnabled === true || data.blackoutEnabled === true;
    if (controlId === "sedate") {
      return data.blockSelfEscape === true || data.blockTyingOthers === true ||
        data.blockCommunication === true;
    }
    if (controlId === "text-overlay") {
      return data.enabled === true ||
        (Array.isArray(data.overlays) && data.overlays.some(item => item && item.enabled === true));
    }
    if (controlId === "text-overlay-watermark") {
      return data.enabled === true;
    }
    if (controlId === "orgasm-controller") {
      return data.lockEnabled === true ||
        (!!data.timer && data.timer.enabled === true) ||
        (typeof data.permissionMode === "string" && data.permissionMode !== "none");
    }
    if (controlId === "position-controller") return data.lockEnabled === true;
    return action === "set";
  }

  function statusLabel(record) {
    if (!record) return "Not set";
    if (record.status === "pending") return "Pending delivery";
    if (record.status === "confirmed") return record.enabled ? "Saved and confirmed" : "Saved — disabled";
    if (record.status === "failed") return "Failed: " + (record.lastError || "not applied");
    if (record.status === "unapplied") return "Saved — not applied";
    if (record.status === "disabled") return "Disabled";
    if (record.status === "active") return "Active";
    return "Unknown";
  }

  function attachRuntime(nextRuntime) {
    runtime = nextRuntime && typeof nextRuntime === "object" ? nextRuntime : null;
    return () => { if (runtime === nextRuntime) runtime = null; };
  }

  function activeStore() {
    const store = ROOT.PuppetClientAccountStore;
    return store && typeof store.getSnapshot === "function" ? store : null;
  }

  const api = Object.freeze({
    SCHEMA_VERSION,
    classifyCommand,
    commandForControl,
    createRecord,
    imposedRelationshipFor,
    requestedRelationshipFor,
    effectiveEnabled,
    statusLabel,
    attachRuntime,
    getRuntime: () => runtime,
    get(controlId, peerId, role = "requested") {
      const store = activeStore();
      const id = canonicalControlId(controlId);
      if (!store || !VALID_ID.test(id)) return null;
      return role === "imposed"
        ? (store.getImposedControl(peerId, id) || null)
        : (store.getRequestedControl(peerId, id) || null);
    },
    getImposed(controlId, puppeteerId) {
      return api.get(controlId, puppeteerId, "imposed");
    },
    getRequested(controlId, puppetId) {
      return api.get(controlId, puppetId, "requested");
    },
    getControlStatus(controlId, peerId, role = "requested") {
      return statusLabel(api.get(controlId, peerId, role));
    },
    async set(input = {}) {
      if (!runtime || typeof runtime.setControl !== "function") {
        throw new Error("No active Puppet runtime can send control changes.");
      }
      return runtime.setControl(input);
    },
    async sync(puppetId) {
      if (!runtime || typeof runtime.syncControls !== "function") return false;
      return runtime.syncControls(puppetId);
    },
    resetForPeer(peerId) {
      return runtime && typeof runtime.resetPuppetControls === "function"
        ? runtime.resetPuppetControls(peerId) : false;
    }
  });

  ROOT.PuppetClientControls = api;
  console.info("[Puppet Client Controls] Shared control-state API ready.");
})();
