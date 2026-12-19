"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const compatSource = fs.readFileSync(path.join(root, "Core/Compatibility.js"), "utf8");
const transportSource = fs.readFileSync(path.join(root, "Core/Transport.js"), "utf8");
const puppetFeaturesSource = fs.readFileSync(path.join(root, "Core/Puppet-Features.js"), "utf8");

function makeWindow(overrides = {}) {
  const window = {
    console,
    setTimeout,
    clearTimeout,
    MutationObserver: null,
    ...overrides
  };
  window.window = window;
  return window;
}

function loadCompat(window) {
  const context = vm.createContext({ window, console, setTimeout, clearTimeout });
  vm.runInContext(compatSource, context, { filename: "Core/Compatibility.js" });
  return { window, context, compat: window.PuppetClientCompat };
}

test("capability probes distinguish required and optional missing game APIs", () => {
  const empty = makeWindow({ document: { body: null } });
  const { compat } = loadCompat(empty);
  const report = compat.probe();
  assert.equal(report.available, false);
  assert.ok(report.missingRequired.includes("game.ServerSend"));
  assert.ok(report.missingRequired.includes("modSdk.hookFunction"));
  assert.equal(report.capabilities["game.ChatRoomCharacter"].available, false);

  const present = makeWindow({
    bcModSdk: { registerMod() {} },
    PuppetClientModSDK: { api: { hookFunction() {} } },
    ServerSend() {},
    ChatRoomMessage() {},
    ServerPlayerExtensionSettingsSync() {},
    Player: { MemberNumber: 1, ExtensionSettings: {} },
    ChatRoomCharacter: [],
    document: { body: {}, getElementById() { return null; } }
  });
  const loaded = loadCompat(present);
  const good = loaded.compat.probe();
  assert.equal(good.available, true, JSON.stringify(good.missingRequired));
  assert.equal(good.capabilities["dom.chatInput"].available, false, "optional chat input does not block core readiness");
  assert.equal(good.capabilities["game.Player"].type, "object");
});

test("safeCall fails closed for missing APIs and isolates thrown errors", () => {
  const window = makeWindow({
    Existing: { value: 5, read() { return this.value; }, fail() { throw new Error("game changed"); } }
  });
  const { compat } = loadCompat(window);
  assert.deepEqual(JSON.parse(JSON.stringify(compat.safeCall("Existing", "read"))), { ok: true, available: true, value: 5, error: null });
  const missing = compat.safeCall("Missing", "method");
  assert.equal(missing.ok, false);
  assert.equal(missing.available, false);
  const failed = compat.safeCall("Existing", "fail");
  assert.equal(failed.ok, false);
  assert.equal(failed.available, true);
  assert.match(failed.error, /game changed/);
});

test("owned hooks are de-duplicated, error-isolated and cleaned up", () => {
  const registered = [];
  const removals = [];
  const window = makeWindow({
    PuppetClientModSDK: {
      api: {
        hookFunction(name, priority, callback) {
          registered.push({ name, priority, callback });
          return () => removals.push(name);
        }
      }
    }
  });
  const { compat } = loadCompat(window);
  let calls = 0;
  const handler = (args, next) => { calls += 1; if (args[0] === "bad") throw new Error("boom"); return next(args); };
  const first = compat.registerHook("owner", "SomeGameFunction", 10, handler);
  const second = compat.registerHook("owner", "SomeGameFunction", 10, handler);
  assert.equal(first.installed, true);
  assert.equal(second.reused, true);
  assert.equal(registered.length, 1, "same owner/function cannot install duplicate hooks");
  const hook = registered[0];
  assert.equal(hook.callback(["ok"], () => "passed"), "passed");
  assert.equal(hook.callback(["bad"], () => "fallback"), "fallback", "hook error must pass through");
  assert.equal(compat.getStats().errors, 1);
  first.dispose();
  assert.equal(removals.length, 0, "hook stays installed while the second reference is active");
  second.dispose();
  assert.equal(removals.length, 1);
  assert.equal(compat.getHooks().length, 0);
});

test("missing Mod SDK reports hook rejection without throwing", () => {
  const window = makeWindow({});
  const { compat } = loadCompat(window);
  const result = compat.registerHook("owner", "GameFn", 1, () => true);
  assert.equal(result.installed, false);
  assert.match(result.error, /unavailable/);
  assert.equal(compat.getStats().missingApi, 1);
  result.dispose();
});

test("feature status never accepts an unknown state and reports transitions", () => {
  const { compat } = loadCompat(makeWindow({}));
  assert.equal(compat.setFeatureStatus("luck", "active").state, "active");
  assert.equal(compat.setFeatureStatus("luck", "unsupported").state, "unsupported");
  const bad = compat.setFeatureStatus("luck", "pretending");
  assert.equal(bad.state, "failed");
  assert.equal(bad.previousState, "unsupported");
  assert.equal(compat.getFeatureStatuses().luck.state, "failed");
});

test("waitForElement resolves delayed DOM creation and stops at its bounded timeout", async () => {
  let element = null;
  let observers = 0;
  let disconnected = 0;
  let notify = null;
  class FakeObserver {
    constructor(callback) { this.callback = callback; observers += 1; notify = callback; }
    observe() {}
    disconnect() { disconnected += 1; }
  }
  const document = {
    documentElement: {},
    querySelector(selector) { return selector === "#InputChat" ? element : null; }
  };
  const window = makeWindow({ document, MutationObserver: FakeObserver });
  const { compat } = loadCompat(window);
  const waiting = compat.waitForElement("#InputChat", { timeoutMs: 200 });
  element = { id: "InputChat" };
  notify();
  assert.equal((await waiting).id, "InputChat");
  assert.equal(observers, 1);
  assert.equal(disconnected, 1);

  const missing = await compat.waitForElement("#Never", { timeoutMs: 20 });
  assert.equal(missing, null);
  assert.equal(observers, 2);
  assert.equal(disconnected, 2, "timeout must disconnect the observer");
});

test("transport installs owned hooks through the compatibility layer and removes them on stop", () => {
  const registered = [];
  const removals = [];
  const window = makeWindow({
    PuppetClientModSDK: {
      api: {
        hookFunction(name, priority, callback) {
          registered.push({ name, priority, callback });
          return () => removals.push(name);
        }
      }
    }
  });
  const { compat } = loadCompat(window);
  const context = vm.createContext({ window, console, setTimeout, clearTimeout });
  vm.runInContext(transportSource, context, { filename: "Core/Transport.js" });
  assert.deepEqual(Array.from(compat.getHooks().map(item => item.functionName)).sort(), ["ChatRoomMessage", "ServerAccountBeep"]);
  assert.equal(window.PuppetClientTransport.status().roomHookReady, true);
  window.PuppetClientTransport.stop();
  assert.equal(compat.getHooks().length, 0);
  assert.ok(removals.includes("ChatRoomMessage"));
  assert.ok(removals.includes("ServerAccountBeep"));
  assert.equal(window.PuppetClientTransport.status().roomHookReady, false);
  window.PuppetClientTransport.reinstall();
  assert.equal(compat.getHooks().length, 2, "safe reinstall after stop does not leak duplicate hooks");
  window.PuppetClientTransport.stop();
});

test("a failed optional puppet feature is isolated and reported", () => {
  const window = makeWindow({});
  const { compat } = loadCompat(window);
  const context = vm.createContext({ window, console, setTimeout, clearTimeout });
  vm.runInContext(puppetFeaturesSource, context, { filename: "Core/Puppet-Features.js" });
  window.PuppetClientPuppetFeatures.registerModule({
    id: "throwing",
    register() { throw new Error("optional capability missing"); }
  });
  const results = window.PuppetClientPuppetFeatures.compose({ registerCommand() { return () => {}; } });
  assert.equal(results[0].installed, false);
  assert.equal(compat.getFeatureStatuses()["puppet:throwing"].state, "failed");
  assert.match(compat.getFeatureStatuses()["puppet:throwing"].detail, /optional capability missing/);
});
