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
