"use strict";

// Regression tests for the Puppet feature installer: dependency ordering,
// failure isolation, cleanup and the real runtime-2 executor load order.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const config = require("../scripts/build-config.js");

function source(file) {
  return fs.readFileSync(path.join(root, file), "utf8");
}

function createWindow(options = {}) {
  const logs = [];
  const hooks = new Map();
  let nextHookId = 0;
  const document = {
    body: { appendChild() {}, removeChild() {} },
    documentElement: { appendChild() {} },
    getElementById() { return null; },
    querySelector() { return null; },
    addEventListener() {},
    removeEventListener() {},
    createElement() {
      return {
        style: {},
        id: "",
        className: "",
        textContent: "",
        setAttribute() {},
        appendChild() {},
        remove() {}
      };
    }
  };
  const logger = {
    info: (...args) => logs.push({ level: "info", text: args.join(" ") }),
    warn: (...args) => logs.push({ level: "warn", text: args.join(" ") }),
    error: (...args) => logs.push({ level: "error", text: args.join(" ") })
  };
  const window = {
    console: logger,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    Intl,
    Date,
    Math,
    innerWidth: 1200,
    innerHeight: 800,
    document,
    Player: { MemberNumber: 1, Name: "Sub", Nickname: "Sub", ExtensionSettings: {} },
    ServerSend() {},
    ServerPlayerExtensionSettingsSync() {},
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    addEventListener() {},
    removeEventListener() {},
    PuppetClientModSDK: {
      api: {
        hookFunction(name, priority, callback) {
          const id = ++nextHookId;
          const list = hooks.get(name) || [];
          list.push({ id, priority, callback });
          hooks.set(name, list);
          return () => {
            const current = hooks.get(name) || [];
            hooks.set(name, current.filter(item => item.id !== id));
          };
        }
      }
    },
    DialogMenuMapping: {
      items: {
        clickStatusCallbacks: {},
        _ClickButton() {},
        eventListeners: { _ClickDisabledButton() {} }
      }
    }
  };
  window.window = window;
  return { window, logs, hooks, document, ...options };
}

function createContext(env) {
  return vm.createContext({
    window: env.window,
    console: env.window.console,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    Date,
    Math,
    Intl
  });
}

function loadCore(context, extra = []) {
  const files = [
    "Core/Layers.js",
    "Core/Compatibility.js",
    "Core/Control-State.js",
    "Core/Storage.js",
    "Core/Puppet-Core.js",
    "Core/Puppet-Features.js",
    ...extra
  ];
  for (const file of files) {
    vm.runInContext(source(file), context, { filename: file });
  }
}

function createRealEnv() {
  const env = createWindow();
  const context = createContext(env);
  loadCore(context);
  env.window.PuppetClientAccountStore = env.window.PuppetClientStorage.create("1");
  const puppet = env.window.PuppetClientPuppetCore.create({
    id: "1",
    authorizePuppeteer: () => true
  });
  env.window.PuppetClientPuppet = puppet;
  env.context = context;
  env.puppet = puppet;
  env.composer = env.window.PuppetClientPuppetFeatures;
  return env;
}

function createComposerEnv() {
  const env = createWindow();
  const context = createContext(env);
  loadCore(context);
  env.context = context;
  env.composer = env.window.PuppetClientPuppetFeatures;
  return env;
}

const RUNTIME_2_FEATURES = config.BUNDLES["dist/Puppet-Client.runtime-2.js"]
  .filter(file => file.startsWith("Features/"));

test("runtime-2 build order installs every executor, including Words, after Sedate", () => {
  assert.ok(RUNTIME_2_FEATURES.includes("Features/Executors/Words.js"));
  assert.ok(RUNTIME_2_FEATURES.indexOf("Features/Executors/Sedate.js") <
    RUNTIME_2_FEATURES.indexOf("Features/Executors/Words.js"),
    "Sedate must be configured before the Words executor");

  const env = createRealEnv();
  for (const file of RUNTIME_2_FEATURES) {
    vm.runInContext(source(file), env.context, { filename: file });
  }

  const results = env.composer.compose(env.puppet);
  const failed = [...results].filter(result => !result.installed);
  assert.equal(failed.length, 0, "every local feature must install: " +
    JSON.stringify(failed));
  assert.equal(results.find(item => item.id === "words").installed, true);
  assert.equal(results.find(item => item.id === "sedate").installed, true);

  const installOrder = env.logs
    .filter(entry => entry.text.includes("[Puppet Client PUPPET Features] Installed '"))
    .map(entry => /Installed '([^']+)'/.exec(entry.text)?.[1]);
  assert.ok(installOrder.indexOf("sedate") >= 0);
  assert.ok(installOrder.indexOf("words") > installOrder.indexOf("sedate"),
    "Words must install after Sedate: " + installOrder.join(", "));
  assert.equal(env.window.PuppetClientCompat.getFeatureStatuses()["puppet:words"].state, "active");

  // Re-composing is idempotent: no duplicate commands or hooks.
  const commandCount = env.puppet.getCommands().length;
  const hookCount = [...env.hooks.values()].reduce((sum, list) => sum + list.length, 0);
  const again = env.composer.compose(env.puppet);
  assert.equal(again.every(item => item.installed), true);
  assert.equal(env.puppet.getCommands().length, commandCount);
  assert.equal([...env.hooks.values()].reduce((sum, list) => sum + list.length, 0), hookCount);

  env.composer.stop();
  assert.equal([...env.hooks.values()].reduce((sum, list) => sum + list.length, 0), 0);
  assert.equal(env.window.PuppetClientCompat.getFeatureStatuses()["puppet:words"].state, "stopped");
  assert.equal(env.window.PuppetClientWordsCounter, undefined);
  assert.deepEqual(Array.from(env.puppet.getCommands()), ["controlState.get"]);
  env.puppet.stop();
});

test("a declared dependency installs first even when registered later", () => {
  const env = createComposerEnv();
  const order = [];
  env.composer.registerModule({
    id: "words",
    dependencies: ["sedate"],
    register() { order.push("words"); return () => order.push("words-cleanup"); }
  });
  env.composer.registerModule({
    id: "sedate",
    register() { order.push("sedate"); return () => order.push("sedate-cleanup"); }
  });
  const results = env.composer.compose({ registerCommand: () => () => {} });
  assert.deepEqual(order, ["sedate", "words"]);
  assert.equal([...results].every(item => item.installed), true);
  assert.equal(results.find(item => item.id === "words").installed, true);
  assert.equal(results.find(item => item.id === "sedate").installed, true);
  env.composer.stop();
  assert.deepEqual(order, ["sedate", "words", "words-cleanup", "sedate-cleanup"]);
});

test("missing, failed and circular dependencies fail only the affected modules", () => {
  const env = createComposerEnv();
  env.composer.registerModule({
    id: "needs-missing",
    dependencies: ["not-registered"],
    register() { return () => {}; }
  });
  env.composer.registerModule({
    id: "broken-dep",
    register() { throw new Error("capability missing"); }
  });
  env.composer.registerModule({
    id: "needs-broken",
    dependencies: ["broken-dep"],
    register() { throw new Error("must not run"); }
  });
  env.composer.registerModule({
    id: "cycle-a",
    dependencies: ["cycle-b"],
    register() { throw new Error("must not run"); }
  });
  env.composer.registerModule({
    id: "cycle-b",
    dependencies: ["cycle-a"],
    register() { throw new Error("must not run"); }
  });
  env.composer.registerModule({
    id: "independent",
    register() { return () => {}; }
  });

  const results = env.composer.compose({ registerCommand: () => () => {} });
  const byId = Object.fromEntries(results.map(item => [item.id, item]));
  assert.equal(byId.independent.installed, true);
  assert.equal(byId["needs-missing"].installed, false);
  assert.match(byId["needs-missing"].error, /requires missing module 'not-registered'/);
  assert.equal(byId["broken-dep"].installed, false);
  assert.match(byId["broken-dep"].error, /capability missing/);
  assert.equal(byId["needs-broken"].installed, false);
  assert.match(byId["needs-broken"].error, /requires 'broken-dep'/);
  assert.equal(byId["cycle-a"].installed, false);
  assert.equal(byId["cycle-b"].installed, false);
  assert.match(byId["cycle-a"].error, /Circular feature dependency/);
  assert.equal(
    env.window.PuppetClientCompat.getFeatureStatuses()["puppet:independent"].state,
    "active"
  );
  assert.equal(
    env.window.PuppetClientCompat.getFeatureStatuses()["puppet:needs-missing"].state,
    "failed"
  );
  const failures = env.composer.getModuleFailures();
  assert.match(failures["broken-dep"], /capability missing/);
  assert.match(failures["needs-broken"], /requires 'broken-dep'/);
});

test("invalid duplicate module ids and dependency declarations are rejected", () => {
  const env = createComposerEnv();
  assert.throws(() => env.composer.registerModule({
    id: "self",
    dependencies: ["self"],
    register() {}
  }), /cannot depend on itself/);
  assert.throws(() => env.composer.registerModule({
    id: "bad-dep",
    dependencies: "other",
    register() {}
  }), /dependencies must be an array/);
  assert.throws(() => env.composer.registerModule({
    id: "dupe-dep",
    dependencies: ["a", "a"],
    register() {}
  }), /duplicate dependency/);
  env.composer.registerModule({ id: "sample", register() {} });
  assert.throws(() => env.composer.registerModule({ id: "sample", register() {} }),
    /already exists/);
});

test("a Words install that fails halfway removes its counter and partial command", () => {
  const env = createComposerEnv();
  let cleanupCalls = 0;
  env.composer.registerModule({
    id: "sedate",
    register() {
      const integration = Object.freeze({ setWordsLock() {}, isCommunicationBlocked: () => false });
      env.window.PuppetClientSedateIntegration = integration;
      return () => {
        cleanupCalls += 1;
        if (env.window.PuppetClientSedateIntegration === integration) {
          delete env.window.PuppetClientSedateIntegration;
        }
      };
    }
  });
  vm.runInContext(source("Features/Executors/Words.js"), env.context, {
    filename: "Features/Executors/Words.js"
  });
  const registered = [];
  const puppet = {
    registerCommand(name) {
      if (name === "words.clear") throw new Error("command collision");
      registered.push(name);
      return () => { registered.splice(registered.indexOf(name) >>> 0, 1); };
    }
  };
  const results = env.composer.compose(puppet);
  const words = results.find(item => item.id === "words");
  assert.equal(words.installed, false);
  assert.match(words.error, /command collision/);
  assert.deepEqual(registered, [], "the already-registered words.set command is cleaned up");
  assert.equal(env.window.PuppetClientWordsCounter, undefined,
    "no half-installed word counter remains");
  assert.equal(
    env.window.PuppetClientCompat.getFeatureStatuses()["puppet:words"].state,
    "failed"
  );
  env.composer.stop();
  assert.equal(cleanupCalls, 1);
});
