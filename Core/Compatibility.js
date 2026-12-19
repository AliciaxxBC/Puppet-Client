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
      if (timer && typeof timer.unref === "function") timer.unref();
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
