"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const sources = {
  compat: fs.readFileSync(path.join(root, "Core/Compatibility.js"), "utf8"),
  contracts: fs.readFileSync(path.join(root, "Core/Contracts.js"), "utf8"),
  health: fs.readFileSync(path.join(root, "Core/Health.js"), "utf8")
};

function makeEnv(options = {}) {
  const logs = [];
  const window = {
    console: {
      info: (...args) => logs.push({ level: "info", text: args.join(" ") }),
      warn: (...args) => logs.push({ level: "warn", text: args.join(" ") }),
      error: (...args) => logs.push({ level: "error", text: args.join(" ") })
    },
    setTimeout,
    clearTimeout,
    bcModSdk: {
      registerMod() {},
      getModsInfo: () => options.listed === false ? [] : [{ name: "PuppetClient" }]
    },
    PuppetClientModSDK: {
      api: { hookFunction() {} },
      identity: { name: "PuppetClient", version: "1.31.0" }
    },
    ServerSend() {},
    ChatRoomMessage() {},
    ServerPlayerExtensionSettingsSync() {},
    Player: { MemberNumber: 987654321, Name: "PrivateName", ExtensionSettings: {} },
    ChatRoomCharacter: [],
    document: { body: {}, getElementById() { return null; }, querySelector() { return null; } },
    PuppetClientTethering: {},
    __PUPPET_CLIENT_REMOTE_LOADER__: {
      status: "ready",
      loaderVersion: "0.15.0",
      version: "0.17.0",
      buildId: "1234567890abcdef",
      commit: "0123456789abcdef0123456789abcdef01234567"
    }
  };
  window.window = window;
  const context = vm.createContext({ window, console: window.console, setTimeout, clearTimeout });
  vm.runInContext(sources.compat, context, { filename: "Core/Compatibility.js" });
  vm.runInContext(sources.contracts, context, { filename: "Core/Contracts.js" });
  const contracts = window.PuppetClientContracts;
  for (const name of contracts.CONTRACTS) {
    if (name === "PuppetClientCompat") continue;
    const contract = contracts.getContract(name);
    const api = {};
    for (const prop of contract.requiredProps || []) {
      if (prop === "version") api[prop] = 1;
      else if (prop === "key") api[prop] = "PuppetClient";
      else if (prop === "protocol") api[prop] = "PUPPET/1";
      else api[prop] = 3;
    }
    for (const method of [...(contract.requiredMethods || []), ...(contract.optionalMethods || [])]) {
      api[method] = () => undefined;
    }
    window[name] = api;
  }
  window.PuppetClientTransport.status = () => ({
    roomHookReady: true,
    beepHookReady: options.beepReady !== false,
    subscribers: 2,
    stats: { received: 5, accepted: 5 }
  });
  window.PuppetClientPuppeteer.registerFeature = () => () => {};
  window.PuppetClientPuppeteer.getFeatureIds = () => [];
  window.PuppetClientAccountStore = options.accountStore || null;
  vm.runInContext(sources.health, context, { filename: "Core/Health.js" });
  return { window, context, logs, health: window.PuppetClientHealth, compat: window.PuppetClientCompat };
}

test("health report exposes versions and component state without account data", () => {
  const { window, health } = makeEnv();
  const report = health.report();
  assert.equal(report.ready, true, JSON.stringify(report.summary));
  assert.equal(report.loader.loaderVersion, "0.15.0");
  assert.equal(report.loader.applicationVersion, "0.17.0");
  assert.equal(report.loader.buildId, "1234567890abcdef");
  assert.equal(report.runtimeContract, 1);
  assert.equal(report.manifestVersion, 1);
  assert.equal(report.protocol, "PUPPET/1");
  assert.equal(report.sdk.registered, true);
  assert.equal(report.sdk.listed, true);
  assert.equal(report.transport.roomHookReady, true);
  assert.equal(report.modules.ok, true);
  assert.equal(report.capabilities.ok, true);
  assert.equal(report.ui.mounted, true);
  assert.equal(report.storage.detail, "waiting for account login");
  assert.equal(report.accountReady, false, "pre-login health does not claim account storage is initialised");
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes("PrivateName"), false);
  assert.equal(serialized.includes("987654321"), false, "member number must not appear in diagnostics");
  const text = health.format(report);
  assert.match(text, /Puppet Client health: READY/);
  assert.match(text, /Runtime contract: 1/);
  assert.match(text, /Protocol: PUPPET\/1/);
});

test("pre-login health does not require a logged-in Player; account health does", () => {
  const { window, health } = makeEnv();
  delete window.Player;
  let report = health.report();
  assert.equal(report.ready, true, "pre-login startup must not fail because Player is not logged in yet");
  assert.equal(report.capabilities.missingRequired.includes("game.Player"), false);
  report = health.report({ requireAccount: true });
  assert.equal(report.ready, false);
  assert.equal(report.capabilities.missingRequired.includes("game.Player"), true);
});

test("account health requires an initialised store and reports schema data", () => {
  const accountStore = {
    getSnapshot: () => ({ schemaVersion: 3 }),
    getMigrationStatus: () => ({ schema: 3, textOverlay: true, panelPositions: true })
  };
  const { health } = makeEnv({ accountStore });
  const report = health.report({ requireAccount: true });
  assert.equal(report.accountReady, true);
  assert.equal(report.storage.initialized, true);
  assert.equal(report.storage.schemaVersion, 3);
  assert.equal(report.storage.migrations.schema, 3);

  const missing = makeEnv({ accountStore: null });
  const notReady = missing.health.report({ requireAccount: true });
  assert.equal(notReady.ready, false);
  assert.ok(notReady.summary.failed.includes("account storage"));
});

test("missing essential modules, SDK or capabilities make health not ready", () => {
  const { window, health } = makeEnv();
  delete window.PuppetClientModSDK;
  let report = health.report();
  assert.equal(report.ready, false);
  assert.ok(report.summary.failed.includes("Mod SDK registration"));

  const missingCapable = makeEnv();
  delete missingCapable.window.ServerSend;
  report = missingCapable.health.report();
  assert.equal(report.ready, false);
  assert.ok(report.summary.failed.includes("required game capabilities"));
  assert.ok(report.capabilities.missingRequired.includes("game.ServerSend"));
});

test("optional capability loss and failed optional features degrade without failing core health", () => {
  const { window, health, compat } = makeEnv({ beepReady: false, listed: false });
  compat.setFeatureStatus("puppet:luck", "failed", "optional visual effect missing");
  compat.setFeatureStatus("ui:words", "unsupported");
  const report = health.report();
  assert.equal(report.ready, true, JSON.stringify(report.summary));
  assert.ok(report.summary.degraded.some(item => item.includes("account-beep")));
  assert.ok(report.summary.degraded.some(item => item.includes("Mod SDK mod list")));
  assert.ok(report.summary.degraded.includes("feature failed: puppet:luck"));
  assert.ok(report.summary.degraded.includes("feature degraded: ui:words"));
  assert.equal(report.features.failed.includes("puppet:luck"), true);
});

test("custom essential and optional health checks are isolated and reported", () => {
  const { health } = makeEnv();
  const removeEssential = health.registerCheck("custom essential", { essential: true, test: () => false });
  const removeOptional = health.registerCheck("custom optional", { essential: false, test: () => false });
  let report = health.report();
  assert.equal(report.ready, false);
  assert.ok(report.summary.failed.includes("custom essential"));
  assert.ok(report.summary.degraded.includes("custom optional"));
  removeEssential();
  report = health.report();
  assert.equal(report.ready, true);
  removeOptional();
  assert.equal(health.report().summary.degraded.length, 0);
});

test("loader failure state is visible and summary logging avoids spam", () => {
  const { window, health, logs } = makeEnv();
  window.__PUPPET_CLIENT_REMOTE_LOADER__ = {
    status: "failed",
    loaderVersion: "0.15.0",
    version: "0.18.0",
    failedVersion: "0.18.0",
    buildId: "abcdef1234567890",
    failureCategory: "integrity",
    error: "bundle hash mismatch"
  };
  const report = health.report();
  assert.equal(report.loader.status, "failed");
  assert.equal(report.loader.failureCategory, "integrity");
  assert.equal(report.loader.failedVersion, "0.18.0");
  assert.equal(JSON.stringify(report).includes("member"), false);
  health.resetLogState();
  const before = logs.filter(entry => entry.text.includes("Puppet Client health:")).length;
  health.logSummary();
  health.logSummary();
  health.logSummary();
  const summaryLogs = logs.filter(entry => entry.text.includes("Puppet Client health:"));
  assert.equal(summaryLogs.length, before + 1, "unchanged health summary logs once");
});
