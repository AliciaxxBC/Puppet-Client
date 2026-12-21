
/* ===== Puppet Client source: Core/Layers.js ===== */
/* Puppet Client centralized layer priorities.
 * One source of truth for stacking order:
 * - Text Overlay and full-screen task overlays sit above the Puppet Client menu.
 * - The repeating screen watermark sits above game/Blindness/Words but below the Puppet Client menu.
 * - The Puppet Client menu sits above Blindness effects and Words presentation.
 * - Request popups and dialogs sit above the menu.
 * - Startup error badge stays highest.
 */
(() => {
  "use strict";
  const ROOT = window;
  const LAYERS = Object.freeze({
    GAME: 0,
    BLINDNESS: 2147483000,
    WORDS: 2147483100,
    WATERMARK: 2147483200,
    PANEL: 2147483300,
    TEXT_OVERLAY: 2147483360,
    POPUP: 2147483400,
    TYPE_OVERLAY: 2147483600,
    ERROR_BADGE: 2147483647
  });
  ROOT.PuppetClientLayers = LAYERS;
  console.info("[Puppet Client Layers] Centralized stacking order ready.");
})();

/* ===== Puppet Client source: Core/Compatibility.js ===== */
/* Puppet Client compatibility and capability layer.
 * Central, read-only checks for external game/SDK features, owned hook
 * registration, bounded DOM waiting and feature status reporting.
 * This layer reports missing capabilities; it never fakes a working fallback.
 */
(() => {
  "use strict";
  const ROOT = typeof window !== "undefined" ? window : globalThis;
  const FEATURE_STATES = Object.freeze([
    "available", "initialising", "active", "degraded",
    "unsupported", "failed", "stopped"
  ]);
  const features = new Map();
  const hooks = new Map();
  const capabilityDefs = new Map();
  const hookStats = { installed: 0, rejected: 0, errors: 0, missingApi: 0 };

  function clone(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  function resolvePath(path) {
    const parts = String(path || "").split(".");
    let current = ROOT;
    for (const part of parts) {
      if (current == null) return undefined;
      try { current = current[part]; }
      catch { return undefined; }
    }
    return current;
  }

  function typeOf(value) {
    if (value === null) return "null";
    if (Array.isArray(value)) return "array";
    return typeof value;
  }

  function defineCapability(name, definition) {
    if (typeof name !== "string" || !name) throw new TypeError("Capability name is required.");
    if (!definition || typeof definition !== "object") throw new TypeError("Capability definition is required.");
    capabilityDefs.set(name, Object.freeze({
      name,
      required: definition.required === true,
      description: String(definition.description || ""),
      test: typeof definition.test === "function" ? definition.test : null
    }));
    return true;
  }

  function describeCapability(name) {
    const definition = capabilityDefs.get(name);
    if (!definition) return { name: String(name), available: false, type: "undefined", required: false, detail: "unknown capability" };
    let outcome;
    try {
      outcome = definition.test ? definition.test(ROOT) : { available: false };
    } catch (error) {
      outcome = { available: false, detail: "probe failed: " + String(error && error.message || error) };
    }
    if (typeof outcome === "boolean") outcome = { available: outcome };
    const available = !!(outcome && outcome.available === true);
    return {
      name,
      available,
      type: outcome && outcome.type ? String(outcome.type) : (available ? "available" : "undefined"),
      required: definition.required,
      description: definition.description,
      detail: outcome && outcome.detail ? String(outcome.detail) : (available ? "available" : "missing")
    };
  }

  function probe(requiredNames = []) {
    const snapshot = {};
    for (const name of capabilityDefs.keys()) snapshot[name] = describeCapability(name);
    const required = requiredNames.length
      ? requiredNames
      : [...capabilityDefs.values()].filter(item => item.required).map(item => item.name);
    const missingRequired = required.filter(name => {
      const entry = snapshot[name] || describeCapability(name);
      snapshot[name] = entry;
      return entry.available !== true;
    });
    return {
      available: missingRequired.length === 0,
      required,
      missingRequired,
      capabilities: clone(snapshot)
    };
  }

  function safeCall(target, methodName, args = []) {
    const owner = typeof target === "string" ? resolvePath(target) : target;
    const fn = owner && owner[methodName];
    if (typeof fn !== "function") {
      return { ok: false, available: false, value: undefined, error: "Capability " + String(methodName) + " is unavailable." };
    }
    try {
      return { ok: true, available: true, value: fn.apply(owner, Array.isArray(args) ? args : [args]), error: null };
    } catch (error) {
      return { ok: false, available: true, value: undefined, error: String(error && error.message || error) };
    }
  }

  // Register one hook for one owner. Repeated registration for the same owner
  // and function returns the existing handle, and cleanup is safe to repeat.
  function registerHook(owner, functionName, priority, handler) {
    if (typeof owner !== "string" || !owner || typeof functionName !== "string" || !functionName) {
      throw new TypeError("Hook registration requires an owner and function name.");
    }
    if (typeof handler !== "function") throw new TypeError("Hook handler must be a function.");
    const key = owner + ":" + functionName;
    const existing = hooks.get(key);
    if (existing) {
      existing.refCount += 1;
      return {
        installed: true,
        reused: true,
        dispose() { releaseHook(key); }
      };
    }
    const sdk = ROOT.PuppetClientModSDK;
    const api = sdk && sdk.api;
    if (!api || typeof api.hookFunction !== "function") {
      hookStats.rejected += 1;
      hookStats.missingApi += 1;
      return {
        installed: false,
        reused: false,
        error: "Mod SDK hook API is unavailable.",
        dispose() {}
      };
    }
    let remove = null;
    const wrapped = (args, next) => {
      try {
        return handler(args, typeof next === "function" ? next : () => undefined);
      } catch (error) {
        hookStats.errors += 1;
        try {
          console.error("[Puppet Client Compat] Hook '" + owner + ":" + functionName + "' failed; passing through.", error);
        } catch {}
        return typeof next === "function" ? next(args) : undefined;
      }
    };
    try {
      remove = api.hookFunction(functionName, Number(priority) || 0, wrapped);
    } catch (error) {
      hookStats.rejected += 1;
      return {
        installed: false,
        reused: false,
        error: String(error && error.message || error),
        dispose() {}
      };
    }
    const record = {
      owner,
      functionName,
      wrapped,
      remove: typeof remove === "function" ? remove : null,
      installedAt: Date.now(),
      refCount: 1
    };
    hooks.set(key, record);
    hookStats.installed += 1;
    return {
      installed: true,
      reused: false,
      dispose() { releaseHook(key); }
    };
  }

  function releaseHook(key) {
    const record = hooks.get(key);
    if (!record) return false;
    record.refCount -= 1;
    if (record.refCount > 0) return false;
    hooks.delete(key);
    if (record.remove) {
      try { record.remove(); }
      catch (error) { console.warn("[Puppet Client Compat] Hook cleanup failed:", error); }
    }
    return true;
  }

  function setFeatureStatus(name, state, detail = "") {
    const id = String(name || "");
    if (!id) throw new TypeError("Feature status requires a name.");
    const next = FEATURE_STATES.includes(state) ? state : "failed";
    const previous = features.get(id);
    const record = {
      id,
      state: next,
      detail: String(detail || ""),
      updatedAt: Date.now(),
      previousState: previous ? previous.state : null
    };
    features.set(id, record);
    return clone(record);
  }

  function getFeatureStatuses() {
    const result = {};
    for (const [id, record] of features.entries()) result[id] = clone(record);
    return result;
  }

  // Bounded wait for a game DOM element. Stops after the timeout and never
  // starts more than one observer.
  function waitForElement(selector, options = {}) {
    const doc = (options.document || ROOT.document);
    if (!doc || typeof doc.querySelector !== "function") return Promise.resolve(null);
    let immediate = null;
    try { immediate = doc.querySelector(selector); } catch {}
    if (immediate) return Promise.resolve(immediate);
    const timeoutMs = Math.max(0, Math.min(30000, Number(options.timeoutMs) || 5000));
    const Observer = options.MutationObserver || ROOT.MutationObserver;
    if (!Observer || typeof doc.querySelector !== "function") return Promise.resolve(null);
    return new Promise(resolve => {
      let done = false;
      let observer = null;
      let timer = null;
      const finish = element => {
        if (done) return;
        done = true;
        if (observer) { try { observer.disconnect(); } catch {} }
        if (timer !== null && typeof clearTimeout === "function") clearTimeout(timer);
        resolve(element || null);
      };
      try {
        observer = new Observer(() => {
          let found = null;
          try { found = doc.querySelector(selector); } catch {}
          if (found) finish(found);
        });
        observer.observe(doc.documentElement || doc.body || doc, { childList: true, subtree: true });
      } catch {
        finish(null);
        return;
      }
      timer = setTimeout(() => finish(null), timeoutMs);
    });
  }

  // Default game/SDK capabilities. Required means essential for the core
  // client; optional capabilities only degrade the feature that needs them.
  defineCapability("modSdk.registerMod", {
    required: true,
    description: "Mod SDK registration API",
    test: root => ({ available: !!root.bcModSdk && typeof root.bcModSdk.registerMod === "function", type: typeOf(root.bcModSdk && root.bcModSdk.registerMod) })
  });
  defineCapability("modSdk.hookFunction", {
    required: true,
    description: "Mod SDK hook API on our registration",
    test: root => ({ available: !!(root.PuppetClientModSDK && root.PuppetClientModSDK.api && typeof root.PuppetClientModSDK.api.hookFunction === "function"), type: typeOf(root.PuppetClientModSDK && root.PuppetClientModSDK.api && root.PuppetClientModSDK.api.hookFunction) })
  });
  defineCapability("game.ServerSend", {
    required: true,
    description: "ServerSend function",
    test: root => ({ available: typeof root.ServerSend === "function", type: typeOf(root.ServerSend) })
  });
  defineCapability("game.ChatRoomMessage", {
    required: true,
    description: "ChatRoomMessage function",
    test: root => ({ available: typeof root.ChatRoomMessage === "function", type: typeOf(root.ChatRoomMessage) })
  });
  defineCapability("game.ServerPlayerExtensionSettingsSync", {
    required: false,
    description: "Extension settings sync function (required after login)",
    test: root => ({ available: typeof root.ServerPlayerExtensionSettingsSync === "function", type: typeOf(root.ServerPlayerExtensionSettingsSync) })
  });
  defineCapability("game.Player", {
    required: false,
    description: "Logged-in Player object (required after login)",
    test: root => {
      const member = Number(root.Player && root.Player.MemberNumber);
      const available = Number.isSafeInteger(member) && member > 0 && !!root.Player.ExtensionSettings && typeof root.Player.ExtensionSettings === "object";
      return { available, type: typeOf(root.Player), detail: available ? "logged in with account settings" : "Player or ExtensionSettings unavailable" };
    }
  });
  defineCapability("game.ChatRoomCharacter", {
    required: false,
    description: "Room character list for targeted room delivery",
    test: root => ({ available: Array.isArray(root.ChatRoomCharacter), type: typeOf(root.ChatRoomCharacter) })
  });
  defineCapability("dom.chatInput", {
    required: false,
    description: "Chat input element #InputChat",
    test: root => {
      const doc = root.document;
      let node = null;
      try { node = doc && typeof doc.getElementById === "function" ? doc.getElementById("InputChat") : null; } catch {}
      return { available: !!node, type: node ? "element" : "undefined" };
    }
  });
  defineCapability("dom.body", {
    required: true,
    description: "Document body for UI mounting",
    test: root => ({ available: !!(root.document && root.document.body), type: typeOf(root.document && root.document.body) })
  });

  const api = Object.freeze({
    FEATURE_STATES,
    defineCapability,
    describeCapability,
    probe,
    safeCall,
    registerHook,
    releaseHook,
    setFeatureStatus,
    getFeatureStatuses,
    waitForElement,
    getHooks: () => [...hooks.values()].map(item => ({ owner: item.owner, functionName: item.functionName, refCount: item.refCount })),
    getStats: () => ({ ...hookStats, activeHooks: hooks.size, featureStates: [...features.values()].map(item => ({ id: item.id, state: item.state })) }),
    reset() {
      for (const key of [...hooks.keys()]) {
        const record = hooks.get(key);
        if (record) record.refCount = 1;
        releaseHook(key);
      }
      features.clear();
      hookStats.installed = 0;
      hookStats.rejected = 0;
      hookStats.errors = 0;
      hookStats.missingApi = 0;
    }
  });
  ROOT.PuppetClientCompat = api;
  console.info("[Puppet Client Compat] Capability and hook compatibility layer ready.");
})();

/* ===== Puppet Client source: Core/Contracts.js ===== */
/* Puppet Client internal module contracts.
 * Documents and validates the public interfaces modules rely on. Validation
 * reports the module and missing member; it never substitutes fake methods.
 */
(() => {
  "use strict";
  const ROOT = typeof window !== "undefined" ? window : globalThis;
  const CONTRACT_VERSION = 1;

  const CONTRACTS = Object.freeze({
    PuppetClientCompat: {
      required: true,
      requiredMethods: ["defineCapability", "describeCapability", "probe", "safeCall", "registerHook", "setFeatureStatus", "getFeatureStatuses", "getStats"],
      optionalMethods: ["waitForElement", "releaseHook"]
    },
    PuppetClientStorage: {
      required: true,
      requiredProps: ["key", "version"],
      requiredMethods: ["create"],
      instanceRequiredMethods: [
        "getSnapshot", "getRelationshipRecord", "saveRelationshipRecord", "saveWorldRecords",
        "getPeerRecord", "savePeerRecord", "removePeerRecord", "getAllRecords",
        "getFeatureState", "setFeatureState", "removeFeatureState",
        "getControlSettings", "setControlSettings", "getControlLibrary", "setControlLibrary",
        "getImposedControls", "getImposedControl", "saveImposedControl", "removeImposedControl", "clearImposedControls",
        "getRequestedControls", "getRequestedControl", "saveRequestedControl", "removeRequestedControl", "clearRequestedControls",
        "clearControlsForPeer", "getControlHistory", "appendControlHistory",
        "getActivityLog", "appendActivityLog", "getJournal", "appendJournal", "ackJournal", "getJournalHealth",
        "getLastControlledPeer", "setLastControlledPeer", "getPanelPositions", "setPanelPositions",
        "getMigrationStatus", "sync"
      ]
    },
    PuppetClientTransport: {
      required: true,
      requiredProps: ["protocol", "version"],
      requiredMethods: ["create", "createSession", "sendRoom", "sendBeep", "sendTargeted", "status", "stop"],
      optionalMethods: ["reinstall", "nextMessageId"]
    },
    PuppetBondEngine: {
      required: true,
      requiredProps: ["VERSION"],
      requiredMethods: [
        "createWorld", "snapshot", "hydrateWorld", "activeBond", "requestBond", "acceptRequest",
        "confirmTransaction", "prepareTransaction", "finalizeTransaction", "releaseBond",
        "reconcileAll", "reconcilePair", "authorizeCommand", "receive", "emergencyRelease",
        "setDomBlock", "canBlockDom"
      ]
    },
    PuppetClientSession: {
      required: true,
      requiredMethods: ["create"]
    },
    PuppetClientPuppeteerCore: {
      required: true,
      requiredMethods: ["create"]
    },
    PuppetClientPuppetCore: {
      required: true,
      requiredProps: ["protocol"],
      requiredMethods: ["create"]
    },
    PuppetClientControls: {
      required: true,
      requiredProps: ["SCHEMA_VERSION"],
      requiredMethods: ["classifyCommand", "commandForControl", "createRecord", "attachRuntime", "get", "set", "sync", "resetForPeer"]
    },
    PuppetClientPuppeteerFeatures: {
      required: true,
      requiredMethods: ["registerModule", "unregisterModule", "compose", "getModules", "getInstalledModules", "stop"]
    },
    PuppetClientPuppetFeatures: {
      required: true,
      requiredMethods: ["registerModule", "unregisterModule", "compose", "getModules", "getInstalledModules", "stop"]
    },
    PuppetClientActivityLog: {
      required: false,
      requiredMethods: ["validate", "build", "describe"]
    },
    PuppetClientPuppeteer: {
      required: true,
      requiredMethods: ["registerFeature", "getFeatureIds", "attachTransport", "setIdentity"]
    },
    PuppetClientPuppet: {
      required: false,
      requiredMethods: ["registerCommand", "attachTransport", "stop"]
    }
  });

  function validateModule(name, target = ROOT) {
    const contract = CONTRACTS[name];
    if (!contract) {
      return { module: name, ok: false, required: false, missing: ["contract definition"], errors: ["Unknown module contract: " + name] };
    }
    const api = target ? target[name] : undefined;
    if (!api || typeof api !== "object") {
      return {
        module: name,
        ok: false,
        required: contract.required,
        missing: [name],
        errors: [name + " is not loaded"]
      };
    }
    const missing = [];
    for (const prop of contract.requiredProps || []) {
      if (api[prop] === undefined || api[prop] === null) missing.push(prop);
    }
    for (const method of contract.requiredMethods || []) {
      if (typeof api[method] !== "function") missing.push(method + "()");
    }
    return {
      module: name,
      ok: missing.length === 0,
      required: contract.required,
      missing,
      errors: missing.length ? [name + " is missing: " + missing.join(", ")] : []
    };
  }

  function validateInstance(contractName, instance) {
    const contract = CONTRACTS[contractName];
    if (!contract || !Array.isArray(contract.instanceRequiredMethods)) {
      return { module: contractName, ok: false, missing: ["instance contract"], errors: ["No instance contract for " + contractName] };
    }
    if (!instance || typeof instance !== "object") {
      return { module: contractName, ok: false, missing: [contractName + " instance"], errors: ["Instance is unavailable"] };
    }
    const missing = contract.instanceRequiredMethods.filter(method => typeof instance[method] !== "function");
    return {
      module: contractName + " instance",
      ok: missing.length === 0,
      missing,
      errors: missing.length ? ["Missing instance methods: " + missing.join(", ")] : []
    };
  }

  function validateAll(target = ROOT, options = {}) {
    const results = [];
    for (const name of Object.keys(CONTRACTS)) {
      const contract = CONTRACTS[name];
      if (options.loadedOnly && !target[name]) continue;
      results.push(validateModule(name, target));
    }
    const failed = results.filter(result => !result.ok && result.required).map(result => result.module);
    const optionalMissing = results.filter(result => !result.ok && !result.required).map(result => result.module);
    return {
      contractVersion: CONTRACT_VERSION,
      ok: failed.length === 0,
      failed,
      optionalMissing,
      modules: results
    };
  }

  function assertModule(name, target = ROOT) {
    const result = validateModule(name, target);
    if (!result.ok && result.required) {
      const error = new Error("Module contract failed for " + name + ": missing " + result.missing.join(", "));
      error.code = "CONTRACT_MISMATCH";
      error.module = name;
      error.missing = result.missing;
      throw error;
    }
    return result;
  }

  const api = Object.freeze({
    CONTRACT_VERSION,
    CONTRACTS: Object.freeze(Object.keys(CONTRACTS)),
    validateModule,
    validateInstance,
    validateAll,
    assertModule,
    getContract: name => CONTRACTS[name] ? JSON.parse(JSON.stringify(CONTRACTS[name])) : null
  });
  ROOT.PuppetClientContracts = api;
  console.info("[Puppet Client Contracts] Module contracts ready.");
})();

/* ===== Puppet Client source: Core/Health.js ===== */
/* Puppet Client health and diagnostics.
 * Reports component state, versions and capabilities without account data,
 * messages or private player information. Never reports ready when an
 * essential component is missing.
 */
(() => {
  "use strict";
  const ROOT = typeof window !== "undefined" ? window : globalThis;
  const RUNTIME_CONTRACT_VERSION = 1;
  const MANIFEST_FORMAT_VERSION = 1;
  const PROTOCOL_VERSION = "PUPPET/1";
  const checks = new Map();
  let lastLoggedSignature = null;

  function readLoaderState() {
    const state = ROOT.__PUPPET_CLIENT_REMOTE_LOADER__;
    if (!state || typeof state !== "object") return null;
    return {
      loaderVersion: state.loaderVersion || null,
      applicationVersion: state.version || state.activeVersion || null,
      manifestVersion: MANIFEST_FORMAT_VERSION,
      buildId: state.buildId || null,
      commit: state.commit || null,
      status: state.status || null,
      failureCategory: state.failureCategory || null,
      failedVersion: state.failedVersion || null
    };
  }

  function sdkStatus() {
    const registration = ROOT.PuppetClientModSDK;
    const sdk = ROOT.bcModSdk;
    const registered = !!(registration && registration.api && typeof registration.api.hookFunction === "function");
    let listed = false;
    try {
      listed = !!(sdk && typeof sdk.getModsInfo === "function" &&
        sdk.getModsInfo().some(mod => mod && mod.name === "PuppetClient"));
    } catch {}
    const identityVersion = registration && registration.identity ? registration.identity.version : null;
    return {
      registered,
      listed,
      identityVersion,
      detail: registered && listed ? "registered and listed" : registered ? "registered; mod list unavailable" : "registration missing"
    };
  }

  function transportStatus() {
    const transport = ROOT.PuppetClientTransport;
    if (!transport || typeof transport.status !== "function") {
      return { available: false, roomHookReady: false, beepHookReady: false, detail: "transport unavailable" };
    }
    try {
      const status = transport.status();
      return {
        available: true,
        roomHookReady: status.roomHookReady === true,
        beepHookReady: status.beepHookReady === true,
        subscribers: Number(status.subscribers) || 0,
        stats: status.stats ? { ...status.stats } : null,
        detail: status.roomHookReady ? (status.beepHookReady ? "room and beep hooks ready" : "room hook ready; beep hook optional unavailable") : "room hook missing"
      };
    } catch (error) {
      return { available: false, roomHookReady: false, beepHookReady: false, detail: "status failed: " + String(error && error.message || error) };
    }
  }

  function storageStatus(requireAccount = false) {
    const store = ROOT.PuppetClientAccountStore;
    if (!store) {
      return {
        available: !requireAccount,
        initialized: false,
        schemaVersion: null,
        migrations: null,
        detail: requireAccount ? "account store missing" : "waiting for account login"
      };
    }
    try {
      const snapshot = typeof store.getSnapshot === "function" ? store.getSnapshot() : null;
      const migrations = typeof store.getMigrationStatus === "function" ? store.getMigrationStatus() : null;
      const schemaVersion = snapshot && Number.isFinite(snapshot.schemaVersion) ? snapshot.schemaVersion : null;
      return {
        available: !!snapshot && schemaVersion !== null,
        initialized: true,
        schemaVersion,
        migrations: migrations ? { schema: migrations.schema ?? null, textOverlay: migrations.textOverlay === true, panelPositions: migrations.panelPositions === true } : null,
        detail: schemaVersion !== null ? "account store schema " + schemaVersion : "account store did not return a snapshot"
      };
    } catch (error) {
      return { available: false, initialized: false, schemaVersion: null, migrations: null, detail: "account store read failed: " + String(error && error.message || error) };
    }
  }

  function moduleStatus() {
    const contracts = ROOT.PuppetClientContracts;
    if (!contracts || typeof contracts.validateAll !== "function") {
      return { available: false, ok: false, failed: ["PuppetClientContracts"], optionalMissing: [], detail: "contract validator unavailable" };
    }
    try {
      const result = contracts.validateAll(ROOT);
      return {
        available: true,
        ok: result.ok === true,
        failed: [...result.failed],
        optionalMissing: [...result.optionalMissing],
        detail: result.ok ? "required module contracts satisfied" : "missing contract requirements: " + result.failed.join(", ")
      };
    } catch (error) {
      return { available: false, ok: false, failed: ["module validation"], optionalMissing: [], detail: String(error && error.message || error) };
    }
  }

  function capabilityStatus(requireAccount = false) {
    const compat = ROOT.PuppetClientCompat;
    if (!compat || typeof compat.probe !== "function") {
      return { available: false, ok: false, missingRequired: ["PuppetClientCompat"], capabilities: {}, detail: "capability layer unavailable" };
    }
    try {
      const requiredNames = [
        "modSdk.registerMod", "modSdk.hookFunction", "game.ServerSend",
        "game.ChatRoomMessage", "dom.body"
      ];
      if (requireAccount) requiredNames.push("game.Player", "game.ServerPlayerExtensionSettingsSync");
      const probe = compat.probe(requiredNames);
      return {
        available: true,
        ok: probe.available === true,
        missingRequired: [...probe.missingRequired],
        capabilities: probe.capabilities || {},
        detail: probe.available ? "required capabilities available" : "missing capabilities: " + probe.missingRequired.join(", ")
      };
    } catch (error) {
      return { available: false, ok: false, missingRequired: ["capability probe"], capabilities: {}, detail: String(error && error.message || error) };
    }
  }

  function featureStatus() {
    const compat = ROOT.PuppetClientCompat;
    const states = compat && typeof compat.getFeatureStatuses === "function" ? compat.getFeatureStatuses() : {};
    const degraded = [];
    const failed = [];
    const stopped = [];
    let active = 0;
    for (const [id, record] of Object.entries(states)) {
      if (!record) continue;
      if (record.state === "degraded" || record.state === "unsupported") degraded.push(id);
      else if (record.state === "failed") failed.push(id);
      else if (record.state === "stopped") stopped.push(id);
      else if (record.state === "active") active += 1;
    }
    return { total: Object.keys(states).length, active, degraded, failed, stopped, states };
  }

  function uiStatus() {
    const mounted = !!(ROOT.PuppetClientPuppeteer && ROOT.PuppetClientTethering);
    return {
      mounted,
      detail: mounted ? "panel and tethering tab registered" : "panel or tethering tab missing"
    };
  }

  function registerCheck(name, definition) {
    if (typeof name !== "string" || !name) throw new TypeError("Health check requires a name.");
    if (!definition || typeof definition.test !== "function") throw new TypeError("Health check requires test().");
    checks.set(name, {
      essential: definition.essential === true,
      test: definition.test
    });
    return () => checks.delete(name);
  }

  function report(options = {}) {
    const requireAccount = options.requireAccount === true;
    const loader = readLoaderState();
    const sdk = sdkStatus();
    const transport = transportStatus();
    const storage = storageStatus(requireAccount);
    const modules = moduleStatus();
    const capabilities = capabilityStatus(requireAccount);
    const features = featureStatus();
    const ui = uiStatus();

    const failed = [];
    const degraded = [];
    if (!sdk.registered) failed.push("Mod SDK registration");
    if (!modules.ok) failed.push("module contracts");
    if (!capabilities.ok) failed.push("required game capabilities");
    if (!transport.available || !transport.roomHookReady) failed.push("transport room hook");
    if (!ui.mounted) failed.push("UI mount");
    if (!storage.available) failed.push("account storage");
    if (!transport.beepHookReady) degraded.push("account-beep hook (cross-room fallback unavailable)");
    for (const id of features.failed) degraded.push("feature failed: " + id);
    for (const id of features.degraded) degraded.push("feature degraded: " + id);
    if (sdk.registered && !sdk.listed) degraded.push("Mod SDK mod list unavailable");

    for (const [name, check] of checks.entries()) {
      let value;
      try {
        value = check.test(ROOT);
      } catch (error) {
        value = { ok: false, detail: String(error && error.message || error) };
      }
      if (typeof value === "boolean") value = { ok: value };
      value = value || {};
      if (value.ok === false) {
        if (check.essential) failed.push(name);
        else degraded.push(name);
      } else if (value.degraded === true) {
        degraded.push(name + (value.detail ? ": " + value.detail : ""));
      }
    }

    const summary = {
      ready: failed.length === 0,
      accountReady: failed.length === 0 && storage.available && storage.initialized,
      failed: [...new Set(failed)],
      degraded: [...new Set(degraded)]
    };
    return {
      ready: summary.ready,
      accountReady: summary.accountReady,
      summary,
      runtimeContract: RUNTIME_CONTRACT_VERSION,
      manifestVersion: MANIFEST_FORMAT_VERSION,
      protocol: PROTOCOL_VERSION,
      loader,
      sdk,
      transport,
      storage,
      modules,
      capabilities,
      features,
      ui
    };
  }

  function format(reportValue = report()) {
    const lines = [];
    lines.push("Puppet Client health: " + (reportValue.ready ? "READY" : "NOT READY"));
    lines.push("Loader: " + (reportValue.loader?.loaderVersion || "unknown") +
      " | App: " + (reportValue.loader?.applicationVersion || "unknown") +
      " | Build: " + (reportValue.loader?.buildId || "unknown") +
      " | Manifest: " + reportValue.manifestVersion +
      " | Runtime contract: " + reportValue.runtimeContract +
      " | Protocol: " + reportValue.protocol);
    lines.push("SDK: " + reportValue.sdk.detail);
    lines.push("Modules: " + reportValue.modules.detail);
    lines.push("Capabilities: " + reportValue.capabilities.detail);
    lines.push("Transport: " + reportValue.transport.detail);
    lines.push("Storage: " + reportValue.storage.detail);
    lines.push("UI: " + reportValue.ui.detail);
    if (reportValue.features.total) {
      lines.push("Features: " + reportValue.features.active + " active, " +
        reportValue.features.degraded.length + " degraded, " +
        reportValue.features.failed.length + " failed, " +
        reportValue.features.stopped.length + " stopped");
    }
    if (reportValue.summary.failed.length) lines.push("Failed: " + reportValue.summary.failed.join("; "));
    if (reportValue.summary.degraded.length) lines.push("Degraded: " + reportValue.summary.degraded.join("; "));
    return lines.join("\n");
  }

  function logSummary(options = {}) {
    const value = report(options);
    const signature = JSON.stringify(value.summary) + "|" + value.loader?.buildId + "|" + value.storage.schemaVersion;
    if (signature === lastLoggedSignature) return value;
    lastLoggedSignature = signature;
    const line = "Puppet Client health: " + (value.ready ? "READY" : "NOT READY") +
      (value.summary.failed.length ? " (failed: " + value.summary.failed.join(", ") + ")" : "") +
      (value.summary.degraded.length ? " (degraded: " + value.summary.degraded.join(", ") + ")" : "") +
      " | app " + (value.loader?.applicationVersion || "unknown") +
      " build " + (value.loader?.buildId || "unknown") +
      " contract " + value.runtimeContract + " protocol " + value.protocol;
    if (value.ready) console.info(line);
    else console.warn(line);
    return value;
  }

  const api = Object.freeze({
    RUNTIME_CONTRACT_VERSION,
    MANIFEST_FORMAT_VERSION,
    PROTOCOL_VERSION,
    registerCheck,
    report,
    format,
    logSummary,
    resetLogState() { lastLoggedSignature = null; }
  });
  ROOT.PuppetClientHealth = api;
  if (ROOT.__PUPPET_CLIENT_REMOTE_LOADER__?.status === "ready") logSummary();
  console.info("[Puppet Client Health] Diagnostics ready.");
})();

/* ===== Puppet Client source: Core/Activity-Log.js ===== */
/* Puppet Client shared activity log schema.
 * Pure shared definitions used by Session, Storage validation and the UI.
 * Entries describe observable relationship events only. Nothing in this
 * module can change permissions, tethers, Safeword or commands.
 */
(() => {
  "use strict";
  const ROOT = typeof window !== "undefined" ? window : globalThis;
  const VERSION = 1;
  const MAX_ENTRIES = 240;
  const MAX_PER_TETHER = 80;
  const MAX_JSON_CHARS = 600;
  const MAX_DETAIL_CHARS = 80;
  const ID_PATTERN = /^[A-Za-z0-9._:-]{1,160}$/;
  const OUTCOMES = Object.freeze(["ok", "denied", "failed", "info"]);

  const CATEGORY_LABELS = Object.freeze({
    tether: "Tether",
    safety: "Safety",
    permission: "Permission",
    connection: "Connection",
    control: "Control"
  });

  const OUTCOME_LABELS = Object.freeze({
    ok: "Completed",
    denied: "Rejected",
    failed: "Failed",
    info: "Recorded"
  });

  // Each type has one fixed category and a readable description builder.
  // actor and subject are member-number strings (or null); detail is only
  // used for readable control labels, never raw internal command names.
  const TYPES = Object.freeze({
    "tether-requested": {
      category: "tether",
      describe: (e, actor, subject) => actor + " sent a tether request to " + subject
    },
    "tether-declined": {
      category: "tether",
      describe: (e, actor, subject) => actor + " declined the tether request from " + subject
    },
    "tether-cancelled": {
      category: "tether",
      describe: (e, actor, subject) => "Tether request between " + actor + " and " + subject + " was cancelled"
    },
    "tether-established": {
      category: "tether",
      describe: (e, actor, subject) => "Tether established between " + actor + " and " + subject
    },
    "tether-released": {
      category: "tether",
      describe: (e, actor, subject) => actor + " released the tether with " + subject
    },
    "control-transferred": {
      category: "tether",
      describe: (e, actor, subject) => "Control transferred between " + actor + " and " + subject
    },
    "tether-restricted": {
      category: "tether",
      describe: (e, actor, subject) => actor + " restricted Puppeteer access for " + subject
    },
    "control-restriction-permission": {
      category: "permission",
      describe: (e, actor, subject) => actor + (e.detail === "revoked"
        ? " revoked control restriction permission for "
        : " allowed control restriction for ") + subject
    },
    "control-restriction-enabled": {
      category: "permission",
      describe: (e, actor, subject) => actor + " restricted controls for " + subject
    },
    "control-restriction-released": {
      category: "permission",
      describe: (e, actor, subject) => actor + " released control restrictions for " + subject
    },
    "control-restriction-denied": {
      category: "permission",
      describe: (e, actor, subject) => actor + " tried to restrict controls for " + subject + " without permission"
    },
    "safeword-block-permission": {
      category: "permission",
      describe: (e, actor, subject) => actor + (e.detail === "revoked"
        ? " revoked permission to block Safeword for "
        : " allowed Safeword blocking for ") + subject
    },
    "safeword-block-enabled": {
      category: "permission",
      describe: (e, actor, subject) => actor + " blocked the Safeword button for " + subject
    },
    "safeword-block-released": {
      category: "permission",
      describe: (e, actor, subject) => actor + " released the Safeword block for " + subject
    },
    "safeword-block-denied": {
      category: "permission",
      describe: (e, actor, subject) => actor + " tried to block Safeword for " + subject + " without permission"
    },
    "safeword-used": {
      category: "safety",
      describe: (e, actor) => actor + " used Safeword and released the tether"
    },
    "dom-client-blocked": {
      category: "safety",
      describe: (e, actor, subject) => actor + " blocked the Dom Client for " + subject
    },
    "dom-client-unblocked": {
      category: "safety",
      describe: (e, actor, subject) => actor + " unblocked the Dom Client for " + subject
    },
    "participant-connected": {
      category: "connection",
      describe: (e, actor) => actor + " connected to the tether"
    },
    "participant-reconnected": {
      category: "connection",
      describe: (e, actor) => actor + " reconnected to the tether"
    },
    "participant-disconnected": {
      category: "connection",
      describe: (e, actor) => actor + " disconnected from the tether"
    },
    "control-action": {
      category: "control",
      describe: (e, actor, subject) => actor + " used " + (e.detail || "a control") + " on " + subject
    }
  });

  function isObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }

  function member(value) {
    if (typeof value !== "string" && typeof value !== "number") return null;
    const n = Number(value);
    return Number.isSafeInteger(n) && n > 0 ? String(n) : null;
  }

  function cleanText(value, max) {
    if (typeof value !== "string") return "";
    return Array.from(value.replace(/[\u0000-\u001f\u007f]/g, " ").trim())
      .slice(0, max).join("");
  }

  function sanitiseId(value) {
    if (typeof value !== "string") return "";
    return value.replace(/[^A-Za-z0-9._:-]/g, "-").slice(0, 160);
  }

  function generateId(prefix, puppeteer, puppet, ts) {
    const rand = Math.random().toString(36).slice(2, 8);
    return sanitiseId(
      (cleanText(prefix, 32) || "log") + "-" + puppeteer + "-" + puppet + "-" +
      Math.floor(ts).toString(36) + "-" + rand
    );
  }

  function categoryFor(type) {
    return Object.prototype.hasOwnProperty.call(TYPES, type) ? TYPES[type].category : null;
  }

  // Strict validation for incoming packets and saved entries. The category
  // must match the type definition and the pair must contain both accounts.
  function validate(input) {
    if (!isObject(input)) return null;
    const type = cleanText(input.type, 60);
    const def = Object.prototype.hasOwnProperty.call(TYPES, type) ? TYPES[type] : null;
    if (!def) return null;
    if (input.category !== undefined && input.category !== def.category) return null;
    const puppeteer = member(input.puppeteer);
    const puppet = member(input.puppet);
    if (!puppeteer || !puppet || puppeteer === puppet) return null;
    const actor = input.actor == null || input.actor === "" ? null : member(input.actor);
    const subject = input.subject == null || input.subject === "" ? null : member(input.subject);
    if (input.actor != null && input.actor !== "" && !actor) return null;
    if (input.subject != null && input.subject !== "" && !subject) return null;
    if (actor && actor !== puppeteer && actor !== puppet) return null;
    if (subject && subject !== puppeteer && subject !== puppet) return null;
    if (typeof input.outcome !== "string" || !OUTCOMES.includes(input.outcome)) return null;
    if (typeof input.ts !== "number" || !Number.isFinite(input.ts) || input.ts < 0) return null;
    if (typeof input.id !== "string" || !ID_PATTERN.test(input.id)) return null;
    if (input.detail !== undefined && input.detail !== null && typeof input.detail !== "string") return null;
    const detail = cleanText(input.detail || "", MAX_DETAIL_CHARS);
    const entry = {
      id: input.id,
      ts: input.ts,
      category: def.category,
      type,
      actor,
      subject,
      puppeteer,
      puppet,
      outcome: input.outcome,
      detail
    };
    if (JSON.stringify(entry).length > MAX_JSON_CHARS) return null;
    return entry;
  }

  // Lenient builder for locally observed events. It sanitises the id so both
  // sides of a deterministic event (for example a release id) converge.
  function build(input) {
    if (!isObject(input)) return null;
    const type = cleanText(input.type, 60);
    const def = Object.prototype.hasOwnProperty.call(TYPES, type) ? TYPES[type] : null;
    if (!def) return null;
    const puppeteer = member(input.puppeteer);
    const puppet = member(input.puppet);
    if (!puppeteer || !puppet || puppeteer === puppet) return null;
    const ts = input.ts === undefined ? Date.now() : Number(input.ts);
    if (!Number.isFinite(ts) || ts < 0) return null;
    const prefix = type.split("-")[0] || "log";
    const rawId = sanitiseId(input.id);
    const id = rawId && ID_PATTERN.test(rawId)
      ? rawId : generateId(prefix, puppeteer, puppet, ts);
    return validate({
      id,
      ts,
      category: def.category,
      type,
      actor: input.actor,
      subject: input.subject,
      puppeteer,
      puppet,
      outcome: input.outcome === undefined ? "ok" : input.outcome,
      detail: input.detail || ""
    });
  }

  function validMemberId(value) {
    return !!member(value);
  }

  function playerName(resolveName, id) {
    if (!id) return "Unknown participant";
    try {
      const resolved = typeof resolveName === "function" ? resolveName(String(id)) : "";
      const clean = cleanText(resolved, 80);
      if (clean) return clean;
    } catch {}
    return "Player " + id;
  }

  function describe(input, resolveName) {
    const entry = validate(input) || input;
    if (!entry || !Object.prototype.hasOwnProperty.call(TYPES, entry.type)) {
      return "Activity recorded";
    }
    const def = TYPES[entry.type];
    const actor = playerName(resolveName, entry.actor);
    const subject = playerName(resolveName, entry.subject);
    let text;
    try {
      text = def.describe(entry, actor, subject);
    } catch {
      text = "Activity recorded";
    }
    if (entry.outcome === "denied") text += " (rejected)";
    else if (entry.outcome === "failed") text += " (failed)";
    return text;
  }

  function categoryLabel(category) {
    return CATEGORY_LABELS[category] || "Activity";
  }

  function outcomeLabel(outcome) {
    return OUTCOME_LABELS[outcome] || "Recorded";
  }

  // Maps raw command names to user-facing control labels before an entry is
  // stored. Unknown future controls fall back to a readable generic label.
  function controlLabel(command) {
    const key = String(command || "").trim().toLowerCase();
    if (!key) return "a control";
    if (key.includes("watermark")) return "Screen Watermark";
    if (key === "speech-controls.say" || key.startsWith("speech-controls.say.")) return "Forced Speech";
    if (key.startsWith("speech-controls")) return "Speech Controls";
    if (key.startsWith("textoverlay") || key.startsWith("text-overlay")) return "Text Overlay";
    for (const [prefix, label] of [
      ["luck", "Luck"],
      ["sedate", "Sedate"],
      ["blindness", "Blindness"],
      ["type", "Type"],
      ["words", "Words"]
    ]) {
      if (key === prefix || key.startsWith(prefix + ".") || key.startsWith(prefix + "-")) return label;
    }
    return "Control";
  }

  function relationKey(entry) {
    if (!entry || !member(entry.puppeteer) || !member(entry.puppet)) return "";
    return String(entry.puppeteer) + ":" + String(entry.puppet);
  }

  function matchesPair(entry, puppeteer, puppet) {
    const left = member(puppeteer);
    const right = member(puppet);
    if (!left || !right || !entry) return false;
    return String(entry.puppeteer) === left && String(entry.puppet) === right;
  }

  function doneId(entry) {
    return !!(entry && typeof entry.id === "string" && ID_PATTERN.test(entry.id));
  }

  ROOT.PuppetClientActivityLog = Object.freeze({
    version: VERSION,
    maxEntries: MAX_ENTRIES,
    maxPerTether: MAX_PER_TETHER,
    maxJsonChars: MAX_JSON_CHARS,
    outcomes: OUTCOMES,
    types: Object.freeze(Object.keys(TYPES)),
    validate,
    build,
    describe,
    categoryFor,
    categoryLabel,
    outcomeLabel,
    controlLabel,
    relationKey,
    matchesPair,
    validMemberId,
    sanitiseId,
    doneId
  });
  console.info("[Puppet Client Activity Log] Shared log schema ready.");
})();

/* ===== Puppet Client source: Core/Control-State.js ===== */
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

/* ===== Puppet Client source: Core/Storage.js ===== */
/* Puppet Client account storage.
 * ExtensionSettings is the canonical, server-synchronised account store.
 * No bond or Puppet feature state is stored as authoritative localStorage data.
 */
(() => {
  "use strict";
  const ROOT = window;
  const KEY = "PuppetClient";
  const VERSION = 3;
  const RELATIONSHIP_SCHEMA = 1;
  const CONTROL_SCHEMA = 1;
  const MAX_RECORD_CHARS = 200000;
  const MAX_CONTROL_RECORDS = 512;
  const MAX_CONTROL_HISTORY = 120;
  const MAX_CONTROL_PAYLOAD_CHARS = 16000;
  const MAX_JOURNAL_ENTRIES = 80;
  // Hard safety bound: unacknowledged events are never truncated, but the
  // queue cannot grow without limit if the store is abused.
  const MAX_JOURNAL_ENTRIES_HARD = 400;
  const MAX_ACKNOWLEDGED_IDS = 256;
  // Activity logs are bounded history, separate from the durable journal.
  const MAX_ACTIVITY_ENTRIES = 240;
  const MAX_ACTIVITY_PER_TETHER = 80;
  const SYNC_ATTEMPTS = 3;
  // Only harmless presentation preferences are coalesced. Critical writes
  // (relationships, controls, journal, activity, libraries, features) stay
  // immediate and synchronously verified.
  const PREFERENCE_COALESCE_MS = 250;
  const LEGACY_KEY_PREFIX = String.fromCharCode(108, 117, 99, 121);

  function clone(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  function comparableSerialization(value) {
    if (!isObject(value)) return JSON.stringify(value);
    const copy = { ...value };
    delete copy.revision;
    return JSON.stringify(copy);
  }

  function isObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }

  function validMember(value) {
    const n = Number(value);
    return Number.isSafeInteger(n) && n > 0 ? String(n) : null;
  }

  function emptyRelationship(memberNumber) {
    return {
      schemaVersion: RELATIONSHIP_SCHEMA,
      memberNumber,
      revision: 0,
      parent: null,
      children: [],
      seal: null,
      sealedPuppets: [],
      blocked: false,
      domBlocked: null,
      allowControlRestriction: false,
      restrictionPermissionRevision: 0,
      controlRestriction: null,
      restrictionRevision: 0,
      lastRestrictionOperationId: null,
      allowSafewordBlock: false,
      safewordBlockPermissionRevision: 0,
      safewordBlock: null,
      safewordBlockRevision: 0,
      lastSafewordBlockOperationId: null,
      allowRequests: true,
      blockedMembers: [],
      cooldowns: {},
      pendingTransactionId: null,
      pendingTransaction: null,
      pendingBond: null,
      settings: {}
    };
  }

  function validDomBlock(value) {
    return value === undefined || value === null ||
      (isObject(value) && !!validMember(value.by) &&
        (value.at === undefined || Number.isFinite(value.at)));
  }

  function validControlRestriction(value) {
    if (value === undefined || value === null) return true;
    return isObject(value) &&
      value.active === true &&
      !!validMember(value.by) &&
      validRelationshipId(value.bondId) &&
      typeof value.operationId === "string" &&
        /^[A-Za-z0-9._:-]{1,128}$/.test(value.operationId) &&
      Number.isSafeInteger(value.permissionRevision) && value.permissionRevision >= 0 &&
      Number.isFinite(value.startedAt) && value.startedAt >= 0;
  }

  function validSafewordBlock(value) {
    if (value === undefined || value === null) return true;
    return isObject(value) &&
      value.active === true &&
      !!validMember(value.by) &&
      validRelationshipId(value.bondId) &&
      typeof value.operationId === "string" &&
        /^[A-Za-z0-9._:-]{1,128}$/.test(value.operationId) &&
      Number.isSafeInteger(value.permissionRevision) && value.permissionRevision >= 0 &&
      Number.isFinite(value.startedAt) && value.startedAt >= 0;
  }

  function ensureRestrictionDefaults(record) {
    if (!isObject(record)) return false;
    let changed = false;
    if (record.allowControlRestriction === undefined) {
      record.allowControlRestriction = false;
      changed = true;
    }
    if (record.restrictionPermissionRevision === undefined) {
      record.restrictionPermissionRevision = 0;
      changed = true;
    }
    if (record.controlRestriction === undefined) {
      record.controlRestriction = null;
      changed = true;
    }
    if (record.restrictionRevision === undefined) {
      record.restrictionRevision = 0;
      changed = true;
    }
    if (record.lastRestrictionOperationId === undefined) {
      record.lastRestrictionOperationId = null;
      changed = true;
    }
    if (record.allowSafewordBlock === undefined) {
      record.allowSafewordBlock = false;
      changed = true;
    }
    if (record.safewordBlockPermissionRevision === undefined) {
      record.safewordBlockPermissionRevision = 0;
      changed = true;
    }
    if (record.safewordBlock === undefined) {
      record.safewordBlock = null;
      changed = true;
    }
    if (record.safewordBlockRevision === undefined) {
      record.safewordBlockRevision = 0;
      changed = true;
    }
    if (record.lastSafewordBlockOperationId === undefined) {
      record.lastSafewordBlockOperationId = null;
      changed = true;
    }
    return changed;
  }

  const LEGACY_RELATIONSHIP_FIELDS = Object.freeze([
    "allowPuppeteerSafemode", "allowForcedSpeech", "safemode"
  ]);

  function stripLegacyRelationshipFields(record) {
    if (!isObject(record)) return record;
    const copy = clone(record);
    for (const key of LEGACY_RELATIONSHIP_FIELDS) delete copy[key];
    return copy;
  }

  function validRelationship(record, expectedMember) {
    return isObject(record) &&
      record.schemaVersion === RELATIONSHIP_SCHEMA &&
      record.memberNumber === expectedMember &&
      Number.isSafeInteger(record.revision) && record.revision >= 0 &&
      (record.parent === null || isObject(record.parent)) &&
      Array.isArray(record.children) &&
      Array.isArray(record.sealedPuppets) &&
      (record.blocked === undefined || typeof record.blocked === "boolean") &&
      validDomBlock(record.domBlocked) &&
      (record.allowControlRestriction === undefined || typeof record.allowControlRestriction === "boolean") &&
      (record.restrictionPermissionRevision === undefined ||
        (Number.isSafeInteger(record.restrictionPermissionRevision) && record.restrictionPermissionRevision >= 0)) &&
      validControlRestriction(record.controlRestriction) &&
      (record.restrictionRevision === undefined ||
        (Number.isSafeInteger(record.restrictionRevision) && record.restrictionRevision >= 0)) &&
      (record.lastRestrictionOperationId === undefined || record.lastRestrictionOperationId === null ||
        (typeof record.lastRestrictionOperationId === "string" &&
          /^[A-Za-z0-9._:-]{1,128}$/.test(record.lastRestrictionOperationId))) &&
      (record.allowSafewordBlock === undefined || typeof record.allowSafewordBlock === "boolean") &&
      (record.safewordBlockPermissionRevision === undefined ||
        (Number.isSafeInteger(record.safewordBlockPermissionRevision) && record.safewordBlockPermissionRevision >= 0)) &&
      validSafewordBlock(record.safewordBlock) &&
      (record.safewordBlockRevision === undefined ||
        (Number.isSafeInteger(record.safewordBlockRevision) && record.safewordBlockRevision >= 0)) &&
      (record.lastSafewordBlockOperationId === undefined || record.lastSafewordBlockOperationId === null ||
        (typeof record.lastSafewordBlockOperationId === "string" &&
          /^[A-Za-z0-9._:-]{1,128}$/.test(record.lastSafewordBlockOperationId))) &&
      (record.allowRequests === undefined || typeof record.allowRequests === "boolean") &&
      Array.isArray(record.blockedMembers) &&
      isObject(record.cooldowns) &&
      isObject(record.settings);
  }

  function validControlId(value) {
    return typeof value === "string" && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(value);
  }

  function validRelationshipId(value) {
    return typeof value === "string" && /^[A-Za-z0-9._:-]{1,200}$/.test(value);
  }

  const CONTROL_STATUSES = [
    "pending", "confirmed", "failed", "active", "disabled", "unapplied"
  ];

  function validControlRecord(record) {
    if (!isObject(record) || record.schemaVersion !== CONTROL_SCHEMA) return false;
    if (!validControlId(record.controlId) || typeof record.enabled !== "boolean") return false;
    if (!validMember(record.puppetAccountId) || !validMember(record.puppeteerAccountId) ||
        String(record.puppetAccountId) === String(record.puppeteerAccountId)) return false;
    if (!validRelationshipId(record.relationshipId)) return false;
    if (!Number.isSafeInteger(record.revision) || record.revision < 0) return false;
    if (!Number.isFinite(record.updatedAt) || !validMember(record.updatedBy)) return false;
    if (!["puppeteer", "restore", "migration"].includes(record.source)) return false;
    if (!CONTROL_STATUSES.includes(record.status)) return false;
    if (!isObject(record.payload)) return false;
    try {
      if (JSON.stringify(record.payload).length > MAX_CONTROL_PAYLOAD_CHARS) return false;
    } catch { return false; }
    if (record.applied !== undefined && typeof record.applied !== "boolean") return false;
    if (record.appliedAt !== undefined && record.appliedAt !== null &&
        !Number.isFinite(record.appliedAt)) return false;
    if (record.lastError !== undefined && record.lastError !== null &&
        typeof record.lastError !== "string") return false;
    if (typeof record.lastError === "string" && record.lastError.length > 240) return false;
    if (record.operationId !== undefined && record.operationId !== null &&
        (typeof record.operationId !== "string" ||
          !/^[A-Za-z0-9._:-]{1,200}$/.test(record.operationId))) return false;
    try {
      if (JSON.stringify(record).length > MAX_CONTROL_PAYLOAD_CHARS + 2048) return false;
    } catch { return false; }
    return true;
  }

  function validControlHistoryEntry(entry) {
    if (!isObject(entry)) return false;
    if (typeof entry.id !== "string" || !/^[A-Za-z0-9._:-]{1,200}$/.test(entry.id)) return false;
    if (!Number.isFinite(entry.ts) || !validControlId(entry.controlId) ||
        !validMember(entry.puppet) || !validMember(entry.puppeteer) ||
        String(entry.puppet) === String(entry.puppeteer)) return false;
    if (!validRelationshipId(entry.relationshipId) ||
        !Number.isSafeInteger(entry.revision) || entry.revision < 0 ||
        typeof entry.enabled !== "boolean" ||
        !["set", "clear", "apply", "reset", "restore", "migration", "request"].includes(entry.action) ||
        !CONTROL_STATUSES.includes(entry.status)) return false;
    if (entry.operationId !== undefined && entry.operationId !== null &&
        (typeof entry.operationId !== "string" ||
          !/^[A-Za-z0-9._:-]{1,200}$/.test(entry.operationId))) return false;
    return true;
  }

  // Keep every valid control record; malformed records are omitted with a
  // warning rather than making relationships and journal data unreadable.
  function cleanControlMap(raw, memberNumber, role) {
    const result = {};
    let dropped = 0;
    let total = 0;
    if (!isObject(raw)) return { result, dropped, total };
    for (const [peerId, controls] of Object.entries(raw)) {
      if (!validMember(peerId) || peerId === memberNumber || !isObject(controls)) {
        dropped += 1;
        continue;
      }
      const clean = {};
      for (const [controlId, record] of Object.entries(controls)) {
        const ownerPuppet = role === "imposed" ? memberNumber : peerId;
        const ownerPuppeteer = role === "imposed" ? peerId : memberNumber;
        if (!validControlRecord(record) || record.controlId !== controlId ||
            String(record.puppetAccountId) !== ownerPuppet ||
            String(record.puppeteerAccountId) !== ownerPuppeteer || total >= MAX_CONTROL_RECORDS) {
          dropped += 1;
          continue;
        }
        clean[controlId] = clone(record);
        total += 1;
      }
      if (Object.keys(clean).length) result[peerId] = clean;
    }
    if (dropped) {
      console.warn("[Puppet Client Storage] " + dropped + " invalid control record(s) were ignored; valid records were preserved.");
    }
    return { result, dropped, total };
  }

  function cleanControlHistory(raw) {
    if (!Array.isArray(raw)) return [];
    return raw.filter(validControlHistoryEntry).slice(-MAX_CONTROL_HISTORY).map(clone);
  }

  function controlCount(map) {
    let count = 0;
    for (const controls of Object.values(map || {})) {
      if (isObject(controls)) count += Object.keys(controls).length;
    }
    return count;
  }

  function validJournalEntry(entry) {
    return isObject(entry) &&
      typeof entry.id === "string" && /^[A-Za-z0-9._:-]{1,160}$/.test(entry.id) &&
      typeof entry.kind === "string" && /^[a-z][a-z0-9-]{0,40}$/.test(entry.kind) &&
      (entry.peer === null || !!validMember(entry.peer)) &&
      (entry.createdAt === undefined || Number.isFinite(entry.createdAt)) &&
      (entry.payload === undefined || isObject(entry.payload));
  }

  const OBSOLETE_ACTIVITY_TYPES = new Set([
    "safemode-enabled", "safemode-disabled", "safemode-overridden",
    "permission-granted", "permission-revoked"
  ]);

  function validActivityEntry(entry) {
    if (!isObject(entry)) return false;
    if (typeof entry.id !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(entry.id)) return false;
    if (typeof entry.ts !== "number" || !Number.isFinite(entry.ts) || entry.ts < 0) return false;
    if (typeof entry.type !== "string" || !/^[a-z][a-z0-9-]{0,60}$/.test(entry.type)) return false;
    if (typeof entry.category !== "string" || !/^[a-z][a-z0-9-]{0,40}$/.test(entry.category)) return false;
    if (entry.category === "safemode" || OBSOLETE_ACTIVITY_TYPES.has(entry.type)) return false;
    if (!validMember(entry.puppeteer) || !validMember(entry.puppet) ||
        String(entry.puppeteer) === String(entry.puppet)) return false;
    const validActor = value => value === null || value === undefined || !!validMember(value);
    if (!validActor(entry.actor) || !validActor(entry.subject)) return false;
    if (entry.actor != null && String(entry.actor) !== String(entry.puppeteer) &&
        String(entry.actor) !== String(entry.puppet)) return false;
    if (entry.subject != null && String(entry.subject) !== String(entry.puppeteer) &&
        String(entry.subject) !== String(entry.puppet)) return false;
    if (!["ok", "denied", "failed", "info"].includes(entry.outcome)) return false;
    if (entry.detail !== undefined && entry.detail !== null && typeof entry.detail !== "string") return false;
    if (typeof entry.detail === "string" && Array.from(entry.detail).length > 80) return false;
    if (JSON.stringify(entry).length > 600) return false;
    const shared = ROOT.PuppetClientActivityLog;
    if (shared && typeof shared.validate === "function") return !!shared.validate(entry);
    return true;
  }

  function pruneActivityLog(entries) {
    const unique = [];
    const seen = new Set();
    for (const entry of Array.isArray(entries) ? entries : []) {
      if (!validActivityEntry(entry) || seen.has(entry.id)) continue;
      seen.add(entry.id);
      unique.push(clone(entry));
    }
    unique.sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const byTether = new Map();
    for (const entry of unique) {
      const key = String(entry.puppeteer) + ":" + String(entry.puppet);
      if (!byTether.has(key)) byTether.set(key, []);
      byTether.get(key).push(entry);
    }
    const kept = [];
    for (const list of byTether.values()) kept.push(...list.slice(-MAX_ACTIVITY_PER_TETHER));
    kept.sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return kept.slice(-MAX_ACTIVITY_ENTRIES);
  }

  function cleanPositions(value) {
    if (!isObject(value)) return null;
    const clean = {};
    for (const key of ["panel", "bubble"]) {
      const item = value[key];
      if (isObject(item) && Number.isFinite(item.left) && Number.isFinite(item.top)) {
        clean[key] = {
          left: Math.max(0, Math.min(100000, Math.round(item.left))),
          top: Math.max(0, Math.min(100000, Math.round(item.top)))
        };
      }
    }
    return Object.keys(clean).length ? clean : null;
  }

  function cleanTextOverlay(value) {
    if (!isObject(value)) return null;
    const fonts = ["system", "arial", "serif", "mono", "rounded"];
    const positions = [
      "top-left", "top-center", "top-right", "middle-left", "center",
      "middle-right", "bottom-left", "bottom-center", "bottom-right"
    ];
    const text = typeof value.text === "string" && Array.from(value.text).length <= 280
      ? value.text : "";
    const color = typeof value.color === "string" && /^#[0-9a-f]{6}$/i.test(value.color)
      ? value.color.toLowerCase() : "#ffffff";
    const font = fonts.includes(value.font) ? value.font : "system";
    const fontSize = Number.isFinite(value.fontSize)
      ? Math.max(1, Math.min(10, value.fontSize)) : 4;
    const position = positions.includes(value.position) ? value.position : "center";
    const offsetX = Number.isInteger(value.offsetX) ? Math.max(-20, Math.min(20, value.offsetX)) : 0;
    const offsetY = Number.isInteger(value.offsetY) ? Math.max(-20, Math.min(20, value.offsetY)) : 0;
    return {
      enabled: value.enabled === true && text.trim().length > 0,
      text, color, font, fontSize, position, offsetX, offsetY,
      revision: Number.isSafeInteger(value.revision) && value.revision >= 0 ? value.revision : 0
    };
  }

  function readLegacy(key) {
    try {
      const raw = ROOT.localStorage?.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (error) {
      console.warn("[Puppet Client Storage] A legacy local setting could not be read.", error);
      return null;
    }
  }

  function create(memberRaw) {
    const memberNumber = validMember(memberRaw);
    if (!memberNumber) throw new TypeError("A valid logged-in member number is required.");
    const player = ROOT.Player;
    if (!player || String(Number(player.MemberNumber)) !== memberNumber) {
      throw new Error("The current game account does not match the requested storage identity.");
    }
    if (!isObject(player.ExtensionSettings)) {
      throw new Error("Player.ExtensionSettings is unavailable; account storage cannot be safely initialised.");
    }

    const existing = player.ExtensionSettings[KEY];
    let data;
    if (existing === undefined || existing === null) {
      data = {
        schemaVersion: VERSION,
        memberNumber,
        revision: 0,
        relationship: emptyRelationship(memberNumber),
        peers: {},
        features: {},
        controlSettings: {},
        controls: {},
        controlRequests: {},
        controlHistory: [],
        libraries: {},
        lastControlledPeer: null,
        panelPositions: null,
        journal: [],
        journalAcked: [],
        activityLog: [],
        migrations: { textOverlay: false, panelPositions: false, schema: VERSION }
      };
    } else {
      if (!isObject(existing) ||
          (existing.schemaVersion !== 1 && existing.schemaVersion !== 2 && existing.schemaVersion !== VERSION) ||
          existing.memberNumber !== memberNumber ||
          !validRelationship(existing.relationship, memberNumber) ||
          !isObject(existing.peers) || !isObject(existing.features) ||
          !isObject(existing.migrations) ||
          (existing.lastControlledPeer !== undefined && existing.lastControlledPeer !== null &&
            !validMember(existing.lastControlledPeer))) {
        throw new Error("Saved Puppet Client account data is invalid or from an unsupported version. It was left untouched.");
      }
      data = clone(existing);
      data.controlSettings = isObject(data.controlSettings) ? data.controlSettings : {};
      const cleanedImposed = cleanControlMap(data.controls, memberNumber, "imposed");
      const cleanedRequests = cleanControlMap(data.controlRequests, memberNumber, "requested");
      data.controls = cleanedImposed.result;
      data.controlRequests = cleanedRequests.result;
      data.controlHistory = cleanControlHistory(data.controlHistory);
      data.libraries = isObject(data.libraries) ? data.libraries : {};
      data.lastControlledPeer = data.lastControlledPeer ? validMember(data.lastControlledPeer) : null;
      data.panelPositions = cleanPositions(data.panelPositions);
      // Never silently discard durable journal entries on load. Every entry
      // in the journal is unacknowledged critical relationship state.
      data.journal = Array.isArray(data.journal)
        ? data.journal.filter(validJournalEntry) : [];
      data.journalAcked = Array.isArray(data.journalAcked)
        ? data.journalAcked
          .filter(id => typeof id === "string" && /^[A-Za-z0-9._:-]{1,160}$/.test(id))
          .slice(-MAX_ACKNOWLEDGED_IDS)
        : [];
      data.activityLog = pruneActivityLog(data.activityLog);
    }

    let migrationChanged = false;
    // Schema 1 -> 2 was additive for relationship data. Schema 2 -> 3 adds
    // control records/history without changing existing relationships, feature
    // state, controlSettings, libraries, journal or activity log. Schema 1
    // migrations keep their original empty-journal semantics.
    if (data.schemaVersion !== VERSION) {
      // Schema 1 commonly predates the durable journal. If it already contains
      // valid journal entries, keep them instead of clearing pending work.
      if (data.schemaVersion === 1) {
        data.journal = Array.isArray(data.journal)
          ? data.journal.filter(validJournalEntry) : [];
        data.journalAcked = Array.isArray(data.journalAcked)
          ? data.journalAcked.filter(id => typeof id === "string" && /^[A-Za-z0-9._:-]{1,160}$/.test(id))
            .slice(-MAX_ACKNOWLEDGED_IDS)
          : [];
      }
      data.schemaVersion = VERSION;
      data.migrations.schema = VERSION;
      migrationChanged = true;
    }
    if (!isObject(data.controls)) {
      data.controls = {};
      migrationChanged = true;
    }
    if (!isObject(data.controlRequests)) {
      data.controlRequests = {};
      migrationChanged = true;
    }
    if (!Array.isArray(data.controlHistory)) {
      data.controlHistory = [];
      migrationChanged = true;
    }
    if (data.migrations.controls === undefined) {
      data.migrations.controls = false;
      migrationChanged = true;
    }
    if (!Array.isArray(data.journal)) data.journal = [];
    if (!Array.isArray(data.journalAcked)) data.journalAcked = [];
    if (!Array.isArray(data.activityLog)) {
      data.activityLog = [];
      migrationChanged = true;
    }
    if (data.relationship.domBlocked === undefined) {
      data.relationship.domBlocked = null;
      migrationChanged = true;
    }
    if (data.lastControlledPeer === undefined) {
      data.lastControlledPeer = null;
      migrationChanged = true;
    }
    for (const peer of Object.values(data.peers)) {
      if (peer && peer.domBlocked === undefined) {
        peer.domBlocked = null;
        migrationChanged = true;
      }
    }
    // One-time cleanup of obsolete Safemode and Forced Speech permission fields.
    // Unrelated settings, peers, controls, journal and logs stay untouched.
    const cleanedOwn = stripLegacyRelationshipFields(data.relationship);
    if (JSON.stringify(cleanedOwn) !== JSON.stringify(data.relationship)) {
      data.relationship = cleanedOwn;
      migrationChanged = true;
    }
    if (ensureRestrictionDefaults(data.relationship)) migrationChanged = true;
    for (const [peerId, peer] of Object.entries(data.peers)) {
      if (!isObject(peer)) continue;
      const cleanedPeer = stripLegacyRelationshipFields(peer);
      if (JSON.stringify(cleanedPeer) !== JSON.stringify(peer)) {
        data.peers[peerId] = cleanedPeer;
        migrationChanged = true;
      }
      if (ensureRestrictionDefaults(data.peers[peerId])) migrationChanged = true;
    }
    // Older records have no Allow Tether Requests field: requests stay enabled.
    if (data.relationship.allowRequests === undefined) {
      data.relationship.allowRequests = true;
      migrationChanged = true;
    }
    if (existing != null && data.relationship.blocked === undefined) {
      data.relationship.blocked = false;
      migrationChanged = true;
    }
    if (!data.migrations.textOverlay && !data.features["text-overlay"]) {
      const oldOverlay = cleanTextOverlay(readLegacy(LEGACY_KEY_PREFIX + ".text-overlay.v1." + memberNumber));
      if (oldOverlay) {
        data.features["text-overlay"] = oldOverlay;
        data.migrations.textOverlay = true;
        migrationChanged = true;
      }
    }
    if (!data.migrations.panelPositions && !data.panelPositions) {
      const oldPositions = cleanPositions(readLegacy(LEGACY_KEY_PREFIX + ".ui.positions.v1"));
      if (oldPositions) {
        data.panelPositions = oldPositions;
        data.migrations.panelPositions = true;
        migrationChanged = true;
      }
    }

    let confirmedData = clone(data);
    let dataComparable = comparableSerialization(data);
    let pendingPreference = null;
    const timeoutFn = typeof ROOT.setTimeout === "function" ? ROOT.setTimeout.bind(ROOT) : null;
    const clearTimeoutFn = typeof ROOT.clearTimeout === "function" ? ROOT.clearTimeout.bind(ROOT) : null;

    function sync(next) {
      const serialized = JSON.stringify(next);
      if (serialized.length > MAX_RECORD_CHARS) {
        throw new RangeError("Puppet Client account data exceeds the safe storage limit.");
      }
      if (typeof ROOT.ServerPlayerExtensionSettingsSync !== "function") {
        throw new Error("ServerPlayerExtensionSettingsSync is unavailable; account data was not saved.");
      }
      const previous = player.ExtensionSettings[KEY];
      let lastError = null;
      for (let attempt = 0; attempt < SYNC_ATTEMPTS; attempt += 1) {
        player.ExtensionSettings[KEY] = clone(next);
        try {
          ROOT.ServerPlayerExtensionSettingsSync(KEY, true);
        } catch (error) {
          lastError = error;
          continue;
        }
        // Verify the account record actually contains the written state.
        const stored = player.ExtensionSettings[KEY];
        if (JSON.stringify(stored) === serialized) {
          data = clone(next);
          confirmedData = clone(next);
          dataComparable = comparableSerialization(data);
          return true;
        }
        lastError = new Error("Saved account data did not read back as written.");
      }
      if (previous === undefined) delete player.ExtensionSettings[KEY];
      else player.ExtensionSettings[KEY] = previous;
      throw new Error("Could not synchronise Puppet Client account data: " +
        (lastError && lastError.message ? lastError.message : String(lastError || "unknown error")));
    }

    if (existing == null || migrationChanged) sync(data);

    function clearPreferenceTimer(pending) {
      if (pending && pending.timer !== null && clearTimeoutFn) {
        try { clearTimeoutFn(pending.timer); } catch {}
      }
      if (pending) pending.timer = null;
    }

    function flushPendingPreference() {
      if (!pendingPreference) return true;
      const current = pendingPreference;
      clearPreferenceTimer(current);
      pendingPreference = null;
      const snapshot = clone(data);
      try {
        sync(snapshot);
      } catch (error) {
        data = clone(confirmedData);
        dataComparable = comparableSerialization(data);
        current.reject(error);
        throw error;
      }
      current.resolve(true);
      return true;
    }

    function schedulePreferenceFlush() {
      if (!pendingPreference || pendingPreference.timer !== null || !timeoutFn) return;
      pendingPreference.timer = timeoutFn(() => {
        if (!pendingPreference) return;
        pendingPreference.timer = null;
        try {
          flushPendingPreference();
        } catch (error) {
          console.warn("[Puppet Client Storage] Coalesced preference save failed and was rolled back.", error);
        }
      }, PREFERENCE_COALESCE_MS);
    }

    function queuePreference(mutator) {
      const next = clone(data);
      mutator(next);
      const nextComparable = comparableSerialization(next);
      if (nextComparable === dataComparable) {
        return pendingPreference ? pendingPreference.promise : Promise.resolve(true);
      }
      next.revision = Number(data.revision || 0) + 1;
      // Desired state is visible immediately to local readers, but the sync
      // promise resolves only after the verified server read-back succeeds.
      data = next;
      dataComparable = nextComparable;
      if (!pendingPreference) {
        let resolve;
        let reject;
        const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
        // Callers may ignore the promise (UI preference writes); failures still
        // reject it for callers that await confirmation, without unhandled noise.
        promise.catch(() => {});
        pendingPreference = { timer: null, promise, resolve, reject };
      }
      const promise = pendingPreference.promise;
      schedulePreferenceFlush();
      if (!timeoutFn) {
        try { flushPendingPreference(); } catch {}
      }
      return promise;
    }

    function mutate(mutator) {
      const next = clone(data);
      mutator(next);
      // Change-based persistence: identical snapshots do not trigger a server
      // sync or bump the account revision. This keeps room scans, startup and
      // repeated reconciliation from spamming ExtensionSettings writes.
      const nextComparable = comparableSerialization(next);
      if (nextComparable === dataComparable) {
        return clone(data);
      }
      next.revision = Number(data.revision || 0) + 1;
      // A critical write is always immediate. If a harmless preference write
      // is pending, merge it into this verified snapshot before returning.
      const pending = pendingPreference;
      if (pending) {
        clearPreferenceTimer(pending);
        pendingPreference = null;
      }
      try {
        sync(next);
      } catch (error) {
        data = clone(confirmedData);
        dataComparable = comparableSerialization(data);
        if (pending) pending.reject(error);
        throw error;
      }
      if (pending) pending.resolve(true);
      return clone(data);
    }

    const api = Object.freeze({
      memberNumber,
      key: KEY,
      getSnapshot: () => clone(data),
      getRelationshipRecord: () => clone(data.relationship),
      saveRelationshipRecord(record) {
        if (!validRelationship(record, memberNumber)) {
          throw new TypeError("Relationship snapshot does not belong to this account or has an invalid shape.");
        }
        mutate(next => { next.relationship = stripLegacyRelationshipFields(record); });
        return true;
      },
      saveWorldRecords(ownRecord, peerRecords) {
        if (!validRelationship(ownRecord, memberNumber) || !Array.isArray(peerRecords)) {
          throw new TypeError("World snapshots are invalid or do not belong to this account.");
        }
        const peers = {};
        for (const record of peerRecords) {
          const peer = validMember(record && record.memberNumber);
          if (!peer || peer === memberNumber || !validRelationship(record, peer)) {
            throw new TypeError("A peer world snapshot has an invalid identity or shape.");
          }
          peers[peer] = stripLegacyRelationshipFields(record);
        }
        mutate(next => {
          next.relationship = stripLegacyRelationshipFields(ownRecord);
          next.peers = peers;
        });
        return true;
      },
      getPeerRecord(peerRaw) {
        const peer = validMember(peerRaw);
        return peer ? clone(data.peers[peer] || null) : null;
      },
      savePeerRecord(peerRaw, record) {
        const peer = validMember(peerRaw);
        if (!peer || peer === memberNumber || !validRelationship(record, peer)) {
          throw new TypeError("Peer snapshot has an invalid member number or account-record shape.");
        }
        mutate(next => { next.peers[peer] = stripLegacyRelationshipFields(record); });
        return true;
      },
      removePeerRecord(peerRaw) {
        const peer = validMember(peerRaw);
        if (!peer || !data.peers[peer]) return false;
        mutate(next => { delete next.peers[peer]; });
        return true;
      },
      getAllRecords() {
        return [clone(data.relationship), ...Object.values(data.peers).map(clone)];
      },
      getFeatureState(featureId) {
        const key = String(featureId || "");
        return key ? clone(data.features[key] ?? null) : null;
      },
      setFeatureState(featureId, value) {
        const key = String(featureId || "");
        if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(key)) throw new TypeError("Invalid feature storage key.");
        const copy = clone(value);
        if (JSON.stringify(copy).length > 12000) throw new RangeError("Feature state is too large to save.");
        mutate(next => { next.features[key] = copy; });
        return true;
      },
      removeFeatureState(featureId) {
        const key = String(featureId || "");
        if (!key || !Object.prototype.hasOwnProperty.call(data.features, key)) return false;
        mutate(next => { delete next.features[key]; });
        return true;
      },
      getControlSettings(featureId, participantRaw) {
        const key = String(featureId || "");
        const participant = validMember(participantRaw);
        if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(key) || !participant || participant === memberNumber) return {};
        return clone(data.controlSettings?.[key]?.[participant] || {});
      },
      setControlSettings(featureId, participantRaw, settings) {
        const key = String(featureId || "");
        const participant = validMember(participantRaw);
        if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(key) || !participant || participant === memberNumber) {
          throw new TypeError("Control settings require a valid feature and a different participant account.");
        }
        const copy = clone(settings);
        if (!isObject(copy) || JSON.stringify(copy).length > 12000) {
          throw new TypeError("Control settings must be a small plain object.");
        }
        return queuePreference(next => {
          if (!isObject(next.controlSettings)) next.controlSettings = {};
          if (!isObject(next.controlSettings[key])) next.controlSettings[key] = {};
          next.controlSettings[key][participant] = copy;
        });
      },
      getControlLibrary(featureId) {
        const key = String(featureId || "");
        if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(key)) return null;
        const value = data.libraries && data.libraries[key];
        return isObject(value) ? clone(value) : null;
      },
      setControlLibrary(featureId, value) {
        const key = String(featureId || "");
        if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(key)) {
          throw new TypeError("Control library requires a valid feature key.");
        }
        const copy = clone(value);
        if (!isObject(copy) || JSON.stringify(copy).length > 12000) {
          throw new TypeError("Control library must be a small plain object.");
        }
        mutate(next => {
          if (!isObject(next.libraries)) next.libraries = {};
          next.libraries[key] = copy;
        });
        return true;
      },
      // ---- Authoritative imposed controls (this account is the Puppet) ----
      getImposedControls(puppeteerRaw) {
        const peer = puppeteerRaw == null ? null : validMember(puppeteerRaw);
        if (puppeteerRaw != null && !peer) return {};
        if (peer) return clone(data.controls?.[peer] || {});
        return clone(data.controls || {});
      },
      getImposedControl(puppeteerRaw, controlIdRaw) {
        const peer = validMember(puppeteerRaw);
        const controlId = String(controlIdRaw || "");
        if (!peer || !validControlId(controlId)) return null;
        const record = data.controls?.[peer]?.[controlId];
        return record ? clone(record) : null;
      },
      saveImposedControl(recordRaw, options = {}) {
        if (!validControlRecord(recordRaw)) {
          throw new TypeError("Imposed control record has an invalid shape.");
        }
        const record = clone(recordRaw);
        if (String(record.puppetAccountId) !== memberNumber) {
          throw new TypeError("An imposed control must belong to the current Puppet account.");
        }
        const peer = String(record.puppeteerAccountId);
        const existing = data.controls?.[peer]?.[record.controlId] || null;
        if (!existing && controlCount(data.controls) >= MAX_CONTROL_RECORDS) {
          throw new RangeError("The account control store is full; no existing control record was deleted.");
        }
        if (existing && existing.relationshipId === record.relationshipId) {
          if (existing.revision > record.revision) {
            const error = new Error("A stale control revision cannot replace a newer imposed control.");
            error.code = "STALE_CONTROL_REVISION";
            throw error;
          }
          if (existing.revision === record.revision &&
              (existing.enabled !== record.enabled ||
                JSON.stringify(existing.payload) !== JSON.stringify(record.payload))) {
            const restoreStateCorrection = options.allowRestoreState === true &&
              existing.operationId === record.operationId &&
              existing.enabled === record.enabled;
            if (!restoreStateCorrection) {
              const error = new Error("The same control revision cannot change payload or enabled state.");
              error.code = "CONTROL_REVISION_CONFLICT";
              throw error;
            }
          }
        }
        mutate(next => {
          if (!isObject(next.controls)) next.controls = {};
          if (!isObject(next.controls[peer])) next.controls[peer] = {};
          next.controls[peer][record.controlId] = record;
        });
        return clone(data.controls[peer][record.controlId]);
      },
      removeImposedControl(puppeteerRaw, controlIdRaw) {
        const peer = validMember(puppeteerRaw);
        const controlId = String(controlIdRaw || "");
        if (!peer || !data.controls?.[peer]?.[controlId]) return false;
        mutate(next => {
          delete next.controls[peer][controlId];
          if (!Object.keys(next.controls[peer]).length) delete next.controls[peer];
        });
        return true;
      },
      clearImposedControls(puppeteerRaw) {
        const peer = validMember(puppeteerRaw);
        if (!peer || !data.controls?.[peer]) return [];
        const removed = Object.values(data.controls[peer]).map(clone);
        mutate(next => { delete next.controls[peer]; });
        return removed;
      },
      // ---- Requested controls (this account is the Puppeteer) ----
      getRequestedControls(puppetRaw) {
        const peer = puppetRaw == null ? null : validMember(puppetRaw);
        if (puppetRaw != null && !peer) return {};
        if (peer) return clone(data.controlRequests?.[peer] || {});
        return clone(data.controlRequests || {});
      },
      getRequestedControl(puppetRaw, controlIdRaw) {
        const peer = validMember(puppetRaw);
        const controlId = String(controlIdRaw || "");
        if (!peer || !validControlId(controlId)) return null;
        const record = data.controlRequests?.[peer]?.[controlId];
        return record ? clone(record) : null;
      },
      saveRequestedControl(recordRaw) {
        if (!validControlRecord(recordRaw)) {
          throw new TypeError("Requested control record has an invalid shape.");
        }
        const record = clone(recordRaw);
        if (String(record.puppeteerAccountId) !== memberNumber) {
          throw new TypeError("A requested control must belong to the current Puppeteer account.");
        }
        const peer = String(record.puppetAccountId);
        const existing = data.controlRequests?.[peer]?.[record.controlId] || null;
        if (!existing && controlCount(data.controlRequests) >= MAX_CONTROL_RECORDS) {
          throw new RangeError("The account control request store is full; no existing request was deleted.");
        }
        if (existing && existing.relationshipId === record.relationshipId) {
          if (existing.revision > record.revision) {
            const error = new Error("A stale control revision cannot replace a newer requested control.");
            error.code = "STALE_CONTROL_REVISION";
            throw error;
          }
          if (existing.revision === record.revision &&
              (existing.enabled !== record.enabled ||
                JSON.stringify(existing.payload) !== JSON.stringify(record.payload))) {
            const error = new Error("The same control revision cannot change payload or enabled state.");
            error.code = "CONTROL_REVISION_CONFLICT";
            throw error;
          }
        }
        mutate(next => {
          if (!isObject(next.controlRequests)) next.controlRequests = {};
          if (!isObject(next.controlRequests[peer])) next.controlRequests[peer] = {};
          next.controlRequests[peer][record.controlId] = record;
        });
        return clone(data.controlRequests[peer][record.controlId]);
      },
      removeRequestedControl(puppetRaw, controlIdRaw) {
        const peer = validMember(puppetRaw);
        const controlId = String(controlIdRaw || "");
        if (!peer || !data.controlRequests?.[peer]?.[controlId]) return false;
        mutate(next => {
          delete next.controlRequests[peer][controlId];
          if (!Object.keys(next.controlRequests[peer]).length) delete next.controlRequests[peer];
        });
        return true;
      },
      clearRequestedControls(puppetRaw) {
        const peer = validMember(puppetRaw);
        if (!peer || !data.controlRequests?.[peer]) return [];
        const removed = Object.values(data.controlRequests[peer]).map(clone);
        mutate(next => { delete next.controlRequests[peer]; });
        return removed;
      },
      // Remove every control record associated with one ended relationship.
      clearControlsForPeer(peerRaw) {
        const peer = validMember(peerRaw);
        if (!peer) return { imposed: [], requested: [] };
        const imposed = data.controls?.[peer] ? Object.values(data.controls[peer]).map(clone) : [];
        const requested = data.controlRequests?.[peer]
          ? Object.values(data.controlRequests[peer]).map(clone) : [];
        if (!imposed.length && !requested.length) return { imposed: [], requested: [] };
        mutate(next => {
          delete next.controls?.[peer];
          delete next.controlRequests?.[peer];
        });
        return { imposed, requested };
      },
      getControlHistory: () => clone(data.controlHistory || []),
      appendControlHistory(entry) {
        if (!validControlHistoryEntry(entry)) {
          throw new TypeError("Control history entry has an invalid shape.");
        }
        if ((data.controlHistory || []).some(item => item.id === entry.id)) return true;
        mutate(next => {
          next.controlHistory = [...(next.controlHistory || []), clone(entry)].slice(-MAX_CONTROL_HISTORY);
        });
        return true;
      },
      getActivityLog: () => clone(data.activityLog || []),
      appendActivityLog(entry) {
        if (!validActivityEntry(entry)) {
          throw new TypeError("An activity log entry has an invalid shape or participant identity.");
        }
        // Replayed or mirrored events are idempotent by event id.
        if ((data.activityLog || []).some(item => item.id === entry.id)) return true;
        mutate(next => {
          next.activityLog = pruneActivityLog([...(next.activityLog || []), clone(entry)]);
        });
        return true;
      },
      getJournal: () => clone(data.journal || []),
      appendJournal(entry) {
        if (!validJournalEntry(entry)) {
          throw new TypeError("A durable relationship event needs a valid id, kind and peer.");
        }
        let changed = false;
        mutate(next => {
          if (!Array.isArray(next.journal)) next.journal = [];
          if (!Array.isArray(next.journalAcked)) next.journalAcked = [];
          const id = String(entry.id);
          // Already pending or already acknowledged: replay is idempotent.
          if (next.journal.some(item => item.id === id) ||
              next.journalAcked.includes(id)) return;
          if (next.journal.length >= MAX_JOURNAL_ENTRIES_HARD) {
            throw new RangeError("The durable relationship journal is full; no unacknowledged event was deleted.");
          }
          next.journal.push(clone(entry));
          changed = true;
        });
        return true;
      },
      ackJournal(ids) {
        const remove = new Set((Array.isArray(ids) ? ids : [ids]).map(String));
        if (!remove.size) return false;
        let removed = false;
        mutate(next => {
          const before = Array.isArray(next.journal) ? next.journal.length : 0;
          next.journal = (next.journal || []).filter(item => !remove.has(String(item.id)));
          removed = next.journal.length !== before;
          if (removed) {
            const acked = Array.isArray(next.journalAcked) ? next.journalAcked : [];
            for (const id of remove) {
              if (!acked.includes(id)) acked.push(id);
            }
            next.journalAcked = acked.slice(-MAX_ACKNOWLEDGED_IDS);
          }
        });
        return removed;
      },
      getJournalHealth() {
        const count = Array.isArray(data.journal) ? data.journal.length : 0;
        return {
          count,
          softLimit: MAX_JOURNAL_ENTRIES,
          healthy: count <= MAX_JOURNAL_ENTRIES
        };
      },
      getLastControlledPeer() {
        return data.lastControlledPeer || null;
      },
      setLastControlledPeer(peerRaw) {
        const peer = peerRaw == null ? null : validMember(peerRaw);
        if (peerRaw != null && !peer) throw new TypeError("Last controlled peer must be a valid member number.");
        if (peer === data.lastControlledPeer) return true;
        mutate(next => { next.lastControlledPeer = peer; });
        return true;
      },
      getPanelPositions: () => clone(data.panelPositions),
      setPanelPositions(value) {
        const positions = cleanPositions(value);
        return queuePreference(next => { next.panelPositions = positions; });
      },
      flush: () => flushPendingPreference(),
      getMigrationStatus: () => clone(data.migrations),
      sync: () => {
        if (pendingPreference) return flushPendingPreference();
        return sync(data);
      }
    });

    // Flush coalesced preferences when the page may be hidden or closed so a
    // quick tab switch or refresh does not drop a harmless UI change.
    if (typeof ROOT.addEventListener === "function") {
      const flushOnHide = () => {
        if (ROOT.document && ROOT.document.hidden === true) {
          try { flushPendingPreference(); } catch (error) {
            console.warn("[Puppet Client Storage] Could not flush preferences while hidden.", error);
          }
        }
      };
      const flushOnPageHide = () => {
        try { flushPendingPreference(); } catch (error) {
          console.warn("[Puppet Client Storage] Could not flush preferences before page exit.", error);
        }
      };
      try {
        ROOT.addEventListener("pagehide", flushOnPageHide);
        if (ROOT.document && typeof ROOT.document.addEventListener === "function") {
          ROOT.document.addEventListener("visibilitychange", flushOnHide);
        }
      } catch {}
    }
    return api;
  }

  ROOT.PuppetClientStorage = Object.freeze({
    create,
    key: KEY,
    version: VERSION,
    controlSchema: CONTROL_SCHEMA,
    maxControlHistory: MAX_CONTROL_HISTORY
  });
  console.info("[Puppet Client Storage] ExtensionSettings account store ready.");
})();

/* ===== Puppet Client source: Core/Logo.js ===== */
/* Puppet Client early logo asset.
 * Generated from the supplied root file puppetlogo.png (do not redesign).
 * Small 96x96 optimized PNG data URI for immediate minimised-control and
 * header rendering. Full Core/Branding.js remains deferred in runtime-3.
 */
(() => {
  "use strict";
  const ROOT = typeof window !== "undefined" ? window : globalThis;
  ROOT.PuppetClientLogo = Object.freeze({
    dataUri: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAYAAADimHc4AAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAACc3SURBVHhe7XwHdJvXleYfBEEQGI1oBEAUAiBINAIE2Hun2MXeiyg2SVQn1ShRUbOaJcuqrnGvcovieB0ntlMmxWnOZGayyYwnmWQndZLMTJJNNuP/o/899wGgKFhOdvesXBLec95hA8D37nf7ve/nuBVaoRVaoRVaoRVaoRVaoRVaoRVaoRVaoRV6G7qJ47gUjuPcHMdlchwXiS0fx3FWjuPkiW9Yof93snMc126UJN1cbgw+O5Ze//W9kYEf31a47ncfK9v+xqMVu4WnavcJl2vmhftKty6ey5/+/UKo/6drXTXfKjUErhglqps5jmuNAbZC/4eUoxTLDnQ5y75ya9G633+l64Lwy/FnhN9PfFL49zXPCv8y8KDwWucl4bONJ4XnG44IT9ctCM/WfVT4dOPNwldbzgivd9wt/Hvf48IfBp8RftnxkPD5ssPCEV//71bps16Wij44F9OUFUogDcdxM822/Ffvrdkp/GztM8Lvp/6b8Lc9dwjnSzcu9rsrEdI4oZMoIeZE4DjubZeI46CVKBBKcmAktQr3RmYWX191Qfhtw4PCSwX7hRZ9hOc47rmYZpg5jnNyHOfhOC4tto+/KjJIONHBTZntP/37vvuEP65/Ufh8+xlhnb8FdrkhzlRiGC1IODGknAQykRRykRSK6OLpK/0sE0l5+vsykNj7aNUYs3CsaAL3tu4R7mjfLRwuWiuMW6t/02sr++OO3AGcq9j0xvG8yV+NuGu/rBXLDv+la4qY47gdGwPtv/jhyBPCryafE04Xr0eG2rrENJJkmUjCGKwUyXhVdEEtkiFJLF9aGrGc1yz7mf4ef51UJEGRLYgn+0/it7tfwe/2vozXpx7F3w7chW90X1z8XtddwmNFO4WI3i3U2nKES2Wbhdc77xV+0vWwcDp3irdJtQ/HHPtfFFWtMke+9a3ue4TfTr8oLOSOQC2RLZmQGNOhFEn5KLNlxGBeI1ZAK1ZAL1bBIFbDKEmCUZyEZLbU7Hv6Hf2cxEU/zyzTYEfZMLYVDuBg5The6LoFX2o+g0s50zgVHsPBwAAeKZnDQ/mbIeXE7D2kZSNp1fhu613Cr1ofEybs1b/gOG514iHejyQScdyJW/KmhMXpV4QHKnfBJE1asttkVojxJOlqMZNyXidW8gaxik8Wq2lBK1JCxkkg4UQxcySGjJNCwUkh56RR88RJ4NGkYn/FBL655j4813gzZpxNqNQG4JAbMRNuw2ebT2B/Zj92+7uxNWM1f2vOOC5kjb/FdG12N+P37ZeFE/5hgeO4wcQDvZ/IFFBYXn6t7S7hZ8NPCbUp4eUSz8uZmZES45m068RKJInkxExewomZXdeJVQjp3BjLasE9nfvwQMd+HK1Zhw35XViT1YTJ8GrsrxjH5d6j+M6Gx/Gd0QfxUMkOfNQzwM97ezAf6MFWbxvMUg2qU8L4ePUCtgc6sM3Xxk94GnAxbx26TflxgYj7HT5dbsI/VJ4RDrq7FzmOK0s82PuBgg3myA/+58gnhU+tOk4mhR1SKhLzxHyy8UzqRcR8BU8mhKQ4XW1DX+YqHKiaxANtC3h55CK+M/0ofrDuMv52zcfw6sBFfHP4Tnxt9C58dfh2fLn3PF5qvwWXa/fi1uwJ7PX08fO+fn4+0Mfv8nXx231t/HZ/B7b429n/H3VV4t6iLSDmb/C1YNrXhFPBEchFEqYBBEIcCNrns+E5od9U+GOO49SJB3wvU+GArexXwtqXhFO5k0vqTc5xGfOZ8yT7TjaczEt/oA7f3/wMvjHyMXy+5yyuNBzCveXbcbF4BvuCfei3l2HCWYdb86bxSPUeXCrehINZg1gI9bG/7w32Ym+wn58P9vM7g93YGeji5/ydPEn8QtYg/Eob28u58ATmQ72M+WOeOhwPjaBInX4NAHEQFGIpf9o7LHjlKecTD/lepbwRe8V/CmteFma9UakTcSJiPk/hYlzyiflk65Mlaig5KfxaB3605Vk8UDGLE5E1uC1vErflT+FM4TR6HWWoc+XhePUMXltzP7699gE8vmofThRO4EDOEPZF+jEf6sOeUC/mw73YHe7Frqwe7CIQQj3YE+7HtLuJgU37aUjOwh3567HWW48N/hYcyh7GsK08EYA34iDYpbrF1uTsNz7EfYhyhvc0udotBb8Qxj8rbPG2ssOKl5i/XPJlvJbMjkTN68jBiqT4wtpLuNJ8BCdy12JHqBtD7ip0pBYjR5+Ozbk9+OH25/Dd6cfwSM0exrAD2YM4lDuM/dlD2Jc9gAPZQ9gfGcTeSD/7mb7OR/pxKG8Ua9Lr4JGxUJctg1iBC1mTWO9vRoMtF52OEpRoM5b8QOIiEBwf0QsGsYJKHO9Zkuep0v5eGH1R2B/s/xPMZ2aHohwWWlIEcn/rPL7YfwGnCicZ06RiZo/ZKrEG8Zudn8bHyrfhWO4anCmexrmS9ThbvB7nijfgbMl6nCgYx55IL3Zm9eBw7ggO54zgUM4wDuWO4GThBMIa19LnxfaF85Fx1Fuyccjfh0uhaZzOHIFWIr8uADEQKCL6B47jPph48PcEaT8kf+LnHQ8LjxbNxc3OksOlaCdudhjzJWpoxEoWUt7RtAOvjd6D0/kTDAC7YikThlgkwqtr7sZzzTfjXPF63F6+GfPZ/Vjnb8aAuwoN1jxEdG5Y5XoENA7sDffjRP5aHC9Yi2P5YwyYYwVroZeqmHmJfy453APpPdhPPsPXRfvEOmcdbvYPsNfFwtKliCi2BKlI/DvK4hPP/l6gtc+W7RX+ue2exXhMTYci6Y+GmsT8qNmh+F4jkkMpluHR9oP4xtBdOF+8ARdKZ+BVR51kXEqHgqvwo3VP4ULxRjxaswdN9mi4uIwpS9/7kuy4t2qWacex/LU4VTSFMyXrcKxwnGXGXqUVRzKHUar1wShRo0Lnx9nIOMp0XvaZ6XIz7o9sYp9HwqMSy2CX6hFWOjBgKsHDmZvwUHCjIOa404mHf7fJMuas+g9h5EXBp7Kww7BkKWp6opkti/MVvC6WXFF8/1TXzfjm4F24r2IOp4vXIVVphFgkhldlxWpbEbI0Lnx28DxeaDnBIp6b88eWwKGVLFVBI5Ff87ticwC3V25hpujW4mlcLN+MM6XrYZCqYZHqsNPXiY+X7cXzZfsx7+5EmykfjxfPYthRhUdyNqPJmM0AINOplyhRrPGg21SI9uQ8lCZ58A9lpxY32VaRKSpIZMK7RgaJ+vIfep8U9gd62OYlzO4z08MyXCorUKwfDTc1EHMcthb3419nnsVjtXtxonASVpke5cmZ2OBpxnxmL9pTCjGcWc+k/8GqXXiq4SBCWhd0YjVcMgus0mRYpHr02kqxNb0V3dYSVBqDSJOZkCLTojolgo9VzOLOim24t2oOwSQHVJwMYk7MIiGP3AKTJIlpWVBlx9NFe1ClCzAQSVskIjHL0hM0De2GXLxefl5Il5m+nsiHd4tKzkUmhR+33bdIakubllxNtJgm0O+oxEBlAyohWGR6/PeZx/FK+224s3IWcrEU2Ro3zuVvwK5gDxpTcpj5+vzIJXyu6xzTgEl/M3TiJOSovMhWefhstZfPUqbDITOj2hDG+rQmTLhWIUedxhhlkCXhhdYTjPlP1C2g21XOkjyrRAe9WMn2EWMwWw26LAYGaSZpLgkQnYM0gRaF0XEgHsvasnjRt5a0oDeRGe84pcvNrwh9V4ROa0HU9Cyz+8TEsNaNi6t34R+3PoXvb7uCQ5VT2FM6ih9PP4MHa/bAJNOw9xEIIY1rqTi3NqsFP1v/cTzffAx3Vm+HUaIFMTxb5UFE7eHDai8fUXuQo/bBp3DBKjXzFqkJbpkNXpkDCpEMT7cfxoutJ/FI7Tyo4kqST1pAgYBPaUOrvRD7cofxSN1ePFi1Aw0puQyYGADsLNeCEAUgU27F98rOCDlKx3fe7Ygo72J4Svhew0WqlbCoZ5n0kwRh2lyLcWcDJr1NOFo+jZ2FQ/i76UfxYP1uVFhC2OJrxy15FI+3oMDgYfWaJIkcrw7fhS92nseLq29Btj4DaVIb8pMCKNBEV06Sj89W0/KCwKCVpfLwmUo375WlQidSo9Dkxw8mHmcacKX5KKsDrfO24hMtx/ClrnP44urb8GzdIdyatw47/T24OWMIZomatJZl7DEQrtGCOAh3B6YXz3nHSAvevWppikR93//qeFwYtJfFpT9u+1mBjQ6wOikHlTI/MsQmpHAqeOUW9KfXsNJDhsyCIVc1tvk6cDpvCveWbMUFyk4DTfju+CP4ctcF7MzpZ84zqHTBKUtBqtQMt9SGkCIdeWo/ijRBFCRlMqlPk1nhlttQnBxEn6sabakli4fLJxZfH38UzzUfw/7cUXQ6SjGZ0YgSnR8+er3YCJ/YggKpGyPGchgkypgGsMXORICIOdEby7SAz1G58FrxScEtNbycyJd3inRb3S3/+eu2hwSSdOZ8GQAS1qGisJPsPiVeFHK6pSbYJFqYxEnQcQq4JEakSU3sZ4NICb1ICatEywp2x6rX418mn8Qn206i0ODDc/WH8MPhh/GPIw/gStMRHMhfg67UchTo/EiX2eCSmtHjrsTx/AlcbjiAK41H8GDVbmzP7EKqLBmvTdyHL3Sew53Vc8wP0f+yiXVwSJKRKjWwZZfomY+gwCHaYYv6grcCcNUXfCJnl7DRvoq0n9qa7ziNfaPmlHAxPLEUtsXMz1Jtn7pV1EwhxzacVgufyr48KmKOmV5DJWjKiAkoOvznBi/i9TWPoc1VysxagcGHTcE2XCzegM+1nsb3+u7Hvw49ih8OPYxv9NyOK21HcUfVNhwqWsuASJFor3Gwj7QewD+OPYqzpZugiu6N7YP+F9n8DJWV+QN6D5lOqleRFl8LgHgJgLgWjFurcCV7hyDiRPOJzLnh5LvJcuWPHU8IBVr3EgBkcpaFnqy+rxcreZKsAXct6lPyGJMtEh2sEj3MYi3UnJyFhnFmVTtz8KP1T2NDsA1FBh/2BHpxJDyC7b5OjKRWoyTJh4DMhgpdEBsyWnBf1Ry+2XsHfrPlBby570v43Y6X8Nrk/ThbsRH9ripYZDrcXD6Fn059HMeKptj/UHIyUBmE8hEylSUGP/pcFQwA+pkCiEQAJDEAlpshStL+pvCwEJJZv5jInxtNio3Ohn/714Y7hXjKHqv5LHW3YnE/rxereAUn5Zttheh1VVEUwrpdJHkpUh3KrWHM5vbj4+3H8YOJyzhUvBbTodWYyGjEhYIZ7PH3YdBWhTp9NgpVXoRkTnilVt4hTkaKSAsTpwF9n5uUjm5nBY6WTOK51cfw7cF78Z2h+3G5dh9msjrw6y3PY3ukF0GNC/kGD7RiJWM47bvSGEJXainlJwyQOABREJYASIyGmBl6KjwrjJkr/0DJaCKTbiRVPpk/J1zOn2XRD4EQt/8EAB2C2opxAJJEcr5I78eEt4nlBVlaFx5sO4hf7/kM3rz5W3hz4ev4+cwn8JnOM5gL9KDBlIcGQx6y5W74pXYEpHb2NU1qRqokGXay3bFlk5D9NjAQUkV6WERa2MR6BOSpqEoOY9LdgHydBy8PnV08VDCGO6tn8eber+Gnm57D/W37WdZdpg+g1VrIwLgKwDVawCKj60RD/IKzA7d5Rika6kxk0g2jD3Ki3d9vuCRsSKtnKr0MALbxaN3nKgBasZL3KWzYGuhgNn3IXIY787biTNUWjAeaUWkMs4jEJtIhTWyCR2KBR2qBW2qGTaJn2TPlAVapkcX5AUUaqnURjNnrkErOXWpEskTD/AhFV5RsOcnJS8xs0eeWmIKLG8LtCKjsGPHU43z1VjxcuQd9+gIUJ/vRaMlbAiDRD8S0gP19mRa8QQA06cL4RHhOkHCio4l8umHkl1kf+XXz/UKeJpp1xh1wvOwcByBa+1EyEMgx7gj2MOdbowlgVF+JdJERyZwyyqyYdJtjjNRJ1DBJtCzT9ckdCKnSEVZlIEuVjkxFGmqTc7Er1M9C0ixVBjKVabxHbmevN0t10JJTFyvZFAX5GyObnlDDLTHBKtLCKtKgS1WAcnkGas0R1BjDTMpp728DAC+O5QTLNSBDZsJLOfuEDJnx2UQ+3TBqMeR85cer7hLihTAGQDR5WcoBEgFIEsn4rf4OpMssUIvlcEmNcEiTYaAmfCxa0kuoYGZgtR6PPBUBhZMWH1C4+IDSxWcq05CpcCGgcKHSEMauyABcUivvV7p4n8LJe+WpvE+eyr6my6y8U2pGilTPPpc+n8Cn/2djQYAOXqmFRUFUdyrV+en7JQDiZmh5WeJ6foCiqhez54Uqjf+1RD7dKJJO22r/x7crTpHdu44GxEyQKGqC4gDQlMNUehPytR4WgWhECqTLU9BtK2UjJy6ZGWkyC++WWRjzMuR23qdIZYylRUyOMtrF+xUuvkDrx86sfqTJbOx3PoWD98rtfIbMxqfLbOxzXLIU3iE18Q6pkbdLk6EVKVCmz0StKcJ8UbxW1W0pRoHGQxVa1rNYDsCSI35LbWiZIw5tFXqS83/yTk1nm/e6On77cuECAyAeSVwLABusio+ZLAHQ56hEgzmHjZ2YJBoEFKmY9XexcJRsuVNq5qMgEAA2MikxqXYsAeFTOOFVOPmIOh17I8PIkMVBcvAe2fUBSJUm8zapgYXAXbYy9NjL2SwR9SUoR+m3liJb5WLMvj4AbESG1YaWO+I4AB/zTwnT5qrfcxxnS2TWjSDvLZ5BXI5sjQEgSvQByxMxNudDIMg5KU/FrgFnJWvAm8m+S43YEegGSWeq1HgtADICwMZnyKIgeBUEQhQIv8LJ2yTJ6LaXQ8XJoePUcEhMoNcRcPR++hwGgMxE0k8AMK3sc1Sg1VJAGTFrDJFgDFsrkCm3UWLGAIg74uVmiAGQYILidaEzGcPCnL2JIsJgIrNuBEUu+saFe4JTBACThFgUFG/ALG8/Lpkh0og8TQam0huZ9JEGkFPc7mN+gTHJKTMzpjEzJCdJvqoJHtIEhYPPiBXaurzVuK91Hz4+chq3NmxDoSnAfk+ApclS2OfQ55EGxAFQi+T8qKsG9aYcJiAEAAnGWls1PLIUxvi3ApCYEUfPuxyAY2l9wn5HB/EjN5FZN4Jybw9MCBf9rBIYB4DFyvGZn+sBQF/dMjNmMlqYM6R5TjIJW7xtCCqdvFWiZ7baKTUxBpIUEwDLQSDmJku0uH/1Pvxm92fxi7nn8W9zn8SbR76ON45+DRNZLUjiFGAOmJgvI/Nj5G3SZN4q1fMqkZyfTKtHpSHIEkUDy4Rl/JSzjgUFywGgMyQCIH4bDTiS1it81NlJ/MhLZNaNoNzzvjHhom/NtSaIRUFXG/DLc4E4CDTjuSVjNQs1aQqOavPkmAu0Xt4s0TJJJYl1ycgUxTSBgWBjZkgjUuFo6RS+v+4y7l41hzvqZnFv/S483X4EP9n6HBYPfxWF5gBMYm3U+S4BYAABQBqwzlGPYo2XwGcakCSSYSK1hkVGsSnst9WAOPMTAOAPu3qFhagGvCMABI+m9y3eE5i8LgC02SgAsT6wSBGfbmYdsk3uZjafQ5GQgpOx+k61Pos3iJNiABh5lzRqigiEuBY4pSl8WJeBV/rPsib7qbJ1uK1iIy7VbMc9q3bg8aYFvLn/K7iwajsN7VIIypi/BIBEzyeJFPwGVxPrmsWHA6hJM2GrhlmSxLQiCsByR/xnAcDJtAFhh435ALq3dsMpdZez9Q+Xs7bEo6CoCVrmiJcDEM0HojkBRRxjqdUo1HhYGEqH7bQUo8WYB71YzaIVYljUF8S1wMqWSazjO5zluK9mJ3Zn9+NgwSiOFo3jdPl6XKrZhrvr5vDDqct4ofs0c8xxAGL2HxaJnoSB9Y8zFXYWGBAAJAgEAOUHBEBiHnA9AOKJWByAOz3jwpSJRUF0r+2Gk2IipeJnn8mdvwaAmB+gzS5driAGx8bNY2VpMTpTitBozKF+AQtHVyWH0WcpowloBgDzAzIyQ6QBFt4oJmdNfQQdVtuLcLRgLWbD3diV3Y/9+SM4WjKOWys24FzVJnx39CE80rhA1U4GYhQAA3PAZIIoHN7ibIJbZmJ9YYNYyZskaoxZK1lZnATm7aT/Oj7gark7sFHoMeT/nOM4ZSKzbgg16MKvfb3oqECMjldCEwGIa0FsEo5pAZmGal0QfZZSFglRRbJY68WovZolYxSOUmjqkJngkqWw+k57Whmr8XsUdviUdsxHBrA11Im5SA/mcwdxqGgNTpROMk340fRlDGbUQitSLQEQZ75FouON4iR+q7uFGjCsTE7LKtVh1FLBegR/yvwsD0FjURBjPpnV50I7hGqV7+8T+XTDyCNLeeKbJScFj8x0HQCuOuKlSxcxh0zfZykdGLdWs41TzSekcGDMXkMmCHbqTFE+IDNDLZJjV94gXuo6g8cb92N/7giMUjWbiJvN6sb2rC7sivRib94wDheN4cnmg3ii5SC7SxCL/ym3WAIgRaIlELAlrZkaNsz8EABOaTKGLeVMYKIm6C0OeFlb8powlAGQLjPihcguwSU10OW/d4Y+yIkWXszdK3Qnsym1qwAsc8SxKWjWmmQhqUjOQKAmxkZnI/MBFBVRW3LCXodksQZWZi6SeYtED7/agSutR7GQM4iD+WvQ6izGlLcJAa0DdLVpT3Y/dkX6cLhwDOcrN+FC9RakykwwiDQsDI3G/9EQlOx/NMoyYENqPSvQJVPBj4XGJvSnlLALISoxk34GRqL9f5tyNFp1ETwR3CyIOO5gIp9uJNXckj4knM4Yjk9DJJohtnmSpDgA8RswZGs3pjWzYhgBQFI5Ya1hUQoxihwm1WxaU4txT9UcdmT1YDrQjObUAtxfswtmmRY+jR0bg+3YldOP6cwW9Lor4VenLga0LmQnk4NXUp84BoAhBoCGd8kIbDJRilg9Sk4JGLpNRdQ2TShDLKuEvtUELQFwwNm5eNjVRf6wMZFJN5LkHYa8n7+cuxDviC3VSK7VgmtBIA2g9uSUow5+uTVadharMG6pZJqQItFRQoYkkQLdjgpcKtuMfTlDaLDlYchTx/q++/KG2KAtmQCNVMnAGEyvQou9AHfXbMene06jw13OWp0OqSkGrI43SpJ4j8zCj1qrYklYtFFE++gwFrCiXEwD/pz9j9eBWB/k6dA2oU2f/e8cxyUlMumGUrJE+eCXCg4LBWrWE44DwA6yTAtiExJRZ6wWy9lh+s0lKFZnUBTEkqMhUyn8MhtMYg0DQCdSscvZvWnl6HCVIlufzqKeQwVrcLx4AocLxjATXI2t4S6644vtkS60pBaysXS6L/B85wl41Pbo5zH7r6PrT3xAbuOHU8qYQBAABERIYUeLIYfte3k3LCr9yyOga6SfnTmsSMWnwrsFi0T9zvUCllHTrZ4R4WTGEJkhppIxAJY746VoiMJOdn+Xk/CrtEHUa0Pxi9Z8Z3I+shUuss1MWik62hMZxJSvGVlaJ4JaJw7nrcHOSC92Zw/gYP4oThZP4UTxFI4VT2J9sBVVKWEczh3F9lAn7q7ajtlIL4u0CACy/8TwLKWD7zOXsD2RA6Z9RZQONOrDTJqvAhA3P28LANOAefvqxVvcA+/aiOKHS5QZ//Ll/MOCNnr5bmmDV0G4xhmziIgOl6dKQ3dyIXN8BECjPoJilYe1Lsk5Fxj8uLtyFlsz29HtLGcmZy7ci52RPrb25AxiX94wFvJG2Gjh7sgAghoHJnyNOEA3ZnKHMJvVycZhSPoJAPrsXHUa32UsYJkyZcKknbSXOm2IAUB7ubYT9lYTFC9DK0QSPB+cE8rU3l9yHKdKZM47RTufCG+j4aRr/AAD4dqcYAkAOmS6zIxRMxuWpdwAlZpMYgIzR5SszQTacEvBJGZD3SgzBZm9b3EUMWZvz+rGjkgfducMYE/uIHZm9+NAzihWWXOhksgwFWjGKlsOxjPqMRNYzYatTBIN8z+F6nS06LPZ/yUAiNEFKjfK1V4ajWF7+/MAROs/I6ZSPBaguwKik4lMeSdJXasN/voL+YcElVh6rTOOmqFYhTQ6qhJ3xnQpb8JSxRhL4GQq7ShSZ7CDEQDnimawkD2I7aEupMqToRepoZOosCFzNeYjg0wb5sI9sXygG8cLJxlQNPVGklxhDuJ4/lo8VLsbfe5KdvuSWqKlSV6s0oYYABSRkTksUXtQrMpYAuB6EdBywaI9klB9Mmun0KTNesfHUa5HOx8IbRTmXVdvQyaYoaVrqfFOGTEpV+nEyYr1+OepZ3GhcjPqrDmYDfVg2t2IXlcFpv0tsZFyKRs9IcdMY+0EwkLOMIuOFnKHsSd7AC3OIlZKoMY/hZdGaRI2BduxkD2Axxr2IVefwcCu0vhRq81kfkgjkrE9liV5UaBKY8NhxPzYWOKfkn5Mp1TjQd96uilzSyIz3g2SZKlS/+mrJcfp0sJ1MuOrTRoCgaINutN1tmYrNoc78XL7Gdxethm9zgpcKt6Mi0UbsTvcR7NDi3qJCgaRmtnwaHSkZOOMhUY/6u25qLSEkWfwoMyUyUbPyd5Tlkvmzq1Mwc6sXjaWvjd/CEqJDMVaD+yxscU4MwtV6chVupjmRs1PXAPeGn7S660SDV4J7xXylS56jsR75uJ206yjWbgc2roYt5HLzNASCAQAHeKWihl8d+RhNo854alnV4/yDV7Mhboxl9WD/TkjaLKz2JwxlGw4gUDfU97QYMljoyS02uxFuLVoHXJ16WzkkF5LixxwrsGDDcFW1FizcalyC+6u3oGTFetQYvSz+8HHy9ZjzFUDU/Sm5p/MfuP93zs8axf3Odoo8lmTyIR3lSSc6M4nQ9uoN8q0gEzR1RJ1tD7EnK5Iiqdab8bjdfsw5K6BW5WCQJIdbpkRmRoHi+eH0muQpkxheQIV0Iih9JV8CDGh3BhkV5mG06rZ/d+92QNYbS+MP8iD3UGjkJbMiVaqwMbMNuzN7meXt8+XbcSYZxVebT+LN2e/TPcUFgsNGey91zjf65ieUWMpngluFRSiD78rcf+fo4+4pcZvfyH/gFCvCy6ZouUhKR3Eq7HjoVXzOFu0Hi226K0aOSdBr7E4ej0o9iQUMiPJkiSWwZIfoJ+pjD2d3oSQ1olKUwhTnkb0uMqRqUnFRn8rXm6+BYOO6JAtNYIo0iGTV2UJY1OoDVtC7SxUrUmJ4I7STdgd6kFHWin+qfdeTDlq2Z7j0n+V+VHTk61w4NNZe4Qsme0H73jW+39B6VVa/398Mf+AQNd4lpkidl+YDhJIcuBM8TrcWjQNv9oef+wMP2gq4aktSPUZnVjBGiZUqqCIo0zvx8PFc7ireAu2ZXZiTfoq5miT2VKz2zWnCidwW9E0vt12EQcDvQxYajvS1Vg2AySWsmuxNqkOTlkyC1G708pB44rPNh7Eg/lb2F6W2/x4zG+RaPB8cJfQqM36Y+wpje9pquwy5vOv5OylEm08NGWmgQ5kkmpxtnSGlZJjV1jZ31p12fBJU1g2SpJLpQt6b0Ttwpcbz+BozhgG06sxml6HCU8jGq157O8UPZ0qmsa+nAFmihZyB/F3Lecxaq1gf6f4nyKvuP9p1oSZI6XvSTA608rx6Kq9eLhkNv77ayRfK5bjycBWYdhYSna/PfGw71XqGjKVLL4Y2S2kSZOXawIdjBXXaEKagKG8gP5G4WG+Mo3F6PR7inboCSm3Fa9j4+R9aVVM0snmD6ZVs6tNJNG9aZU4mDPMHm9wJH8MRwrW4GDeCF6oOsCuG1EiFq/xk43vNOSx5gvlKMTgoNaFB2p34c6STaDuWHyv9JU08WHfBmHSXEnMn0w85HudunuMBW98KndeCCtT45rAQIgfMpb4MA2gLLVKE72n61Nb8ZXVZ/Fyy0nMZw+wiCXXkLG41lOPEXcN+hzlGE2rhVNhQmtqEasB0esG02tQb8tFlTWM4bQqFCRFC4Vx5pNmNeuzGfBkEtkexFLcVraBgRir7LL9OaUGPOLfKAwbS4j544mHe79QTYM+61dXInNCgzaLHY4c8fL8IL60Ijnyk9Jhk+nx1dazeKxmN+gJijOBVmwJdqDemotqcxhr3HUYdddi0FUFusmen+zFgbxRZor6nBX8XKiLJzNEWvBS7RE0m9jNdwYyNYNqtSG2DxYccFFhmAm2saSPXkeLShMP+2eEBl3Wb2KPuHxfk9cnt37rfv96YdbeRPep2KHp8PHwlA495K3FTzc9j2P5E4yZ20Kd2JzZxh6oNOltRJezDEVGP2b8q9FkzV96+IZNrkeTowDdzjLsifRjLtzNyhS0DueP4tX6U6jWZTLGWsRJyJLZl8xMLMRk12LjPmGjrV44lzEmBGQWmnYOJB7m/Uo3KUTSu3c7Vgu3+8YFvzz6PIl4RupSmfGT8adxuWEBR/LWoMwcRE9aBTYG2jDhbcB6fyszPd4kW/xhHvHEiC1/kp09G2ImsxVbsjoYeFRH2pbVgdMFkzgRHEGdJRuf7TzL/EncHMbje1p5StfiqYxhYdpSI0g48RkKqxMP8ZdAfbW64I8u+caFdda6+FQFq+s/33ocmwNt2JsziC5XGatu7gz3YdzbwDTCIWfO/C3Mp6UQy3h63VxWNzZmrmY3KreGOjCb1cWAKEj2YiFnCH/TcRafaDwSb6iz97plxsVZe7Owz9EuRG6yf43juOrETf+lkVYuktw2Yq74r4/aO4RctWuRWo9Ut9lJjxqL9KHTWYZsvRvl5iB7QAc9hmaZg6SrQYmLJ5M06K7GbKgLm4Nt2BRqZ/ND5MApETtcsIaFvi80H4NTQVeaVHS5TthmbRTK1V565MAEx3EfSNzsXzJlpnxI/UiDMfuNw7mji8xkBDtYLF+U7GNdsGF3NXqd5awRnyj1y8BY+plAouIc+QwCk6YmBt1VrBZ0IG8Eu7L7cFvJBjJHi2kfSRZKVZ6vcBw3zHHchxI391dD5cnBXxzOHhW2hTrYc97I5peYAsK2YKdQaoo6z+swfrkmJP6eF4lEiBjcrHQ9k7kaNZZs7M8dZi3Nw/ljQpezhF73vo9u/r+QS25+dXuwW1jIHRJGM2oF6016wZ+U+juVRPZfkg98UEiTGQW3zCiYJUmLSnG04ZLI8Lgjpd6DQaJcdEoNQugmm+BXWoUKc1DIN3iE2XC3cCBvGCeKpoRyY/C/3s024nuN0pOlSQ+lKyz00At6Lic9Jpi6TN6bPijd4ZNbX6hI8v+y21AgTJqrhY3mVcIWa6OwyVIvbEypE9an1Anr2KoVplKqhQFjiVCvCf2hQJH2mlYsPxcrG9+Tobb9dirQLAyl1wgaierRxE2s0J8merZ/0Qc4btIglh9LkybfF5BZngzL7M8GZbZn0qXGh8wS9ZkPiz60jUZX32ZKOZXjuPUxgOkJ7iu0Qiu0Qiu0Qiu0Qiu0Qiu0Qiu0Qiu0Qiu0Qiu0Qiu0Qiu0Qiv010D/G7sHlTL4zVQzAAAAAElFTkSuQmCC"
  });
  console.info("[Puppet Client Logo] Early logo asset ready.");
})();

/* ===== Puppet Client source: Core/Puppeteer-Core.js ===== */

/* Puppet Client Puppeteer UI Core: Puppeteer role UI, feature registry and transport protocol.
 * Load before Puppeteer UI-Features.js. No platform-specific APIs are used here.
 */
(() => {
  "use strict";

  const ROOT = typeof window !== "undefined" ? window : globalThis;
  const LAYER_API = ROOT.PuppetClientLayers || {};
  const PANEL_Z = Number(LAYER_API.PANEL) || 2147483300;
  const PROTOCOL = "PUPPET/1";
  const MESSAGE_VERSION = 1;
  const own = (value, key) =>
    Object.prototype.hasOwnProperty.call(value, key);

  function createMemoryTransportPair() {
    const endpoints = [0, 1].map(side => {
      const listeners = new Set();
      let closed = false;

      return {
        send(packet) {
          if (closed) return false;

          const other = endpoints[1 - side];
          if (!other || other.closed) return false;

          let copy;
          try {
            copy = JSON.parse(JSON.stringify(packet));
          } catch {
            return false;
          }

          queueMicrotask(() => {
            if (!other.closed) {
              for (const puppet of [...other.listeners]) {
                try {
                  puppet(copy);
                } catch (error) {
                  console.error("[Puppet Client Puppeteer] Memory transport puppet error:", error);
                }
              }
            }
          });

          return true;
        },

        subscribe(puppet) {
          if (typeof puppet !== "function") {
            throw new TypeError("Transport puppet must be a function.");
          }

          listeners.add(puppet);
          return () => listeners.delete(puppet);
        },

        close() {
          closed = true;
          listeners.clear();
        },

        get closed() {
          return closed;
        }
      };
    });

    return {
      puppeteer: endpoints[0],
      puppet: endpoints[1]
    };
  }

  function create(options = {}) {
    let puppeteerId = String(
      options.id || `puppeteer-${Math.random().toString(36).slice(2, 9)}`
    );

    const features = new Map();
    const participants = new Map();
    const responseListeners = new Set();
    const statusListeners = new Set();
    const selectionListeners = new Set();
    const pending = new Map();
    const Controls = ROOT.PuppetClientControls || null;
    const lastControlRequests = new Map();
    const lastControlSyncAt = new Map();

    const requestTimeoutMs = Math.max(
      1000,
      Number(options.requestTimeoutMs) || 15000
    );

    let selectedId = null;
    let rememberedPeerId = null;
    const actionGates = new Map();
    let gateTickTimer = null;
    let transport = null;
    let unsubscribeTransport = null;
    let stopped = false;
    let sealed = false;
    let locallyBlocked = false;
    let domBlocked = false;
    let controlsRestricted = false;
    let authorizeParticipant = typeof options.authorizeParticipant === "function"
      ? options.authorizeParticipant : () => false;
    let requestSequence = 0;

    let panel;
    let bubble;
    let workspaceHost;
    let navHost;
    let navHome;
    let dashboard;
    let restrictionNotice;
    let statusLine;

    let minimized = false;
    let activeFeature = "dashboard";
    let dragCleanup = [];

    const UI_POSITION_KEY = "puppetclient.ui.positions.v1";
    function readUiPositions() {
      try {
        const saved = JSON.parse(localStorage.getItem(UI_POSITION_KEY) || "{}");
        const valid = value => value && Number.isFinite(value.left) && Number.isFinite(value.top)
          ? { left:value.left, top:value.top }
          : null;
        return { panel:valid(saved.panel), bubble:valid(saved.bubble) };
      } catch {
        return { panel:null, bubble:null };
      }
    }
    const uiPositions = readUiPositions();

    function saveUiPosition(kind,target) {
      const rect=target.getBoundingClientRect();
      uiPositions[kind]={left:Math.round(rect.left),top:Math.round(rect.top)};
      const store = ROOT.PuppetClientAccountStore;
      try {
        if (store && typeof store.setPanelPositions === "function") {
          store.setPanelPositions(uiPositions);
        } else {
          localStorage.setItem(UI_POSITION_KEY,JSON.stringify(uiPositions));
        }
      } catch (error) {
        console.warn("[Puppet Client] Could not persist panel position:", error);
      }
    }

    function setUiPositions(value) {
      const valid = item => item && Number.isFinite(item.left) && Number.isFinite(item.top)
        ? { left:item.left, top:item.top } : null;
      uiPositions.panel = valid(value && value.panel);
      uiPositions.bubble = valid(value && value.bubble);
      if (panel && uiPositions.panel) restoreUiPosition("panel", panel);
      if (bubble && uiPositions.bubble) restoreUiPosition("bubble", bubble);
      return true;
    }

    function restoreUiPosition(kind,target) {
      const saved=uiPositions[kind];
      if(!saved)return;
      const width=target.offsetWidth||(kind==="bubble"?44:760);
      const height=target.offsetHeight||(kind==="bubble"?44:360);
      const left=Math.max(0,Math.min(innerWidth-width,saved.left));
      const top=Math.max(0,Math.min(innerHeight-height,saved.top));
      target.style.left=left+"px";
      target.style.top=top+"px";
      target.style.right="auto";
      target.style.bottom="auto";
      target.style.transform="none";
    }

    const safeCall = (fn, value) => {
      try {
        fn(value);
      } catch (error) {
        console.error("[Puppet Client Puppeteer] Puppet error:", error);
      }
    };

    const notifyStatus = participant => {
      for (const fn of [...statusListeners]) {
        safeCall(fn, participant);
      }
    };

    const idFor = value => String(value);

    function participantIsAuthorized(memberNumber) {
      try { return authorizeParticipant(String(memberNumber)) === true; }
      catch (error) {
        console.warn("[Puppet Client] Puppet authorization check failed closed.", error);
        return false;
      }
    }

    function setAuthorization(callback) {
      if (typeof callback !== "function") {
        throw new TypeError("Participant authorisation must be a function.");
      }
      authorizeParticipant = callback;
      for (const id of [...participants.keys()]) {
        if (!participantIsAuthorized(id)) {
          participants.delete(id);
          if (selectedId === id) setSelected(null);
        }
      }
      restoreRememberedSelection();
      renderDashboard();
      return true;
    }

    function setSealed(value) {
      const nextSealed = value === true;
      const changed = sealed !== nextSealed;
      sealed = nextSealed;
      if (sealed) {
        // A seal is the only state that hides both the panel and its bubble.
        minimized = true;
        selectedId = null;
        clearAllActionGates();
        if (panel) panel.hidden = true;
        if (bubble) bubble.hidden = true;
        renderDashboard();
        return true;
      }
      // Unseal by restoring the normal minimised bubble only on the actual
      // sealed -> unsealed transition. Repeated account saves must not keep
      // collapsing a panel the player has deliberately opened.
      if (changed) setMinimized(true);
      restoreRememberedSelection();
      renderDashboard();
      return false;
    }

    function setDomBlocked(value) {
      const nextBlocked = value === true;
      const changed = domBlocked !== nextBlocked;
      domBlocked = nextBlocked;
      if (domBlocked) {
        if (selectedId !== null) setSelected(null);
        clearAllActionGates();
        for (const request of pending.values()) clearTimeout(request.timer);
        pending.clear();
      } else {
        restoreRememberedSelection();
      }
      applyDomBlockVisibility();
      renderDashboard();
      return changed;
    }

    // Consensual restriction: the Puppet's own client enforces this locally.
    // Ordinary Dom controls stop sending commands; Tethering and Safeword stay.
    function setControlsRestricted(value) {
      const nextRestricted = value === true;
      const changed = controlsRestricted !== nextRestricted;
      controlsRestricted = nextRestricted;
      if (restrictionNotice) {
        restrictionNotice.hidden = !controlsRestricted;
      }
      renderDashboard();
      return changed;
    }

    // A Dom Client block removes all Dom-side navigation and workspaces.
    // Only the Puppet-side Tethering tab stays visible until the block clears.
    function applyDomBlockVisibility() {
      if (!dashboard) return;
      if (domBlocked) {
        let active = activeFeature;
        const tether = features.get("tethering");
        if (tether) {
          active = "tethering";
        } else if (active !== "tethering") {
          active = "dashboard";
        }
        activeFeature = active;
        if (navHost) {
          for (const button of navHost.querySelectorAll("button[data-feature]")) {
            const featureId = button.dataset.feature;
            button.hidden = featureId !== "tethering";
            button.classList.toggle("active", featureId === active);
            button.setAttribute("aria-current", featureId === active ? "page" : "false");
          }
        }
        dashboard.hidden = true;
        for (const feature of features.values()) {
          if (feature.id === "tethering") {
            feature.nav.hidden = false;
            feature.workspace.hidden = false;
          } else {
            feature.nav.hidden = true;
            feature.workspace.hidden = true;
          }
        }
        return;
      }
      if (navHome) navHome.hidden = false;
      if (navHost) {
        for (const button of navHost.querySelectorAll("button[data-feature]")) {
          button.hidden = false;
          button.classList.toggle("active", button.dataset.feature === activeFeature);
          button.setAttribute("aria-current", button.dataset.feature === activeFeature ? "page" : "false");
        }
      }
      dashboard.hidden = activeFeature !== "dashboard";
      for (const feature of features.values()) {
        feature.nav.hidden = false;
        feature.workspace.hidden = feature.id !== activeFeature;
      }
    }

    function setBlocked(value) {
      const nextBlocked = value === true;
      const changed = locallyBlocked !== nextBlocked;
      locallyBlocked = nextBlocked;
      if (locallyBlocked) {
        minimized = true;
        selectedId = null;
        clearAllActionGates();
        if (panel) panel.hidden = true;
        if (bubble) bubble.hidden = true;
        renderDashboard();
        return true;
      }
      if (changed) setMinimized(true);
      restoreRememberedSelection();
      renderDashboard();
      return false;
    }

    const text = (tag, value, className) => {
      const node = document.createElement(tag);

      if (className) node.className = className;
      if (value !== undefined) node.textContent = String(value);

      return node;
    };

    function participantSnapshot() {
      return [...participants.values()].map(item => ({
        ...item,
        metadata: { ...item.metadata }
      }));
    }

    function syncBondedParticipants(records) {
      if (!Array.isArray(records)) throw new TypeError("Bonded Puppet records must be an array.");
      const next = new Map();
      for (const record of records) {
        if (!record || typeof record !== "object") continue;
        const numericId = Number(record.memberNumber ?? record.id);
        if (!Number.isSafeInteger(numericId) || numericId <= 0) continue;
        const id = String(numericId);
        if (!participantIsAuthorized(id)) continue;
        const previous = participants.get(id);
        const label = String(record.name || record.label || previous?.label || id).trim().slice(0, 80) || id;
        next.set(id, {
          id, label, bonded: true,
          lastResponse: previous?.lastResponse || "Mutually verified tether",
          metadata: { ...(previous?.metadata || {}), role: "puppet" }
        });
      }
      for (const [id, previous] of participants) {
        if (next.has(id)) continue;
        cancelPendingForPeer(id, "BOND_REVOKED");
        clearActionGate("release:" + id);
        clearActionGate("transfer:" + id);
        notifyStatus({ ...previous, bonded: false, lastResponse: "Relationship no longer verified" });
      }
      participants.clear();
      for (const item of next.values()) {
        participants.set(item.id, item);
        notifyStatus({ ...item, metadata: { ...item.metadata } });
      }
      // Fetch the Puppet's authoritative control records when it becomes
      // reachable. Repeated notifications are throttled; state exchange is
      // revision-aware and never overwrites a newer requested revision.
      for (const item of next.values()) {
        syncControlsForParticipant(item.id);
      }
      if (selectedId && !participants.has(selectedId)) setSelected(null);
      restoreRememberedSelection();
      renderDashboard();
      return participantSnapshot();
    }

    function updateParticipant(id, patch = {}) {
      const key = idFor(id);

      if (!key || key === "undefined" || key === "null") {
        throw new TypeError("Participant id is required.");
      }

      const previous = participants.get(key) || {
        id: key,
        bonded: false,
        metadata: {}
      };

      const next = {
        ...previous,
        ...patch,
        id: key,
        metadata: {
          ...previous.metadata,
          ...(patch.metadata || {})
        }
      };

      participants.set(key, next);
      notifyStatus({ ...next, metadata: { ...next.metadata } });
      renderDashboard();

      return { ...next, metadata: { ...next.metadata } };
    }

    function setSelected(id, options = {}) {
      const key = id == null ? null : String(id);

      if (key === selectedId) return;

      selectedId = key;
      if (key && options.remember !== false) rememberControlledPeer(key);

      const selected = key
        ? participants.has(key)
          ? {
              ...participants.get(key),
              metadata: { ...participants.get(key).metadata }
            }
          : null
        : null;

      for (const fn of [...selectionListeners]) {
        safeCall(fn, selected);
      }

      renderDashboard();
    }

    function emitResponse(message) {
      const record = {
        ...message,
        receivedAt: Date.now()
      };

      for (const fn of [...responseListeners]) {
        safeCall(fn, record);
      }

      const peer = participants.get(String(record.from));

      if (peer) {
        updateParticipant(peer.id, {
          lastResponse:
            record.result?.message ||
            record.error?.message ||
            record.status ||
            "Response received"
        });
      }
    }

    function receive(packet) {
      if (stopped || !packet || packet.protocol !== PROTOCOL ||
          packet.version !== MESSAGE_VERSION ||
          (packet.kind !== "response" && packet.kind !== "presence")) return;
      if (packet.to && String(packet.to) !== puppeteerId) return;
      const sender = String(packet.from || "");
      if (!sender || sender === puppeteerId || sender === "undefined") return;
      if (!participantIsAuthorized(sender)) {
        participants.delete(sender);
        if (selectedId === sender) setSelected(null);
        renderDashboard();
        return;
      }
      if (packet.kind === "presence") {
        if (!participants.has(sender)) return;
        const metadata = packet.metadata;
        if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return;
        updateParticipant(sender, { metadata: { ...metadata } });
        // An automatic Puppet-side timer expiry advances the authoritative
        // control record to a disabled tombstone revision. Fetch the snapshot
        // immediately so the next user command uses a newer revision and a
        // delayed command cannot reapply blindness after expiry.
        if (metadata.blindnessTimer && metadata.blindnessTimer.status === "expired") {
          syncControlsForParticipant(sender, true);
        }
        return;
      }
      const requestId = packet.requestId == null ? "" : String(packet.requestId);
      if (!requestId) return;
      const request = pending.get(requestId);
      if (!request || String(request.packet.to) !== sender) return;
      if (String(packet.to || "") !== puppeteerId ||
          String(packet.feature || "") !== request.packet.feature ||
          String(packet.command || "") !== request.packet.command ||
          !participants.has(sender)) return;
      if (request.controlRevision != null &&
          (packet.controlRevision == null ||
            Number(packet.controlRevision) !== Number(request.controlRevision))) return;
      if (request.timer) clearTimeout(request.timer);
      pending.delete(requestId);
      if (request.controlSync) {
        applyControlSnapshot(sender, packet.result);
      } else if (request.persistent) {
        requestedControlCompleted(request, sender, packet);
      }
      emitResponse(packet);
    }

    function sendPacket(fields) {
      if (stopped || !transport || typeof transport.send !== "function") {
        return false;
      }

      try {
        // Core-owned identity and protocol fields cannot be overridden.
        return transport.send({
          ...fields,
          protocol: PROTOCOL,
          version: MESSAGE_VERSION,
          from: puppeteerId,
          sentAt: Date.now()
        });
      } catch (error) {
        console.error("[Puppet Client Puppeteer] Transport send failed:", error);
        return false;
      }
    }

    function setIdentity(nextId) {
      const value = String(nextId ?? "").trim();
      if (!/^[1-9][0-9]*$/.test(value)) {
        throw new TypeError("Puppeteer identity must be a positive Bondage Club member number.");
      }
      if (transport) {
        throw new Error("Puppeteer identity cannot change while its transport is attached.");
      }
      if (puppeteerId === value) return false;
      puppeteerId = value;
      controlsRestricted = false;
      if (restrictionNotice) restrictionNotice.hidden = true;
      for (const request of pending.values()) clearTimeout(request.timer);
      pending.clear();
      if (selectedId !== null) setSelected(null);
      participants.clear();
      renderDashboard();
      updateConnectionStatus();
      return true;
    }

    function setTransport(nextTransport) {
      if (stopped) {
        throw new Error("Cannot attach a transport to a stopped Puppet Client Puppeteer.");
      }

      // Validate the replacement before changing the current connection.
      if (nextTransport !== null && nextTransport !== undefined) {
        if (
          typeof nextTransport.send !== "function" ||
          typeof nextTransport.subscribe !== "function"
        ) {
          throw new TypeError(
            "Transport must provide send(packet) and subscribe(handler)."
          );
        }
      }

      let nextUnsubscribe = null;

      // Subscribe first so a failed replacement leaves the old one intact.
      if (nextTransport) {
        nextUnsubscribe = nextTransport.subscribe(receive);

        if (typeof nextUnsubscribe !== "function") {
          throw new TypeError(
            "Transport subscribe(handler) must return an unsubscribe function."
          );
        }
      }

      if (unsubscribeTransport) {
        try {
          unsubscribeTransport();
        } catch (error) {
          console.warn("[Puppet Client Puppeteer] Previous transport cleanup failed:", error);
        }
      }

      transport = nextTransport || null;
      unsubscribeTransport = nextUnsubscribe;

      updateConnectionStatus();
      return true;
    }

    function cloneData(value) {
      try { return value == null ? value : JSON.parse(JSON.stringify(value)); }
      catch { return null; }
    }

    function nextRequestId() {
      return `${puppeteerId}:${Date.now().toString(36)}:${++requestSequence}`;
    }

    function sendCommand(
      command,
      payload = {},
      participantId = selectedId,
      featureId = ""
    ) {
      if (locallyBlocked) {
        throw new Error("Block Puppeteer is enabled on this account.");
      }
      if (domBlocked) {
        throw new Error("Your Puppeteer has blocked your Dom Client.");
      }
      if (sealed) {
        throw new Error("Puppeteer controls are sealed on this account.");
      }
      if (controlsRestricted) {
        throw new Error("Your Puppeteer has restricted your controls. Safeword and Tethering remain available.");
      }
      if (!participantId) {
        throw new Error("Select a Puppet before sending a command.");
      }
      if (!participantIsAuthorized(participantId)) {
        throw new Error("Control is allowed only for a verified Puppet tether.");
      }

      const peer = participants.get(String(participantId));
      if (!peer || !peer.bonded || !participantIsAuthorized(participantId)) {
        throw new Error("Control is allowed only for a mutually verified Puppet tether.");
      }

      if (typeof command !== "string" || !command.trim()) {
        throw new TypeError("Command name is required.");
      }

      const normalizedCommand = command.trim();
      const normalizedFeature = String(featureId || "");
      const targetId = String(participantId);
      rememberControlledPeer(targetId);

      const spec = Controls ? Controls.classifyCommand(normalizedCommand) : null;
      const requestId = nextRequestId();
      const packet = {
        kind: "command",
        to: targetId,
        requestId,
        feature: normalizedFeature,
        command: normalizedCommand,
        payload
      };
      const session = ROOT.PuppetBondSession;
      let requestedRecord = null;
      let store = null;
      let queued = false;

      if (spec && spec.persistent) {
        store = activeAccountStore();
        if (!Controls || !store || typeof store.saveRequestedControl !== "function") {
          throw new Error("The account control store is unavailable; the change was not sent.");
        }
        const relation = Controls.requestedRelationshipFor(store, targetId);
        if (!relation.ok) {
          throw new Error("A saved mutually verified tether is required before changing a control.");
        }
        const existing = store.getRequestedControl(targetId, spec.controlId);
        const sameLineage = !!(existing && existing.relationshipId === relation.relationshipId);
        const revision = sameLineage ? existing.revision + 1 : 1;
        const effectivePayload = spec.action === "clear" ? {} : cloneData(payload);
        const enabled = Controls.effectiveEnabled(spec.controlId, effectivePayload, spec.action);
        requestedRecord = Controls.createRecord({
          controlId: spec.controlId,
          enabled,
          puppetAccountId: targetId,
          puppeteerAccountId: puppeteerId,
          relationshipId: relation.relationshipId,
          revision,
          updatedAt: Date.now(),
          updatedBy: puppeteerId,
          source: "puppeteer",
          status: "pending",
          payload: effectivePayload,
          applied: false,
          appliedAt: null,
          lastError: null,
          operationId: requestId
        });
        // Persist the requested revision before any network attempt. A UI
        // change is never treated as saved merely because it was clicked.
        store.saveRequestedControl(requestedRecord);
        packet.controlId = spec.controlId;
        packet.controlRevision = revision;
        packet.operationId = requestId;

        // A newer change for the same control supersedes the older queued
        // request; the old journal entry is removed because revisions are
        // monotonic and the stale request can never win on the Puppet.
        const key = targetId + ":" + spec.controlId;
        const previousId = lastControlRequests.get(key);
        if (previousId && previousId !== requestId) {
          const old = pending.get(previousId);
          if (old) {
            if (old.timer) clearTimeout(old.timer);
            pending.delete(previousId);
          }
          try { session?.cancelControlCommand?.(previousId, targetId); } catch {}
        }
        lastControlRequests.set(key, requestId);

        if (session && typeof session.queueControlCommand === "function") {
          const queuedId = session.queueControlCommand({ requestId, puppetId: targetId, packet });
          if (!queuedId) {
            try {
              store.saveRequestedControl({
                ...requestedRecord, status: "failed", applied: false,
                lastError: "The control change could not be queued durably."
              });
            } catch {}
            throw new Error("The control change could not be queued durably.");
          }
          queued = true;
        }
      }

      const timer = setTimeout(() => {
        const request = pending.get(requestId);
        if (!request) return;
        request.timer = null;
        const synthetic = {
          protocol: PROTOCOL, version: MESSAGE_VERSION, kind: "response",
          from: request.packet.to, to: puppeteerId, requestId,
          feature: request.packet.feature, command: request.packet.command,
          status: "timeout", result: null,
          error: {
            code: "TIMEOUT",
            message: request.persistent
              ? "Saved and queued. The Puppet has not confirmed yet; delivery will retry automatically."
              : "No response before the request timed out."
          }
        };
        if (request.controlId) {
          synthetic.controlId = request.controlId;
          synthetic.controlRevision = request.controlRevision;
        }
        if (request.persistent) {
          // Keep the pending entry: a journal retry may still deliver and
          // confirm this exact revision later.
          request.timedOut = true;
          emitResponse(synthetic);
        } else {
          pending.delete(requestId);
          emitResponse(synthetic);
        }
      }, requestTimeoutMs);

      pending.set(requestId, {
        timer,
        packet,
        requestId,
        persistent: !!(spec && spec.persistent),
        controlId: requestedRecord ? requestedRecord.controlId : null,
        controlRevision: requestedRecord ? requestedRecord.revision : null,
        relationshipId: requestedRecord ? requestedRecord.relationshipId : null,
        queued
      });

      if (!sendPacket(packet)) {
        if (queued) {
          // Leave the pending entry and durable journal in place. The timeout
          // path will report the honest pending status if no confirmation arrives.
          emitResponse({
            protocol: PROTOCOL, version: MESSAGE_VERSION, kind: "response",
            from: targetId, to: puppeteerId, requestId,
            feature: normalizedFeature, command: normalizedCommand,
            status: "queued", result: null,
            controlId: requestedRecord?.controlId,
            controlRevision: requestedRecord?.revision,
            error: {
              code: "QUEUED",
              message: "Saved and queued for automatic delivery when the Puppet is reachable."
            }
          });
        } else {
          clearTimeout(timer);
          pending.delete(requestId);
          if (store && requestedRecord) {
            try {
              store.saveRequestedControl({
                ...requestedRecord, status: "failed", applied: false,
                lastError: "Transport could not send the command."
              });
            } catch {}
          }
          throw new Error("Transport could not send the command.");
        }
      }

      return requestId;
    }

    function requestedControlCompleted(request, sender, packet) {
      const session = ROOT.PuppetBondSession;
      try { session?.acknowledgeControlCommand?.(request.requestId, sender); } catch {}
      const store = activeAccountStore();
      if (!store || !Controls || !request.controlId) return;
      const current = store.getRequestedControl(sender, request.controlId);
      // A stale response must not overwrite a newer requested revision.
      if (!current || current.revision !== request.controlRevision ||
          current.operationId !== request.requestId) return;
      const ok = packet.status === "ok";
      const nowMs = Date.now();
      const next = {
        ...current,
        status: ok ? "confirmed" : "failed",
        applied: ok && current.enabled === true,
        appliedAt: ok && current.enabled === true ? nowMs : null,
        lastError: ok ? null : String(packet.error?.message || packet.status || "The Puppet rejected the change.").slice(0, 240)
      };
      try { store.saveRequestedControl(next); }
      catch (error) { console.warn("[Puppet Client] Could not record control result.", error); }
      try {
        store.appendControlHistory({
          id: "ch-resp-" + String(request.requestId).slice(0, 180),
          ts: nowMs,
          controlId: current.controlId,
          puppet: sender,
          puppeteer: puppeteerId,
          relationshipId: current.relationshipId,
          revision: current.revision,
          enabled: current.enabled,
          action: current.enabled ? "set" : "clear",
          status: next.status,
          operationId: current.operationId
        });
      } catch (error) {
        console.warn("[Puppet Client] Could not record control response history.", error);
      }
    }

    function applyControlSnapshot(sender, result) {
      const store = activeAccountStore();
      if (!store || !Controls || !result || !Array.isArray(result.controls)) return false;
      const relation = Controls.requestedRelationshipFor(store, sender);
      if (!relation.ok) return false;
      if (result.relationshipId && result.relationshipId !== relation.relationshipId) return false;
      let changed = false;
      for (const remote of result.controls) {
        if (!remote || !Controls.classifyCommand(remote.controlId + ".set", {
          controlId: remote.controlId, action: "set"
        })) continue;
        if (!Number.isSafeInteger(remote.revision) || remote.revision < 0) continue;
        if (remote.relationshipId && remote.relationshipId !== relation.relationshipId) continue;
        const existing = store.getRequestedControl(sender, remote.controlId);
        if (existing && existing.relationshipId === relation.relationshipId &&
            existing.revision > remote.revision) {
          // The Puppet is behind this Puppet's saved revision. The requested
          // record remains authoritative and the next user action or resync
          // will carry the newer revision.
          continue;
        }
        let next;
        try {
          next = Controls.createRecord({
            controlId: remote.controlId,
            enabled: remote.enabled === true,
            puppetAccountId: sender,
            puppeteerAccountId: puppeteerId,
            relationshipId: relation.relationshipId,
            revision: remote.revision,
            updatedAt: Number.isFinite(remote.updatedAt) ? remote.updatedAt : Date.now(),
            updatedBy: sender,
            source: "puppeteer",
            status: "confirmed",
            payload: cloneData(remote.payload) || {},
            applied: remote.applied === true,
            appliedAt: Number.isFinite(remote.appliedAt) ? remote.appliedAt : null,
            lastError: null,
            operationId: typeof remote.operationId === "string" ? remote.operationId :
              (existing && existing.operationId) || "sync-" + remote.controlId
          });
        } catch { continue; }
        if (existing && JSON.stringify(existing) === JSON.stringify(next)) continue;
        try {
          store.saveRequestedControl(next);
          changed = true;
        } catch (error) {
          // Same-revision divergence keeps the local record and reports it
          // through diagnostics rather than silently overwriting newer data.
          console.warn("[Puppet Client] Control snapshot could not be merged for " +
            remote.controlId + ":", error);
        }
      }
      if (changed) {
        notifyStatus({ ...(participants.get(String(sender)) || { id: String(sender), bonded: true }), metadata: {} });
      }
      return changed;
    }

    function syncControlsForParticipant(participantId, force = false) {
      if (stopped || !transport || !Controls) return false;
      const targetId = String(participantId);
      const peer = participants.get(targetId);
      if (!peer || !peer.bonded || !participantIsAuthorized(targetId)) return false;
      const current = Date.now();
      if (!force && current - (lastControlSyncAt.get(targetId) || 0) < 10000) return false;
      lastControlSyncAt.set(targetId, current);
      const requestId = nextRequestId();
      const packet = {
        kind: "command", to: targetId, requestId,
        feature: "control-sync", command: "controlState.get", payload: {}
      };
      const timer = setTimeout(() => {
        const request = pending.get(requestId);
        if (!request) return;
        pending.delete(requestId);
        emitResponse({
          protocol: PROTOCOL, version: MESSAGE_VERSION, kind: "response",
          from: targetId, to: puppeteerId, requestId,
          feature: "control-sync", command: "controlState.get",
          status: "timeout", result: null,
          error: { code: "TIMEOUT", message: "No control-state snapshot arrived." }
        });
      }, requestTimeoutMs);
      pending.set(requestId, { timer, packet, requestId, controlSync: true });
      if (!sendPacket(packet)) {
        clearTimeout(timer);
        pending.delete(requestId);
        return false;
      }
      return true;
    }

    function cancelPendingForPeer(peerRaw, reason = "RELATIONSHIP_ENDED") {
      const peer = String(peerRaw || "");
      if (!peer) return false;
      for (const [key, id] of [...lastControlRequests]) {
        if (key.startsWith(peer + ":")) {
          try { ROOT.PuppetBondSession?.cancelControlCommand?.(id, peer); } catch {}
          lastControlRequests.delete(key);
        }
      }
      for (const [requestId, request] of [...pending]) {
        if (String(request.packet.to) !== peer) continue;
        if (request.timer) clearTimeout(request.timer);
        pending.delete(requestId);
        if (request.persistent) {
          try { ROOT.PuppetBondSession?.cancelControlCommand?.(requestId, peer); } catch {}
        }
        emitResponse({
          protocol: PROTOCOL, version: MESSAGE_VERSION, kind: "response",
          from: peer, to: puppeteerId, requestId,
          feature: request.packet.feature, command: request.packet.command,
          status: "error", result: null,
          error: { code: reason, message: "The tether ended; this control change was not confirmed." },
          controlId: request.controlId || undefined,
          controlRevision: request.controlRevision || undefined
        });
      }
      lastControlSyncAt.delete(peer);
      return true;
    }

    function createWorkspace(featureId) {
      const key = String(featureId);
      const entry = features.get(key);

      if (!entry) {
        throw new Error(`Unknown feature: ${key}`);
      }

      return entry.workspace;
    }

    function activeAccountStore() {
      const store = ROOT.PuppetClientAccountStore;
      const member = Number(ROOT.Player?.MemberNumber);
      return store && Number.isSafeInteger(member) && member > 0 &&
        store.memberNumber === String(member) ? store : null;
    }

    function readRememberedPeer() {
      const store = activeAccountStore();
      try {
        const stored = store && typeof store.getLastControlledPeer === "function"
          ? store.getLastControlledPeer() : null;
        if (stored) return String(stored);
      } catch (error) {
        console.warn("[Puppet Client] Could not read the last controlled participant.", error);
      }
      return rememberedPeerId;
    }

    function rememberControlledPeer(id) {
      const key = id == null ? null : String(id);
      if (!key) return;
      rememberedPeerId = key;
      const store = activeAccountStore();
      try {
        if (store && typeof store.setLastControlledPeer === "function") {
          store.setLastControlledPeer(key);
        }
      } catch (error) {
        console.warn("[Puppet Client] Could not persist the last controlled participant.", error);
      }
    }

    function restoreRememberedSelection() {
      if (stopped || sealed || locallyBlocked || domBlocked) return false;
      if (selectedId && participants.has(selectedId) && participantIsAuthorized(selectedId)) {
        return true;
      }
      const candidate = readRememberedPeer();
      if (!candidate) return false;
      const item = participants.get(candidate);
      if (!item || !item.bonded || !participantIsAuthorized(candidate)) return false;
      setSelected(candidate, { remember: false });
      return true;
    }

    function clearActionGate(key) {
      const gate = actionGates.get(key);
      if (!gate) return;
      if (gate.timer) clearTimeout(gate.timer);
      actionGates.delete(key);
    }

    function clearAllActionGates() {
      for (const key of [...actionGates.keys()]) clearActionGate(key);
      if (gateTickTimer) {
        clearTimeout(gateTickTimer);
        gateTickTimer = null;
      }
    }

    function paintActionGate(gate, button) {
      gate.button = button;
      if (!button) return;
      const remaining = gate.readyAt - Date.now();
      if (remaining > 0) {
        button.disabled = true;
        button.textContent = gate.label + " (" + Math.ceil(remaining / 1000) + ")";
      } else {
        button.disabled = !!gate.baseDisabled;
        button.textContent = gate.readyLabel;
      }
    }

    function tickActionGates() {
      gateTickTimer = null;
      if (stopped) return;
      let waiting = false;
      const nowMs = Date.now();
      for (const [key, gate] of [...actionGates]) {
        if (nowMs - gate.startedAt > 60000) {
          clearActionGate(key);
          if (gate.button) {
            gate.button.disabled = !!gate.baseDisabled;
            gate.button.textContent = gate.label;
          }
          continue;
        }
        if (gate.readyAt > nowMs) waiting = true;
        paintActionGate(gate, gate.button);
      }
      if (waiting) gateTickTimer = setTimeout(tickActionGates, 200);
    }

    function bindConfirmButton(button, kind, peerId, label, readyLabel, baseDisabled, run) {
      const key = kind + ":" + String(peerId);
      const existing = actionGates.get(key);
      if (existing) {
        existing.label = label;
        existing.readyLabel = readyLabel;
        existing.baseDisabled = baseDisabled;
        existing.run = run;
        paintActionGate(existing, button);
      } else {
        button.textContent = label;
        button.disabled = !!baseDisabled;
      }
      button.addEventListener("click", () => {
        if (button.disabled || stopped) return;
        const nowMs = Date.now();
        const gate = actionGates.get(key);
        if (!gate) {
          const next = {
            startedAt: nowMs, readyAt: nowMs + 3000,
            label, readyLabel, button, baseDisabled, run
          };
          actionGates.set(key, next);
          paintActionGate(next, button);
          if (!gateTickTimer) gateTickTimer = setTimeout(tickActionGates, 200);
          return;
        }
        if (nowMs < gate.readyAt) return;
        clearActionGate(key);
        gate.run(gate.startedAt);
      });
    }

    function readSettings(featureId, participantId = selectedId) {
      const store = activeAccountStore();
      if (!store || !participantId) return {};
      try {
        let settings = store.getControlSettings(featureId, participantId);
        // The shared requested record is authoritative over legacy desired
        // form snapshots. All controls use their own id, never one shared key.
        const requested = typeof store.getRequestedControl === "function"
          ? store.getRequestedControl(participantId, featureId) : null;
        if (requested) {
          settings = {
            ...settings,
            state: cloneData(requested.payload),
            controlStatus: requested.status,
            controlRevision: requested.revision,
            controlApplied: requested.applied === true,
            controlError: requested.lastError || null
          };
        }
        return settings;
      } catch (error) {
        console.warn("[Puppet Client] Could not read saved control settings.", error);
        return {};
      }
    }

    function writeSetting(featureId, key, value, participantId = selectedId) {
      if (!participantId) {
        throw new Error("Select a participant before saving control settings.");
      }
      const store = activeAccountStore();
      if (!store || typeof store.setControlSettings !== "function") {
        throw new Error("The current account store is unavailable; control settings were not saved.");
      }
      const settings = store.getControlSettings(featureId, participantId);
      settings[key] = value;
      store.setControlSettings(featureId, participantId, settings);
      return value;
    }

    function controlStateFor(controlId, participantId = selectedId) {
      const store = activeAccountStore();
      if (!store || !participantId || typeof store.getRequestedControl !== "function") return null;
      try { return store.getRequestedControl(participantId, String(controlId)); }
      catch { return null; }
    }

    function controlStatusFor(controlId, participantId = selectedId) {
      const record = controlStateFor(controlId, participantId);
      if (!record) {
        return { status: "none", label: "Not set", enabled: false, revision: 0, applied: false, pending: false, error: null };
      }
      return {
        controlId: record.controlId,
        status: record.status,
        label: Controls ? Controls.statusLabel(record) : record.status,
        enabled: record.enabled === true,
        revision: record.revision,
        applied: record.applied === true,
        pending: record.status === "pending",
        failed: record.status === "failed",
        error: record.lastError || null
      };
    }

    function featureApi(featureId) {
      return Object.freeze({
        featureId,

        getSelectedParticipant: () =>
          selectedId && participants.has(selectedId)
            ? {
                ...participants.get(selectedId),
                metadata: { ...participants.get(selectedId).metadata }
              }
            : null,

        getParticipants: participantSnapshot,

        sendCommand: (command, payload, participantId) =>
          sendCommand(command, payload, participantId, featureId),

        getControlSetting: (controlId, key, fallback, participantId = selectedId) => {
          const settings = readSettings(String(controlId), participantId);
          return own(settings, key) ? settings[key] : fallback;
        },

        setControlSetting: (controlId, key, value, participantId = selectedId) =>
          writeSetting(String(controlId), key, value, participantId),

        getControlState: (controlId, participantId = selectedId) =>
          controlStateFor(controlId, participantId),

        getControlStatus: (controlId, participantId = selectedId) =>
          controlStatusFor(controlId, participantId),

        onResponse: callback => {
          if (typeof callback !== "function") {
            throw new TypeError("Response puppet must be a function.");
          }

          return onResponse(message => {
            if (message.feature === featureId) {
              callback(message);
            }
          });
        },

        onSelectionChange,

        onParticipantStatus,

        updateParticipant,
          createWorkspace,

        getSetting: (key, fallback, participantId = selectedId) => {
          const settings = readSettings(featureId, participantId);
          return own(settings, key) ? settings[key] : fallback;
        },

        setSetting: (key, value, participantId = selectedId) =>
          writeSetting(featureId, key, value, participantId),

        getLibrary: libraryId => {
          const store = activeAccountStore();
          if (!store || typeof store.getControlLibrary !== "function") return null;
          try {
            return store.getControlLibrary(libraryId ? String(libraryId) : featureId);
          } catch (error) {
            console.warn("[Puppet Client] Could not read saved control library.", error);
            return null;
          }
        },

        setLibrary: (value, libraryId) => {
          const store = activeAccountStore();
          if (!store || typeof store.setControlLibrary !== "function") {
            throw new Error("The current account store is unavailable; the saved list was not changed.");
          }
          store.setControlLibrary(libraryId ? String(libraryId) : featureId, value);
          return value;
        },

        setStatus: message => {
          if (statusLine) statusLine.textContent = String(message);
        }
      });
    }

    function onResponse(callback) {
      if (typeof callback !== "function") {
        throw new TypeError("Response puppet must be a function.");
      }

      responseListeners.add(callback);
      return () => responseListeners.delete(callback);
    }

    function onParticipantStatus(callback) {
      if (typeof callback !== "function") {
        throw new TypeError("Status puppet must be a function.");
      }

      statusListeners.add(callback);
      return () => statusListeners.delete(callback);
    }

    function onSelectionChange(callback) {
      if (typeof callback !== "function") {
        throw new TypeError("Selection puppet must be a function.");
      }

      selectionListeners.add(callback);
      return () => selectionListeners.delete(callback);
    }

    function activateFeature(id) {
      let target = id;
      if (domBlocked && target !== "tethering") {
        // Stale navigation references cannot reopen Dom-only views.
        target = features.has("tethering") ? "tethering" : "dashboard";
      }
      activeFeature = target;

      for (const button of navHost.querySelectorAll("button[data-feature]")) {
        const isActive = button.dataset.feature === target;
        button.classList.toggle("active", isActive);
        button.setAttribute("aria-current", isActive ? "page" : "false");
      }

      dashboard.hidden = target !== "dashboard" || domBlocked;

      for (const feature of features.values()) {
        const domOnlyHidden = domBlocked && feature.id !== "tethering";
        feature.workspace.hidden = domOnlyHidden || feature.id !== target;
      }
      const active = features.get(target);
      if (active && typeof active.activate === "function") {
        try { active.activate(); }
        catch (error) { console.error("[Puppet Client] Feature activation hook failed:", error); }
      }
    }

    function registerFeature(definition) {
      if (
        !definition ||
        typeof definition.id !== "string" ||
        !/^[a-z0-9][a-z0-9._-]*$/i.test(definition.id)
      ) {
        throw new TypeError(
          "Feature id must use letters, numbers, dot, underscore or hyphen."
        );
      }

      if (features.has(definition.id)) {
        throw new Error(`Feature already registered: ${definition.id}`);
      }

      if (typeof definition.mount !== "function") {
        throw new TypeError("Feature must provide mount(api, workspace).");
      }

      const workspace = text("section", undefined, "pc-workspace");
      workspace.id = `pc-workspace-${definition.id}`;
      workspace.setAttribute(
        "aria-label",
        definition.title || definition.id
      );

      const nav = text(
        "button",
        definition.title || definition.id,
        "pc-nav-button"
      );

      nav.type = "button";
      nav.dataset.feature = definition.id;
      nav.addEventListener("click", () => {
        activateFeature(definition.id);
      });

      workspaceHost.appendChild(workspace);
      navHost.appendChild(nav);

      const entry = {
        id: definition.id,
        title: definition.title || definition.id,
        workspace,
        nav,
        unmount: null,
        activate: typeof definition.activate === "function" ? definition.activate : null
      };

      features.set(definition.id, entry);

      try {
        const result = definition.mount(
          featureApi(definition.id),
          workspace
        );

        if (typeof result === "function") {
          entry.unmount = result;
        } else if (result && typeof result.unmount === "function") {
          entry.unmount = () => result.unmount();
        }
      } catch (error) {
        features.delete(definition.id);
        nav.remove();
        workspace.remove();
        throw error;
      }

      workspace.hidden = activeFeature !== definition.id;
      if (domBlocked && definition.id !== "tethering") {
        nav.hidden = true;
        workspace.hidden = true;
        applyDomBlockVisibility();
      }

      return () => unregisterFeature(definition.id);
    }

    function unregisterFeature(id) {
      const key = String(id);
      const entry = features.get(key);

      if (!entry) return false;

      try {
        entry.unmount?.();
      } catch (error) {
        console.error("[Puppet Client Puppeteer] Feature cleanup failed:", error);
      }

      entry.nav.remove();
      entry.workspace.remove();
      features.delete(key);

      if (activeFeature === key) {
        activateFeature(domBlocked ? "tethering" : "dashboard");
      }
      if (domBlocked) applyDomBlockVisibility();

      return true;
    }

    function renderDashboard() {
      if (!dashboard) return;
      const total = participants.size;
      const summary = dashboard.querySelector("[data-summary]");
      const list = dashboard.querySelector("[data-participants]");
      if (!summary || !list) return;
      if (domBlocked) {
        // The whole Dom dashboard is hidden while blocked. Clear stale rows
        // so no Dom controls remain in the DOM or through old references.
        summary.textContent = "Dom Client blocked by your Puppeteer";
        list.replaceChildren();
        if (selectedId !== null) setSelected(null);
        return;
      }
      summary.textContent = total + (total === 1 ? " tethered Puppet" : " tethered Puppets");
      if (summary.className !== undefined) {
        summary.className = "pc-pill " + (total ? "pc-pill--accent" : "pc-pill--muted");
      }
      list.replaceChildren();
      if (!total) {
        const empty = text("div", undefined, "pc-empty");
        empty.append(
          text("strong", "No Puppets yet"),
          text("span", "Open Tethering to send a tether request.")
        );
        list.appendChild(empty);
      }
      for (const peer of [...participants.values()].sort((a, b) =>
        String(a.label || a.id).localeCompare(String(b.label || b.id))
      )) {
        const selected = selectedId === peer.id;
        const card = text("article", undefined, `pc-peer${selected ? " selected" : ""}`);
        const row = text("div", undefined, "pc-peer-row");
        const identity = text("div", undefined, "pc-peer-identity");
        identity.append(
          text("strong", peer.label || peer.id, "pc-peer-name"),
          text("p", `Player ID ${peer.id} · ${peer.lastResponse || "Mutually verified tether"}`, "pc-peer-meta")
        );
        row.append(identity, text("span", peer.bonded ? "Active" : "Released", "pc-pill " + (peer.bonded ? "pc-pill--ok" : "pc-pill--muted")));
        card.appendChild(row);
        const controls = text("div", undefined, "pc-peer-actions");
        const select = text("button", selected ? "Selected" : "View Puppet", "pc-button " + (selected ? "" : "pc-button--primary"));
        select.type = "button";
        if (selected) select.setAttribute("aria-pressed", "true");
        select.disabled = domBlocked || !peer.bonded || !participantIsAuthorized(peer.id);
        select.title = selected ? "This is the current target" : "Select " + (peer.label || peer.id) + " as the current target";
        select.addEventListener("click", () => {
          setSelected(peer.id);
          renderDashboard();
          updateSelectionLabel();
        });
        const swap = text("button", "Transfer Control", "pc-button");
        swap.type = "button";
        swap.title = "Transfer control of " + (peer.label || peer.id) + " to another player (3 second confirm)";
        const swapDisabled = domBlocked || !peer.bonded || !participantIsAuthorized(peer.id);
        bindConfirmButton(swap, "transfer", peer.id, "Transfer Control", "Confirm Transfer",
          swapDisabled, startedAt => {
            try {
              const result = ROOT.PuppetBondSession?.handleAction?.({
                type: "transfer", puppetMemberNumber: Number(peer.id), initiatedAt: startedAt
              });
              if (result && result.ok === false && statusLine) statusLine.textContent = result.message || "Transfer Control was rejected.";
            } catch (error) {
              console.warn("[Puppet Client] Transfer Control failed:", error);
            }
          });
        const release = text("button", "Release", "pc-button pc-button--danger");
        release.type = "button";
        release.title = "Release " + (peer.label || peer.id) + " (3 second confirm)";
        const releaseDisabled = domBlocked || !peer.bonded || !participantIsAuthorized(peer.id);
        bindConfirmButton(release, "release", peer.id, "Release", "Confirm Release",
          releaseDisabled, startedAt => {
            try {
              const result = ROOT.PuppetBondSession?.handleAction?.({
                type: "release", puppetMemberNumber: Number(peer.id), initiatedAt: startedAt
              });
              if (result && result.ok === false && statusLine) statusLine.textContent = result.message || "Release was rejected.";
            } catch (error) {
              console.warn("[Puppet Client] Release failed:", error);
            }
          });
        controls.append(select, swap, release);
        card.appendChild(controls);
        list.appendChild(card);
      }
      updateSelectionLabel();
    }

    function updateSelectionLabel() {
      const label = panel?.querySelector("[data-selection]");
      const meta = panel?.querySelector("[data-target-meta]");
      const state = panel?.querySelector("[data-target-state]");
      if (!label) return;

      const peer = selectedId
        ? participants.get(selectedId)
        : null;

      label.textContent = peer
        ? (peer.label || peer.id)
        : "No Puppet selected";
      if (meta) {
        meta.textContent = peer
          ? `Player ID ${peer.id} · ${peer.bonded ? "Verified connection" : "Tether not verified"}`
          : "Select a Puppet below or open one from Tethering.";
      }
      if (state) {
        state.textContent = peer ? (peer.bonded ? "Connected" : "Not verified") : "No target";
        state.className = "pc-pill " + (peer ? (peer.bonded ? "pc-pill--ok" : "pc-pill--warn") : "pc-pill--muted");
      }
    }

    function updateConnectionStatus() {
      if (!statusLine) return;

      statusLine.textContent = transport
        ? "Transport ready"
        : "No transport connected";
      if (statusLine.dataset) statusLine.dataset.state = transport ? "ok" : "warn";
    }

    function setMinimized(value) {
      if (sealed || locallyBlocked) {
        minimized = true;
        if (panel) panel.hidden = true;
        if (bubble) bubble.hidden = true;
        return;
      }
      minimized = Boolean(value);
      panel.hidden = minimized;
      bubble.hidden = !minimized;

      if (!minimized) {
        panel.focus({ preventScroll: true });
        // Opening the full panel is the first user need for the deferred UI
        // bundle (branding image and control workspaces). It is never needed
        // for core startup, health or Puppet-side execution.
        try {
          const load = ROOT.PuppetClientRuntime && ROOT.PuppetClientRuntime.loadOptionalBundles;
          if (typeof load === "function") {
            const pending = load();
            if (pending && typeof pending.catch === "function") pending.catch(() => {});
          }
        } catch {}
      }
    }

    function makeDraggable(handle, target, clickAction) {
      let pointer = null;
      let originX = 0;
      let originY = 0;
      let left = 0;
      let top = 0;
      let moved = false;

      const down = event => {
        if (
          event.button !== 0 ||
          (event.target.closest("button") && target !== handle)
        ) {
          return;
        }

        pointer = event.pointerId;
        moved = false;

        const rect = target.getBoundingClientRect();

        originX = event.clientX;
        originY = event.clientY;
        left = rect.left;
        top = rect.top;

        handle.setPointerCapture(pointer);
        event.preventDefault();
      };

      const move = event => {
        if (pointer !== event.pointerId) return;

        const dx = event.clientX - originX;
        const dy = event.clientY - originY;

        moved ||= Math.abs(dx) + Math.abs(dy) > 4;

        if (!moved) return;

        target.style.left =
          `${Math.max(0, Math.min(innerWidth - target.offsetWidth, left + dx))}px`;

        target.style.top =
          `${Math.max(0, Math.min(innerHeight - target.offsetHeight, top + dy))}px`;

        target.style.right = "auto";
        target.style.bottom = "auto";
        target.style.transform = "none";
      };

      const up = event => {
        if (pointer !== event.pointerId) return;

        pointer = null;

        if (!moved) {
          clickAction?.();
        } else {
          saveUiPosition(target === panel ? "panel" : "bubble", target);
        }
      };

      const cancel = () => {
        pointer = null;
      };

      handle.addEventListener("pointerdown", down);
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up);
      handle.addEventListener("pointercancel", cancel);

      dragCleanup.push(() => {
        handle.removeEventListener("pointerdown", down);
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", up);
        handle.removeEventListener("pointercancel", cancel);
      });
    }

    function brandingSource() {
      // Prefer the full deferred branding asset once runtime-3 has loaded. The
      // small eager logo in runtime-1 is available before panel creation so the
      // minimised control never shows the placeholder P first.
      const candidates = [ROOT.PuppetClientBranding, ROOT.PuppetClientLogo];
      for (const branding of candidates) {
        if (branding && typeof branding.dataUri === "string" &&
            branding.dataUri.startsWith("data:image/png;base64,")) {
          return branding.dataUri;
        }
      }
      return "";
    }

    function applyBrandingImages() {
      const src = brandingSource();
      if (!src) return false;
      const scope = document.body || document;
      const images = scope && typeof scope.querySelectorAll === "function"
        ? [...scope.querySelectorAll("img[data-pc-brand-logo]")] : [];
      for (const img of images) {
        if (img.src !== src) img.src = src;
        img.hidden = false;
        if (img.dataset) img.dataset.brandFailed = "";
        const parent = img.parentElement || img.parent;
        const fallback = parent && typeof parent.querySelector === "function"
          ? parent.querySelector(".pc-brand-fallback") : null;
        if (fallback) fallback.hidden = true;
      }
      return images.length > 0;
    }
    ROOT.PuppetClientApplyBranding = applyBrandingImages;

    function createLogoImage(alt) {
      const img = document.createElement("img");
      img.className = "pc-brand-logo";
      img.alt = String(alt || "Puppet Client logo");
      img.draggable = false;
      img.decoding = "async";
      if (img.dataset) img.dataset.pcBrandLogo = "";
      img.setAttribute?.("data-pc-brand-logo", "");
      const src = brandingSource();
      if (src) {
        img.src = src;
        img.hidden = false;
      } else {
        img.hidden = true;
      }
      // The logo is the primary visual. The P fallback is only revealed when
      // the real image fails to load.
      img.addEventListener("error", () => {
        img.hidden = true;
        if (img.dataset) img.dataset.brandFailed = "true";
        const parent = img.parentElement || img.parent;
        const fallback = parent && typeof parent.querySelector === "function"
          ? parent.querySelector(".pc-brand-fallback") : null;
        if (fallback) fallback.hidden = false;
      });
      return img;
    }

    function buildUI() {
      const style = text("style");
      style.id = "pc-core-style";

      style.textContent = `
      /* Shared design tokens and component styles for the whole Puppet Client UI.
       * Tokens live on the panel, bubble and standalone popup so every screen
       * and dialog shares one visual language without touching game CSS. */
      :is(#pc-puppeteer,#pc-bubble,.pc-tether-popup,.pc-orgasm-popup,.pc-error-badge){
        --pc-bg:#0c0a10;--pc-bg-sidebar:#08070c;--pc-bg-header:#141019;--pc-bg-panel-top:#100d15;--pc-bg-header-deep:#0d0b12;--pc-bg-workspace:#0e0b13;
        --pc-surface-1:#18151e;--pc-surface-2:#211d27;--pc-surface-3:#2a2531;
        --pc-surface-hover:#342d3c;--pc-surface-active:#3d3546;
        --pc-surface-elevated:#27212d;--pc-well:#0d0a12;--pc-preview-top:#0d0a12;--pc-preview-bottom:#050408;
        --pc-border:#3a3242;--pc-border-soft:#2b2532;--pc-border-strong:#91859b;--pc-border-accent:#c05f8c;--pc-scrollbar:#9c8598;
        --pc-accent:#c2347b;--pc-accent-hover:#c83b84;--pc-accent-strong:#a52368;--pc-accent-deep:#79194f;
        --pc-accent-tint:#2c1724;--pc-accent-tint-strong:#3a1e32;
        --pc-accent-grad-from:#b83076;--pc-accent-grad-to:#9c2761;
        --pc-accent-grad-hover-from:#be357d;--pc-accent-grad-hover-to:#a32b6c;
        --pc-accent-text:#f4aecd;--pc-accent-soft:#fbdce9;--pc-accent-ink:#fffafc;
        --pc-accent-rgb:194,52,123;--pc-soft-rgb:251,220,233;
        --pc-accent-muted:#df97b6;
        --pc-card-bg:linear-gradient(180deg,var(--pc-surface-2) 0%,var(--pc-surface-1) 72%);
        --pc-card-bg-quiet:linear-gradient(180deg,var(--pc-surface-1),var(--pc-bg-panel-top));
        --pc-well-bg:linear-gradient(180deg,#0b0810,var(--pc-well));
        --pc-selected-from:rgba(var(--pc-accent-rgb),.16);--pc-selected-hover-from:rgba(var(--pc-accent-rgb),.23);--pc-selected-to:#2f1a29;
        --pc-selected-bg:linear-gradient(180deg,var(--pc-selected-from),var(--pc-selected-to));
        --pc-text:#f4eff6;--pc-text-2:#d5ced9;--pc-text-3:#afa7b6;--pc-text-disabled:#8b8292;
        --pc-success:#7fd1ac;--pc-success-bg:#10241d;--pc-success-border:#43806c;--pc-success-rgb:127,209,172;
        --pc-warning:#ecc882;--pc-warning-bg:#2a2011;--pc-warning-border:#947240;--pc-warning-rgb:236,200,130;
        --pc-danger:#f68778;--pc-danger-bg:#2e1412;--pc-danger-border:#bb5e51;
        --pc-danger-hover:#471e1a;--pc-danger-hover-border:#c66a5d;--pc-danger-active:#3b1815;--pc-danger-grad-to:#250f0d;--pc-danger-soft:#ffd9d2;--pc-danger-rgb:248,133,120;
        --pc-info:#90b9e8;--pc-info-bg:#111c2d;--pc-info-border:#4c759f;--pc-info-rgb:144,185,232;--pc-ink-rgb:5,3,10;--pc-scrim:rgba(5,3,10,.72);
        --pc-radius-sm:7px;--pc-radius-md:11px;--pc-radius-lg:15px;--pc-radius-pill:999px;
        --pc-space-1:4px;--pc-space-2:8px;--pc-space-3:12px;--pc-space-4:16px;--pc-space-5:20px;
        --pc-control-h:32px;--pc-control-h-sm:28px;
        --pc-font:system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
        --pc-highlight:rgba(var(--pc-soft-rgb),.08);--pc-highlight-strong:rgba(var(--pc-soft-rgb),.15);
        --pc-sheen:linear-gradient(180deg,rgba(var(--pc-soft-rgb),.06),rgba(var(--pc-soft-rgb),0) 48%);
        --pc-stage-bg:radial-gradient(120% 90% at 12% -10%,rgba(var(--pc-accent-rgb),.09),transparent 52%),radial-gradient(90% 70% at 100% 0%,rgba(130,150,185,.055),transparent 58%),linear-gradient(180deg,var(--pc-bg-panel-top),var(--pc-bg-workspace) 46%,var(--pc-bg));
        --pc-shadow-card:inset 0 1px 0 rgba(var(--pc-soft-rgb),.06),0 1px 2px rgba(var(--pc-ink-rgb),.35),0 10px 24px -14px rgba(var(--pc-ink-rgb),.7);
        --pc-shadow-raised:inset 0 1px 0 rgba(var(--pc-soft-rgb),.09),0 2px 4px rgba(var(--pc-ink-rgb),.35),0 16px 34px -16px rgba(var(--pc-ink-rgb),.8);
        --pc-shadow-inset:inset 0 1px 2px rgba(var(--pc-ink-rgb),.38),inset 0 0 0 1px rgba(var(--pc-ink-rgb),.12);
        --pc-shadow-panel:0 36px 96px rgba(var(--pc-ink-rgb),.74),0 8px 24px rgba(var(--pc-ink-rgb),.52);
        --pc-shadow-dialog:0 38px 104px rgba(var(--pc-ink-rgb),.82),0 8px 24px rgba(var(--pc-ink-rgb),.56);
        --pc-glow-accent:0 6px 18px -4px rgba(126,22,82,.58),0 2px 4px rgba(var(--pc-ink-rgb),.35);
        --pc-ring:0 0 0 2px var(--pc-bg),0 0 0 4px var(--pc-accent-text),0 0 0 6px rgba(var(--pc-accent-rgb),.20);
        --pc-ease:140ms cubic-bezier(.2,.6,.2,1);
      }
      #pc-puppeteer{position:fixed;z-index:${PANEL_Z};left:50%;top:9vh;transform:translateX(-50%);width:min(800px,94vw);height:min(740px,84vh);min-height:380px;display:flex;flex-direction:column;overflow:hidden;background:linear-gradient(180deg,var(--pc-bg-panel-top) 0%,var(--pc-bg) 100%);color:var(--pc-text);border:1px solid var(--pc-border-strong);border-radius:var(--pc-radius-lg);box-shadow:inset 0 1px 0 var(--pc-highlight-strong),inset 0 0 0 1px rgba(var(--pc-soft-rgb),.035),var(--pc-shadow-panel);font:13px/1.5 var(--pc-font)}
      #pc-puppeteer[hidden],#pc-bubble[hidden],:is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) [hidden]{display:none!important}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) *{box-sizing:border-box}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) :is(button,input,select,textarea,summary):focus-visible{outline:none;box-shadow:var(--pc-ring);border-color:var(--pc-accent)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) :is(button,details,summary){ -webkit-tap-highlight-color:transparent }
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) :is(input,textarea)::placeholder{color:var(--pc-text-3);opacity:.9}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) :is(input[type=checkbox],input[type=radio]){accent-color:var(--pc-accent)}
      @supports (-moz-appearance:none){:is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) *{scrollbar-width:thin;scrollbar-color:var(--pc-scrollbar) transparent}}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) ::-webkit-scrollbar{width:8px;height:8px}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) ::-webkit-scrollbar-thumb{background:var(--pc-scrollbar);border:2px solid transparent;background-clip:padding-box;border-radius:99px}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) ::-webkit-scrollbar-thumb:hover{background:var(--pc-accent-text);border:2px solid transparent;background-clip:padding-box}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) ::-webkit-scrollbar-track{background:transparent}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) ::-webkit-scrollbar-button{display:none;width:0;height:0}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) ::-webkit-scrollbar-corner{background:transparent}

      /* Panel shell */
      #pc-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 14px;background:linear-gradient(180deg,var(--pc-bg-header),var(--pc-bg-header-deep));border-bottom:1px solid var(--pc-border);box-shadow:inset 0 1px 0 var(--pc-highlight-strong),inset 0 -1px 0 rgba(var(--pc-accent-rgb),.10),0 2px 10px rgba(var(--pc-ink-rgb),.32);cursor:move;touch-action:none;user-select:none}
      #pc-head .pc-brand-wrap{display:flex;align-items:center;gap:10px;min-width:0}
      .pc-brand-mark{flex:0 0 auto;width:30px;height:30px;display:grid;place-items:center;overflow:hidden;border-radius:9px;background:radial-gradient(120% 120% at 32% 18%,rgba(var(--pc-soft-rgb),.16),transparent 58%),linear-gradient(180deg,var(--pc-surface-3),var(--pc-surface-1));border:1px solid var(--pc-border-accent);color:var(--pc-accent-soft);font-size:13px;font-weight:800;letter-spacing:0;box-shadow:inset 0 1px 0 var(--pc-highlight-strong),0 2px 6px rgba(var(--pc-ink-rgb),.45)}
      .pc-brand-mark img{width:100%;height:100%;object-fit:contain;display:block}
      #pc-brand{font-size:12px;font-weight:700;letter-spacing:.11em;color:var(--pc-text);line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      #pc-subtitle{font-size:11px;font-weight:400;letter-spacing:.015em;color:var(--pc-text-3);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      #pc-main{min-height:0;flex:1;display:grid;grid-template-columns:176px minmax(0,1fr)}
      #pc-nav{padding:14px 10px 12px;background:linear-gradient(180deg,var(--pc-bg-header-deep) 0%,var(--pc-bg-sidebar) 48%,#07060b 100%);border-right:1px solid var(--pc-border-soft);box-shadow:inset -1px 0 0 rgba(var(--pc-ink-rgb),.35);overflow:auto;display:flex;flex-direction:column;gap:3px}
      .pc-nav-label{padding:2px 10px 8px;font-size:10px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:var(--pc-text-3)}
      .pc-nav-button{width:100%;text-align:left;background:transparent;color:var(--pc-text-2);border:1px solid transparent;border-radius:var(--pc-radius-sm);padding:9px 11px;margin:0;cursor:pointer;font:600 12.5px/1.2 var(--pc-font);transition:background var(--pc-ease),color var(--pc-ease),border-color var(--pc-ease),box-shadow var(--pc-ease)}
      .pc-nav-button:hover{color:var(--pc-text);background:linear-gradient(90deg,rgba(var(--pc-soft-rgb),.07),rgba(var(--pc-soft-rgb),.025));border-color:var(--pc-border-soft);box-shadow:inset 0 1px 0 rgba(var(--pc-soft-rgb),.045)}
      .pc-nav-button.active{color:var(--pc-accent-soft);background:linear-gradient(90deg,rgba(var(--pc-accent-rgb),.24),rgba(var(--pc-accent-rgb),.07) 68%,rgba(var(--pc-accent-rgb),.02));border-color:var(--pc-border-accent);box-shadow:inset 3px 0 0 var(--pc-accent),inset 0 1px 0 var(--pc-highlight-strong),0 2px 10px rgba(var(--pc-ink-rgb),.28)}
      .pc-nav-button:focus-visible{outline:none;box-shadow:var(--pc-ring)}
      #pc-stage{min-width:0;overflow:auto;padding:20px 22px 24px;background:var(--pc-stage-bg);box-shadow:inset 0 1px 0 rgba(var(--pc-soft-rgb),.035)}
      .pc-workspace{display:block;min-width:0}
      .pc-workspace[hidden]{display:none}
      #pc-footer{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 14px;background:linear-gradient(180deg,var(--pc-bg-header-deep),var(--pc-bg-sidebar));border-top:1px solid var(--pc-border-soft);box-shadow:inset 0 1px 0 rgba(var(--pc-soft-rgb),.05)}
      .pc-status{display:inline-flex;align-items:center;gap:7px;margin:0;color:var(--pc-text-2);font-size:12px;line-height:1.3;min-width:0;letter-spacing:.01em}
      .pc-status::before{content:"";flex:0 0 auto;width:6px;height:6px;border-radius:50%;background:var(--pc-text-3);box-shadow:0 0 0 2px rgba(var(--pc-ink-rgb),.35)}
      .pc-status[data-state="ok"]::before{background:var(--pc-success);box-shadow:0 0 7px rgba(var(--pc-success-rgb),.45),0 0 0 2px rgba(var(--pc-ink-rgb),.35)}
      .pc-status[data-state="warn"]::before{background:var(--pc-warning);box-shadow:0 0 7px rgba(var(--pc-warning-rgb),.4),0 0 0 2px rgba(var(--pc-ink-rgb),.35)}
      .pc-status[data-state="error"]::before{background:var(--pc-danger);box-shadow:0 0 7px rgba(var(--pc-danger-rgb),.45),0 0 0 2px rgba(var(--pc-ink-rgb),.35)}

      /* Typography */
      .pc-kicker{font-size:10.5px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:var(--pc-accent-muted);line-height:1.3}
      .pc-title{font-size:21px;font-weight:700;letter-spacing:-.02em;color:var(--pc-text);margin:0;line-height:1.24}
      .pc-section-title{font-size:14px;font-weight:600;color:var(--pc-text);margin:0;line-height:1.35;letter-spacing:-.008em}
      .pc-card-title{font-size:13.5px;font-weight:600;color:var(--pc-text);margin:0;line-height:1.35;letter-spacing:-.005em}
      .pc-value{color:var(--pc-accent-text);font-weight:700;font-variant-numeric:tabular-nums;letter-spacing:-.01em}
      .pc-page-head{display:flex;flex-direction:column;gap:5px;margin-bottom:15px}
      .pc-page-sub{color:var(--pc-text-3);font-size:12px;line-height:1.5;margin:0;max-width:62ch}

      /* Cards */
      .pc-card{background:var(--pc-sheen),var(--pc-card-bg);border:1px solid var(--pc-border);border-radius:var(--pc-radius-md);padding:16px;margin-bottom:12px;min-width:0;box-shadow:var(--pc-shadow-card);transition:border-color var(--pc-ease),box-shadow var(--pc-ease)}
      .pc-card:last-child{margin-bottom:0}
      .pc-card--accent{position:relative;overflow:hidden;border-color:var(--pc-border-accent);background:radial-gradient(130% 170% at 0% 0%,rgba(var(--pc-accent-rgb),.16),transparent 56%),radial-gradient(100% 140% at 100% 0%,rgba(var(--pc-soft-rgb),.05),transparent 50%),var(--pc-sheen),linear-gradient(180deg,var(--pc-surface-2),var(--pc-surface-1));box-shadow:var(--pc-shadow-raised),inset 0 1px 0 var(--pc-highlight-strong)}
      .pc-card--accent::before{content:"";position:absolute;left:0;top:0;bottom:0;width:3px;background:linear-gradient(180deg,var(--pc-accent-soft),var(--pc-accent) 52%,var(--pc-accent-strong));box-shadow:2px 0 12px -2px rgba(var(--pc-accent-rgb),.45)}
      .pc-card--compact{padding:12px 16px}
      .pc-card-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px}
      .pc-card-head:last-child{margin-bottom:0}
      .pc-target-card{position:relative;overflow:hidden;padding:16px 18px 16px 21px}
      .pc-target-top{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:7px}
      .pc-target-name{font-size:24px;font-weight:700;letter-spacing:-.022em;line-height:1.18;color:var(--pc-text);overflow-wrap:anywhere;text-shadow:0 1px 0 rgba(var(--pc-ink-rgb),.35)}
      .pc-target-meta{font-size:12px;line-height:1.5;color:var(--pc-text-2);margin:5px 0 0;overflow-wrap:anywhere}
      .pc-connection{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;background:var(--pc-well-bg);border-color:var(--pc-border);box-shadow:var(--pc-shadow-inset)}
      .pc-connection .pc-card-title{margin:0}
      .pc-peer{background:var(--pc-card-bg-quiet);border:1px solid var(--pc-border);border-radius:var(--pc-radius-md);padding:14px;margin:0 0 8px;box-shadow:inset 0 1px 0 rgba(var(--pc-soft-rgb),.05),0 1px 2px rgba(var(--pc-ink-rgb),.24);transition:border-color var(--pc-ease),background var(--pc-ease),box-shadow var(--pc-ease)}
      .pc-peer:last-child{margin-bottom:0}
      .pc-peer:hover{border-color:var(--pc-border-strong);background:var(--pc-sheen),var(--pc-card-bg);box-shadow:var(--pc-shadow-card)}
      .pc-peer.selected{border-color:var(--pc-border-accent);background:radial-gradient(110% 130% at 0% 0%,rgba(var(--pc-accent-rgb),.22),transparent 58%),linear-gradient(135deg,rgba(var(--pc-accent-rgb),.14),var(--pc-selected-to) 68%);box-shadow:inset 3px 0 0 var(--pc-accent),inset 0 1px 0 var(--pc-highlight-strong),0 6px 18px -8px rgba(var(--pc-ink-rgb),.65)}
      .pc-peer.selected:hover{border-color:var(--pc-border-accent);background:radial-gradient(110% 130% at 0% 0%,rgba(var(--pc-accent-rgb),.26),transparent 58%),linear-gradient(135deg,rgba(var(--pc-accent-rgb),.17),var(--pc-selected-to) 68%)}
      .pc-peer-row{display:flex;justify-content:space-between;align-items:flex-start;gap:10px}
      .pc-peer-identity{min-width:0;display:grid;gap:3px}
      .pc-peer-name{font-size:14px;font-weight:600;letter-spacing:-.005em;color:var(--pc-text);overflow-wrap:anywhere;line-height:1.3}
      .pc-peer-meta{font-size:12px;color:var(--pc-text-3);margin:0;line-height:1.45;overflow-wrap:anywhere}
      .pc-peer-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:13px}

      /* Buttons: quiet secondary by default, lacquered rose primary, coral danger. */
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-button{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:var(--pc-control-h);padding:0 14px;border:1px solid var(--pc-border-strong);border-radius:var(--pc-radius-sm);background:linear-gradient(180deg,var(--pc-surface-2),var(--pc-surface-1));color:var(--pc-text);font:600 12px/1 var(--pc-font);letter-spacing:.005em;cursor:pointer;white-space:nowrap;box-shadow:inset 0 1px 0 var(--pc-highlight),0 1px 2px rgba(var(--pc-ink-rgb),.32);text-shadow:0 1px 0 rgba(var(--pc-ink-rgb),.22);transition:background var(--pc-ease),border-color var(--pc-ease),color var(--pc-ease),box-shadow var(--pc-ease),transform var(--pc-ease)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-button:hover:not(:disabled){background:linear-gradient(180deg,var(--pc-surface-hover),var(--pc-surface-2));border-color:var(--pc-border-strong);color:var(--pc-text);box-shadow:inset 0 1px 0 var(--pc-highlight-strong),0 3px 8px rgba(var(--pc-ink-rgb),.35)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-button:active:not(:disabled){background:var(--pc-surface-active);box-shadow:inset 0 2px 4px rgba(var(--pc-ink-rgb),.5),inset 0 1px 0 rgba(var(--pc-soft-rgb),.03);transform:translateY(1px)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-button:disabled{opacity:1;background:var(--pc-surface-1);border-color:var(--pc-border);color:var(--pc-text-disabled);cursor:not-allowed;box-shadow:none;text-shadow:none;transform:none}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-button--primary{background:linear-gradient(180deg,var(--pc-accent-grad-from) 0%,var(--pc-accent-grad-to) 100%);border-color:var(--pc-accent-strong);color:var(--pc-accent-ink);text-shadow:0 1px 1px rgba(60,8,35,.35);box-shadow:inset 0 1px 0 rgba(var(--pc-soft-rgb),.38),inset 0 -1px 0 rgba(var(--pc-ink-rgb),.28),var(--pc-glow-accent)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-button--primary:hover:not(:disabled){background:linear-gradient(180deg,var(--pc-accent-grad-hover-from) 0%,var(--pc-accent-grad-hover-to) 100%);border-color:var(--pc-accent-hover);color:var(--pc-accent-ink);box-shadow:inset 0 1px 0 rgba(var(--pc-soft-rgb),.44),inset 0 -1px 0 rgba(var(--pc-ink-rgb),.25),0 8px 20px -4px rgba(126,22,82,.62),0 2px 5px rgba(var(--pc-ink-rgb),.4)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-button--primary:active:not(:disabled){background:linear-gradient(180deg,var(--pc-accent-grad-to),var(--pc-accent-deep));border-color:var(--pc-accent-deep);box-shadow:inset 0 2px 4px rgba(var(--pc-ink-rgb),.45),inset 0 1px 0 rgba(var(--pc-soft-rgb),.16);transform:translateY(1px)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-button--primary:disabled{background:var(--pc-surface-1);border-color:var(--pc-border);color:var(--pc-text-disabled);text-shadow:none;opacity:1;box-shadow:none;transform:none}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-button--danger{background:linear-gradient(180deg,var(--pc-danger-bg),var(--pc-danger-grad-to));border-color:var(--pc-danger-border);color:var(--pc-danger);box-shadow:inset 0 1px 0 rgba(var(--pc-danger-rgb),.16),0 1px 2px rgba(var(--pc-ink-rgb),.28)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-button--danger:hover:not(:disabled){background:linear-gradient(180deg,var(--pc-danger-hover),var(--pc-danger-active));border-color:var(--pc-danger-hover-border);color:var(--pc-danger-soft);box-shadow:inset 0 1px 0 rgba(var(--pc-danger-rgb),.22),0 4px 12px -4px rgba(120,40,32,.45)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-button--danger:active:not(:disabled){background:var(--pc-danger-active);border-color:var(--pc-danger-border);color:var(--pc-danger-soft);box-shadow:inset 0 2px 4px rgba(var(--pc-ink-rgb),.45);transform:translateY(1px)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-button--ghost{background:transparent;border-color:transparent;color:var(--pc-text-2);box-shadow:none}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-button--ghost:hover:not(:disabled){background:linear-gradient(180deg,rgba(var(--pc-soft-rgb),.08),rgba(var(--pc-soft-rgb),.035));border-color:var(--pc-border-soft);color:var(--pc-text);box-shadow:none}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-button--ghost:active:not(:disabled){background:var(--pc-surface-2);color:var(--pc-text);transform:none}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-button--ghost:disabled{background:transparent;border-color:transparent;color:var(--pc-text-disabled);text-shadow:none}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-button--compact{min-height:var(--pc-control-h-sm);padding:0 10px;font-size:11.5px}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-button--icon{width:32px;min-height:32px;padding:0;background:transparent;border-color:transparent;color:var(--pc-text-3);font-size:16px;line-height:1;box-shadow:none;text-shadow:none}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-button--icon:hover:not(:disabled){background:linear-gradient(180deg,rgba(var(--pc-soft-rgb),.09),rgba(var(--pc-soft-rgb),.04));border-color:var(--pc-border-soft);color:var(--pc-accent-soft);box-shadow:inset 0 1px 0 rgba(var(--pc-soft-rgb),.06)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-button--icon:active:not(:disabled){transform:none;background:var(--pc-surface-2)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-button--icon:disabled{background:transparent;border-color:transparent;color:var(--pc-text-disabled)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-button[aria-pressed="true"]{background:var(--pc-selected-bg);border-color:var(--pc-border-accent);color:var(--pc-accent-soft);box-shadow:inset 0 1px 0 var(--pc-highlight-strong),inset 3px 0 0 rgba(var(--pc-accent-rgb),.55)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-button[aria-pressed="true"]:hover:not(:disabled){background:linear-gradient(180deg,var(--pc-selected-hover-from),var(--pc-selected-to));border-color:var(--pc-accent-text);color:var(--pc-accent-soft);box-shadow:inset 0 1px 0 var(--pc-highlight-strong),0 3px 10px rgba(var(--pc-ink-rgb),.35)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-button--danger[aria-pressed="true"]:hover:not(:disabled){background:var(--pc-danger-hover);border-color:var(--pc-danger-hover-border);color:var(--pc-danger-soft)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-button:disabled[aria-pressed="true"]{background:var(--pc-surface-1);border-color:var(--pc-border);color:var(--pc-text-disabled);opacity:1;box-shadow:none;transform:none}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-button--danger[aria-pressed="true"]{background:var(--pc-danger-bg);border-color:var(--pc-danger-border);color:var(--pc-danger)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-button--primary[aria-pressed="true"]{background:linear-gradient(180deg,var(--pc-accent-strong),var(--pc-accent-deep));color:var(--pc-accent-ink);border-color:var(--pc-accent-text);box-shadow:inset 0 2px 4px rgba(var(--pc-ink-rgb),.35)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-button--primary:disabled,:is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-button--primary[aria-pressed="true"]:disabled{background:var(--pc-surface-1);border-color:var(--pc-border);color:var(--pc-text-disabled);opacity:1;box-shadow:none;transform:none}
      #pc-puppeteer .pc-peer-actions .pc-button--primary{background:linear-gradient(180deg,rgba(var(--pc-accent-rgb),.34),rgba(var(--pc-accent-rgb),.17));border-color:var(--pc-border-accent);color:var(--pc-accent-soft);box-shadow:inset 0 1px 0 var(--pc-highlight-strong),0 1px 2px rgba(var(--pc-ink-rgb),.28)}
      #pc-puppeteer .pc-peer-actions .pc-button--primary:hover:not(:disabled){background:linear-gradient(180deg,rgba(var(--pc-accent-rgb),.46),rgba(var(--pc-accent-rgb),.26));border-color:var(--pc-accent-text);color:var(--pc-accent-soft);box-shadow:inset 0 1px 0 rgba(var(--pc-soft-rgb),.22),0 4px 12px -4px rgba(126,22,82,.5)}
      #pc-puppeteer .pc-peer-actions .pc-button--primary:active:not(:disabled){background:linear-gradient(180deg,rgba(121,25,79,.62),rgba(121,25,79,.4));border-color:var(--pc-accent);color:var(--pc-accent-soft);box-shadow:inset 0 2px 4px rgba(var(--pc-ink-rgb),.35);transform:translateY(1px)}
      #pc-puppeteer .pc-peer-actions .pc-button--danger:not(:disabled){background:transparent;box-shadow:none;border-color:var(--pc-danger-border);color:var(--pc-danger)}
      #pc-puppeteer .pc-peer-actions .pc-button--danger:hover:not(:disabled){background:var(--pc-danger-hover);border-color:var(--pc-danger-hover-border);color:var(--pc-danger-soft)}
      #pc-puppeteer .pc-peer-actions .pc-button--danger:active:not(:disabled){background:var(--pc-danger-active);border-color:var(--pc-danger-border);color:var(--pc-danger-soft);box-shadow:inset 0 2px 4px rgba(var(--pc-ink-rgb),.45);transform:translateY(1px)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-button:focus-visible:not(:disabled){outline:none;box-shadow:var(--pc-ring)!important;border-color:var(--pc-accent)!important}

      /* Inputs, selects, textareas, ranges and checkboxes */
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) :is(.pc-input,.pc-select,.pc-textarea){width:100%;min-height:var(--pc-control-h);padding:7px 10px;background:var(--pc-well);color:var(--pc-text);border:1px solid var(--pc-border-strong);border-radius:var(--pc-radius-sm);font:12.5px/1.4 var(--pc-font);outline:none;box-shadow:var(--pc-shadow-inset);transition:border-color var(--pc-ease),box-shadow var(--pc-ease),background var(--pc-ease);min-width:0}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) :is(.pc-input,.pc-textarea){background:var(--pc-well-bg);padding:8px 11px}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) :is(.pc-input,.pc-select,.pc-textarea):hover:not(:disabled){border-color:var(--pc-border-accent)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) :is(.pc-input,.pc-select,.pc-textarea):focus{border-color:var(--pc-accent);box-shadow:var(--pc-ring);outline:none}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) :is(.pc-input,.pc-select,.pc-textarea):disabled{background:var(--pc-surface-1);border-color:var(--pc-border);color:var(--pc-text-disabled);-webkit-text-fill-color:var(--pc-text-disabled);opacity:1;box-shadow:none;cursor:not-allowed}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-textarea{min-height:76px;resize:vertical;line-height:1.55}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-select{appearance:none;-webkit-appearance:none;padding:7px 28px 7px 11px;background-image:linear-gradient(45deg,transparent 50%,var(--pc-accent-text) 50%),linear-gradient(135deg,var(--pc-accent-text) 50%,transparent 50%),var(--pc-well-bg);background-position:calc(100% - 15px) calc(50% - 1px),calc(100% - 10px) calc(50% - 1px),0 0;background-size:5px 5px,5px 5px,100% 100%;background-repeat:no-repeat;cursor:pointer}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-select:disabled{background-image:linear-gradient(45deg,transparent 50%,var(--pc-text-disabled) 50%),linear-gradient(135deg,var(--pc-text-disabled) 50%,transparent 50%);background-position:calc(100% - 15px) calc(50% - 1px),calc(100% - 10px) calc(50% - 1px);background-size:5px 5px,5px 5px;background-repeat:no-repeat;cursor:not-allowed}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-field{display:grid;gap:6px;min-width:0}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-field-label{font-size:12px;font-weight:600;letter-spacing:.005em;color:var(--pc-text-2)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-toggle{appearance:none;-webkit-appearance:none;flex:0 0 auto;width:36px;height:20px;border-radius:99px;background:linear-gradient(180deg,var(--pc-well),var(--pc-surface-2));border:1px solid var(--pc-border-strong);box-shadow:inset 0 1px 2px rgba(var(--pc-ink-rgb),.48),0 1px 0 rgba(var(--pc-soft-rgb),.04);position:relative;cursor:pointer;margin:0;transition:background var(--pc-ease),border-color var(--pc-ease),box-shadow var(--pc-ease)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-toggle::after{content:"";position:absolute;left:2px;top:2px;width:14px;height:14px;border-radius:50%;background:linear-gradient(180deg,var(--pc-accent-ink),var(--pc-text-2));box-shadow:0 1px 2px rgba(var(--pc-ink-rgb),.55),0 0 0 .5px rgba(var(--pc-ink-rgb),.22);transition:transform var(--pc-ease),background var(--pc-ease),box-shadow var(--pc-ease)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-toggle:checked{background:linear-gradient(180deg,var(--pc-accent-grad-from),var(--pc-accent-grad-to));border-color:var(--pc-accent);box-shadow:inset 0 1px 0 rgba(var(--pc-soft-rgb),.28),0 1px 4px rgba(var(--pc-ink-rgb),.32)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-toggle:checked::after{transform:translateX(16px);background:linear-gradient(180deg,var(--pc-accent-ink),var(--pc-accent-soft));box-shadow:0 1px 3px rgba(var(--pc-ink-rgb),.5),inset 0 1px 0 rgba(255,255,255,.65)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-toggle:hover:not(:disabled){border-color:var(--pc-border-accent)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-toggle:checked:hover:not(:disabled):not(:focus-visible){border-color:var(--pc-accent-text);box-shadow:inset 0 1px 0 rgba(var(--pc-soft-rgb),.30),0 0 0 2px rgba(var(--pc-accent-rgb),.24)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-toggle:active:not(:disabled)::after{background:var(--pc-accent-ink)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-toggle:disabled{opacity:.55;cursor:not-allowed}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-toggle:focus-visible{outline:none;box-shadow:var(--pc-ring)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) :is(.lb-toggle-row,.oc-toggle-row,.lto-toggle-row,.pos-lock-row):has(.pc-toggle:focus-visible) .pc-toggle:focus-visible{box-shadow:none}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-range{-webkit-appearance:none;appearance:none;width:100%;height:28px;background:transparent;cursor:pointer;margin:0}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-range:active:not(:disabled){cursor:grabbing}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-range::-webkit-slider-runnable-track{height:5px;border-radius:99px;background:linear-gradient(180deg,#07050b,var(--pc-surface-3));border:1px solid rgba(var(--pc-soft-rgb),.14);box-shadow:inset 0 1px 2px rgba(var(--pc-ink-rgb),.6)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-range::-webkit-slider-thumb{-webkit-appearance:none;width:16px;height:16px;margin-top:-5.5px;border-radius:50%;background:radial-gradient(circle at 35% 28%,var(--pc-accent-soft) 0%,var(--pc-accent-text) 30%,var(--pc-accent) 78%,var(--pc-accent-strong) 100%);border:2px solid var(--pc-bg);box-shadow:0 1px 4px rgba(var(--pc-ink-rgb),.55),inset 0 1px 0 rgba(255,255,255,.32)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-range:hover:not(:disabled)::-webkit-slider-thumb{box-shadow:0 0 0 3px rgba(var(--pc-accent-rgb),.22),0 1px 3px rgba(var(--pc-ink-rgb),.5)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-range:active:not(:disabled)::-webkit-slider-thumb{box-shadow:0 0 0 3px rgba(var(--pc-accent-rgb),.3),0 1px 3px rgba(var(--pc-ink-rgb),.5)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-range::-moz-range-track{height:5px;border-radius:99px;background:linear-gradient(180deg,#07050b,var(--pc-surface-3));border:1px solid rgba(var(--pc-soft-rgb),.14);box-shadow:inset 0 1px 2px rgba(var(--pc-ink-rgb),.6)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-range::-moz-range-progress{height:5px;border-radius:99px;background:linear-gradient(90deg,var(--pc-accent-grad-to),var(--pc-accent-grad-from))}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-range::-moz-range-thumb{width:16px;height:16px;border-radius:50%;background:radial-gradient(circle at 35% 28%,var(--pc-accent-soft) 0%,var(--pc-accent-text) 30%,var(--pc-accent) 78%,var(--pc-accent-strong) 100%);border:2px solid var(--pc-bg);box-shadow:0 1px 4px rgba(var(--pc-ink-rgb),.55),inset 0 1px 0 rgba(255,255,255,.32)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-range:hover:not(:disabled)::-moz-range-thumb{box-shadow:0 0 0 3px rgba(var(--pc-accent-rgb),.22),0 1px 3px rgba(var(--pc-ink-rgb),.5)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-range:active:not(:disabled)::-moz-range-thumb{box-shadow:0 0 0 3px rgba(var(--pc-accent-rgb),.3),0 1px 3px rgba(var(--pc-ink-rgb),.5)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-range:focus-visible{outline:none;box-shadow:var(--pc-ring);border-radius:99px}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-range:disabled{opacity:.5;cursor:not-allowed}

      /* Status pills */
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-pill{display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:var(--pc-radius-pill);border:1px solid var(--pc-border);background:linear-gradient(180deg,var(--pc-surface-2),var(--pc-surface-1));color:var(--pc-text-2);font-size:11px;font-weight:600;letter-spacing:.015em;line-height:1.25;white-space:nowrap;box-shadow:inset 0 1px 0 rgba(var(--pc-soft-rgb),.05)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-pill::before{content:"";width:5px;height:5px;border-radius:50%;background:currentColor;flex:0 0 auto}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-pill--ok{color:var(--pc-success);background:linear-gradient(180deg,rgba(var(--pc-success-rgb),.16),var(--pc-success-bg));border-color:var(--pc-success-border);box-shadow:inset 0 1px 0 rgba(var(--pc-success-rgb),.12)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-pill--warn{color:var(--pc-warning);background:linear-gradient(180deg,rgba(var(--pc-warning-rgb),.16),var(--pc-warning-bg));border-color:var(--pc-warning-border);box-shadow:inset 0 1px 0 rgba(var(--pc-warning-rgb),.12)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-pill--danger{color:var(--pc-danger);background:linear-gradient(180deg,rgba(var(--pc-danger-rgb),.16),var(--pc-danger-bg));border-color:var(--pc-danger-border);box-shadow:inset 0 1px 0 rgba(var(--pc-danger-rgb),.12)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-pill--accent{color:var(--pc-accent-soft);background:linear-gradient(180deg,rgba(var(--pc-accent-rgb),.24),var(--pc-accent-tint-strong));border-color:var(--pc-border-accent);box-shadow:inset 0 1px 0 rgba(var(--pc-soft-rgb),.10)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-pill--muted{color:var(--pc-text-3);background:linear-gradient(180deg,var(--pc-surface-1),var(--pc-well));border-color:var(--pc-border);box-shadow:inset 0 1px 0 rgba(var(--pc-soft-rgb),.03)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-pill--ok::before{box-shadow:0 0 6px rgba(var(--pc-success-rgb),.55)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-pill--warn::before{box-shadow:0 0 6px rgba(var(--pc-warning-rgb),.5)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-pill--danger::before{box-shadow:0 0 6px rgba(var(--pc-danger-rgb),.5)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-pill--accent::before{box-shadow:0 0 6px rgba(var(--pc-accent-rgb),.55)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-pill--muted::before{opacity:.72}

      /* Notices and feedback */
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-notice{display:flex;align-items:flex-start;gap:8px;padding:10px 12px;border-radius:var(--pc-radius-sm);border:1px solid var(--pc-info-border);border-left:3px solid var(--pc-info);background:linear-gradient(180deg,rgba(var(--pc-info-rgb),.10),var(--pc-info-bg));color:var(--pc-text);font-size:12px;line-height:1.5;box-shadow:inset 0 1px 0 rgba(var(--pc-info-rgb),.08)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-notice--success{border-color:var(--pc-success-border);border-left-color:var(--pc-success);background:linear-gradient(180deg,rgba(var(--pc-success-rgb),.09),var(--pc-success-bg));box-shadow:inset 0 1px 0 rgba(var(--pc-success-rgb),.07)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-notice--warning{border-color:var(--pc-warning-border);border-left-color:var(--pc-warning);background:linear-gradient(180deg,rgba(var(--pc-warning-rgb),.09),var(--pc-warning-bg));box-shadow:inset 0 1px 0 rgba(var(--pc-warning-rgb),.07)}
      :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) .pc-notice--error{border-color:var(--pc-danger-border);border-left-color:var(--pc-danger);background:linear-gradient(180deg,rgba(var(--pc-danger-rgb),.09),var(--pc-danger-bg));color:var(--pc-danger-soft);box-shadow:inset 0 1px 0 rgba(var(--pc-danger-rgb),.07)}
      .pc-feedback{font-size:12px;line-height:1.5;min-height:18px;margin:0;color:var(--pc-text-3)}
      .pc-feedback--ok{color:var(--pc-success)}
      .pc-feedback--warn{color:var(--pc-warning)}
      .pc-feedback--error{color:var(--pc-danger)}

      /* Empty states */
      .pc-empty{display:grid;gap:5px;padding:20px 18px;border:1px solid var(--pc-border);border-radius:var(--pc-radius-md);background:radial-gradient(100% 120% at 50% 0%,rgba(var(--pc-soft-rgb),.04),transparent 62%),var(--pc-well-bg);color:var(--pc-text-2);font-size:12px;line-height:1.5;box-shadow:var(--pc-shadow-inset)}
      .pc-empty strong{color:var(--pc-text);font-size:13px;font-weight:600;letter-spacing:-.005em}
      .pc-empty span{color:var(--pc-text-3)}
      .pc-restriction-notice{margin:0 0 12px;flex:0 0 auto}

      /* Floating restore bubble */
      #pc-bubble{position:fixed;z-index:${PANEL_Z + 1};right:24px;bottom:24px;width:44px;height:44px;border-radius:13px;display:grid;place-items:center;overflow:hidden;padding:0;background:radial-gradient(120% 120% at 30% 15%,rgba(var(--pc-soft-rgb),.14),transparent 58%),linear-gradient(180deg,var(--pc-surface-3),var(--pc-surface-2));border:1px solid var(--pc-border-accent);color:var(--pc-accent-text);font:700 16px var(--pc-font);box-shadow:inset 0 1px 0 var(--pc-highlight-strong),0 12px 32px rgba(var(--pc-ink-rgb),.55),0 2px 6px rgba(var(--pc-ink-rgb),.4);cursor:grab;touch-action:none;user-select:none;transition:background var(--pc-ease),border-color var(--pc-ease),box-shadow var(--pc-ease),transform var(--pc-ease)}
      #pc-bubble img{width:100%;height:100%;object-fit:contain;display:block;pointer-events:none}
      #pc-bubble:hover{background:radial-gradient(120% 120% at 30% 15%,rgba(var(--pc-soft-rgb),.18),transparent 58%),linear-gradient(180deg,var(--pc-surface-hover),var(--pc-surface-3));border-color:var(--pc-accent-text);color:var(--pc-accent-soft);box-shadow:inset 0 1px 0 var(--pc-highlight-strong),0 14px 36px rgba(var(--pc-ink-rgb),.6),0 0 0 3px rgba(var(--pc-accent-rgb),.18)}
      #pc-bubble:focus-visible{outline:none;box-shadow:var(--pc-ring)}

      /* Control workspace helpers shared by every control screen. */
      .pc-control-field{display:grid;gap:6px;min-width:0}
      .pc-control-field label,.pc-control-field>span{font-size:12px;font-weight:500;color:var(--pc-text-2);line-height:1.35}
      .pc-control-field input[type=number],.pc-control-field input[type=text],.pc-control-field select{width:100%;min-height:var(--pc-control-h);box-sizing:border-box;background:var(--pc-well);color:var(--pc-text);border:1px solid var(--pc-border-strong);border-radius:var(--pc-radius-sm);padding:7px 10px;font:12.5px/1.4 var(--pc-font);outline:none;box-shadow:var(--pc-shadow-inset);transition:border-color var(--pc-ease),box-shadow var(--pc-ease),background var(--pc-ease)}
      .pc-control-field input[type=number],.pc-control-field input[type=text]{background:var(--pc-well-bg);padding:8px 11px}
      .pc-control-field input:hover:not(:disabled),.pc-control-field select:hover:not(:disabled){border-color:var(--pc-border-accent)}
      .pc-control-field input:focus,.pc-control-field select:focus{border-color:var(--pc-accent);box-shadow:var(--pc-ring)}
      .pc-control-field input:disabled,.pc-control-field select:disabled{background:var(--pc-surface-1);border-color:var(--pc-border);color:var(--pc-text-disabled);-webkit-text-fill-color:var(--pc-text-disabled);opacity:1;box-shadow:none;cursor:not-allowed}
      .pc-control-toggle{display:flex;flex-direction:row-reverse;align-items:center;justify-content:space-between;gap:10px;color:var(--pc-text);font-size:12.5px;font-weight:600;line-height:1.4;background:var(--pc-sheen),linear-gradient(180deg,var(--pc-surface-2),var(--pc-surface-1));border:1px solid var(--pc-border);border-radius:var(--pc-radius-md);padding:10px 12px;margin:0;cursor:pointer;box-shadow:inset 0 1px 0 var(--pc-highlight),0 1px 2px rgba(var(--pc-ink-rgb),.22);transition:background var(--pc-ease),border-color var(--pc-ease),box-shadow var(--pc-ease)}
      .pc-control-toggle:hover{border-color:var(--pc-border-strong);background:var(--pc-sheen),linear-gradient(180deg,var(--pc-surface-3),var(--pc-surface-2));box-shadow:inset 0 1px 0 var(--pc-highlight-strong),0 3px 10px rgba(var(--pc-ink-rgb),.3)}
      .pc-control-toggle:focus-within{border-color:var(--pc-accent);box-shadow:var(--pc-ring)}
      .pc-control-toggle:has(input:disabled){cursor:not-allowed;box-shadow:none}
      .pc-control-toggle:hover:has(input:disabled){border-color:var(--pc-border);background:linear-gradient(180deg,var(--pc-surface-2),var(--pc-surface-1));box-shadow:none}
      .pc-control-toggle input{flex:0 0 auto;margin:0;cursor:pointer;accent-color:var(--pc-accent)}
      .pc-control-value{color:var(--pc-accent-text);font-weight:700;font-variant-numeric:tabular-nums;letter-spacing:-.01em}
      .pc-control-scale{display:flex;justify-content:space-between;gap:8px;color:var(--pc-text-3);font-size:11px;line-height:1.35;margin-top:0}
      .pc-control-multiplier{background:var(--pc-sheen),linear-gradient(180deg,var(--pc-surface-2),var(--pc-surface-1));border:1px solid var(--pc-border);border-top-color:var(--pc-border-accent);border-radius:var(--pc-radius-sm);padding:10px 12px;color:var(--pc-text);text-align:center;font-size:12px;font-weight:600;line-height:1.45;font-variant-numeric:tabular-nums;box-shadow:var(--pc-shadow-card)}
      .pc-control-note{font-size:11.5px;color:var(--pc-text-3);line-height:1.55;margin:0}
      .pc-control-state{font-size:12px;color:var(--pc-text-2);line-height:1.5;min-height:18px;margin:0}
      .pc-control-target{display:flex;align-items:center;gap:8px;min-height:0;padding:0 2px 9px;background:transparent;border:0;border-bottom:1px solid var(--pc-border-soft);border-radius:0;color:var(--pc-text-2);font-size:12px;line-height:1.45;overflow-wrap:anywhere;box-shadow:none}

      /* Feature workspace helpers shared by all control screens */
      .pc-feature{display:grid;gap:12px;min-width:0}
      .pc-feature-card{display:grid;gap:12px;padding:16px;background:var(--pc-sheen),var(--pc-card-bg);border:1px solid var(--pc-border);border-radius:var(--pc-radius-md);min-width:0;box-shadow:var(--pc-shadow-card);transition:border-color var(--pc-ease),box-shadow var(--pc-ease)}
      .pc-feature-card:focus-within{border-color:var(--pc-border-accent);box-shadow:var(--pc-shadow-raised)}
      .pc-feature-head{display:grid;gap:4px;min-width:0}
      .pc-feature-kicker{font-size:10.5px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:var(--pc-accent-muted)}
      .pc-feature-title{font-size:14px;font-weight:600;letter-spacing:-.008em;color:var(--pc-text);line-height:1.35;margin:0}
      .pc-feature-desc{font-size:12px;line-height:1.5;color:var(--pc-text-3);margin:0}
      .pc-feature-status{font-size:12px;line-height:1.5;color:var(--pc-text-2);min-height:18px;margin:0}
      .pc-feature-note{font-size:11.5px;line-height:1.5;color:var(--pc-text-3);margin:0}

      /* Narrow windows: move navigation to a horizontal strip so the workspace keeps its width. */
      @media (max-width:560px){
        #pc-puppeteer{top:5vh;width:96vw;height:min(780px,88vh)}
        #pc-head{padding:9px 12px}
        #pc-subtitle{display:none}
        #pc-main{grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr)}
        #pc-nav{flex-direction:row;align-items:center;gap:4px;padding:7px 10px;border-right:0;border-bottom:1px solid var(--pc-border);overflow-x:auto;overflow-y:hidden}
        .pc-nav-label{display:none}
        .pc-nav-button{width:auto;flex:0 0 auto;white-space:nowrap;padding:7px 11px}
        .pc-nav-button.active{box-shadow:inset 0 -2px 0 var(--pc-accent),inset 0 1px 0 var(--pc-highlight),0 2px 8px rgba(var(--pc-ink-rgb),.25)}
        #pc-stage{padding:14px 14px 18px}
        #pc-footer{padding:7px 12px}
        .pc-page-head{margin-bottom:12px}
        .pc-target-name,.pc-control-target-name{font-size:20px}
      }
      @media (max-width:380px){
        .pc-title,.pc-control-heading,.pc-control-detail-title,.pc-tether-heading{font-size:18px}
        .pc-card{padding:14px}
        .pc-peer-actions .pc-button,.pc-tether-actions .pc-button{flex:1 1 auto}
      }

      @media (forced-colors: active){
        :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) :is(button,input,select,textarea,summary):focus-visible{outline:2px solid Highlight!important;outline-offset:2px}
      }
      @media (prefers-reduced-motion:reduce){
        :is(#pc-puppeteer,.pc-tether-popup,.pc-orgasm-popup) *,#pc-bubble{transition-duration:.001ms!important;animation-duration:.001ms!important}
      }
      `;

      document.head.appendChild(style);

      panel = text("div");
      panel.id = "pc-puppeteer";
      panel.tabIndex = -1;

      const header = text("header");
      header.id = "pc-head";

      const brand = document.createElement("div");
      brand.className = "pc-brand-wrap";

      const brandMark = text("span", "", "pc-brand-mark");
      const brandFallback = text("span", "P", "pc-brand-fallback");
      const brandLogo = createLogoImage("Puppet Client logo");
      if (brandingSource()) brandFallback.hidden = true;
      brandMark.append(brandFallback, brandLogo);

      brand.append(
        brandMark,
        (() => {
          const copy = document.createElement("div");
          copy.append(
            text("div", options.title || "PUPPET CLIENT", ""),
            text("div", options.subtitle || "Puppeteer console", "")
          );
          copy.firstChild.id = "pc-brand";
          copy.lastChild.id = "pc-subtitle";
          return copy;
        })()
      );

      const minimize = text("button", "—", "pc-button pc-button--icon");
      minimize.type = "button";
      minimize.title = "Minimize";
      minimize.setAttribute("aria-label", "Minimize Puppet Client");
      minimize.addEventListener("click", () => setMinimized(true));

      header.append(brand, minimize);

      const main = text("div");
      main.id = "pc-main";

      navHost = text("nav");
      navHost.id = "pc-nav";
      navHost.setAttribute("aria-label", "Feature navigation");

      const home = text(
        "button",
        "Dashboard",
        "pc-nav-button active"
      );

      home.type = "button";
      home.dataset.feature = "dashboard";
      home.setAttribute("aria-current", "page");
      home.addEventListener("click", () => {
        activateFeature("dashboard");
      });
      navHome = home;

      navHost.appendChild(text("div", "Workspace", "pc-nav-label"));
      navHost.appendChild(home);

      const stage = text("div");
      stage.id = "pc-stage";

      dashboard = text("section", undefined, "pc-workspace");
      dashboard.setAttribute("aria-label", "Dashboard");

      const pageHead = text("div", undefined, "pc-page-head");
      pageHead.append(
        text("div", "Overview", "pc-kicker"),
        text("h1", "Dashboard", "pc-title"),
        text("p", "Your tethered Puppets and current target.", "pc-page-sub")
      );
      dashboard.appendChild(pageHead);

      const selection = text("div", undefined, "pc-card pc-card--accent pc-target-card");
      const targetTop = text("div", undefined, "pc-target-top");
      targetTop.appendChild(text("div", "Current target", "pc-kicker"));
      const targetState = text("span", "No target", "pc-pill pc-pill--muted");
      targetState.dataset.targetState = "";
      targetTop.appendChild(targetState);
      const targetName = text("div", "No Puppet selected", "pc-target-name");
      targetName.dataset.selection = "";
      const targetMeta = text("p", "Select a Puppet below or open one from Tethering.", "pc-target-meta");
      targetMeta.dataset.targetMeta = "";
      selection.append(targetTop, targetName, targetMeta);
      dashboard.appendChild(selection);

      const connection = text("div", undefined, "pc-card pc-card--compact pc-connection");
      connection.appendChild(text("div", "Connection", "pc-card-title"));
      statusLine = text("p", "No transport connected", "pc-status");
      statusLine.dataset.connectionStatus = "";
      statusLine.setAttribute("aria-live", "polite");
      connection.appendChild(statusLine);
      dashboard.appendChild(connection);

      const participantsCard = text("div", undefined, "pc-card");
      const participantsHead = text("div", undefined, "pc-card-head");
      participantsHead.appendChild(text("div", "Tethered Puppets", "pc-section-title"));
      const summary = text(
        "span",
        "0 tethered Puppets",
        "pc-pill pc-pill--muted"
      );
      summary.dataset.summary = "";
      participantsHead.appendChild(summary);
      participantsCard.appendChild(participantsHead);

      const list = text("div");
      list.dataset.participants = "";
      participantsCard.appendChild(list);

      dashboard.appendChild(participantsCard);

      restrictionNotice = text("div",
        "Controls are restricted by your Puppeteer. Ordinary controls are unavailable. Safeword is controlled separately in Tethering.",
        "pc-notice pc-notice--warning pc-restriction-notice");
      restrictionNotice.id = "pc-restriction-notice";
      restrictionNotice.hidden = true;
      restrictionNotice.setAttribute("role", "status");

      workspaceHost = stage;
      stage.append(restrictionNotice, dashboard);
      main.append(navHost, stage);

      const footer = document.createElement("div");
      footer.id = "pc-footer";
      const footerStatus = text("span", "Ready", "pc-status");
      footerStatus.dataset.state = "ok";
      footer.append(footerStatus);

      panel.append(header, main, footer);

      bubble = text("button", "P");
      bubble.id = "pc-bubble";
      bubble.type = "button";
      bubble.title = "Restore Puppet Client";
      bubble.setAttribute("aria-label", "Restore Puppet Client window");
      bubble.textContent = "";
      const bubbleFallback = text("span", "P", "pc-brand-fallback");
      if (brandingSource()) bubbleFallback.hidden = true;
      bubble.append(bubbleFallback, createLogoImage("Puppet Client logo"));
      bubble.hidden = true;

      document.body.append(panel, bubble);

      // Restore both independent drag positions, but always begin minimised.
      restoreUiPosition("panel", panel);
      restoreUiPosition("bubble", bubble);

      makeDraggable(header, panel);
      makeDraggable(bubble, bubble, () => setMinimized(false));

      renderDashboard();
      updateConnectionStatus();
      setMinimized(true);
      console.info("[Puppet Client] Puppeteer panel created in minimised form.");
    }

    function stop() {
      if (stopped) return;

      stopped = true;

      if (unsubscribeTransport) {
        try {
          unsubscribeTransport();
        } catch (error) {
          console.warn("[Puppet Client Puppeteer] Transport cleanup failed:", error);
        }
      }

      unsubscribeTransport = null;
      transport = null;

      for (const request of pending.values()) {
        clearTimeout(request.timer);
      }

      pending.clear();
      clearAllActionGates();
      controlsRestricted = false;
      if (restrictionNotice) restrictionNotice.hidden = true;

      for (const entry of [...features.values()]) {
        unregisterFeature(entry.id);
      }

      for (const cleanup of dragCleanup) {
        try {
          cleanup();
        } catch (error) {
          console.warn("[Puppet Client Puppeteer] UI cleanup failed:", error);
        }
      }

      dragCleanup = [];

      panel?.remove();
      bubble?.remove();
      document.getElementById("pc-core-style")?.remove();

      responseListeners.clear();
      statusListeners.clear();
      selectionListeners.clear();

      participants.clear();
      selectedId = null;

      if (ROOT.PuppetClientPuppeteer === api) {
        delete ROOT.PuppetClientPuppeteer;
      }
    }

    const api = Object.freeze({
      get id() { return puppeteerId; },
      protocol: PROTOCOL,

      registerFeature,
      unregisterFeature,

      getSelectedParticipant: () =>
        selectedId && participants.has(selectedId)
          ? {
              ...participants.get(selectedId),
              metadata: { ...participants.get(selectedId).metadata }
            }
          : null,

      getParticipants: participantSnapshot,
      syncBondedParticipants,

      selectParticipant: id => {
        const key = String(id);
        const item = participants.get(key);

        if (domBlocked || !item || !item.bonded || !participantIsAuthorized(key)) return false;

        setSelected(key);
        renderDashboard();

        return true;
      },

      // Selects the exact eligible participant and opens the requested
      // workspace in one synchronous operation, so the target is set before
      // the Control view becomes visible.
      selectParticipantAndOpen: (id, featureId = "control") => {
        const key = String(id);
        const item = participants.get(key);
        const target = String(featureId || "control");

        if (stopped || sealed || locallyBlocked || domBlocked) return false;
        if (!item || !item.bonded || !participantIsAuthorized(key)) return false;
        if (target !== "dashboard" && !features.has(target)) return false;

        setSelected(key);
        renderDashboard();
        activateFeature(target);
        if (minimized) setMinimized(false);

        return true;
      },

      getActiveFeature: () => activeFeature,

      sendCommand: (command, payload, participantId) =>
        sendCommand(command, payload, participantId),
      syncControlsForParticipant,
      cancelPendingForPeer,
      getControlStatus: controlStatusFor,

      onResponse,
      onParticipantStatus,
      onSelectionChange,

      updateParticipant,
      createWorkspace,

      attachTransport: setTransport,
      getTransport: () => transport,
      setIdentity,
      setAuthorization,
      setUiPositions,

      minimize: () => setMinimized(true),
      restore: () => { if (!sealed && !locallyBlocked) setMinimized(false); },
      setSealed,
      setDomBlocked,
      setControlsRestricted,
      isControlsRestricted: () => controlsRestricted,
      get domBlocked() { return domBlocked; },
      setBlocked,

      stop,

      getFeatureIds: () => [...features.keys()]
    });

    if (typeof document !== "undefined") {
      buildUI();
    }

    if (options.transport) {
      setTransport(options.transport);
    }

    return api;
  }

  ROOT.PuppetClientPuppeteerCore = Object.freeze({
    create,
    createMemoryTransportPair,
    protocol: PROTOCOL
  });

  // Preserve the existing automatic puppeteer creation behavior.
  if (typeof document !== "undefined" && !ROOT.PuppetClientPuppeteer) {
    ROOT.PuppetClientPuppeteer = create();
  }
})();

/* ===== Puppet Client source: Core/Puppet-Core.js ===== */


/* Puppet Client Puppet Core: generic puppet, command registry and request/response handling.
 * Load before the feature executor modules. Supply a transport implementing send/subscribe.
 */
(() => {
  "use strict";

  const ROOT = typeof window !== "undefined" ? window : globalThis;
  const PROTOCOL = "PUPPET/1";
  const MESSAGE_VERSION = 1;

  function create(options = {}) {
    const puppetId = String(
      options.id || `puppet-${Math.random().toString(36).slice(2, 9)}`
    );

    const commands = new Map();
    const puppeteers = new Map();
    const presenceProviders = new Set();
    const responseCache = new Map();
    const inFlight = new Map();
    const appliedControls = new Set();

    let transport = null;
    let unsubscribe = null;
    let active = true;
    const authorizePuppeteer = typeof options.authorizePuppeteer === "function"
      ? options.authorizePuppeteer : () => false;
    const Controls = ROOT.PuppetClientControls || null;

    function controlStore() {
      const candidate = ROOT.PuppetClientAccountStore || options.store || null;
      return candidate && typeof candidate.getSnapshot === "function" &&
        String(candidate.memberNumber) === puppetId ? candidate : null;
    }

    function memberNumber(value) {
      const n = Number(value);
      return Number.isSafeInteger(n) && n > 0 ? String(n) : null;
    }

    function controlError(code, message) {
      return { code, message };
    }

    function controlContext(command, feature, count = "restore", options = {}) {
      const payload = options.payload === undefined ? null : options.payload;
      return Object.freeze({
        puppeteerId: options.puppeteerId ? String(options.puppeteerId) : null,
        puppetId,
        feature: feature || "",
        command: command || "",
        requestId: String(options.requestId || count),
        metadata: {},
        isRestore: true,
        controlId: options.controlId || null,
        controlRevision: options.controlRevision === undefined ? null : options.controlRevision,
        relationshipId: options.relationshipId || null,
        controlPayload: payload,
        markControlInactive: typeof options.markInactive === "function"
          ? options.markInactive : () => {},
        respond: () => false
      });
    }

    function commandForControl(controlId, action) {
      for (const [name, entry] of commands.entries()) {
        const spec = Controls && Controls.classifyCommand(name, entry.metadata);
        if (spec && spec.controlId === controlId && spec.action === action) {
          return { name, handler: entry.handler, metadata: entry.metadata };
        }
      }
      return null;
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
      // Type, Words and future controls are active whenever their set command
      // applies valid settings.
      return action === "set";
    }

    async function resetControlRuntime(controlId, previousRecord = null) {
      const clear = commandForControl(controlId, "clear");
      if (previousRecord && previousRecord.enabled === true) {
        const set = commandForControl(controlId, "set");
        if (set) {
          const replayPayload = clonePayload(previousRecord.payload);
          await set.handler(replayPayload, controlContext(set.name, "", "rollback-" + previousRecord.revision, {
            puppeteerId: previousRecord.puppeteerAccountId,
            requestId: "rollback-" + previousRecord.revision,
            controlId: previousRecord.controlId,
            controlRevision: previousRecord.revision,
            relationshipId: previousRecord.relationshipId,
            payload: replayPayload
          }));
          return true;
        }
      }
      if (clear) {
        await clear.handler({}, controlContext(clear.name));
        return true;
      }
      const set = commandForControl(controlId, "set");
      const defaults = set && set.metadata && set.metadata.defaultPayload;
      if (set && defaults && typeof defaults === "object") {
        await set.handler(clonePayload(defaults), controlContext(set.name));
        return true;
      }
      return false;
    }

    function puppeteerIsAuthorized(memberNumber) {
      try { return authorizePuppeteer(String(memberNumber)) === true; }
      catch (error) {
        console.warn("[Puppet Client] Puppeteer authorization check failed closed.", error);
        return false;
      }
    }

    function presenceSnapshot() {
      const merged = {};
      for (const provider of [...presenceProviders]) {
        try {
          const value = provider();
          if (value && typeof value === "object" && !Array.isArray(value)) {
            Object.assign(merged, value);
          }
        } catch (error) {
          console.warn("[Puppet Client Puppet] Presence provider failed.", error);
        }
      }
      return merged;
    }

    function announcePresence(metadata, targetRaw) {
      const target = String(targetRaw ?? "");
      if (!/^[1-9][0-9]*$/.test(target)) return false;
      if (!puppeteerIsAuthorized(target)) return false;
      const extra = metadata && typeof metadata === "object" && !Array.isArray(metadata)
        ? metadata : {};
      return send({
        kind: "presence",
        to: target,
        metadata: { ...presenceSnapshot(), ...extra }
      });
    }

    function registerPresenceProvider(provider) {
      if (typeof provider !== "function") {
        throw new TypeError("Presence provider must be a function.");
      }
      presenceProviders.add(provider);
      for (const id of puppeteers.keys()) announcePresence({}, id);
      return () => presenceProviders.delete(provider);
    }

    const responseCacheSize = Math.max(
      1,
      Math.floor(Number(options.responseCacheSize) || 100)
    );

    function send(fields) {
      if (!active || !transport) return false;

      try {
        return transport.send({
          ...fields,
          protocol: PROTOCOL,
          version: MESSAGE_VERSION,
          from: puppetId,
          sentAt: Date.now()
        });
      } catch (error) {
        console.warn("[Puppet Client Puppet] Transport send failed:", error);
        return false;
      }
    }

    function trimResponseCache() {
      while (responseCache.size > responseCacheSize) {
        const oldestKey = responseCache.keys().next().value;
        responseCache.delete(oldestKey);
      }
    }

    function createResponse(request, status, result, error, extra = null) {
      return {
        protocol: PROTOCOL,
        version: MESSAGE_VERSION,
        kind: "response",
        from: puppetId,
        to: String(request.from),
        requestId: String(request.requestId),
        feature: request.feature || "",
        command: String(request.command || ""),
        status,
        result: result === undefined ? null : result,
        error: error || null,
        ...(extra && typeof extra === "object" ? extra : {})
      };
    }

    function cacheAndSend(cacheKey, reply) {
      responseCache.set(cacheKey, reply);
      trimResponseCache();
      return send(reply);
    }

    // Built-in read-only snapshot used by a returning Puppeteer to inspect the
    // authoritative imposed records for its active tether.
    commands.set("controlState.get", {
      metadata: {},
      handler: async (payload, context) => {
        const store = controlStore();
        if (!Controls || !store || typeof store.getImposedControls !== "function") {
          throw new Error("The Puppet control store is unavailable.");
        }
        const sender = memberNumber(context && context.puppeteerId);
        const relation = Controls.imposedRelationshipFor(store, sender, puppetId);
        if (!relation.ok) {
          throw new Error("Only the verified Puppeteer of an active tether can read control state.");
        }
        return {
          relationshipId: relation.relationshipId,
          puppetAccountId: puppetId,
          controls: Object.values(store.getImposedControls(sender) || {})
            .filter(record => record && record.relationshipId === relation.relationshipId)
            .map(record => ({
              controlId: record.controlId,
              enabled: record.enabled === true,
              revision: record.revision,
              status: record.status,
              payload: clonePayload(record.payload) || {},
              applied: record.applied === true,
              appliedAt: record.appliedAt || null,
              updatedAt: record.updatedAt,
              operationId: record.operationId || null
            }))
        };
      }
    });

    async function executeCommand(packet, cacheKey) {
      const sender = String(packet.from);
      const requestId = String(packet.requestId);
      const command = String(packet.command || "");
      const feature = packet.feature || "";
      const entry = commands.get(command);
      const handler = entry && entry.handler;
      const metadata = entry && entry.metadata ? entry.metadata : {};
      const puppeteer = puppeteers.get(sender);

      if (!puppeteer) return;
      if (!puppeteerIsAuthorized(sender)) {
        puppeteers.delete(sender);
        return;
      }

      let responded = false;
      let respondedStatus = null;
      let extra = null;
      let controlPlan = null;

      function respond(status, result, error, responseExtra = extra) {
        if (responded || !active) return false;
        responded = true;
        respondedStatus = status || "ok";
        const reply = createResponse(packet, status || "ok", result, error, responseExtra);
        cacheAndSend(cacheKey, reply);
        return true;
      }

      if (!handler) {
        respond("unsupported", null, {
          code: "UNKNOWN_COMMAND",
          message: `No handler is registered for '${command}'.`
        });
        return;
      }

      const spec = Controls ? Controls.classifyCommand(command, metadata) : null;
      if (spec && spec.persistent) {
        const store = controlStore();
        if (!Controls || !store || typeof store.saveImposedControl !== "function" ||
            typeof store.getImposedControl !== "function") {
          respond("error", null, controlError(
            "PERSISTENCE_UNAVAILABLE",
            "The Puppet account store is unavailable; the control change was not applied."
          ));
          return;
        }
        const relation = Controls.imposedRelationshipFor(store, sender, puppetId);
        if (!relation.ok) {
          const messages = {
            NOT_TETHERED: "Only the verified Puppeteer of an active tether can change this control.",
            WRONG_PUPPET: "This control command targets another Puppet account.",
            SEALED: "Puppeteer controls are sealed on this account.",
            DOM_BLOCKED: "The Dom Client is blocked on this account.",
            INVALID_RELATIONSHIP: "The saved tether has no valid relationship identifier."
          };
          respond("error", null, controlError(
            relation.code, messages[relation.code] || "The control relationship is not valid."
          ));
          return;
        }
        const existing = store.getImposedControl(sender, spec.controlId);
        const sameLineage = !!(existing && existing.relationshipId === relation.relationshipId);
        let incomingRevision = packet.controlRevision;
        if (incomingRevision !== undefined && incomingRevision !== null) {
          if (!Number.isSafeInteger(incomingRevision) || incomingRevision < 1) {
            respond("error", null, controlError(
              "INVALID_CONTROL_REVISION", "Control revision must be a positive integer."
            ));
            return;
          }
        } else {
          incomingRevision = null;
        }
        const revision = incomingRevision === null
          ? (sameLineage ? existing.revision + 1 : 1)
          : incomingRevision;
        const operationId = typeof packet.operationId === "string" &&
            /^[A-Za-z0-9._:-]{1,200}$/.test(packet.operationId)
          ? packet.operationId : String(requestId).slice(0, 200);
        extra = {
          controlId: spec.controlId,
          controlRevision: revision,
          relationshipId: relation.relationshipId
        };
        if (sameLineage) {
          if (revision < existing.revision) {
            respond("error", null, controlError(
              "STALE_CONTROL_REVISION",
              "This control update is older than the Puppet's saved revision and was rejected."
            ), { ...extra, controlRevision: existing.revision });
            return;
          }
          if (revision === existing.revision) {
            if (existing.operationId === operationId) {
              // Idempotent replay after a lost acknowledgement: no second apply.
              respond("ok", clonePayload(existing.payload), null, { ...extra, duplicate: true });
              return;
            }
            respond("error", null, controlError(
              "CONTROL_REVISION_CONFLICT",
              "A different control change already used this revision."
            ), { ...extra, controlRevision: existing.revision });
            return;
          }
        }
        const payload = packet.payload ?? {};
        controlPlan = {
          spec,
          relation,
          existing,
          revision,
          operationId,
          payload,
          enabled: effectiveEnabled(spec.controlId, payload, spec.action),
          store
        };
      }

      const inputPayload = controlPlan ? controlPlan.payload : (packet.payload ?? {});
      const context = Object.freeze({
        puppeteerId: sender,
        puppetId,
        feature,
        command,
        requestId,
        metadata: { ...puppeteer.metadata },
        isRestore: false,
        controlId: controlPlan ? controlPlan.spec.controlId : (spec ? spec.controlId : null),
        controlRevision: controlPlan ? controlPlan.revision : null,
        relationshipId: controlPlan ? controlPlan.relation.relationshipId : null,
        controlPayload: controlPlan ? controlPlan.payload : null,
        markControlInactive: reason => {
          if (controlPlan) controlPlan.markedInactive = String(reason || "inactive");
        },
        respond
      });

      let rollbackNeeded = false;
      try {
        const value = await handler(inputPayload, context);

        if (controlPlan) {
          if (controlPlan.markedInactive) controlPlan.enabled = false;
          rollbackNeeded = true;
          const nowMs = Date.now();
          const payload = controlPlan.spec.action === "clear" ? {} : controlPlan.payload;
          const enabled = controlPlan.enabled;
          const record = Controls.createRecord({
            controlId: controlPlan.spec.controlId,
            enabled,
            puppetAccountId: puppetId,
            puppeteerAccountId: sender,
            relationshipId: controlPlan.relation.relationshipId,
            revision: controlPlan.revision,
            updatedAt: nowMs,
            updatedBy: sender,
            source: "puppeteer",
            status: enabled ? "active" : "disabled",
            payload,
            applied: enabled,
            appliedAt: enabled ? nowMs : null,
            lastError: null,
            operationId: controlPlan.operationId
          });
          try {
            const saved = controlPlan.store.saveImposedControl(record);
            extra = {
              ...extra,
              controlId: saved.controlId,
              controlRevision: saved.revision,
              relationshipId: saved.relationshipId
            };
            rollbackNeeded = false;
            if (enabled) appliedControls.add(saved.controlId);
            else appliedControls.delete(saved.controlId);
            try {
              controlPlan.store.appendControlHistory({
                id: "ch-" + String(requestId).slice(0, 190),
                ts: nowMs,
                controlId: saved.controlId,
                puppet: puppetId,
                puppeteer: sender,
                relationshipId: saved.relationshipId,
                revision: saved.revision,
                enabled: saved.enabled,
                action: controlPlan.spec.action,
                status: saved.status,
                operationId: saved.operationId
              });
            } catch (historyError) {
              console.warn("[Puppet Client] Control history could not be recorded.", historyError);
            }
          } catch (persistError) {
            let rolledBack = false;
            try {
              rolledBack = await resetControlRuntime(controlPlan.spec.controlId, controlPlan.existing);
            } catch (rollbackError) {
              console.error("[Puppet Client] Control rollback failed.", rollbackError);
            }
            rollbackNeeded = false;
            console.error("[Puppet Client] Control persistence failed.", persistError);
            respond("error", null, controlError(
              "PERSISTENCE_FAILED",
              "The control change was not saved to the Puppet account" +
                (rolledBack ? "; the runtime change was rolled back." : "; the runtime may still reflect it until refresh.")
            ), extra);
            return;
          }
        }

        if (presenceProviders.size) announcePresence({}, sender);

        // A handler may respond manually. Do not send a second response.
        if (!responded) {
          const result = value === undefined && controlPlan
            ? { ...controlPlan.payload, enabled: controlPlan.enabled }
            : value;
          respond("ok", result, null, extra);
        }
        // Observational activity logging only; it never changes the command.
        if (respondedStatus === "ok") {
          try {
            ROOT.PuppetBondSession?.recordControlActivity?.({
              actorId: sender,
              action: command,
              requestId: packet.requestId,
              ok: true
            });
          } catch (error) {
            console.warn("[Puppet Client] Control activity could not be logged.", error);
          }
        }
      } catch (error) {
        if (rollbackNeeded && controlPlan) {
          try { await resetControlRuntime(controlPlan.spec.controlId, controlPlan.existing); }
          catch (rollbackError) {
            console.error("[Puppet Client] Control rollback after handler failure failed.", rollbackError);
          }
        }
        // If the handler already responded, do not send another response.
        if (!responded) {
          respond("error", null, {
            code: "EXECUTION_ERROR",
            message: error instanceof Error ? error.message : "Command execution failed."
          }, extra);
        }
      }
    }

    async function runCommand(packet) {
      const requestId =
        typeof packet.requestId === "string" ||
        typeof packet.requestId === "number"
          ? String(packet.requestId)
          : "";

      if (!requestId) return;

      const sender = String(packet.from || "");
      if (!sender || !puppeteers.has(sender) || !puppeteerIsAuthorized(sender)) {
        if (sender) puppeteers.delete(sender);
        return;
      }

      const cacheKey = `${sender}:${requestId}`;

      // A completed request is answered from cache, not executed again.
      if (responseCache.has(cacheKey)) {
        send(responseCache.get(cacheKey));
        return;
      }

      // A request already being processed must not execute a second time.
      if (inFlight.has(cacheKey)) return;

      // Schedule execution after recording the in-flight request.
      const task = Promise.resolve().then(() =>
        executeCommand(packet, cacheKey)
      );

      inFlight.set(cacheKey, task);

      try {
        await task;
      } catch (error) {
        console.error("[Puppet Client Puppet] Unexpected command processing error:", error);
      } finally {
        if (inFlight.get(cacheKey) === task) {
          inFlight.delete(cacheKey);
        }
      }
    }

    function receive(packet) {
      if (!active || !packet || packet.protocol !== PROTOCOL ||
          packet.version !== MESSAGE_VERSION || packet.kind !== "command") return;
      if (packet.to && String(packet.to) !== puppetId) return;
      const sender = String(packet.from || "");
      if (!sender || sender === puppetId) return;
      if (!puppeteerIsAuthorized(sender)) {
        puppeteers.delete(sender);
        return;
      }
      puppeteers.set(sender, { id: sender, label: sender, metadata: {}, lastSeen: Date.now() });
      void runCommand(packet);
    }

    function attachTransport(nextTransport) {
      if (nextTransport !== null && nextTransport !== undefined) {
        if (typeof nextTransport.send !== "function" ||
            typeof nextTransport.subscribe !== "function") {
          throw new TypeError("Transport must provide send(packet) and subscribe(handler).");
        }
      }
      let nextUnsubscribe = null;
      if (nextTransport) {
        nextUnsubscribe = nextTransport.subscribe(receive);
        if (typeof nextUnsubscribe !== "function") {
          throw new TypeError("Transport subscribe(handler) must return an unsubscribe function.");
        }
      }
      if (unsubscribe) {
        try { unsubscribe(); }
        catch (error) { console.warn("[Puppet Client Puppet] Previous transport unsubscribe failed:", error); }
      }
      transport = nextTransport || null;
      unsubscribe = nextUnsubscribe;
      return true;
    }

    function registerCommand(name, handler, metadata = {}) {
      if (
        typeof name !== "string" ||
        !/^[a-z0-9][a-z0-9._-]*$/i.test(name)
      ) {
        throw new TypeError(
          "Command name must use letters, numbers, dot, underscore or hyphen."
        );
      }

      if (typeof handler !== "function") {
        throw new TypeError("Command handler must be a function.");
      }

      if (commands.has(name)) {
        throw new Error(`Command already registered: ${name}`);
      }

      const safeMetadata = metadata && typeof metadata === "object" && !Array.isArray(metadata)
        ? { ...metadata } : {};
      if (Controls && safeMetadata.controlId &&
          !Controls.classifyCommand(name, safeMetadata)) {
        throw new TypeError("A control command needs a valid controlId and set, clear or get action.");
      }
      commands.set(name, { handler, metadata: safeMetadata });

      return () => commands.delete(name);
    }

    function unregisterCommand(name) {
      return commands.delete(String(name));
    }

    // Convert legacy feature snapshots only when a valid saved parent
    // relationship owns them. The original features entry is retained until
    // the converted control record has been applied and verified.
    function migrateLegacyFeatureRecords(store) {
      if (!Controls || !store || typeof store.getSnapshot !== "function") return [];
      const snapshot = store.getSnapshot();
      const features = snapshot && snapshot.features && typeof snapshot.features === "object"
        ? snapshot.features : {};
      const created = [];
      const own = memberNumber(store.memberNumber);
      if (!own) return created;
      const record = store.getRelationshipRecord();
      const parent = record && record.parent && memberNumber(record.parent.memberNumber);
      if (!parent) return created;
      const relation = Controls.imposedRelationshipFor(store, parent, own);
      if (!relation.ok) return created;
      for (const [featureId, saved] of Object.entries(features)) {
        if (!saved || typeof saved !== "object" || Array.isArray(saved)) continue;
        let command = null;
        let rawPayload = null;
        if (typeof saved.command === "string") {
          const spec = Controls.classifyCommand(saved.command);
          if (!spec || spec.action !== "set" || !commands.has(saved.command)) continue;
          command = saved.command;
          rawPayload = saved.payload;
        } else if (featureId === "text-overlay" && commands.has("textOverlay.set")) {
          command = "textOverlay.set";
          rawPayload = { ...saved };
          delete rawPayload.revision;
        } else if (featureId === "text-overlay-watermark" && commands.has("textOverlay.watermark.set")) {
          command = "textOverlay.watermark.set";
          rawPayload = { ...saved };
          delete rawPayload.revision;
        } else {
          continue;
        }
        const entry = commands.get(command);
        const spec = Controls.classifyCommand(command, entry.metadata);
        if (!spec || !rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) continue;
        if (store.getImposedControl(parent, spec.controlId)) continue;
        const revision = Number.isSafeInteger(saved.revision) && saved.revision >= 0
          ? saved.revision + 1 : 1;
        try {
          const legacy = Controls.createRecord({
            controlId: spec.controlId,
            enabled: effectiveEnabled(spec.controlId, rawPayload, spec.action),
            puppetAccountId: own,
            puppeteerAccountId: parent,
            relationshipId: relation.relationshipId,
            revision: Math.max(1, revision),
            updatedAt: Date.now(),
            updatedBy: parent,
            source: "migration",
            status: "unapplied",
            payload: clonePayload(rawPayload),
            applied: false,
            appliedAt: null,
            lastError: null,
            operationId: "legacy-" + String(featureId).slice(0, 180)
          });
          const stored = store.saveImposedControl(legacy);
          if (stored && stored.controlId === spec.controlId &&
              stored.relationshipId === relation.relationshipId) {
            created.push(spec.controlId);
          }
        } catch (error) {
          console.warn("[Puppet Client] Legacy feature '" + featureId + "' could not be migrated:", error);
        }
      }
      return created;
    }

    async function restorePersistedCommands() {
      const store = controlStore();
      if (!Controls || !store || typeof store.getImposedControls !== "function") return [];
      migrateLegacyFeatureRecords(store);
      const restored = [];
      const own = memberNumber(store.memberNumber);
      const all = store.getImposedControls();
      for (const [puppeteerId, records] of Object.entries(all || {})) {
        if (!records || typeof records !== "object") continue;
        for (const record of Object.values(records)) {
          const setEntry = commandForControl(record.controlId, "set");
          const relation = Controls.imposedRelationshipFor(store, puppeteerId, own);
          const validOwnership = relation.ok && relation.relationshipId === record.relationshipId &&
            String(record.puppetAccountId) === own &&
            String(record.puppeteerAccountId) === String(puppeteerId);
          if (!validOwnership) {
            console.warn("[Puppet Client] A saved control for relationship " +
              String(puppeteerId) + " was not restored because it does not match the current tether.");
            continue;
          }
          if (!record.enabled) {
            appliedControls.delete(record.controlId);
            continue;
          }
          const nowMs = Date.now();
          let next = null;
          if (!setEntry) {
            next = {
              ...record,
              status: "unapplied",
              applied: false,
              lastError: "No executor is registered for control '" + record.controlId + "'."
            };
          } else {
            try {
              const restorePayload = clonePayload(record.payload);
              let restoreInactive = null;
              const restoreContext = controlContext(setEntry.name, "", "restore-" + record.revision, {
                puppeteerId,
                requestId: "restore-" + record.revision + "-" + String(puppeteerId),
                controlId: record.controlId,
                controlRevision: record.revision,
                relationshipId: record.relationshipId,
                payload: restorePayload,
                markInactive: reason => { restoreInactive = String(reason || "inactive"); }
              });
              await setEntry.handler(restorePayload, restoreContext);
              const payloadChanged = JSON.stringify(restorePayload) !== JSON.stringify(record.payload);
              if (restoreInactive) {
                appliedControls.delete(record.controlId);
                next = {
                  ...record,
                  revision: record.revision + 1,
                  enabled: false,
                  status: "disabled",
                  applied: false,
                  appliedAt: null,
                  lastError: null,
                  operationId: "runtime-end-" + String(record.operationId || "control").slice(0, 180),
                  payload: restorePayload
                };
              } else {
                appliedControls.add(record.controlId);
                restored.push(record.controlId);
                if (record.status !== "active" || record.applied !== true || record.lastError || payloadChanged) {
                  next = {
                    ...record,
                    status: "active",
                    applied: true,
                    appliedAt: nowMs,
                    lastError: null,
                    payload: restorePayload
                  };
                }
              }
            } catch (error) {
              console.warn("[Puppet Client] Could not restore control '" + record.controlId + "'.", error);
              next = {
                ...record,
                status: "unapplied",
                applied: false,
                lastError: String(error && error.message ? error.message : error).slice(0, 240)
              };
            }
          }
          if (next && JSON.stringify(next) !== JSON.stringify(record)) {
            try {
              store.saveImposedControl(next, { allowRestoreState: true });
              store.appendControlHistory({
                id: "restore-" + record.controlId + "-" + record.revision + "-" + String(puppeteerId),
                ts: nowMs,
                controlId: record.controlId,
                puppet: own,
                puppeteer: String(puppeteerId),
                relationshipId: record.relationshipId,
                revision: next.revision,
                enabled: next.enabled,
                action: "restore",
                status: next.status,
                operationId: record.operationId
              });
            } catch (historyError) {
              console.warn("[Puppet Client] Restore status could not be saved for '" + record.controlId + "'.", historyError);
            }
          }
        }
      }
      return restored;
    }

    async function resetPuppetControls(puppeteerRaw) {
      const store = controlStore();
      if (!Controls || !store || typeof store.getImposedControls !== "function") return false;
      const puppeteerId = memberNumber(puppeteerRaw);
      if (!puppeteerId) return false;
      const records = store.getImposedControls(puppeteerId);
      let changed = false;
      for (const record of Object.values(records || {})) {
        try {
          const didReset = await resetControlRuntime(record.controlId, null);
          if (didReset || record.applied) changed = true;
          appliedControls.delete(record.controlId);
        } catch (error) {
          console.warn("[Puppet Client] Could not reset control '" + record.controlId + "'.", error);
        }
      }
      return changed;
    }

    function clonePayload(value) {
      try { return JSON.parse(JSON.stringify(value)); }
      catch { return null; }
    }

    function stop() {
      if (!active) return;
      active = false;
      if (unsubscribe) {
        try { unsubscribe(); }
        catch (error) { console.warn("[Puppet Client Puppet] Transport unsubscribe failed:", error); }
      }
      unsubscribe = null;
      transport = null;
      commands.clear();
      appliedControls.clear();
      puppeteers.clear();
      presenceProviders.clear();
      responseCache.clear();
      inFlight.clear();
      if (ROOT.PuppetClientPuppet === api) delete ROOT.PuppetClientPuppet;
    }

    const api = Object.freeze({
      id: puppetId,
      protocol: PROTOCOL,
      registerCommand,
      unregisterCommand,
      registerPresenceProvider,
      announce: announcePresence,
      getPresence: presenceSnapshot,
      getCommands: () => [...commands.keys()],
      getControlStatus: () => [...appliedControls],
      setControlApplied: (controlId, applied) => {
        const id = String(controlId || "");
        if (!id) return false;
        if (applied === true) appliedControls.add(id);
        else appliedControls.delete(id);
        return appliedControls.has(id);
      },
      resetPuppetControls,
      getPuppeteers: () =>
        [...puppeteers.values()].map(item => ({
          ...item,
          metadata: { ...item.metadata }
        })),
      attachTransport,
      restorePersistedCommands,
      stop
    });

    if (options.transport) {
      attachTransport(options.transport);
    }

    return api;
  }

  ROOT.PuppetClientPuppetCore = Object.freeze({
    create,
    protocol: PROTOCOL
  });
})();

/* ===== Puppet Client source: Core/Transport.js ===== */
/* Puppet Client hidden room and account-beep transport.
 * Incoming identity always comes from the BC server envelope, never the packet body.
 */
(() => {
  "use strict";
  const ROOT = window;
  const PROTOCOL = "PUPPET/1";
  const MESSAGE_VERSION = 1;
  const SUPPORTED_PROTOCOLS = Object.freeze([PROTOCOL]);
  const SUPPORTED_VERSIONS = Object.freeze([MESSAGE_VERSION]);
  const stats = { received: 0, accepted: 0, rejectedProtocol: 0, rejectedVersion: 0, malformed: 0 };
  const ROOM_CONTENT = "PuppetClient";
  const BEEP_NAMESPACE = "PuppetClient";
  const listeners = new Set();
  const removers = [];
  let installed = false;
  let roomHookReady = false;
  let beepHookReady = false;
  let messageCounter = 0;

  function nextMessageId() {
    messageCounter += 1;
    return "t-" + Date.now().toString(36) + "-" +
      messageCounter.toString(36) + "-" + Math.random().toString(36).slice(2, 7);
  }

  function memberNumber(value) {
    const n = Number(value);
    return Number.isSafeInteger(n) && n > 0 ? String(n) : null;
  }

  function isCompatible(protocol, version) {
    return SUPPORTED_PROTOCOLS.includes(protocol) && SUPPORTED_VERSIONS.includes(version);
  }

  function dispatch(senderRaw, packet, channel) {
    stats.received += 1;
    const sender = memberNumber(senderRaw);
    if (!sender || !packet || typeof packet !== "object" || Array.isArray(packet)) {
      stats.malformed += 1;
      return;
    }
    if (!SUPPORTED_PROTOCOLS.includes(packet.protocol)) {
      stats.rejectedProtocol += 1;
      return;
    }
    if (!SUPPORTED_VERSIONS.includes(packet.version)) {
      stats.rejectedVersion += 1;
      return;
    }
    stats.accepted += 1;
    const receivedPacket = { ...packet };
    // These packet-body fields are never identity authorities. The transport
    // removes any claims and injects only the sender supplied by the game.
    delete receivedPacket.sender;
    receivedPacket.from = sender;
    const message = {
      sender,
      channel,
      packet: receivedPacket
    };
    for (const handler of [...listeners]) {
      try { handler(message); }
      catch (error) {
        console.error("[Puppet Client Transport] A message subscriber failed.", error);
      }
    }
  }

  function installOwnedHook(owner, functionName, handler) {
    const compat = ROOT.PuppetClientCompat;
    if (compat && typeof compat.registerHook === "function") {
      const handle = compat.registerHook(owner, functionName, 100, handler);
      if (handle && handle.installed) {
        removers.push(() => handle.dispose());
        return true;
      }
      return false;
    }
    const api = ROOT.PuppetClientModSDK && ROOT.PuppetClientModSDK.api;
    if (!api || typeof api.hookFunction !== "function") return false;
    try {
      const remove = api.hookFunction(functionName, 100, handler);
      if (typeof remove === "function") removers.push(remove);
      return true;
    } catch (error) {
      console.warn("[Puppet Client Transport] Could not install owned hook " + functionName + ".", error);
      return false;
    }
  }

  function installHooks() {
    if (installed) return;
    const api = ROOT.PuppetClientModSDK && ROOT.PuppetClientModSDK.api;
    if (!api || typeof api.hookFunction !== "function") {
      console.error("[Puppet Client Transport] Mod SDK hook API is unavailable.");
      return;
    }
    installed = true;
    roomHookReady = installOwnedHook("transport", "ChatRoomMessage", (args, next) => {
      const data = args && args[0];
      if (data && data.Type === "Hidden" && data.Content === ROOM_CONTENT) {
        // Owned hidden transport content is consumed. The compatibility
        // dispatcher validates the envelope and counts malformed/unsupported
        // protocol packets instead of passing them to the chat UI.
        dispatch(data.Sender, data.Dictionary, "room");
        return;
      }
      return next(args);
    });
    if (!roomHookReady) {
      console.error("[Puppet Client Transport] Could not hook ChatRoomMessage.");
    }

    beepHookReady = installOwnedHook("transport", "ServerAccountBeep", (args, next) => {
      const data = args && args[0];
      if (data && data.BeepType === "BCX" && data.Message &&
          Object.prototype.hasOwnProperty.call(data.Message, BEEP_NAMESPACE)) {
        dispatch(data.MemberNumber, data.Message[BEEP_NAMESPACE], "beep");
        return;
      }
      return next(args);
    });
    if (!beepHookReady) {
      console.warn("[Puppet Client Transport] Account-beep hook is unavailable; cross-room reconciliation cannot run.");
    }
  }

  function subscribe(handler, localId = null, rawEnvelope = false) {
    if (typeof handler !== "function") throw new TypeError("Transport subscriber must be a function.");
    const id = memberNumber(localId);
    const wrapped = message => {
      if (id && message.sender === id) return;
      if (id && message.packet.to != null && String(message.packet.to) !== id) return;
      handler(rawEnvelope ? message : message.packet);
    };
    listeners.add(wrapped);
    return () => listeners.delete(wrapped);
  }

  function packetBody(packet) {
    if (!packet || typeof packet !== "object" || Array.isArray(packet)) return null;
    const body = { ...packet };
    // Outbound packets do not claim a sender. Bondage Club supplies that on
    // delivery, and dispatch derives the receive-side identity from its envelope.
    delete body.from;
    delete body.sender;
    body.protocol = PROTOCOL;
    body.version = MESSAGE_VERSION;
    // Stable logical identity independent of the delivery route. A retry
    // through the other mechanism keeps the same message id when supplied.
    if (typeof body.messageId !== "string" || !body.messageId) {
      body.messageId = nextMessageId();
    }
    if (!Number.isFinite(body.sentAt)) body.sentAt = Date.now();
    return body;
  }

  function sendRoom(packet, targetRaw = null) {
    if (typeof ROOT.ServerSend !== "function") return false;
    const body = packetBody(packet);
    if (!body) return false;
    const target = targetRaw == null ? null : Number(targetRaw);
    if (targetRaw != null && (!Number.isSafeInteger(target) || target <= 0)) return false;
    try {
      const outgoing = {
        Content: ROOM_CONTENT,
        Type: "Hidden",
        Dictionary: body
      };
      if (target !== null) outgoing.Target = target;
      ROOT.ServerSend("ChatRoomChat", outgoing);
      return true;
    } catch (error) {
      console.warn("[Puppet Client Transport] Hidden room send failed.", error);
      return false;
    }
  }

  function sendBeep(packet, targetRaw) {
    if (typeof ROOT.ServerSend !== "function") return false;
    const target = Number(targetRaw);
    if (!Number.isSafeInteger(target) || target <= 0) return false;
    const body = packetBody(packet);
    if (!body) return false;
    if (JSON.stringify(body).length > 900) {
      console.warn("[Puppet Client Transport] Account-beep packet is too large; send refused.");
      return false;
    }
    try {
      ROOT.ServerSend("AccountBeep", {
        MemberNumber: target,
        BeepType: "BCX",
        Message: { [BEEP_NAMESPACE]: body }
      });
      return true;
    } catch (error) {
      console.warn("[Puppet Client Transport] Account-beep send failed.", error);
      return false;
    }
  }

  function targetIsInRoom(targetId) {
    return Array.isArray(ROOT.ChatRoomCharacter) && ROOT.ChatRoomCharacter.some(character =>
      memberNumber(character && character.MemberNumber) === targetId
    );
  }

  function sendTargeted(packet, targetRaw) {
    const target = memberNumber(targetRaw);
    if (!target) return false;
    if (targetIsInRoom(target)) {
      if (sendRoom(packet, target)) return true;
      // Room route refused or unavailable: fall back to the account beep.
      return sendBeep(packet, target);
    }
    return sendBeep(packet, target);
  }

  function create(options = {}) {
    installHooks();
    const localId = memberNumber(options.localId);
    const role = options.role === "puppeteer" || options.role === "puppet"
      ? options.role : null;
    let active = true;
    const subscriptions = new Set();
    return Object.freeze({
      protocol: PROTOCOL,
      version: MESSAGE_VERSION,
      role,
      send(packet) {
        if (!active || !packet || typeof packet !== "object") return false;
        return packet.to == null
          ? sendRoom(packet)
          : sendTargeted(packet, packet.to);
      },
      subscribe(handler) {
        if (!active) throw new Error("Transport is closed.");
        const unsubscribe = subscribe(handler, localId, false);
        subscriptions.add(unsubscribe);
        return () => {
          subscriptions.delete(unsubscribe);
          unsubscribe();
        };
      },
      close() {
        if (!active) return;
        active = false;
        for (const unsubscribe of subscriptions) unsubscribe();
        subscriptions.clear();
      }
    });
  }

  function createSession() {
    installHooks();
    let active = true;
    const subscriptions = new Set();
    return Object.freeze({
      protocol: PROTOCOL,
      version: MESSAGE_VERSION,
      sendRoom(packet, target) {
        return active && sendRoom(packet, target);
      },
      sendBeep(packet, target) {
        return active && sendBeep(packet, target);
      },
      subscribe(handler) {
        if (!active) throw new Error("Relationship transport is closed.");
        const unsubscribe = subscribe(handler, null, true);
        subscriptions.add(unsubscribe);
        return () => {
          subscriptions.delete(unsubscribe);
          unsubscribe();
        };
      },
      close() {
        if (!active) return;
        active = false;
        for (const unsubscribe of subscriptions) unsubscribe();
        subscriptions.clear();
      }
    });
  }

  const api = Object.freeze({
    protocol: PROTOCOL,
    version: MESSAGE_VERSION,
    supportedProtocols: SUPPORTED_PROTOCOLS,
    supportedVersions: SUPPORTED_VERSIONS,
    isCompatible,
    create,
    createSession,
    sendRoom,
    sendBeep,
    sendTargeted,
    nextMessageId,
    status: () => ({
      roomHookReady,
      beepHookReady,
      subscribers: listeners.size,
      protocol: PROTOCOL,
      version: MESSAGE_VERSION,
      stats: { ...stats }
    }),
    stop() {
      for (const remove of removers.splice(0)) {
        try { remove(); } catch {}
      }
      listeners.clear();
      installed = false;
      roomHookReady = false;
      beepHookReady = false;
    }
    ,
    reinstall() {
      installHooks();
      return { roomHookReady, beepHookReady };
    }
  });
  ROOT.PuppetClientTransport = api;
  installHooks();
  console.info("[Puppet Client Transport] PUPPET/1 room and account message hooks installed.");
})();

/* ===== Puppet Client source: Core/Bond-Engine.js ===== */
/* Puppet Client relationship engine.
 * Pure state transitions only: no Puppeteer UI, Bondage Club globals, network, timers or storage.
 * Every mutating operation returns a new JSON state plus an explicit result.
 */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module && module.exports) module.exports = api;
  if (root) root.PuppetBondEngine = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const VERSION = 1;
  const REQUEST_TTL_MS = 60_000;
  // Tether Yes is immediate; only the separate Confirm step has a delay.
  const ACCEPT_DELAY_MS = 0;
  const CONFIRM_DELAY_MS = 3_000;
  const RELEASE_CONFIRM_DELAY_MS = 3_000;
  const TRANSFER_CONFIRM_DELAY_MS = 3_000;
  const REQUEST_COOLDOWN_MS = 15_000;

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function memberNumber(value) {
    if (typeof value === "number") {
      if (!Number.isSafeInteger(value) || value <= 0) return null;
      return String(value);
    }
    if (typeof value !== "string" || !/^[1-9][0-9]*$/.test(value)) return null;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? String(parsed) : null;
  }

  function validNow(value) {
    return Number.isFinite(value) && value >= 0;
  }

  function validTransactionId(value) {
    return typeof value === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
  }

  function newAccount(id) {
    return {
      schemaVersion: VERSION,
      memberNumber: id,
      revision: 0,
      parent: null,
      children: [],
      seal: null,
      sealedPuppets: [],
      blocked: false,
      domBlocked: null,
      allowControlRestriction: false,
      restrictionPermissionRevision: 0,
      controlRestriction: null,
      restrictionRevision: 0,
      lastRestrictionOperationId: null,
      allowSafewordBlock: false,
      safewordBlockPermissionRevision: 0,
      safewordBlock: null,
      safewordBlockRevision: 0,
      lastSafewordBlockOperationId: null,
      allowRequests: true,
      blockedMembers: [],
      cooldowns: {},
      pendingTransactionId: null,
      pendingTransaction: null,
      pendingBond: null,
      settings: {}
    };
  }

  function createWorld(members = []) {
    const world = { schemaVersion: VERSION, accounts: {}, transactions: {} };
    for (const raw of members) {
      const id = memberNumber(raw);
      if (!id) throw new TypeError("Account member number must be a positive safe integer.");
      world.accounts[id] = newAccount(id);
    }
    return world;
  }

  function success(state, extra = {}) {
    return { ok: true, code: "OK", message: "", state, ...extra };
  }

  function failure(state, code, message) {
    return { ok: false, code, message, state };
  }

  function ensureAccount(state, id) {
    if (!state.accounts[id]) state.accounts[id] = newAccount(id);
    return state.accounts[id];
  }

  function account(state, rawId) {
    const id = memberNumber(rawId);
    return id ? state.accounts[id] || null : null;
  }

  function transaction(state, rawId) {
    const id = String(rawId || "");
    return id ? state.transactions[id] || null : null;
  }

  function resetRestrictionFields(record) {
    if (!record) return;
    record.allowControlRestriction = false;
    record.restrictionPermissionRevision = 0;
    record.controlRestriction = null;
    record.restrictionRevision = 0;
    record.lastRestrictionOperationId = null;
    record.allowSafewordBlock = false;
    record.safewordBlockPermissionRevision = 0;
    record.safewordBlock = null;
    record.safewordBlockRevision = 0;
    record.lastSafewordBlockOperationId = null;
  }

  function clearRestrictionPermissionsMutable(record) {
    if (!record) return;
    record.allowControlRestriction = false;
    record.restrictionPermissionRevision = (Number.isSafeInteger(record.restrictionPermissionRevision) && record.restrictionPermissionRevision >= 0 ? record.restrictionPermissionRevision : 0) + 1;
    record.controlRestriction = null;
    record.restrictionRevision = (Number.isSafeInteger(record.restrictionRevision) && record.restrictionRevision >= 0 ? record.restrictionRevision : 0) + 1;
    record.lastRestrictionOperationId = null;
    record.allowSafewordBlock = false;
    record.safewordBlockPermissionRevision = (Number.isSafeInteger(record.safewordBlockPermissionRevision) && record.safewordBlockPermissionRevision >= 0 ? record.safewordBlockPermissionRevision : 0) + 1;
    record.safewordBlock = null;
    record.safewordBlockRevision = (Number.isSafeInteger(record.safewordBlockRevision) && record.safewordBlockRevision >= 0 ? record.safewordBlockRevision : 0) + 1;
    record.lastSafewordBlockOperationId = null;
  }

  function validRestrictionBondId(value) {
    return typeof value === "string" && value.length > 0 && value.length <= 200;
  }

  function pairEntry(parentRecord, childId) {
    if (!parentRecord || !Array.isArray(parentRecord.children)) return null;
    return parentRecord.children.find(item =>
      item && item.memberNumber === childId
    ) || null;
  }

  function activeBond(state, parentRaw, childRaw) {
    const parentId = memberNumber(parentRaw);
    const childId = memberNumber(childRaw);
    if (!parentId || !childId || parentId === childId) return false;
    const parent = state.accounts[parentId];
    const child = state.accounts[childId];
    if (!parent || !child || !child.parent || !pairEntry(parent, childId)) return false;
    const listed = pairEntry(parent, childId);
    return child.parent.memberNumber === parentId &&
      typeof child.parent.bondId === "string" &&
      child.parent.bondId.length > 0 &&
      listed.bondId === child.parent.bondId;
  }

  function activeChildren(state, parentRaw) {
    const parentId = memberNumber(parentRaw);
    const parent = parentId ? state.accounts[parentId] : null;
    if (!parent || !Array.isArray(parent.children)) return [];
    return parent.children
      .filter(item => item && activeBond(state, parentId, item.memberNumber))
      .map(item => item.memberNumber)
      .sort((a, b) => Number(a) - Number(b));
  }

  function graphError(state) {
    for (const [id, record] of Object.entries(state.accounts)) {
      if (!record || record.schemaVersion !== VERSION || record.memberNumber !== id) {
        return "ACCOUNT_RECORD_INVALID";
      }
      if (!Array.isArray(record.children) || !Array.isArray(record.blockedMembers) ||
          !Array.isArray(record.sealedPuppets) || typeof record.blocked !== "boolean") {
        return "ACCOUNT_RECORD_INVALID";
      }
      if (record.parent !== null) {
        const parentId = memberNumber(record.parent && record.parent.memberNumber);
        const parent = parentId ? state.accounts[parentId] : null;
        const listed = parent && pairEntry(parent, id);
        if (!parent || !listed || !record.parent.bondId ||
            listed.bondId !== record.parent.bondId) return "ONE_SIDED_PARENT";
      }
      for (const child of record.children) {
        const childId = memberNumber(child && child.memberNumber);
        const childRecord = childId ? state.accounts[childId] : null;
        if (!childRecord || !childRecord.parent ||
            childRecord.parent.memberNumber !== id ||
            childRecord.parent.bondId !== child.bondId) return "ONE_SIDED_CHILD";
      }
    }

    for (const id of Object.keys(state.accounts)) {
      const seen = new Set();
      let cursor = id;
      while (true) {
        if (seen.has(cursor)) return "RELATIONSHIP_CYCLE";
        seen.add(cursor);
        const current = state.accounts[cursor];
        if (!current || !current.parent) break;
        cursor = current.parent.memberNumber;
      }
    }
    return null;
  }

  // With parent -> child direction, adding requester -> target closes a cycle
  // exactly when target is already in requester's Puppeteer-parent chain.
  function findCycleEdges(state) {
    const edges = new Set();
    for (const start of Object.keys(state.accounts)) {
      const order = [];
      const positions = new Map();
      let cursor = start;
      while (cursor && state.accounts[cursor]) {
        if (positions.has(cursor)) {
          const cycleNodes = order.slice(positions.get(cursor));
          for (const childId of cycleNodes) {
            const parentId = state.accounts[childId]?.parent?.memberNumber;
            if (parentId) edges.add(String(parentId) + ":" + childId);
          }
          break;
        }
        positions.set(cursor, order.length);
        order.push(cursor);
        const record = state.accounts[cursor];
        if (!record.parent) break;
        cursor = memberNumber(record.parent.memberNumber);
      }
    }
    return [...edges];
  }

  function createsCycle(state, requesterId, targetId) {
    let cursor = requesterId;
    const seen = new Set();
    while (cursor) {
      if (cursor === targetId) return true;
      if (seen.has(cursor)) return true;
      seen.add(cursor);
      const current = state.accounts[cursor];
      if (!current || !current.parent) return false;
      cursor = current.parent.memberNumber;
    }
    return false;
  }

  function ancestryProblem(state, requesterId, targetId) {
    let cursor = requesterId;
    const seen = new Set();
    while (cursor) {
      if (cursor === targetId) return "CYCLE";
      if (seen.has(cursor)) return "RELATIONSHIP_CYCLE";
      seen.add(cursor);
      const current = state.accounts[cursor];
      if (!current) return "ANCESTRY_RECORD_MISSING";
      if (!current.parent) return null;
      const parentId = memberNumber(current.parent.memberNumber);
      if (!parentId) return "ANCESTRY_RECORD_INVALID";
      const parent = state.accounts[parentId];
      if (!parent) return "ANCESTRY_RECORD_MISSING";
      const listed = pairEntry(parent, cursor);
      if (!listed || listed.bondId !== current.parent.bondId) {
        return "ANCESTRY_RECORD_MISMATCH";
      }
      cursor = parentId;
    }
    return null;
  }

  function locked(record) {
    return !!(record && record.pendingTransactionId);
  }

  function revisionsMatch(state, tx) {
    const a = state.accounts[tx.requester];
    const b = state.accounts[tx.target];
    return !!a && !!b &&
      a.revision === tx.revisions[tx.requester] &&
      b.revision === tx.revisions[tx.target] &&
      a.pendingTransactionId === tx.id &&
      b.pendingTransactionId === tx.id;
  }

  function setPairLocks(state, tx, value) {
    for (const id of [tx.requester, tx.target]) {
      const record = state.accounts[id];
      if (!record) continue;
      if (value) {
        record.pendingTransactionId = tx.id;
        record.pendingTransaction = clone(tx);
      } else if (record.pendingTransactionId === tx.id) {
        record.pendingTransactionId = null;
        record.pendingTransaction = null;
        record.pendingBond = null;
      }
    }
  }

  function cancelMutable(state, tx, reason, now) {
    setPairLocks(state, tx, false);
    tx.phase = "cancelled";
    tx.cancelReason = reason;
    tx.cancelledAt = now;
  }

  function makeTransaction(state, kind, requesterId, targetId, now, id) {
    if (!validTransactionId(id) || state.transactions[id]) return null;
    const requester = state.accounts[requesterId];
    const target = state.accounts[targetId];
    const tx = {
      id,
      kind,
      requester: requesterId,
      target: targetId,
      bondId: "bond:" + id,
      phase: "requested",
      createdAt: now,
      expiresAt: now + REQUEST_TTL_MS,
      acceptReadyAt: kind === "bond" ? now + ACCEPT_DELAY_MS : now,
      confirmReadyAt: kind === "swap" ? now : null,
      acceptedBy: kind === "swap" ? [requesterId] : [],
      confirmedBy: kind === "swap" ? [requesterId] : [],
      preparedBy: [],
      finalizedBy: [],
      cancelReason: null,
      revisions: {
        [requesterId]: requester.revision,
        [targetId]: target.revision
      },
      originalBond: kind === "swap" ? {
        puppeteer: requesterId,
        puppet: targetId,
        bondId: requester.children.find(x => x.memberNumber === targetId).bondId,
        puppeteerRevision: requester.revision,
        puppetRevision: target.revision,
        puppeteerSealedPuppetEntry: clone(requester.sealedPuppets.find(x => x.memberNumber === targetId) || null),
        puppetSeal: clone(target.seal)
      } : null
    };
    state.transactions[id] = tx;
    setPairLocks(state, tx, true);
    return tx;
  }

  function requestAllowed(state, requesterId, targetId, now) {
    const requester = state.accounts[requesterId];
    const target = state.accounts[targetId];
    if (!requester || !target) return failure(state, "ACCOUNT_MISSING", "Both account records are required.");
    if (requesterId === targetId) return failure(state, "SELF_BOND", "A player cannot control themselves.");
    if (requester.blocked || target.blocked) {
      return failure(state, "BLOCKED", "Block Puppeteer prevents new Puppet bonds.");
    }
    if (requester.domBlocked) {
      return failure(state, "DOM_BLOCKED", "Your Puppeteer has blocked your Dom Client. You cannot start new tether requests until it is removed.");
    }
    if (locked(requester) || locked(target)) return failure(state, "TRANSACTION_BUSY", "One player already has a pending relationship transaction.");
    if (requester.seal) return failure(state, "SEALED", "A sealed Puppet cannot use Puppeteer features.");
    if (target.seal) return failure(state, "TARGET_SEALED", "A sealed Puppet cannot become a Puppeteer.");
    const cooldown = Math.max(
      Number(requester.cooldowns[targetId] || 0),
      Number(target.cooldowns[requesterId] || 0)
    );
    if (cooldown > now) return failure(state, "COOLDOWN", "A request cooldown is still active.");
    if (target.blockedMembers.includes(requesterId)) return failure(state, "BLOCKED", "This player has blocked requests from you.");
    if (target.allowRequests === false) {
      return failure(state, "TARGET_REQUESTS_DISABLED", "This player is not accepting tether requests.");
    }
    return null;
  }

  function requestBond(world, requesterRaw, targetRaw, now, requestId) {
    const requesterId = memberNumber(requesterRaw);
    const targetId = memberNumber(targetRaw);
    if (!requesterId || !targetId || !validNow(now) || !validTransactionId(requestId)) {
      return failure(world, "INVALID_ARGUMENT", "Valid member numbers, request ID and timestamp are required.");
    }
    const state = clone(world);
    ensureAccount(state, requesterId);
    ensureAccount(state, targetId);

    const ancestryIssue = ancestryProblem(state, requesterId, targetId);
    if (ancestryIssue) {
      return failure(world, ancestryIssue, ancestryIssue === "CYCLE"
        ? "This bond would create a relationship loop."
        : "The Puppeteer's ancestry could not be verified. Reconcile before requesting.");

    }

    const allowed = requestAllowed(state, requesterId, targetId, now);
    if (allowed) return failure(world, allowed.code, allowed.message);

    const target = state.accounts[targetId];
    if (target.parent) return failure(world, "ALREADY_HAS_PUPPETEER", "This player already has a Puppeteer.");
    if (createsCycle(state, requesterId, targetId)) return failure(world, "CYCLE", "This bond would create a relationship loop.");
    if (state.transactions[requestId]) return failure(world, "DUPLICATE_REQUEST", "That request ID has already been used.");

    const cooldownUntil = now + REQUEST_COOLDOWN_MS;
    state.accounts[requesterId].cooldowns[targetId] = cooldownUntil;
    target.cooldowns[requesterId] = cooldownUntil;
    const tx = makeTransaction(state, "bond", requesterId, targetId, now, requestId);
    if (!tx) return failure(world, "DUPLICATE_REQUEST", "That request is already pending.");
    return success(state, { transaction: clone(tx) });
  }

  function requestSwap(world, puppeteerRaw, puppetRaw, now, requestId, initiatedAt) {
    const puppeteerId = memberNumber(puppeteerRaw);
    const puppetId = memberNumber(puppetRaw);
    if (!puppeteerId || !puppetId || !validNow(now) || !validTransactionId(requestId)) {
      return failure(world, "INVALID_ARGUMENT", "Valid member numbers, transaction ID and timestamp are required.");
    }
    if (!validNow(initiatedAt) || now < initiatedAt + TRANSFER_CONFIRM_DELAY_MS) {
      return failure(world, "TRANSFER_NOT_READY", "Transfer Control must be confirmed on the same button after three seconds.");
    }
    if (now - initiatedAt > REQUEST_TTL_MS) {
      return failure(world, "TRANSFER_CONFIRM_EXPIRED", "The Transfer Control confirmation expired. Start again.");
    }
    return requestSwapCore(world, puppeteerId, puppetId, now, requestId, initiatedAt);
  }

  function requestSwapCore(world, puppeteerRaw, puppetRaw, now, requestId, initiatedAt) {
    const puppeteerId = memberNumber(puppeteerRaw);
    const puppetId = memberNumber(puppetRaw);
    if (!puppeteerId || !puppetId || !validNow(now) || !validTransactionId(requestId)) {
      return failure(world, "INVALID_ARGUMENT", "Valid member numbers, transaction ID and timestamp are required.");
    }
    const state = clone(world);
    const puppeteer = state.accounts[puppeteerId];
    const puppet = state.accounts[puppetId];
    if (!puppeteer || !puppet) return failure(world, "ACCOUNT_MISSING", "Both account records are required.");
    if (puppeteer.blocked || puppet.blocked) {
      return failure(world, "BLOCKED", "Block Puppeteer prevents swap requests.");
    }
    if (puppeteer.domBlocked) {
      return failure(world, "DOM_BLOCKED", "Your Puppeteer has blocked your Dom Client. You cannot start Transfer Control until it is removed.");
    }
    if (!activeBond(state, puppeteerId, puppetId)) return failure(world, "NOT_BONDED", "Only an existing Puppeteer can propose a swap with their Puppet.");
    if (puppeteer.seal) return failure(world, "SEALED", "A sealed Puppet cannot use Puppeteer features.");
    if (puppet.seal) return failure(world, "TARGET_SEALED", "The Puppet is sealed and cannot become a Puppeteer.");
    if (puppet.blockedMembers.includes(puppeteerId)) return failure(world, "BLOCKED", "This player has blocked swap requests from you.");
    const cooldown = Math.max(Number(puppeteer.cooldowns[puppetId] || 0), Number(puppet.cooldowns[puppeteerId] || 0));
    if (cooldown > now) return failure(world, "COOLDOWN", "A swap request cooldown is still active.");
    if (locked(puppeteer) || locked(puppet)) return failure(world, "TRANSACTION_BUSY", "One player already has a pending relationship transaction.");
    if (state.transactions[requestId]) return failure(world, "DUPLICATE_REQUEST", "That transaction ID has already been used.");
    if (puppeteer.parent) return failure(world, "TARGET_HAS_PUPPETEER", "The current Puppeteer already has another Puppeteer and cannot receive the swapped bond.");

    const projected = clone(state);
    removeBondMutable(projected, puppeteerId, puppetId);
    if (createsCycle(projected, puppetId, puppeteerId)) return failure(world, "CYCLE", "The swap would create a relationship loop.");

    const cooldownUntil = now + REQUEST_COOLDOWN_MS;
    puppeteer.cooldowns[puppetId] = cooldownUntil;
    puppet.cooldowns[puppeteerId] = cooldownUntil;
    const tx = makeTransaction(state, "swap", puppeteerId, puppetId, now, requestId);
    if (!tx) return failure(world, "DUPLICATE_REQUEST", "That transaction is already pending.");
    tx.acceptedBy = [puppeteerId];
    tx.confirmedBy = [puppeteerId];
    tx.acceptReadyAt = now;
    tx.confirmReadyAt = now;
    tx.requesterInitiatedAt = initiatedAt;
    setPairLocks(state, tx, true);
    return success(state, { transaction: clone(tx) });
  }

  function getTransactionForActor(state, actorRaw, txId) {
    const actor = memberNumber(actorRaw);
    const tx = transaction(state, txId);
    if (!actor || !tx) return { error: "TRANSACTION_NOT_FOUND" };
    if (actor !== tx.requester && actor !== tx.target) return { error: "FORBIDDEN" };
    if (tx.phase === "cancelled" || tx.phase === "completed") return { error: "TRANSACTION_CLOSED" };
    return { actor, tx };
  }

  function acceptRequest(world, actorRaw, txId, now) {
    if (!validNow(now)) return failure(world, "INVALID_ARGUMENT", "A valid timestamp is required.");
    const state = clone(world);
    const found = getTransactionForActor(state, actorRaw, txId);
    if (found.error) return failure(world, found.error, "This player cannot accept that transaction.");
    const { actor, tx } = found;
    if (state.accounts[actor].blocked) {
      return failure(world, "BLOCKED", "Block Puppeteer prevents accepting requests.");
    }

    if (tx.kind === "bond") {
      if (actor !== tx.target || tx.phase !== "requested") {
        return failure(world, "FORBIDDEN", "Only the requested player can accept this request.");
      }
      if (now < tx.acceptReadyAt) {
        return failure(world, "ACCEPT_NOT_READY", "The review delay has not finished.");
      }
    } else {
      if (actor !== tx.target) {
        return failure(world, "FORBIDDEN", "Only the receiving Puppet can accept a Transfer Control request.");
      }
      if (tx.phase !== "requested" && tx.phase !== "accepting") {
        return failure(world, "FORBIDDEN", "This transfer is no longer waiting for acceptance.");
      }
    }

    if (now >= tx.expiresAt) {
      cancelMutable(state, tx, "EXPIRED", now);
      return success(state, { expired: true, transaction: clone(tx) });
    }
    if (!revisionsMatch(state, tx)) {
      cancelMutable(state, tx, "STALE_REVISION", now);
      return success(state, { cancelled: true, transaction: clone(tx) });
    }
    if (tx.acceptedBy.includes(actor)) {
      return failure(world, "ALREADY_ACCEPTED", "This player has already accepted.");
    }

    tx.acceptedBy.push(actor);
    tx.acceptedBy.sort((a, b) => Number(a) - Number(b));
    const requiredAcceptances = tx.kind === "swap" ? 2 : 1;
    if (tx.acceptedBy.length < requiredAcceptances) {
      tx.phase = "accepting";
      setPairLocks(state, tx, true);
      return success(state, {
        transaction: clone(tx),
        awaitingAcceptanceFrom: tx.requester
      });
    }

    tx.phase = "accepted";
    tx.acceptedAt = now;
    tx.acceptedBy = [...new Set(tx.acceptedBy)];
    if (tx.kind === "swap") {
      // The initiating controller already confirmed the transfer on the same
      // button after three seconds. The receiving Puppet's immediate Accept is
      // its only consent step; both prepare/finalize steps still run atomically.
      tx.confirmedBy = [...new Set([...tx.confirmedBy, tx.requester, actor])]
        .sort((a, b) => Number(a) - Number(b));
      tx.confirmReadyAt = now;
      tx.phase = "confirmed";
      tx.acceptedAt = now;
      tx.expiresAt = now + REQUEST_TTL_MS;
      setPairLocks(state, tx, true);
      return success(state, { transaction: clone(tx), confirmReadyAt: now });
    }
    tx.confirmReadyAt = now + CONFIRM_DELAY_MS;
    tx.expiresAt = now + REQUEST_TTL_MS;
    setPairLocks(state, tx, true);
    return success(state, { transaction: clone(tx), confirmReadyAt: tx.confirmReadyAt });
  }

  function declineRequest(world, actorRaw, txId, now) {
    if (!validNow(now)) return failure(world, "INVALID_ARGUMENT", "A valid timestamp is required.");
    const state = clone(world);
    const found = getTransactionForActor(state, actorRaw, txId);
    if (found.error) return failure(world, found.error, "This player cannot decline that transaction.");
    const { actor, tx } = found;
    if (actor !== tx.target || tx.phase !== "requested") return failure(world, "FORBIDDEN", "Only the requested player can decline this request.");
    cancelMutable(state, tx, "DECLINED", now);
    return success(state, { transaction: clone(tx) });
  }

  function confirmTransaction(world, actorRaw, txId, now) {
    if (!validNow(now)) return failure(world, "INVALID_ARGUMENT", "A valid timestamp is required.");
    const state = clone(world);
    const found = getTransactionForActor(state, actorRaw, txId);
    if (found.error) return failure(world, found.error, "This player cannot confirm that transaction.");
    const { actor, tx } = found;
    if (tx.phase !== "accepted" && tx.phase !== "confirming") {
      return failure(world, "NOT_ACCEPTED", "The required acceptance step is not complete.");
    }
    if (tx.kind === "bond" && actor !== tx.target) {
      return failure(world, "FORBIDDEN", "Only the requested player can confirm a new bond.");
    }
    if (now >= tx.expiresAt) {
      cancelMutable(state, tx, "EXPIRED", now);
      return success(state, { expired: true, transaction: clone(tx) });
    }
    if (now < tx.confirmReadyAt) {
      return failure(world, "CONFIRM_NOT_READY", "The three-second confirmation delay has not finished.");
    }
    if (tx.confirmedBy.includes(actor)) return failure(world, "ALREADY_CONFIRMED", "This player has already confirmed.");
    if (!revisionsMatch(state, tx)) {
      cancelMutable(state, tx, "STALE_REVISION", now);
      return success(state, { cancelled: true, transaction: clone(tx) });
    }
    tx.confirmedBy.push(actor);
    tx.confirmedBy.sort((a, b) => Number(a) - Number(b));
    tx.phase = tx.kind === "bond" || tx.confirmedBy.length === 2
      ? "confirmed" : "confirming";
    setPairLocks(state, tx, true);
    return success(state, { transaction: clone(tx) });
  }

  function validateTransactionGraph(state, tx) {
    if (tx.kind === "bond") {
      if (state.accounts[tx.target].parent) return "ALREADY_HAS_PUPPETEER";
      if (createsCycle(state, tx.requester, tx.target)) return "CYCLE";
      return null;
    }
    const original = tx.originalBond;
    if (!original || !activeBond(state, original.puppeteer, original.puppet)) return "ORIGINAL_BOND_MISSING";
    if (state.accounts[original.puppeteer].parent) return "TARGET_HAS_PUPPETEER";
    const projected = clone(state);
    removeBondMutable(projected, original.puppeteer, original.puppet);
    return createsCycle(projected, original.puppet, original.puppeteer) ? "CYCLE" : null;
  }

  function prepareTransaction(world, actorRaw, txId, now) {
    if (!validNow(now)) return failure(world, "INVALID_ARGUMENT", "A valid timestamp is required.");
    const state = clone(world);
    const found = getTransactionForActor(state, actorRaw, txId);
    if (found.error) return failure(world, found.error, "This player cannot prepare that transaction.");
    const { actor, tx } = found;
    if (tx.phase !== "confirmed" && tx.phase !== "preparing" && tx.phase !== "prepared") return failure(world, "CONFIRMATIONS_REQUIRED", "Both players must confirm before preparation.");
    if (now >= tx.expiresAt) {
      cancelMutable(state, tx, "EXPIRED", now);
      return success(state, { expired: true, transaction: clone(tx) });
    }
    if (!revisionsMatch(state, tx)) {
      cancelMutable(state, tx, "STALE_REVISION", now);
      return success(state, { cancelled: true, transaction: clone(tx) });
    }
    const invalid = validateTransactionGraph(state, tx);
    if (invalid) {
      cancelMutable(state, tx, invalid, now);
      return success(state, { cancelled: true, transaction: clone(tx) });
    }
    if (tx.preparedBy.includes(actor)) return failure(world, "ALREADY_PREPARED", "This account has already prepared the transaction.");
    tx.preparedBy.push(actor);
    tx.preparedBy.sort((a, b) => Number(a) - Number(b));
    state.accounts[actor].pendingBond = {
      transactionId: tx.id,
      bondId: tx.bondId,
      kind: tx.kind,
      peer: actor === tx.requester ? tx.target : tx.requester,
      phase: "prepared"
    };
    tx.phase = tx.preparedBy.length === 2 ? "prepared" : "preparing";
    setPairLocks(state, tx, true);
    return success(state, { transaction: clone(tx) });
  }

  function removeBondMutable(state, puppeteerId, puppetId) {
    const puppeteer = state.accounts[puppeteerId];
    const puppet = state.accounts[puppetId];
    if (!puppeteer || !puppet) return false;
    const before = puppeteer.children.length;
    puppeteer.children = puppeteer.children.filter(item => item.memberNumber !== puppetId);
    const hadParent = puppet.parent && puppet.parent.memberNumber === puppeteerId;
    if (hadParent) puppet.parent = null;
    // Legacy permission fields are never retained across tether changes.
    if (hadParent) {
      delete puppet.allowPuppeteerSafemode;
      delete puppet.allowForcedSpeech;
      delete puppet.safemode;
      clearRestrictionPermissionsMutable(puppet);
    }
    const hadSeal = puppet.seal && puppet.seal.puppeteer === puppeteerId;
    if (hadSeal) puppet.seal = null;
    const hadDomBlock = puppet.domBlocked && puppet.domBlocked.by === puppeteerId;
    if (hadDomBlock) puppet.domBlocked = null;
    puppeteer.sealedPuppets = puppeteer.sealedPuppets.filter(item => item.memberNumber !== puppetId);
    return before !== puppeteer.children.length || !!hadParent || !!hadSeal;
  }

  function applyTransactionMutable(state, tx, now) {
    if (tx.kind === "bond") {
      const puppeteer = state.accounts[tx.requester];
      const puppet = state.accounts[tx.target];
      puppeteer.children.push({ memberNumber: tx.target, bondId: tx.bondId });
      puppet.parent = { memberNumber: tx.requester, bondId: tx.bondId };
      delete puppet.allowPuppeteerSafemode;
      delete puppet.allowForcedSpeech;
      delete puppet.safemode;
      resetRestrictionFields(puppet);
      puppeteer.children.sort((a, b) => Number(a.memberNumber) - Number(b.memberNumber));
      puppeteer.revision += 1;
      puppet.revision += 1;
    } else {
      const puppeteerId = tx.originalBond.puppeteer;
      const puppetId = tx.originalBond.puppet;
      removeBondMutable(state, puppeteerId, puppetId);
      const newPuppeteer = state.accounts[puppetId];
      const newPuppet = state.accounts[puppeteerId];
      newPuppeteer.children.push({ memberNumber: puppeteerId, bondId: tx.bondId });
      newPuppet.parent = { memberNumber: puppetId, bondId: tx.bondId };
      delete newPuppet.allowPuppeteerSafemode;
      delete newPuppet.allowForcedSpeech;
      delete newPuppet.safemode;
      resetRestrictionFields(newPuppet);
      resetRestrictionFields(newPuppeteer);
      newPuppeteer.children.sort((a, b) => Number(a.memberNumber) - Number(b.memberNumber));
      newPuppeteer.revision += 1;
      newPuppet.revision += 1;
    }
    setPairLocks(state, tx, false);
    tx.phase = "completed";
    tx.completedAt = now;
  }

  function finalizeTransaction(world, actorRaw, txId, now) {
    if (!validNow(now)) return failure(world, "INVALID_ARGUMENT", "A valid timestamp is required.");
    const state = clone(world);
    const found = getTransactionForActor(state, actorRaw, txId);
    if (found.error) return failure(world, found.error, "This player cannot finalize that transaction.");
    const { actor, tx } = found;
    if (tx.phase !== "prepared" && tx.phase !== "finalizing") return failure(world, "PREPARATION_REQUIRED", "Both accounts must prepare before finalization.");
    if (now >= tx.expiresAt) {
      cancelMutable(state, tx, "EXPIRED", now);
      return success(state, { expired: true, transaction: clone(tx) });
    }
    if (!revisionsMatch(state, tx)) {
      cancelMutable(state, tx, "STALE_REVISION", now);
      return success(state, { cancelled: true, transaction: clone(tx) });
    }
    if (tx.finalizedBy.includes(actor)) return failure(world, "ALREADY_FINALIZED", "This account has already finalized.");
    tx.finalizedBy.push(actor);
    tx.finalizedBy.sort((a, b) => Number(a) - Number(b));
    if (tx.finalizedBy.length === 2) {
      const invalid = validateTransactionGraph(state, tx);
      if (invalid) {
        cancelMutable(state, tx, invalid, now);
        return success(state, { cancelled: true, transaction: clone(tx) });
      }
      applyTransactionMutable(state, tx, now);
    } else {
      tx.phase = "finalizing";
      setPairLocks(state, tx, true);
    }
    return success(state, { transaction: clone(tx), active: tx.phase === "completed" });
  }

  function cancelTransaction(world, actorRaw, txId, now, reason = "CANCELLED") {
    if (!validNow(now)) return failure(world, "INVALID_ARGUMENT", "A valid timestamp is required.");
    const state = clone(world);
    const found = getTransactionForActor(state, actorRaw, txId);
    if (found.error) return failure(world, found.error, "This player cannot cancel that transaction.");
    cancelMutable(state, found.tx, String(reason), now);
    return success(state, { transaction: clone(found.tx) });
  }

  function expireTransactions(world, now) {
    if (!validNow(now)) return failure(world, "INVALID_ARGUMENT", "A valid timestamp is required.");
    const state = clone(world);
    const expired = [];
    for (const tx of Object.values(state.transactions)) {
      if (tx.phase !== "completed" && tx.phase !== "cancelled" && now >= tx.expiresAt) {
        cancelMutable(state, tx, "EXPIRED", now);
        expired.push(tx.id);
      }
    }
    return success(state, { expired });
  }

  function releaseBondCore(world, senderRaw, puppetRaw) {
    const sender = memberNumber(senderRaw);
    const puppetId = memberNumber(puppetRaw);
    if (!sender || !puppetId) return failure(world, "INVALID_ARGUMENT", "Valid member numbers are required.");
    const state = clone(world);
    const parent = state.accounts[sender];
    const child = state.accounts[puppetId];
    if (!parent || !child) return failure(world, "ACCOUNT_MISSING", "Both account records are required.");
    if (locked(parent) || locked(child)) return failure(world, "TRANSACTION_BUSY", "A relationship transaction is pending.");
    if (parent.seal) return failure(world, "SEALED", "A sealed Puppet cannot use Puppeteer features.");
    if (parent.domBlocked) return failure(world, "DOM_BLOCKED", "Your Puppeteer has blocked your Dom Client. You cannot release Puppets until it is removed.");
    if (!activeBond(state, sender, puppetId)) {
      return failure(world, "NOT_BONDED", "Only the current Puppeteer can release an active bond.");
    }
    const ancestryIssue = ancestryProblem(state, sender, puppetId);
    if (ancestryIssue) return failure(world, ancestryIssue, "The relationship ancestry is not verified; release is blocked until reconciliation.");
    removeBondMutable(state, sender, puppetId);
    parent.revision += 1;
    child.revision += 1;
    return success(state, { released: { puppeteer: sender, puppet: puppetId } });
  }

  function releaseBond(world, senderRaw, puppetRaw, now, initiatedAt) {
    if (!validNow(now) || !validNow(initiatedAt)) {
      return failure(world, "INVALID_ARGUMENT", "Valid timestamps are required for Release confirmation.");
    }
    if (now < initiatedAt + RELEASE_CONFIRM_DELAY_MS) {
      return failure(world, "RELEASE_NOT_READY", "Release must be confirmed on the same button after three seconds.");
    }
    if (now - initiatedAt > REQUEST_TTL_MS) {
      return failure(world, "RELEASE_CONFIRM_EXPIRED", "The Release confirmation expired. Start again.");
    }
    return releaseBondCore(world, senderRaw, puppetRaw);
  }

  function setLocalBlock(world, actorRaw, enabledRaw, now) {
    const actor = memberNumber(actorRaw);
    if (!actor || typeof enabledRaw !== "boolean" || !validNow(now)) {
      return failure(world, "INVALID_ARGUMENT", "A valid member number, boolean state and timestamp are required.");
    }
    const state = clone(world);
    const record = ensureAccount(state, actor);
    if (record.blocked === enabledRaw) return success(state, { blocked: enabledRaw });
    if (enabledRaw) {
      if (locked(record)) return failure(world, "TRANSACTION_BUSY", "Finish or cancel the pending transaction before enabling Block Puppeteer.");
      if (record.parent || activeChildren(state, actor).length > 0) {
        return failure(world, "CONNECTED", "Block Puppeteer can be enabled only when you have no active Puppet bonds.");
      }
      const liveTransaction = Object.values(state.transactions).some(tx =>
        tx && tx.phase !== "completed" && tx.phase !== "cancelled" &&
        (tx.requester === actor || tx.target === actor)
      );
      if (liveTransaction) return failure(world, "TRANSACTION_BUSY", "Finish or cancel the pending transaction before enabling Block Puppeteer.");
    }
    record.blocked = enabledRaw;
    record.revision += 1;
    return success(state, { blocked: enabledRaw });
  }

  function setAllowRequests(world, actorRaw, enabledRaw, now) {
    const actor = memberNumber(actorRaw);
    if (!actor || typeof enabledRaw !== "boolean" || !validNow(now)) {
      return failure(world, "INVALID_ARGUMENT", "A valid member number, boolean state and timestamp are required.");
    }
    const state = clone(world);
    const record = ensureAccount(state, actor);
    if (record.allowRequests === enabledRaw) {
      return success(state, { allowRequests: enabledRaw, cancelledTransactions: [] });
    }
    const cancelledTransactions = [];
    if (!enabledRaw) {
      // Disabling requests must never leave an incoming request that could be
      // accepted later. Fail closed and cancel every pending incoming bond.
      for (const tx of Object.values(state.transactions)) {
        if (!tx || tx.phase === "completed" || tx.phase === "cancelled") continue;
        if (tx.kind !== "bond" || tx.target !== actor) continue;
        cancelMutable(state, tx, "REQUESTS_DISABLED", now);
        cancelledTransactions.push(tx.id);
      }
    }
    record.allowRequests = enabledRaw;
    record.revision += 1;
    return success(state, { allowRequests: enabledRaw, cancelledTransactions });
  }

  // The authoritative DOM-imposed block is domBlocked (Block Dom Client).
  // Safeword always clears it; it is independent of any other feature.
  function isSafewordBlocked(record) {
    return !!(record && record.domBlocked);
  }

  function emergencyRelease(world, actorRaw, now) {
    const actor = memberNumber(actorRaw);
    if (!actor || !validNow(now)) return failure(world, "INVALID_ARGUMENT", "A valid member number and timestamp are required.");
    const state = clone(world);
    const record = state.accounts[actor];
    if (!record) return failure(world, "ACCOUNT_MISSING", "The account record is required.");
    const parentId = record.parent && memberNumber(record.parent.memberNumber);
    if (!parentId) {
      return failure(world, "NOT_BONDED", "No active Puppet bond can be released with the Safeword.");
    }
    // Safeword always clears the Dom Client block placed by this Puppeteer.
    // It is never blocked by control restrictions or permissions. Since the
    // bond is removed, the active restriction and permission are cleared too.
    record.domBlocked = null;
    const parent = state.accounts[parentId];
    if (parent) {
      removeBondMutable(state, parentId, actor);
    } else {
      record.parent = null;
      record.seal = null;
      delete record.allowPuppeteerSafemode;
      delete record.allowForcedSpeech;
      delete record.safemode;
      clearRestrictionPermissionsMutable(record);
    }
    const cancelledTransactions = [];
    for (const tx of Object.values(state.transactions)) {
      if (!tx || tx.phase === "completed" || tx.phase === "cancelled") continue;
      if (tx.requester !== actor && tx.target !== actor) continue;
      cancelMutable(state, tx, "SAFEWORD", now);
      cancelledTransactions.push(tx.id);
    }
    record.pendingTransactionId = null;
    record.pendingTransaction = null;
    record.pendingBond = null;
    if (parent) parent.revision += 1;
    record.revision += 1;
    return success(state, {
      released: { puppeteer: parentId, puppet: actor },
      cancelledTransactions,
      restrictionReleased: true,
      emergency: true
    });
  }

  function sealPuppet(world, senderRaw, puppetRaw, now) {
    const sender = memberNumber(senderRaw);
    const puppetId = memberNumber(puppetRaw);
    if (!sender || !puppetId || !validNow(now)) return failure(world, "INVALID_ARGUMENT", "Valid member numbers and timestamp are required.");
    const state = clone(world);
    const parent = state.accounts[sender];
    const child = state.accounts[puppetId];
    if (!parent || !child) return failure(world, "ACCOUNT_MISSING", "Both account records are required.");
    if (locked(parent) || locked(child)) return failure(world, "TRANSACTION_BUSY", "A relationship transaction is pending.");
    if (parent.seal) return failure(world, "SEALED", "A sealed Puppet cannot use Puppeteer features.");
    if (!activeBond(state, sender, puppetId)) return failure(world, "NOT_BONDED", "Only the Puppet's current Puppeteer can seal them.");
    const ancestryIssue = ancestryProblem(state, sender, puppetId);
    if (ancestryIssue) return failure(world, ancestryIssue, "The relationship ancestry is not verified; sealing is blocked until reconciliation.");
    if (parent.seal) return failure(world, "SEALED", "A sealed Puppet cannot use Puppeteer features.");
    if ((Array.isArray(child.children) && child.children.length > 0) ||
        activeChildren(state, puppetId).length > 0) {
      return failure(world, "PUPPET_HAS_PUPPETS", "This Puppet controls other players. Release those bonds before sealing them.");
    }
    if (child.seal && child.seal.puppeteer !== sender) return failure(world, "ALREADY_SEALED", "This Puppet is already sealed by another relationship.");
    child.seal = { puppeteer: sender, bondId: child.parent.bondId, createdAt: now };
    parent.sealedPuppets = parent.sealedPuppets.filter(item => item.memberNumber !== puppetId);
    parent.sealedPuppets.push({ memberNumber: puppetId, bondId: child.parent.bondId });
    parent.revision += 1;
    child.revision += 1;
    return success(state, { sealed: { puppeteer: sender, puppet: puppetId } });
  }

  function blockPlayer(world, actorRaw, blockedRaw, now) {
    const actor = memberNumber(actorRaw);
    const blocked = memberNumber(blockedRaw);
    if (!actor || !blocked || actor === blocked || !validNow(now)) {
      return failure(world, "INVALID_ARGUMENT", "Valid, different member numbers and timestamp are required.");
    }
    const state = clone(world);
    const record = ensureAccount(state, actor);
    const alreadyBlocked = record.blockedMembers.includes(blocked);
    const cancelledTransactions = [];

    // A block changes the account revision used by every outstanding
    // transaction. Abort transactions with this peer; refuse unrelated
    // in-flight work rather than leaving its pair locks stale.
    for (const tx of Object.values(state.transactions)) {
      if (tx.phase === "completed" || tx.phase === "cancelled") continue;
      const involvesActor = tx.requester === actor || tx.target === actor;
      if (!involvesActor) continue;
      const peer = tx.requester === actor ? tx.target : tx.requester;
      if (peer !== blocked) {
        return failure(world, "TRANSACTION_BUSY",
          "Cancel the other pending relationship transaction before changing your blocklist.");
      }
      cancelMutable(state, tx, "BLOCKED", now);
      cancelledTransactions.push({ transactionId: tx.id, peer });
    }

    if (!alreadyBlocked) {
      record.blockedMembers.push(blocked);
      record.blockedMembers.sort((a, b) => Number(a) - Number(b));
      record.revision += 1;
    }
    return success(state, {
      blockedMembers: [...record.blockedMembers],
      cancelledTransactions
    });
  }

  function unblockPlayer(world, actorRaw, blockedRaw) {
    const actor = memberNumber(actorRaw);
    const blocked = memberNumber(blockedRaw);
    if (!actor || !blocked || actor === blocked) {
      return failure(world, "INVALID_ARGUMENT", "Valid, different member numbers are required.");
    }
    const state = clone(world);
    const record = ensureAccount(state, actor);
    const previousLength = record.blockedMembers.length;
    if (record.pendingTransactionId &&
        record.blockedMembers.includes(blocked)) {
      return failure(world, "TRANSACTION_BUSY",
        "Cancel the pending relationship transaction before changing your blocklist.");
    }
    record.blockedMembers = record.blockedMembers.filter(id => id !== blocked);
    if (record.blockedMembers.length !== previousLength) record.revision += 1;
    return success(state, { blockedMembers: [...record.blockedMembers] });
  }

  function authorizeCommand(world, actualSenderRaw, puppetRaw) {
    const sender = memberNumber(actualSenderRaw);
    const puppetId = memberNumber(puppetRaw);
    if (!sender || !puppetId) return failure(world, "INVALID_ARGUMENT", "Valid member numbers are required.");
    const puppeteer = world.accounts[sender];
    const puppet = world.accounts[puppetId];
    if (!puppeteer || !puppet) return failure(world, "ACCOUNT_MISSING", "Both account records are required.");
    if (puppeteer.seal) return failure(world, "SEALED", "A sealed Puppet cannot access Puppeteer features.");
    if (puppeteer.domBlocked) return failure(world, "DOM_BLOCKED", "Your Puppeteer has blocked your Dom Client.");
    if (locked(puppeteer) || locked(puppet)) return failure(world, "TRANSACTION_BUSY", "Relationship verification is pending.");
    if (!activeBond(world, sender, puppetId)) return failure(world, "NOT_BONDED", "Commands are accepted only from the Puppet's verified Puppeteer.");
    const ancestryIssue = ancestryProblem(world, sender, puppetId);
    if (ancestryIssue) return failure(world, ancestryIssue, "The relationship ancestry is not verified; control is blocked until reconciliation.");
    return success(world, { authorized: true, puppeteer: sender, puppet: puppetId });
  }

  function isPuppet(world, rawId) {
    const id = memberNumber(rawId);
    const record = id ? world.accounts[id] : null;
    return !!(record && record.parent && activeBond(world, record.parent.memberNumber, id));
  }

  function isPuppeteer(world, rawId) {
    const id = memberNumber(rawId);
    return !!(id && activeChildren(world, id).length > 0);
  }

  function reconcilePair(world, parentRaw, childRaw) {
    const parentId = memberNumber(parentRaw);
    const childId = memberNumber(childRaw);
    if (!parentId || !childId || parentId === childId) return failure(world, "INVALID_ARGUMENT", "Valid different member numbers are required.");
    const state = clone(world);
    const parent = state.accounts[parentId];
    const child = state.accounts[childId];
    if (!parent || !child) return failure(world, "ACCOUNT_MISSING", "Both account records are required.");
    const listed = pairEntry(parent, childId);
    const parentSealEntry = parent.sealedPuppets.find(x => x.memberNumber === childId) || null;
    const pointsToParent = !!(child.parent && child.parent.memberNumber === parentId);
    const matched = pointsToParent && !!listed &&
      child.parent.bondId === listed.bondId;
    if (matched) {
      let restrictionCleared = false;
      let safewordBlockCleared = false;
      if (child.controlRestriction && (child.controlRestriction.by !== parentId ||
          child.controlRestriction.bondId !== listed.bondId ||
          child.allowControlRestriction !== true)) {
        child.controlRestriction = null;
        child.restrictionRevision = (Number.isSafeInteger(child.restrictionRevision) && child.restrictionRevision >= 0 ? child.restrictionRevision : 0) + 1;
        child.lastRestrictionOperationId = null;
        child.revision += 1;
        restrictionCleared = true;
      }
      if (child.safewordBlock && (child.safewordBlock.by !== parentId ||
          child.safewordBlock.bondId !== listed.bondId ||
          child.allowSafewordBlock !== true)) {
        child.safewordBlock = null;
        child.safewordBlockRevision = (Number.isSafeInteger(child.safewordBlockRevision) && child.safewordBlockRevision >= 0 ? child.safewordBlockRevision : 0) + 1;
        child.lastSafewordBlockOperationId = null;
        child.revision += 1;
        safewordBlockCleared = true;
      }
      if (restrictionCleared || safewordBlockCleared) {
        return success(state, {
          status: restrictionCleared ? "restriction_cleared" : "safeword_block_cleared",
          clearedRestriction: restrictionCleared,
          clearedSafewordBlock: safewordBlockCleared
        });
      }
      const sealListed = parent.sealedPuppets.some(x => x.memberNumber === childId && x.bondId === listed.bondId);
      const sealPresent = !!(child.seal && child.seal.puppeteer === parentId && child.seal.bondId === listed.bondId);
      if (sealListed !== sealPresent) {
        parent.sealedPuppets = parent.sealedPuppets.filter(x => x.memberNumber !== childId);
        child.seal = null;
        parent.revision += 1;
        child.revision += 1;
        return success(state, { status: "seal_mismatch_cleared" });
      }
      if (child.domBlocked && (child.domBlocked.by !== parentId ||
          (Array.isArray(child.children) && child.children.length > 0))) {
        child.domBlocked = null;
        parent.revision += 1;
        child.revision += 1;
        return success(state, { status: "dom_block_cleared" });
      }
      return success(state, { status: "matched" });
    }
    let changed = false;
    if (listed) {
      parent.children = parent.children.filter(x => x.memberNumber !== childId);
      changed = true;
    }
    if (parentSealEntry) {
      parent.sealedPuppets = parent.sealedPuppets.filter(x => x.memberNumber !== childId);
      changed = true;
    }
    if (pointsToParent) {
      child.parent = null;
      child.seal = null;
      delete child.allowPuppeteerSafemode;
      delete child.allowForcedSpeech;
      delete child.safemode;
      resetRestrictionFields(child);
      changed = true;
    } else if (child.seal && child.seal.puppeteer === parentId) {
      child.seal = null;
      changed = true;
    }
    if (child.controlRestriction && child.controlRestriction.by === parentId) {
      child.controlRestriction = null;
      child.restrictionRevision = (Number.isSafeInteger(child.restrictionRevision) && child.restrictionRevision >= 0 ? child.restrictionRevision : 0) + 1;
      child.lastRestrictionOperationId = null;
      changed = true;
    }
    if (child.safewordBlock && child.safewordBlock.by === parentId) {
      child.safewordBlock = null;
      child.safewordBlockRevision = (Number.isSafeInteger(child.safewordBlockRevision) && child.safewordBlockRevision >= 0 ? child.safewordBlockRevision : 0) + 1;
      child.lastSafewordBlockOperationId = null;
      changed = true;
    }
    if (changed) {
      parent.revision += 1;
      child.revision += 1;
    }
    return success(state, { status: changed ? "one_sided_bond_cleared" : "no_relationship" });
  }

  function reconcileAll(world, now) {
    if (!validNow(now)) return failure(world, "INVALID_ARGUMENT", "A valid timestamp is required.");
    let state = clone(world);
    const pairs = new Set();
    for (const record of Object.values(state.accounts)) {
      if (record.parent) pairs.add(record.parent.memberNumber + ":" + record.memberNumber);
      for (const child of record.children || []) pairs.add(record.memberNumber + ":" + child.memberNumber);
      for (const sealed of record.sealedPuppets || []) pairs.add(record.memberNumber + ":" + sealed.memberNumber);
      // Include a child-side seal even when the Puppeteer's snapshot lost its
      // matching sealedPuppets entry. Otherwise the orphan seal could persist.
      if (record.seal && record.seal.puppeteer) {
        pairs.add(String(record.seal.puppeteer) + ":" + record.memberNumber);
      }
    }
    const cleared = [];
    const clearedRestrictions = [];
    const clearedSafewordBlocks = [];
    for (const pair of pairs) {
      const [parentId, childId] = pair.split(":");
      const result = reconcilePair(state, parentId, childId);
      if (!result.ok) return failure(world, result.code, result.message);
      state = result.state;
      if (result.status === "one_sided_bond_cleared" || result.status === "seal_mismatch_cleared") cleared.push(pair);
      if (result.status === "restriction_cleared" || result.clearedRestriction === true) clearedRestrictions.push(pair);
      if (result.status === "safeword_block_cleared" || result.clearedSafewordBlock === true) clearedSafewordBlocks.push(pair);
    }
    const cyclesCleared = findCycleEdges(state);
    for (const pair of cyclesCleared) {
      const [parentId, childId] = pair.split(":");
      if (removeBondMutable(state, parentId, childId)) {
        state.accounts[parentId].revision += 1;
        state.accounts[childId].revision += 1;
      }
    }
    const cancelled = [];
    for (const tx of Object.values(state.transactions)) {
      if (tx.phase !== "completed" && tx.phase !== "cancelled") {
        cancelMutable(state, tx, "RECONNECT_RECONCILE", now);
        cancelled.push(tx.id);
      }
    }
    const orphanedLocks = [];
    for (const record of Object.values(state.accounts)) {
      if (record.pendingTransactionId || record.pendingTransaction) {
        orphanedLocks.push(record.memberNumber);
        record.pendingTransactionId = null;
        record.pendingTransaction = null;
        record.pendingBond = null;
        record.revision += 1;
      }
    }
    const clearedDomBlocks = revalidateDomBlocksMutable(state);
    const consistencyIssue = graphError(state);
    if (consistencyIssue) return failure(state, "RECONCILE_INCOMPLETE", "Relationship reconciliation remains inconsistent: " + consistencyIssue);
    return success(state, {
      cleared, cyclesCleared, cancelled, orphanedLocks, clearedDomBlocks, clearedRestrictions,
      clearedSafewordBlocks
    });
  }

  // A Puppeteer may block a Puppet's Dom Client only while that Puppet has no
  // active Puppets of their own. The rule is enforced here, rechecked during
  // reconciliation, and never deletes any relationship.
  function domBlockEligibility(state, puppeteerId, puppetId) {
    if (!activeBond(state, puppeteerId, puppetId)) {
      return failure(state, "NOT_BONDED", "Only the current Puppeteer can block this Puppet's Dom Client.");
    }
    const puppet = state.accounts[puppetId];
    if ((Array.isArray(puppet.children) && puppet.children.length > 0) ||
        activeChildren(state, puppetId).length > 0) {
      return failure(state, "TARGET_HAS_PUPPETS",
        "This Puppet controls one or more Puppets of their own, so their Dom Client cannot be blocked.");
    }
    return null;
  }

  function canBlockDom(world, puppeteerRaw, puppetRaw) {
    const puppeteerId = memberNumber(puppeteerRaw);
    const puppetId = memberNumber(puppetRaw);
    if (!puppeteerId || !puppetId || puppeteerId === puppetId) {
      return { ok: false, code: "INVALID_ARGUMENT", message: "Valid, different member numbers are required." };
    }
    const problem = domBlockEligibility(world, puppeteerId, puppetId);
    if (problem) return { ok: false, code: problem.code, message: problem.message };
    return { ok: true, code: "OK", message: "" };
  }

  function isDomBlocked(world, rawId) {
    const id = memberNumber(rawId);
    const record = id ? world && world.accounts[id] : null;
    return !!(record && record.domBlocked);
  }

  function revalidateDomBlocksMutable(state) {
    const cleared = [];
    for (const [id, record] of Object.entries(state.accounts)) {
      if (!record || !record.domBlocked) continue;
      const byId = memberNumber(record.domBlocked.by);
      const invalid = !byId || !activeBond(state, byId, id) ||
        (Array.isArray(record.children) && record.children.length > 0) ||
        activeChildren(state, id).length > 0;
      if (!invalid) continue;
      record.domBlocked = null;
      record.revision += 1;
      const blocker = byId ? state.accounts[byId] : null;
      if (blocker) blocker.revision += 1;
      cleared.push(id);
    }
    return cleared;
  }

  function revalidateDomBlocks(world) {
    if (!world || !world.accounts) return failure(world, "INVALID_ARGUMENT", "A world state is required.");
    const state = clone(world);
    const cleared = revalidateDomBlocksMutable(state);
    return success(state, { cleared });
  }

  function setDomBlock(world, actorRaw, puppetRaw, enabledRaw, now) {
    const actor = memberNumber(actorRaw);
    const puppetId = memberNumber(puppetRaw);
    if (!actor || !puppetId || (actor === puppetId && enabledRaw !== false) ||
        typeof enabledRaw !== "boolean" || !validNow(now)) {
      return failure(world, "INVALID_ARGUMENT",
        "Valid, different member numbers, a boolean state and timestamp are required.");
    }
    const state = clone(world);
    const actorRecord = state.accounts[actor];
    const puppet = state.accounts[puppetId];
    if (!actorRecord || !puppet) {
      return failure(world, "ACCOUNT_MISSING", "Both account records are required.");
    }
    if (locked(actorRecord) || locked(puppet)) {
      return failure(world, "TRANSACTION_BUSY",
        "Finish or cancel the pending relationship transaction before changing a Dom Client block.");
    }

    if (enabledRaw) {
      if (actorRecord.blocked) {
        return failure(world, "BLOCKED", "Block Puppeteer prevents managing Dom Client blocks.");
      }
      if (actorRecord.domBlocked) {
        return failure(world, "DOM_BLOCKED", "Your Puppeteer has blocked your Dom Client.");
      }
      const problem = domBlockEligibility(state, actor, puppetId);
      if (problem) return failure(world, problem.code, problem.message);
      if (puppet.domBlocked) {
        if (puppet.domBlocked.by === actor) {
          return success(state, { domBlocked: clone(puppet.domBlocked), changed: false });
        }
        return failure(world, "ALREADY_BLOCKED", "This Puppet's Dom Client is already blocked by another relation.");
      }
      puppet.domBlocked = { by: actor, at: now };
      actorRecord.revision += 1;
      puppet.revision += 1;
      return success(state, { domBlocked: clone(puppet.domBlocked), changed: true });
    }

    if (!puppet.domBlocked) {
      if (actor !== puppetId && !activeBond(state, actor, puppetId)) {
        return failure(world, "NOT_BONDED", "Only the blocking Puppeteer can remove this Dom Client block.");
      }
      return success(state, { domBlocked: null, changed: false });
    }
    if (actor !== puppetId && puppet.domBlocked.by !== actor) {
      return failure(world, "FORBIDDEN", "Only the blocking Puppeteer or the Puppet can remove this Dom Client block.");
    }
    puppet.domBlocked = null;
    puppet.revision += 1;
    if (actor !== puppetId) actorRecord.revision += 1;
    return success(state, { domBlocked: null, changed: true });
  }

  function setControlRestrictionPermission(world, actorRaw, enabledRaw, now) {
    const actor = memberNumber(actorRaw);
    if (!actor || typeof enabledRaw !== "boolean" || !validNow(now)) {
      return failure(world, "INVALID_ARGUMENT", "A valid member number, boolean state and timestamp are required.");
    }
    const state = clone(world);
    const record = state.accounts[actor];
    if (!record) return failure(world, "ACCOUNT_MISSING", "The account record is required.");
    const existingParentId = record.parent && memberNumber(record.parent.memberNumber);
    const existingParent = existingParentId ? state.accounts[existingParentId] : null;
    if (locked(record) || (existingParent && locked(existingParent))) {
      return failure(world, "TRANSACTION_BUSY", "Finish or cancel the pending relationship transaction before changing restriction permission.");
    }
    if (enabledRaw) {
      if (!existingParentId || !activeBond(state, existingParentId, actor)) {
        return failure(world, "NOT_BONDED", "Control restriction permission requires an active Puppet tether.");
      }
    }
    if (record.allowControlRestriction === enabledRaw) {
      return success(state, {
        allowControlRestriction: enabledRaw,
        restrictionPermissionRevision: record.restrictionPermissionRevision || 0,
        changed: false
      });
    }
    if (!enabledRaw && record.controlRestriction && record.controlRestriction.active) {
      return failure(world, "RESTRICTION_ACTIVE", "Restrictions are active. Ask your Puppeteer to release them first.");
    }
    record.allowControlRestriction = enabledRaw;
    record.restrictionPermissionRevision = (Number.isSafeInteger(record.restrictionPermissionRevision) && record.restrictionPermissionRevision >= 0 ? record.restrictionPermissionRevision : 0) + 1;
    // Only the Puppet's own record changes; the Puppeteer peer snapshot must
    // keep the same revision as the Puppeteer's authoritative own record.
    record.revision += 1;
    return success(state, {
      allowControlRestriction: enabledRaw,
      restrictionPermissionRevision: record.restrictionPermissionRevision,
      changed: true
    });
  }

  function setControlRestriction(world, actorRaw, puppetRaw, enabledRaw, now, operationId, permissionRevision, baseRevision, bondIdRaw) {
    const actor = memberNumber(actorRaw);
    const puppetId = memberNumber(puppetRaw);
    if (!actor || !puppetId || actor === puppetId || typeof enabledRaw !== "boolean" ||
        !validNow(now) || !validTransactionId(operationId) ||
        !Number.isSafeInteger(permissionRevision) || permissionRevision < 0 ||
        !Number.isSafeInteger(baseRevision) || baseRevision < 0 ||
        !validRestrictionBondId(bondIdRaw)) {
      return failure(world, "INVALID_ARGUMENT",
        "Valid member numbers, boolean state, timestamp, operation ID, revisions and bond ID are required.");
    }
    const state = clone(world);
    const puppeteer = state.accounts[actor];
    const puppet = state.accounts[puppetId];
    if (!puppeteer || !puppet) return failure(world, "ACCOUNT_MISSING", "Both account records are required.");
    const authorized = authorizeCommand(state, actor, puppetId);
    if (!authorized.ok) return failure(world, authorized.code, authorized.message);
    const currentBondId = puppet.parent && puppet.parent.bondId;
    if (typeof currentBondId !== "string" || currentBondId !== bondIdRaw) {
      return failure(world, "STALE_SESSION", "This restriction command belongs to a different tether session.");
    }
    const activeNow = !!(puppet.controlRestriction && puppet.controlRestriction.active === true);
    if (puppet.lastRestrictionOperationId === operationId) {
      if (activeNow === enabledRaw) {
        return success(state, {
          duplicate: true,
          changed: false,
          restriction: clone(puppet.controlRestriction),
          restrictionRevision: puppet.restrictionRevision || 0,
          permissionRevision: puppet.restrictionPermissionRevision || 0,
          bondId: currentBondId
        });
      }
      return failure(world, "DUPLICATE_OPERATION", "This operation ID was already used for a different restriction state.");
    }
    if (baseRevision !== (puppet.restrictionRevision || 0)) {
      return failure(world, "STALE_RESTRICTION_REVISION", "The restriction state changed. Refresh and try again.");
    }
    if (enabledRaw) {
      if (puppet.allowControlRestriction !== true) {
        return failure(world, "PERMISSION_REQUIRED", "The Puppet has not allowed control restrictions.");
      }
      if ((puppet.restrictionPermissionRevision || 0) !== permissionRevision) {
        return failure(world, "STALE_PERMISSION_REVISION", "The permission changed. Refresh and try again.");
      }
      if (activeNow) return failure(world, "ALREADY_RESTRICTED", "Control restrictions are already active for this Puppet.");
      puppet.controlRestriction = {
        active: true,
        by: actor,
        bondId: currentBondId,
        operationId,
        permissionRevision,
        startedAt: now
      };
      puppet.restrictionRevision = (puppet.restrictionRevision || 0) + 1;
      puppet.lastRestrictionOperationId = operationId;
      // Do not bump the peer Puppeteer copy here: the Puppet is authoritative
      // for its own restriction fields, and the Puppeteer's own record did not change.
      puppet.revision += 1;
      return success(state, {
        changed: true,
        restriction: clone(puppet.controlRestriction),
        restrictionRevision: puppet.restrictionRevision,
        permissionRevision: puppet.restrictionPermissionRevision || 0,
        bondId: currentBondId
      });
    }
    if (activeNow) {
      if (puppet.controlRestriction.by !== actor) {
        return failure(world, "FORBIDDEN", "Only the Puppet's current Puppeteer can release control restrictions.");
      }
      puppet.controlRestriction = null;
      puppet.restrictionRevision = (puppet.restrictionRevision || 0) + 1;
      puppet.lastRestrictionOperationId = operationId;
      puppet.revision += 1;
      return success(state, {
        changed: true,
        restriction: null,
        restrictionRevision: puppet.restrictionRevision,
        permissionRevision: puppet.restrictionPermissionRevision || 0,
        bondId: currentBondId
      });
    }
    return success(state, {
      changed: false,
      restriction: null,
      restrictionRevision: puppet.restrictionRevision || 0,
      permissionRevision: puppet.restrictionPermissionRevision || 0,
      bondId: currentBondId
    });
  }

  function setSafewordBlockPermission(world, actorRaw, enabledRaw, now) {
    const actor = memberNumber(actorRaw);
    if (!actor || typeof enabledRaw !== "boolean" || !validNow(now)) {
      return failure(world, "INVALID_ARGUMENT", "A valid member number, boolean state and timestamp are required.");
    }
    const state = clone(world);
    const record = state.accounts[actor];
    if (!record) return failure(world, "ACCOUNT_MISSING", "The account record is required.");
    const existingParentId = record.parent && memberNumber(record.parent.memberNumber);
    const existingParent = existingParentId ? state.accounts[existingParentId] : null;
    if (locked(record) || (existingParent && locked(existingParent))) {
      return failure(world, "TRANSACTION_BUSY", "Finish or cancel the pending relationship transaction before changing Safeword block permission.");
    }
    if (enabledRaw) {
      if (!existingParentId || !activeBond(state, existingParentId, actor)) {
        return failure(world, "NOT_BONDED", "Safeword block permission requires an active Puppet tether.");
      }
    }
    if (record.allowSafewordBlock === enabledRaw) {
      return success(state, {
        allowSafewordBlock: enabledRaw,
        safewordBlockPermissionRevision: record.safewordBlockPermissionRevision || 0,
        changed: false
      });
    }
    if (!enabledRaw && record.safewordBlock && record.safewordBlock.active === true) {
      return failure(world, "SAFEWORD_BLOCK_ACTIVE", "Safeword is blocked. Ask your Puppeteer to release the block first.");
    }
    record.allowSafewordBlock = enabledRaw;
    record.safewordBlockPermissionRevision = (Number.isSafeInteger(record.safewordBlockPermissionRevision) && record.safewordBlockPermissionRevision >= 0 ? record.safewordBlockPermissionRevision : 0) + 1;
    // Only the Puppet's own record changes; the Puppeteer peer snapshot must
    // keep the same revision as the Puppeteer's authoritative own record.
    record.revision += 1;
    return success(state, {
      allowSafewordBlock: enabledRaw,
      safewordBlockPermissionRevision: record.safewordBlockPermissionRevision,
      changed: true
    });
  }

  function setSafewordBlock(world, actorRaw, puppetRaw, enabledRaw, now, operationId, permissionRevision, baseRevision, bondIdRaw) {
    const actor = memberNumber(actorRaw);
    const puppetId = memberNumber(puppetRaw);
    if (!actor || !puppetId || actor === puppetId || typeof enabledRaw !== "boolean" ||
        !validNow(now) || !validTransactionId(operationId) ||
        !Number.isSafeInteger(permissionRevision) || permissionRevision < 0 ||
        !Number.isSafeInteger(baseRevision) || baseRevision < 0 ||
        !validRestrictionBondId(bondIdRaw)) {
      return failure(world, "INVALID_ARGUMENT",
        "Valid member numbers, boolean state, timestamp, operation ID, revisions and bond ID are required.");
    }
    const state = clone(world);
    const puppeteer = state.accounts[actor];
    const puppet = state.accounts[puppetId];
    if (!puppeteer || !puppet) return failure(world, "ACCOUNT_MISSING", "Both account records are required.");
    const authorized = authorizeCommand(state, actor, puppetId);
    if (!authorized.ok) return failure(world, authorized.code, authorized.message);
    const currentBondId = puppet.parent && puppet.parent.bondId;
    if (typeof currentBondId !== "string" || currentBondId !== bondIdRaw) {
      return failure(world, "STALE_SESSION", "This Safeword block command belongs to a different tether session.");
    }
    const activeNow = !!(puppet.safewordBlock && puppet.safewordBlock.active === true);
    if (puppet.lastSafewordBlockOperationId === operationId) {
      if (activeNow === enabledRaw) {
        return success(state, {
          duplicate: true,
          changed: false,
          safewordBlock: clone(puppet.safewordBlock),
          safewordBlockRevision: puppet.safewordBlockRevision || 0,
          permissionRevision: puppet.safewordBlockPermissionRevision || 0,
          bondId: currentBondId
        });
      }
      return failure(world, "DUPLICATE_OPERATION", "This operation ID was already used for a different Safeword block state.");
    }
    if (baseRevision !== (puppet.safewordBlockRevision || 0)) {
      return failure(world, "STALE_SAFEWORD_BLOCK_REVISION", "The Safeword block state changed. Refresh and try again.");
    }
    if (enabledRaw) {
      if (puppet.allowSafewordBlock !== true) {
        return failure(world, "PERMISSION_REQUIRED", "The Puppet has not allowed Safeword blocking.");
      }
      if ((puppet.safewordBlockPermissionRevision || 0) !== permissionRevision) {
        return failure(world, "STALE_PERMISSION_REVISION", "The permission changed. Refresh and try again.");
      }
      if (activeNow) return failure(world, "ALREADY_SAFEWORD_BLOCKED", "The Safeword button is already blocked for this Puppet.");
      puppet.safewordBlock = {
        active: true,
        by: actor,
        bondId: currentBondId,
        operationId,
        permissionRevision,
        startedAt: now
      };
      puppet.safewordBlockRevision = (puppet.safewordBlockRevision || 0) + 1;
      puppet.lastSafewordBlockOperationId = operationId;
      // Do not bump the peer Puppeteer copy: the Puppet is authoritative for
      // its own Safeword block state and the Puppeteer's own record did not change.
      puppet.revision += 1;
      return success(state, {
        changed: true,
        safewordBlock: clone(puppet.safewordBlock),
        block: clone(puppet.safewordBlock),
        safewordBlockRevision: puppet.safewordBlockRevision,
        permissionRevision: puppet.safewordBlockPermissionRevision || 0,
        bondId: currentBondId
      });
    }
    if (activeNow) {
      if (puppet.safewordBlock.by !== actor) {
        return failure(world, "FORBIDDEN", "Only the Puppet's current Puppeteer can release the Safeword block.");
      }
      puppet.safewordBlock = null;
      puppet.safewordBlockRevision = (puppet.safewordBlockRevision || 0) + 1;
      puppet.lastSafewordBlockOperationId = operationId;
      puppet.revision += 1;
      return success(state, {
        changed: true,
        safewordBlock: null,
        block: null,
        safewordBlockRevision: puppet.safewordBlockRevision,
        permissionRevision: puppet.safewordBlockPermissionRevision || 0,
        bondId: currentBondId
      });
    }
    return success(state, {
      changed: false,
      safewordBlock: null,
      block: null,
      safewordBlockRevision: puppet.safewordBlockRevision || 0,
      permissionRevision: puppet.safewordBlockPermissionRevision || 0,
      bondId: currentBondId
    });
  }

  function releaseSafewordBlockLocal(world, actorRaw, now) {
    const actor = memberNumber(actorRaw);
    if (!actor || !validNow(now)) {
      return failure(world, "INVALID_ARGUMENT", "A valid member number and timestamp are required.");
    }
    const state = clone(world);
    const record = state.accounts[actor];
    if (!record) return failure(world, "ACCOUNT_MISSING", "The account record is required.");
    if (!record.safewordBlock || record.safewordBlock.active !== true) {
      return success(state, {
        changed: false,
        released: false,
        safewordBlockRevision: record.safewordBlockRevision || 0
      });
    }
    record.safewordBlock = null;
    record.safewordBlockRevision = (record.safewordBlockRevision || 0) + 1;
    record.revision += 1;
    return success(state, {
      changed: true,
      released: true,
      safewordBlockRevision: record.safewordBlockRevision
    });
  }

  function isSafewordButtonBlocked(world, rawId) {
    const id = memberNumber(rawId);
    const record = id && world && world.accounts ? world.accounts[id] : null;
    return !!(record && record.safewordBlock && record.safewordBlock.active === true);
  }

  function validateSafewordBlockPermissionNotification(world, senderPuppetRaw, puppeteerRaw, packet) {
    const puppetId = memberNumber(senderPuppetRaw);
    const puppeteerId = memberNumber(puppeteerRaw);
    if (!puppetId || !puppeteerId || !packet || typeof packet !== "object" || Array.isArray(packet) ||
        !validTransactionId(packet.operationId) || typeof packet.enabled !== "boolean" ||
        !Number.isSafeInteger(packet.permissionRevision) || packet.permissionRevision < 0 ||
        !validRestrictionBondId(packet.bondId)) {
      return failure(world, "INVALID_ARGUMENT", "The Safeword block permission notification is malformed.");
    }
    if (!activeBond(world, puppeteerId, puppetId)) {
      return failure(world, "NOT_BONDED", "Only the current Puppeteer can confirm Safeword block permission.");
    }
    const puppet = world.accounts[puppetId];
    if (!puppet.parent || puppet.parent.bondId !== packet.bondId) {
      return failure(world, "STALE_SESSION", "This permission update belongs to a different tether session.");
    }
    if (puppet.allowSafewordBlock !== packet.enabled) {
      return failure(world, "STALE_PERMISSION_STATE", "The permission state does not match the Puppet's saved state.");
    }
    if ((puppet.safewordBlockPermissionRevision || 0) !== packet.permissionRevision) {
      return failure(world, "STALE_PERMISSION_REVISION", "The permission revision is out of date.");
    }
    return success(world, {
      operationId: packet.operationId,
      enabled: packet.enabled,
      permissionRevision: packet.permissionRevision,
      bondId: packet.bondId
    });
  }

  function validateSafewordBlockPermissionAck(world, senderPuppeteerRaw, puppetRaw, packet) {
    const puppeteerId = memberNumber(senderPuppeteerRaw);
    const puppetId = memberNumber(puppetRaw);
    if (!puppeteerId || !puppetId || !packet || typeof packet !== "object" || Array.isArray(packet) ||
        !validTransactionId(packet.operationId) || typeof packet.enabled !== "boolean" ||
        !Number.isSafeInteger(packet.permissionRevision) || packet.permissionRevision < 0 ||
        !validRestrictionBondId(packet.bondId)) {
      return failure(world, "INVALID_ARGUMENT", "The Safeword block permission acknowledgement is malformed.");
    }
    if (!activeBond(world, puppeteerId, puppetId)) {
      return failure(world, "NOT_BONDED", "Only the current Puppeteer can acknowledge Safeword block permission.");
    }
    const puppet = world.accounts[puppetId];
    if (!puppet.parent || puppet.parent.bondId !== packet.bondId) {
      return failure(world, "STALE_SESSION", "This permission acknowledgement belongs to a different tether session.");
    }
    if (puppet.allowSafewordBlock !== packet.enabled) {
      return failure(world, "STALE_PERMISSION_STATE", "The permission state does not match the saved permission.");
    }
    if ((puppet.safewordBlockPermissionRevision || 0) !== packet.permissionRevision) {
      return failure(world, "STALE_PERMISSION_REVISION", "The permission revision is out of date.");
    }
    return success(world, {
      operationId: packet.operationId,
      enabled: packet.enabled,
      permissionRevision: packet.permissionRevision,
      bondId: packet.bondId
    });
  }

  function validateSafewordBlockAck(world, senderPuppetRaw, puppeteerRaw, packet) {
    const puppetId = memberNumber(senderPuppetRaw);
    const puppeteerId = memberNumber(puppeteerRaw);
    if (!puppetId || !puppeteerId || !packet || typeof packet !== "object" || Array.isArray(packet) ||
        !validTransactionId(packet.operationId) || typeof packet.enabled !== "boolean" ||
        typeof packet.accepted !== "boolean" || !validRestrictionBondId(packet.bondId) ||
        !Number.isSafeInteger(packet.permissionRevision) || packet.permissionRevision < 0 ||
        !Number.isSafeInteger(packet.safewordBlockRevision) || packet.safewordBlockRevision < 0) {
      return failure(world, "INVALID_ARGUMENT", "The Safeword block acknowledgement is malformed.");
    }
    if (!activeBond(world, puppeteerId, puppetId)) {
      return failure(world, "NOT_BONDED", "Only the current Puppet can acknowledge a Safeword block.");
    }
    const puppet = world.accounts[puppetId];
    if (!puppet.parent || puppet.parent.bondId !== packet.bondId) {
      return failure(world, "STALE_SESSION", "This Safeword block acknowledgement belongs to a different tether session.");
    }
    if ((puppet.safewordBlockPermissionRevision || 0) !== packet.permissionRevision) {
      return failure(world, "STALE_PERMISSION_REVISION", "The Safeword block permission revision is out of date.");
    }
    if ((puppet.safewordBlockRevision || 0) !== packet.safewordBlockRevision) {
      return failure(world, "STALE_SAFEWORD_BLOCK_REVISION", "The Safeword block revision is out of date.");
    }
    if (packet.accepted === true) {
      const activeNow = !!(puppet.safewordBlock && puppet.safewordBlock.active === true);
      if (packet.enabled) {
        if (!activeNow || puppet.safewordBlock.operationId !== packet.operationId ||
            puppet.safewordBlock.by !== puppeteerId) {
          return failure(world, "STALE_SAFEWORD_BLOCK_STATE", "The acknowledged Safeword block is not active.");
        }
      } else if (activeNow) {
        return failure(world, "STALE_SAFEWORD_BLOCK_STATE", "The acknowledged Safeword block is still active.");
      }
    }
    return success(world, {
      operationId: packet.operationId,
      enabled: packet.enabled,
      accepted: packet.accepted,
      safewordBlockRevision: packet.safewordBlockRevision,
      bondId: packet.bondId
    });
  }

  function releaseControlRestrictionLocal(world, actorRaw, now) {
    const actor = memberNumber(actorRaw);
    if (!actor || !validNow(now)) {
      return failure(world, "INVALID_ARGUMENT", "A valid member number and timestamp are required.");
    }
    const state = clone(world);
    const record = state.accounts[actor];
    if (!record) return failure(world, "ACCOUNT_MISSING", "The account record is required.");
    if (!record.controlRestriction || record.controlRestriction.active !== true) {
      return success(state, {
        changed: false,
        released: false,
        restrictionRevision: record.restrictionRevision || 0
      });
    }
    record.controlRestriction = null;
    record.restrictionRevision = (record.restrictionRevision || 0) + 1;
    record.revision += 1;
    return success(state, {
      changed: true,
      released: true,
      restrictionRevision: record.restrictionRevision
    });
  }

  function isControlRestricted(world, rawId) {
    const id = memberNumber(rawId);
    const record = id && world && world.accounts ? world.accounts[id] : null;
    return !!(record && record.controlRestriction && record.controlRestriction.active === true);
  }

  function validateControlPermissionNotification(world, senderPuppetRaw, puppeteerRaw, packet) {
    const puppetId = memberNumber(senderPuppetRaw);
    const puppeteerId = memberNumber(puppeteerRaw);
    if (!puppetId || !puppeteerId || !packet || typeof packet !== "object" || Array.isArray(packet) ||
        !validTransactionId(packet.operationId) || typeof packet.enabled !== "boolean" ||
        !Number.isSafeInteger(packet.permissionRevision) || packet.permissionRevision < 0 ||
        !validRestrictionBondId(packet.bondId)) {
      return failure(world, "INVALID_ARGUMENT", "The permission notification is malformed.");
    }
    if (!activeBond(world, puppeteerId, puppetId)) {
      return failure(world, "NOT_BONDED", "Only the current Puppeteer can confirm control restriction permission.");
    }
    const puppet = world.accounts[puppetId];
    if (!puppet.parent || puppet.parent.bondId !== packet.bondId) {
      return failure(world, "STALE_SESSION", "This permission update belongs to a different tether session.");
    }
    if (puppet.allowControlRestriction !== packet.enabled) {
      return failure(world, "STALE_PERMISSION_STATE", "The permission state does not match the Puppet's saved state.");
    }
    if ((puppet.restrictionPermissionRevision || 0) !== packet.permissionRevision) {
      return failure(world, "STALE_PERMISSION_REVISION", "The permission revision is out of date.");
    }
    return success(world, {
      operationId: packet.operationId,
      enabled: packet.enabled,
      permissionRevision: packet.permissionRevision,
      bondId: packet.bondId
    });
  }

  function validateControlPermissionAck(world, senderPuppeteerRaw, puppetRaw, packet) {
    const puppeteerId = memberNumber(senderPuppeteerRaw);
    const puppetId = memberNumber(puppetRaw);
    if (!puppeteerId || !puppetId || !packet || typeof packet !== "object" || Array.isArray(packet) ||
        !validTransactionId(packet.operationId) || typeof packet.enabled !== "boolean" ||
        !Number.isSafeInteger(packet.permissionRevision) || packet.permissionRevision < 0 ||
        !validRestrictionBondId(packet.bondId)) {
      return failure(world, "INVALID_ARGUMENT", "The permission acknowledgement is malformed.");
    }
    if (!activeBond(world, puppeteerId, puppetId)) {
      return failure(world, "NOT_BONDED", "Only the current Puppeteer can acknowledge control restriction permission.");
    }
    const puppet = world.accounts[puppetId];
    if (!puppet.parent || puppet.parent.bondId !== packet.bondId) {
      return failure(world, "STALE_SESSION", "This permission acknowledgement belongs to a different tether session.");
    }
    if (puppet.allowControlRestriction !== packet.enabled) {
      return failure(world, "STALE_PERMISSION_STATE", "The permission state does not match the saved permission.");
    }
    if ((puppet.restrictionPermissionRevision || 0) !== packet.permissionRevision) {
      return failure(world, "STALE_PERMISSION_REVISION", "The permission revision is out of date.");
    }
    return success(world, {
      operationId: packet.operationId,
      enabled: packet.enabled,
      permissionRevision: packet.permissionRevision,
      bondId: packet.bondId
    });
  }

  function validateControlRestrictionAck(world, senderPuppetRaw, puppeteerRaw, packet) {
    const puppetId = memberNumber(senderPuppetRaw);
    const puppeteerId = memberNumber(puppeteerRaw);
    if (!puppetId || !puppeteerId || !packet || typeof packet !== "object" || Array.isArray(packet) ||
        !validTransactionId(packet.operationId) || typeof packet.enabled !== "boolean" ||
        typeof packet.accepted !== "boolean" || !validRestrictionBondId(packet.bondId) ||
        !Number.isSafeInteger(packet.restrictionRevision) || packet.restrictionRevision < 0) {
      return failure(world, "INVALID_ARGUMENT", "The restriction acknowledgement is malformed.");
    }
    if (!activeBond(world, puppeteerId, puppetId)) {
      return failure(world, "NOT_BONDED", "Only the current Puppet can acknowledge control restrictions.");
    }
    const puppet = world.accounts[puppetId];
    if (!puppet.parent || puppet.parent.bondId !== packet.bondId) {
      return failure(world, "STALE_SESSION", "This restriction acknowledgement belongs to a different tether session.");
    }
    if ((puppet.restrictionRevision || 0) !== packet.restrictionRevision) {
      return failure(world, "STALE_RESTRICTION_REVISION", "The restriction revision is out of date.");
    }
    if (packet.accepted === true) {
      const activeNow = !!(puppet.controlRestriction && puppet.controlRestriction.active === true);
      if (packet.enabled) {
        if (!activeNow || puppet.controlRestriction.operationId !== packet.operationId ||
            puppet.controlRestriction.by !== puppeteerId) {
          return failure(world, "STALE_RESTRICTION_STATE", "The acknowledged restriction is not active.");
        }
      } else if (activeNow) {
        return failure(world, "STALE_RESTRICTION_STATE", "The acknowledged restriction is still active.");
      }
    }
    return success(world, {
      operationId: packet.operationId,
      enabled: packet.enabled,
      accepted: packet.accepted,
      restrictionRevision: packet.restrictionRevision,
      bondId: packet.bondId
    });
  }

  function receive(world, envelope, packet, now) {
    const sender = memberNumber(envelope && envelope.sender);
    if (!sender || !packet || typeof packet !== "object" || !validNow(now)) {
      return failure(world, "INVALID_ENVELOPE", "A valid server sender envelope, packet and timestamp are required.");
    }
    if (packet.version !== VERSION) {
      return failure(world, "BAD_VERSION", "The relationship message version is unsupported.");
    }
    // Sender and role fields inside the packet are deliberately ignored.
    switch (packet.kind) {
      case "request":
        return requestBond(world, sender, packet.target, now, packet.transactionId);
      case "swap":
        return requestSwapCore(world, sender, packet.puppet, now, packet.transactionId, null);
      case "accept":
        return acceptRequest(world, sender, packet.transactionId, now);
      case "decline":
        return declineRequest(world, sender, packet.transactionId, now);
      case "confirm":
        return confirmTransaction(world, sender, packet.transactionId, now);
      case "prepare":
        return prepareTransaction(world, sender, packet.transactionId, now);
      case "finalize":
        return finalizeTransaction(world, sender, packet.transactionId, now);
      case "cancel":
        return cancelTransaction(world, sender, packet.transactionId, now);
      case "release":
        return releaseBondCore(world, sender, packet.puppet);
      case "safeword":
        return emergencyRelease(world, sender, now);
      case "seal":
        return sealPuppet(world, sender, packet.puppet, now);
      case "dom-block":
        return setDomBlock(world, sender, packet.puppet, true, now);
      case "dom-unblock":
        return setDomBlock(world, sender, packet.puppet, false, now);
      case "control-restriction":
        return setControlRestriction(world, sender, packet.puppet, packet.enabled, now,
          packet.operationId, packet.permissionRevision, packet.baseRevision, packet.bondId);
      case "safeword-block":
        return setSafewordBlock(world, sender, packet.puppet, packet.enabled, now,
          packet.operationId, packet.permissionRevision, packet.baseRevision, packet.bondId);
      default:
        return failure(world, "UNKNOWN_MESSAGE", "Unsupported relationship message.");
    }
  }

  function hydrateWorld(accountRecords) {
    if (!Array.isArray(accountRecords)) {
      return failure(createWorld(), "INVALID_RECORDS", "Account records must be an array.");
    }
    const state = { schemaVersion: VERSION, accounts: {}, transactions: {} };
    const conflicts = [];
    const orphanedLocks = [];

    for (const rawRecord of accountRecords) {
      if (!rawRecord || typeof rawRecord !== "object") {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record is not an object.");
      }
      const id = memberNumber(rawRecord.memberNumber);
      if (!id || rawRecord.schemaVersion !== VERSION) {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid member number or schema version.");
      }
      if (state.accounts[id]) {
        return failure(state, "DUPLICATE_ACCOUNT_RECORD", "More than one snapshot was supplied for the same account.");
      }
      state.accounts[id] = clone(rawRecord);
      if (rawRecord.blocked === undefined) state.accounts[id].blocked = false;
      else if (typeof rawRecord.blocked !== "boolean") {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid Block Puppeteer value.");
      }
      if (rawRecord.domBlocked === undefined || rawRecord.domBlocked === null) {
        state.accounts[id].domBlocked = null;
      } else if (typeof rawRecord.domBlocked !== "object" ||
          !memberNumber(rawRecord.domBlocked.by)) {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid Dom Client block value.");
      } else {
        state.accounts[id].domBlocked = {
          by: memberNumber(rawRecord.domBlocked.by),
          at: Number.isFinite(rawRecord.domBlocked.at) ? rawRecord.domBlocked.at : 0
        };
      }
      const current = state.accounts[id];
      if (rawRecord.allowControlRestriction === undefined) current.allowControlRestriction = false;
      else if (typeof rawRecord.allowControlRestriction !== "boolean") {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid control restriction permission value.");
      }
      if (rawRecord.restrictionPermissionRevision === undefined) current.restrictionPermissionRevision = 0;
      else if (!Number.isSafeInteger(rawRecord.restrictionPermissionRevision) || rawRecord.restrictionPermissionRevision < 0) {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid restriction permission revision.");
      }
      if (rawRecord.restrictionRevision === undefined) current.restrictionRevision = 0;
      else if (!Number.isSafeInteger(rawRecord.restrictionRevision) || rawRecord.restrictionRevision < 0) {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid restriction revision.");
      }
      if (rawRecord.lastRestrictionOperationId === undefined || rawRecord.lastRestrictionOperationId === null) {
        current.lastRestrictionOperationId = null;
      } else if (!validTransactionId(rawRecord.lastRestrictionOperationId)) {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid restriction operation ID.");
      }
      if (rawRecord.controlRestriction === undefined || rawRecord.controlRestriction === null) {
        current.controlRestriction = null;
      } else if (typeof rawRecord.controlRestriction !== "object" || Array.isArray(rawRecord.controlRestriction) ||
          rawRecord.controlRestriction.active !== true ||
          !memberNumber(rawRecord.controlRestriction.by) ||
          !validRestrictionBondId(rawRecord.controlRestriction.bondId) ||
          !validTransactionId(rawRecord.controlRestriction.operationId) ||
          !Number.isSafeInteger(rawRecord.controlRestriction.permissionRevision) ||
          rawRecord.controlRestriction.permissionRevision < 0 ||
          !validNow(rawRecord.controlRestriction.startedAt)) {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid active control restriction value.");
      } else {
        current.controlRestriction = {
          active: true,
          by: memberNumber(rawRecord.controlRestriction.by),
          bondId: rawRecord.controlRestriction.bondId,
          operationId: rawRecord.controlRestriction.operationId,
          permissionRevision: rawRecord.controlRestriction.permissionRevision,
          startedAt: rawRecord.controlRestriction.startedAt
        };
      }
      if (rawRecord.allowSafewordBlock === undefined) current.allowSafewordBlock = false;
      else if (typeof rawRecord.allowSafewordBlock !== "boolean") {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid Safeword block permission value.");
      }
      if (rawRecord.safewordBlockPermissionRevision === undefined) current.safewordBlockPermissionRevision = 0;
      else if (!Number.isSafeInteger(rawRecord.safewordBlockPermissionRevision) || rawRecord.safewordBlockPermissionRevision < 0) {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid Safeword block permission revision.");
      }
      if (rawRecord.safewordBlockRevision === undefined) current.safewordBlockRevision = 0;
      else if (!Number.isSafeInteger(rawRecord.safewordBlockRevision) || rawRecord.safewordBlockRevision < 0) {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid Safeword block revision.");
      }
      if (rawRecord.lastSafewordBlockOperationId === undefined || rawRecord.lastSafewordBlockOperationId === null) {
        current.lastSafewordBlockOperationId = null;
      } else if (!validTransactionId(rawRecord.lastSafewordBlockOperationId)) {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid Safeword block operation ID.");
      }
      if (rawRecord.safewordBlock === undefined || rawRecord.safewordBlock === null) {
        current.safewordBlock = null;
      } else if (typeof rawRecord.safewordBlock !== "object" || Array.isArray(rawRecord.safewordBlock) ||
          rawRecord.safewordBlock.active !== true ||
          !memberNumber(rawRecord.safewordBlock.by) ||
          !validRestrictionBondId(rawRecord.safewordBlock.bondId) ||
          !validTransactionId(rawRecord.safewordBlock.operationId) ||
          !Number.isSafeInteger(rawRecord.safewordBlock.permissionRevision) ||
          rawRecord.safewordBlock.permissionRevision < 0 ||
          !validNow(rawRecord.safewordBlock.startedAt)) {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid active Safeword block value.");
      } else {
        current.safewordBlock = {
          active: true,
          by: memberNumber(rawRecord.safewordBlock.by),
          bondId: rawRecord.safewordBlock.bondId,
          operationId: rawRecord.safewordBlock.operationId,
          permissionRevision: rawRecord.safewordBlock.permissionRevision,
          startedAt: rawRecord.safewordBlock.startedAt
        };
      }
      // Legacy Safemode and Forced Speech permission fields are obsolete.
      // Ignore them on hydrate so old saved records never break startup.
      delete state.accounts[id].allowPuppeteerSafemode;
      delete state.accounts[id].allowForcedSpeech;
      delete state.accounts[id].safemode;
      if (rawRecord.allowRequests === undefined) state.accounts[id].allowRequests = true;
      else if (typeof rawRecord.allowRequests !== "boolean") {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid Allow Tether Requests value.");
      }
    }

    // Missing peer snapshots are represented by empty records so reconciliation
    // can fail closed and remove one-sided bonds/seals instead of getting stuck.
    for (const record of Object.values(state.accounts)) {
      if (record.parent) ensureAccount(state, record.parent.memberNumber);
      for (const child of record.children || []) ensureAccount(state, child.memberNumber);
      for (const sealed of record.sealedPuppets || []) ensureAccount(state, sealed.memberNumber);
      if (record.seal && record.seal.puppeteer) ensureAccount(state, record.seal.puppeteer);
      if (record.pendingTransaction && record.pendingTransaction.requester) {
        ensureAccount(state, record.pendingTransaction.requester);
        ensureAccount(state, record.pendingTransaction.target);
      }
    }

    for (const [id, record] of Object.entries(state.accounts)) {
      const transactionId = record.pendingTransactionId;
      const pending = record.pendingTransaction;
      if (!transactionId && !pending) continue;
      if (!transactionId || !pending || pending.id !== transactionId ||
          (pending.requester !== id && pending.target !== id)) {
        orphanedLocks.push(id);
        continue;
      }
      const existing = state.transactions[transactionId];
      if (!existing) {
        state.transactions[transactionId] = clone(pending);
      } else if (JSON.stringify(existing) !== JSON.stringify(pending)) {
        conflicts.push(transactionId);
      }
    }

    for (const id of conflicts) {
      const tx = state.transactions[id];
      if (tx) {
        tx.phase = "pending_record_mismatch";
        tx.cancelReason = "PENDING_RECORD_MISMATCH";
      }
    }
    return success(state, { conflicts, orphanedLocks });
  }

  function snapshot(world, rawId) {
    const id = memberNumber(rawId);
    return id && world.accounts[id] ? clone(world.accounts[id]) : null;
  }

  return Object.freeze({
    VERSION,
    REQUEST_TTL_MS,
    ACCEPT_DELAY_MS,
    CONFIRM_DELAY_MS,
    RELEASE_CONFIRM_DELAY_MS,
    TRANSFER_CONFIRM_DELAY_MS,
    REQUEST_COOLDOWN_MS,
    createWorld,
    memberNumber,
    snapshot,
    activeBond,
    activeChildren,
    isPuppet,
    isPuppeteer,
    graphError,
    createsCycle,
    ancestryProblem,
    requestBond,
    requestSwap,
    acceptRequest,
    declineRequest,
    confirmTransaction,
    prepareTransaction,
    finalizeTransaction,
    cancelTransaction,
    expireTransactions,
    releaseBond,
    setAllowRequests,
    isSafewordBlocked,
    setLocalBlock,
    setDomBlock,
    canBlockDom,
    isDomBlocked,
    revalidateDomBlocks,
    setControlRestrictionPermission,
    setControlRestriction,
    releaseControlRestrictionLocal,
    isControlRestricted,
    validateControlPermissionNotification,
    validateControlPermissionAck,
    validateControlRestrictionAck,
    setSafewordBlockPermission,
    setSafewordBlock,
    releaseSafewordBlockLocal,
    isSafewordButtonBlocked,
    validateSafewordBlockPermissionNotification,
    validateSafewordBlockPermissionAck,
    validateSafewordBlockAck,
    emergencyRelease,
    sealPuppet,
    blockPlayer,
    unblockPlayer,
    authorizeCommand,
    reconcilePair,
    reconcileAll,
    hydrateWorld,
    receive
  });
});
