"use strict";

// Independent cross-feature integration checks for the polish and Orgasm
// Controller work. This file is intentionally self-contained and does not
// modify or depend on private helpers from the feature-specific test files.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const read = relative => fs.readFileSync(path.join(root, relative), "utf8");
const plain = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

async function flush(count = 8) {
  for (let i = 0; i < count; i += 1) await new Promise(resolve => setImmediate(resolve));
}

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function walk(node, visit) {
  if (!node || typeof node !== "object") return;
  visit(node);
  for (const child of node.children || []) walk(child, visit);
}

function findAll(node, predicate) {
  const output = [];
  walk(node, item => { if (predicate(item)) output.push(item); });
  return output;
}

function findByText(node, text) {
  return findAll(node, item => item.textContent === text && !(item.children || []).length)[0] || null;
}

class FakeElement {
  constructor(tag, document) {
    this.tagName = String(tag).toUpperCase();
    this.ownerDocument = document || null;
    this.children = [];
    this.parentNode = null;
    this.attributes = {};
    this.listeners = {};
    this.className = "";
    this.id = "";
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.textContent = "";
    this.title = "";
    this.type = "";
    this.value = "";
    this.name = "";
    this.min = "";
    this.max = "";
    this.step = "";
    this.style = {};
    this.clientWidth = 320;
    this.clientHeight = 180;
  }
  setAttribute(name, value) {
    this.attributes[String(name)] = String(value);
    if (name === "id") this.id = String(value);
  }
  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name)
      ? this.attributes[name] : null;
  }
  addEventListener(type, handler) { (this.listeners[type] ||= []).push(handler); }
  removeEventListener(type, handler) {
    const list = this.listeners[type];
    if (list) this.listeners[type] = list.filter(item => item !== handler);
  }
  dispatch(type, event = {}) {
    const payload = { type, target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, ...event };
    for (const handler of [...(this.listeners[type] || [])]) handler.call(this, payload);
  }
  click() { if (!this.disabled) this.dispatch("click"); }
  append(...nodes) { for (const node of nodes) this.appendChild(node); }
  appendChild(node) {
    if (!node) return node;
    if (node.parentNode) node.parentNode.removeChild(node);
    node.parentNode = this;
    this.children.push(node);
    return node;
  }
  replaceChildren(...nodes) {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    for (const node of nodes) this.appendChild(node);
  }
  removeChild(node) {
    const index = this.children.indexOf(node);
    if (index >= 0) this.children.splice(index, 1);
    if (node) node.parentNode = null;
    return node;
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  focus() {}
  get firstChild() { return this.children[0] || null; }
  get lastChild() { return this.children[this.children.length - 1] || null; }
}

function makeDocument() {
  const document = {
    body: null,
    head: null,
    documentElement: null,
    createElement(tag) { return new FakeElement(tag, document); },
    getElementById(id) {
      return findAll(document.body, node => node.id === id)[0] ||
        findAll(document.documentElement, node => node.id === id)[0] || null;
    },
    querySelector() { return null; },
    querySelectorAll() { return []; }
  };
  document.body = new FakeElement("body", document);
  document.head = new FakeElement("head", document);
  document.documentElement = new FakeElement("html", document);
  return document;
}

// ---------------------------------------------------------------------------
// 1. Build wiring and bundle integrity
// ---------------------------------------------------------------------------

test("runtime bundles wire Orgasm and Position Controller modules in safe order and dist matches the manifest", () => {
  const config = require("../scripts/build-config.js");
  const runtime2 = [...config.BUNDLES["dist/Puppet-Client.runtime-2.js"]];
  const runtime3 = [...config.BUNDLES["dist/Puppet-Client.runtime-3.js"]];
  const sharedIndex = runtime2.indexOf("Features/Orgasm-Controller-Shared.js");
  const executorIndex = runtime2.indexOf("Features/Executors/Orgasm-Controller.js");
  const popupIndex = runtime2.indexOf("Features/Orgasm-Request-Popup.js");
  const controlIndex = runtime3.indexOf("Features/Controls/Orgasm-Controller.js");
  assert.ok(sharedIndex >= 0, "Orgasm shared model must be in runtime-2");
  assert.ok(executorIndex > sharedIndex, "Orgasm executor must load after its shared model");
  assert.ok(popupIndex > executorIndex, "Orgasm Puppeteer popup must load after the executor");
  assert.ok(controlIndex >= 0, "Orgasm Controller workspace must be in runtime-3");

  const allConfigured = Object.values(config.BUNDLES).flat();
  assert.equal(new Set(allConfigured).size, allConfigured.length, "no source module may be bundled twice");
  for (const modulePath of allConfigured) {
    assert.equal(fs.existsSync(path.join(root, modulePath)), true, "missing configured module: " + modulePath);
  }

  const bundle2 = read("dist/Puppet-Client.runtime-2.js");
  const bundle3 = read("dist/Puppet-Client.runtime-3.js");
  assert.ok(bundle2.includes("PuppetClientOrgasmShared"));
  assert.ok(bundle2.includes("orgasmController.force"));
  assert.ok(bundle2.includes("pc-orgasm-popup"));
  assert.ok(bundle3.includes("Orgasm Controller"));
  assert.ok(bundle2.indexOf("PuppetClientOrgasmShared") < bundle2.indexOf("orgasmController.force"));

  const positionSharedIndex = runtime2.indexOf("Features/Position-Controller-Shared.js");
  const positionExecutorIndex = runtime2.indexOf("Features/Executors/Position-Controller.js");
  const positionControlIndex = runtime3.indexOf("Features/Controls/Position-Controller.js");
  assert.ok(positionSharedIndex >= 0, "Position shared model must be in runtime-2");
  assert.ok(positionExecutorIndex > positionSharedIndex, "Position executor must load after its shared model");
  assert.ok(positionControlIndex >= 0, "Position Controller workspace must be in runtime-3");
  assert.ok(bundle2.includes("PuppetClientPositionShared"));
  assert.ok(bundle2.includes("positionController.set"));
  assert.ok(bundle3.includes("Position Controller"));
  assert.ok(bundle2.indexOf("PuppetClientPositionShared") < bundle2.indexOf("positionController.set"));

  const manifest = JSON.parse(read("dist/manifest.json"));
  const packageJson = JSON.parse(read("package.json"));
  assert.doesNotThrow(() => config.validateManifest(manifest, packageJson.version));
  for (const entry of manifest.bundles) {
    const bytes = fs.readFileSync(path.join(root, entry.path));
    assert.equal(bytes.length, entry.bytes, entry.path + " byte size");
    assert.equal(sha256(bytes), entry.sha256, entry.path + " SHA-256");
  }
  assert.match(packageJson.scripts.test, /Tests\/OrgasmController\.test\.js/);
  assert.match(packageJson.scripts.test, /Tests\/OrgasmUI\.test\.js/);
  assert.match(packageJson.scripts.test, /Tests\/PositionController\.test\.js/);
  assert.match(packageJson.scripts.test, /Tests\/PositionUI\.test\.js/);
  assert.match(packageJson.scripts.test, /Tests\/PositionIntegration\.test\.js/);
});

test("runtime-2 and runtime-3 feature modules load in build order without duplicate registration or hooks", () => {
  const config = require("../scripts/build-config.js");
  const document = makeDocument();
  document.documentElement.append = function append(...nodes) {
    for (const node of nodes) {
      if (!node) continue;
      if (node.parentNode) node.parentNode.removeChild(node);
      node.parentNode = this;
      this.children.push(node);
    }
  };
  const logs = [];
  const logger = {
    info: (...args) => logs.push({ level: "info", text: args.join(" ") }),
    warn: (...args) => logs.push({ level: "warn", text: args.join(" ") }),
    error: (...args) => logs.push({ level: "error", text: args.join(" ") }),
    log: (...args) => logs.push({ level: "log", text: args.join(" ") })
  };
  const hooks = new Map();
  let hookId = 0;
  const controls = [];
  const popupListeners = [];
  const player = { MemberNumber: 1, Name: "Sub", Nickname: "Sub", ExtensionSettings: {} };
  const window = {
    console: logger,
    document,
    Player: player,
    Date,
    Math,
    JSON,
    Object,
    Array,
    Number,
    String,
    Boolean,
    RegExp,
    Map,
    Set,
    Promise,
    Intl,
    innerWidth: 1280,
    innerHeight: 720,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    ServerSend() {},
    ServerPlayerExtensionSettingsSync() {},
    ChatRoomCharacter: [],
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    requestAnimationFrame(cb) { return setTimeout(cb, 0); },
    cancelAnimationFrame(id) { clearTimeout(id); },
    addEventListener() {},
    removeEventListener() {},
    performance: { now: () => Date.now() },
    DialogMenuMapping: { items: { clickStatusCallbacks: {}, _ClickButton() {}, eventListeners: { _ClickDisabledButton() {} } } },
    PuppetClientModSDK: {
      api: {
        hookFunction(name, priority, callback) {
          const id = ++hookId;
          const list = hooks.get(name) || [];
          list.push({ id, priority, callback });
          hooks.set(name, list);
          return () => hooks.set(name, (hooks.get(name) || []).filter(item => item.id !== id));
        }
      }
    },
    PuppetClientControlPanel: {
      registerControl(definition) { controls.push(definition); return () => {}; }
    },
    PuppetClientPuppeteer: {
      onParticipantStatus(fn) { popupListeners.push(fn); return () => {}; },
      onResponse() { return () => {}; },
      onSelectionChange() { return () => {}; },
      sendCommand() { return "req-stub"; }
    }
  };
  window.window = window;
  document.body.parentNode = null;
  const context = vm.createContext({
    window, document, console: logger, Date, Math, JSON, Object, Array, Number, String, Boolean,
    RegExp, Map, Set, Promise, Intl, setTimeout, clearTimeout, setInterval, clearInterval,
    requestAnimationFrame: window.requestAnimationFrame, cancelAnimationFrame: window.cancelAnimationFrame
  });
  for (const file of [
    "Core/Layers.js", "Core/Compatibility.js", "Core/Control-State.js", "Core/Storage.js",
    "Core/Puppet-Core.js", "Core/Puppet-Features.js"
  ]) {
    vm.runInContext(read(file), context, { filename: file });
  }
  const store = window.PuppetClientStorage.create("1");
  window.PuppetClientAccountStore = store;
  const puppet = window.PuppetClientPuppetCore.create({
    id: "1", authorizePuppeteer: () => true
  });
  window.PuppetClientPuppet = puppet;
  const transport = { subscribe: () => () => {}, send: () => true };
  puppet.attachTransport(transport);

  const runtime2Features = config.BUNDLES["dist/Puppet-Client.runtime-2.js"]
    .filter(file => file.startsWith("Features/"));
  const runtime3Features = config.BUNDLES["dist/Puppet-Client.runtime-3.js"]
    .filter(file => file.startsWith("Features/"));
  for (const file of [...runtime2Features, ...runtime3Features]) {
    vm.runInContext(read(file), context, { filename: file });
  }

  const results = puppet && window.PuppetClientPuppetFeatures.compose(puppet);
  const failed = [...results].filter(result => !result.installed);
  assert.equal(failed.length, 0, "all feature executor modules must install: " + JSON.stringify(failed));
  const executorIds = [...results].map(result => result.id);
  for (const expected of ["speech-controls", "text-overlay", "blindness", "words", "orgasm-controller", "position-controller"]) {
    assert.ok(executorIds.includes(expected), "missing installed executor: " + expected);
  }
  const controlIds = controls.map(control => control.id);
  for (const expected of ["speech-controls", "text-overlay", "blindness", "words", "orgasm-controller", "position-controller"]) {
    assert.ok(controlIds.includes(expected), "missing registered control: " + expected);
  }
  assert.equal(new Set(controlIds).size, controlIds.length, "no duplicate control registration");
  const commandCount = puppet.getCommands().length;
  const hookCount = [...hooks.values()].reduce((sum, list) => sum + list.length, 0);
  const again = window.PuppetClientPuppetFeatures.compose(puppet);
  assert.equal([...again].every(result => result.installed), true);
  assert.equal(puppet.getCommands().length, commandCount, "composing again does not duplicate commands");
  assert.equal([...hooks.values()].reduce((sum, list) => sum + list.length, 0), hookCount,
    "composing again does not duplicate hooks");
  window.PuppetClientPuppetFeatures.stop();
  assert.equal([...hooks.values()].reduce((sum, list) => sum + list.length, 0), 0,
    "feature cleanup removes every game hook");
  puppet.stop();
});

// ---------------------------------------------------------------------------
// 2. Text Overlay: legacy single + multiple instances + library compatibility
// ---------------------------------------------------------------------------

function createOverlayEnv() {
  const document = makeDocument();
  const featureState = new Map();
  const accountStore = {
    getFeatureState(id) { return featureState.has(id) ? plain(featureState.get(id)) : null; },
    setFeatureState(id, value) { featureState.set(id, plain(value)); return true; }
  };
  const commands = new Map();
  let presenceProvider = null;
  let moduleDefinition = null;
  const puppet = {
    registerCommand(name, handler) {
      commands.set(name, handler);
      return () => commands.delete(name);
    },
    registerPresenceProvider(provider) {
      presenceProvider = provider;
      return () => { presenceProvider = null; };
    }
  };
  const window = {
    console,
    document,
    innerWidth: 1600,
    innerHeight: 900,
    PuppetClientLayers: { TEXT_OVERLAY: 1234, WATERMARK: 1200 },
    PuppetClientAccountStore: accountStore,
    PuppetClientPuppetFeatures: {
      registerModule(definition) { moduleDefinition = definition; return () => { moduleDefinition = null; }; }
    },
    addEventListener() {},
    removeEventListener() {},
    setTimeout() { return 1; },
    clearTimeout() {}
  };
  const context = vm.createContext({ window, document, console, Date, Math, setTimeout: window.setTimeout, clearTimeout: window.clearTimeout });
  vm.runInContext(read("Features/Text-Overlay-Shared.js"), context, { filename: "Features/Text-Overlay-Shared.js" });
  vm.runInContext(read("Features/Executors/Text-Overlay.js"), context, { filename: "Features/Executors/Text-Overlay.js" });
  assert.ok(moduleDefinition && moduleDefinition.id === "text-overlay");
  const cleanup = moduleDefinition.register(puppet);
  const layer = () => document.documentElement.children.find(node => node.id === "pc-text-overlay") || null;
  return {
    window, document, featureState, commands, puppet, cleanup, layer,
    presence: () => (presenceProvider ? presenceProvider() : null),
    set: payload => commands.get("textOverlay.set")(payload),
    clear: () => commands.get("textOverlay.clear")(),
    get: () => commands.get("textOverlay.get")()
  };
}

test("Text Overlay supports legacy single overlay, multiple independent instances, reload and saved library compatibility", () => {
  const env = createOverlayEnv();
  const legacy = {
    enabled: true, text: "Legacy single line", color: "#ffffff", font: "system",
    fontSize: 4, position: "center", offsetX: 0, offsetY: 0, opacity: 100,
    weight: "semibold", align: "auto", lineHeight: 1.2, letterSpacing: 0,
    maxWidth: 90, effect: "none", bg: 0
  };
  const single = env.set(legacy);
  assert.equal(single.enabled, true);
  assert.equal(env.layer().children.length, 1);
  assert.equal(env.layer().children[0].id, "pc-text-overlay-text");
  assert.equal(env.layer().children[0].textContent, "Legacy single line");

  const one = { id: "msg-one", ...legacy, text: "First", position: "top-left", color: "#ff0000" };
  const two = {
    id: "msg-two", ...legacy, text: "Second line one\nSecond line two", position: "bottom-right",
    color: "#00ff00", fontSize: 6, opacity: 60
  };
  const three = { id: "msg-three", ...legacy, text: "Third", position: "top-right", color: "#0000ff" };
  const applied = env.set({ overlays: [one, two, three] });
  assert.equal(applied.overlays.length, 3);
  assert.equal(env.layer().children.length, 3);
  const nodeOne = env.layer().children.find(node => node.id === "pc-text-overlay-text-msg-one");
  const nodeTwo = env.layer().children.find(node => node.id === "pc-text-overlay-text-msg-two");
  const nodeThree = env.layer().children.find(node => node.id === "pc-text-overlay-text-msg-three");
  assert.ok(nodeOne && nodeTwo && nodeThree, "each overlay keeps its stable DOM id");
  assert.equal(nodeTwo.textContent, "Second line one\nSecond line two");
  assert.equal(nodeTwo.style.whiteSpace, "pre-wrap");
  assert.equal(nodeTwo.style.opacity, "0.6");

  // Updating one message reuses the nodes and never duplicates another message.
  env.set({ overlays: [one, { ...two, text: "Updated second" }, three] });
  assert.equal(env.layer().children.length, 3);
  assert.equal(env.layer().children.find(node => node.id === nodeOne.id), nodeOne);
  assert.equal(nodeTwo.textContent, "Updated second");
  assert.equal(nodeOne.textContent, "First");

  // Removing one message removes only that message.
  env.set({ overlays: [one, three] });
  assert.equal(env.layer().children.length, 2);
  assert.equal(env.layer().children.find(node => node.id === nodeTwo.id), undefined);
  assert.ok(env.layer().children.find(node => node.id === nodeOne.id));
  assert.ok(env.layer().children.find(node => node.id === nodeThree.id));

  // Persisted state restores all instances without duplicating DOM nodes.
  const stored = plain(env.featureState.get("text-overlay"));
  assert.equal(stored.overlays.length, 2);
  env.cleanup();
  const restored = createOverlayEnv();
  restored.featureState.set("text-overlay", stored);
  restored.cleanup();
  const restoredAgain = createOverlayEnv();
  // apply through the real command path so the stored collection renders.
  restoredAgain.set(stored);
  assert.equal(restoredAgain.layer().children.length, 2);
  restoredAgain.set(stored);
  assert.equal(restoredAgain.layer().children.length, 2, "reconnect must not duplicate overlays");
  restoredAgain.clear();
  assert.equal(restoredAgain.layer(), null, "clear removes the shared overlay layer");
  restoredAgain.cleanup();

  // Existing per-account saved library storage remains compatible.
  const player = { MemberNumber: 1, ExtensionSettings: {} };
  const storageWindow = {
    console,
    Player: player,
    localStorage: { getItem: () => null },
    ServerPlayerExtensionSettingsSync() {}
  };
  const storageContext = vm.createContext({ window: storageWindow, console });
  vm.runInContext(read("Core/Storage.js"), storageContext, { filename: "Core/Storage.js" });
  const store = storageWindow.PuppetClientStorage.create("1");
  const saved = { version: 1, items: [{ id: "ov-1", name: "Saved", config: { ...legacy, enabled: false } }] };
  store.setControlLibrary("text-overlay", saved);
  const loaded = store.getControlLibrary("text-overlay");
  assert.equal(loaded.items.length, 1);
  assert.equal(loaded.items[0].id, "ov-1");
  assert.equal(loaded.items[0].config.text, "Legacy single line");
});

// ---------------------------------------------------------------------------
// 3. Speech rules and forced-speech diagnostics
// ---------------------------------------------------------------------------

function createSpeechEnv() {
  const window = { console };
  const context = vm.createContext({ window, console, Intl, Date, Math });
  vm.runInContext(read("Features/Speech-Rules.js"), context, { filename: "Features/Speech-Rules.js" });
  return window.PuppetClientSpeechRules;
}

test("speech replacements keep 100% legacy behavior, use deterministic chance and reset every-N counters on clear", () => {
  const Rules = createSpeechEnv();
  const legacy = Rules.validateConfig({ replacements: ["cat:dog"] });
  assert.equal(legacy.ok, true);
  const legacyEngine = Rules.createEngine(legacy.config);
  assert.equal(legacyEngine.evaluate("Cat cat.").output, "Dog dog.");
  assert.deepEqual(plain(legacyEngine.evaluate("Cat cat.").changes.map(change => change.original)), ["Cat", "cat"]);

  const chance = Rules.validateConfig({
    replacements: [{ from: "cat", to: "dog", mode: "chance", chance: 50 }]
  });
  assert.equal(chance.ok, true);
  const many = Array(40).fill("cat").join(" ");
  const first = Rules.createEngine(chance.config).evaluate(many, { seed: "retry-seed-1" }).output;
  const second = Rules.createEngine(chance.config).evaluate(many, { seed: "retry-seed-1" }).output;
  assert.equal(first, second, "the same operation seed must produce the same transformation");
  assert.ok(first.includes("dog") && first.includes("cat"), "50% chance should replace some but not all eligible occurrences");
  assert.equal(Rules.createEngine(Rules.validateConfig({
    replacements: [{ from: "cat", to: "dog", mode: "chance", chance: 0 }]
  }).config).evaluate("cat cat").output, "cat cat");
  assert.equal(Rules.createEngine(Rules.validateConfig({
    replacements: [{ from: "cat", to: "dog", mode: "chance", chance: 100 }]
  }).config).evaluate("cat cat").output, "dog dog");

  const every = Rules.validateConfig({
    replacements: [{ from: "cat", to: "dog", mode: "every", everyN: 2 }]
  });
  assert.equal(every.ok, true);
  const counterEngine = Rules.createEngine(every.config);
  assert.equal(counterEngine.evaluate("cat cat cat cat").output, "cat dog cat dog");
  assert.equal(counterEngine.evaluate("cat cat").output, "cat dog", "counter continues per Puppet and rule");

  // Rejected messages must not advance the occurrence counter.
  const blocked = Rules.validateConfig({
    blockedWords: ["bad"],
    replacements: [{ from: "cat", to: "dog", mode: "every", everyN: 2 }]
  });
  const blockedEngine = Rules.createEngine(blocked.config);
  const rejected = blockedEngine.evaluate("cat bad cat cat");
  assert.equal(rejected.ok, false);
  assert.equal(rejected.reason, "blocked-word");
  assert.equal(blockedEngine.evaluate("cat cat").output, "cat dog", "rejected message rolled back its counter");

  // A fresh engine (new config / clear) starts its counters from zero.
  const clearedEngine = Rules.createEngine(every.config);
  clearedEngine.evaluate("cat cat");
  assert.equal(clearedEngine.evaluate("cat cat").output, "cat dog");
  const resetEngine = Rules.createEngine(every.config);
  assert.equal(resetEngine.evaluate("cat cat").output, "cat dog");
});

test("Forced Speech toast is removed while its diagnostics, idempotency and chat path remain", () => {
  const source = read("Features/Executors/Speech-Controls.js");
  assert.equal(source.includes("showPuppetNotice"), false);
  assert.equal(source.includes("pc-forced-speech-toast"), false);
  assert.equal(source.includes("Your Puppeteer used Forced Speech"), false);
  assert.ok(source.includes("registerCommand(\"speech-controls.say\""));
  assert.ok(source.includes("operations.has(operationId)"));
  assert.ok(source.includes("operationId"));
  assert.ok(source.includes("SPEECH_REJECTED"));
  assert.ok(source.includes("SEND_FAILED"));
  assert.ok(source.includes("notify(RULES.feedbackFor"));
});

// ---------------------------------------------------------------------------
// 4. Timed Blindness: real puppet expiry and reload safety
// ---------------------------------------------------------------------------

class TimerFakeElement extends FakeElement {
  constructor(tag, document) {
    super(tag, document);
    this.dataset = {};
  }
  get firstChild() { return this.children[0] || null; }
}

function createBlindnessEnv(options = {}) {
  const ownId = "1";
  const puppeteerId = "2";
  let wallNow = Number.isFinite(options.now) ? options.now : 1700000000000;
  let monoNow = 0;
  const timers = new Map();
  let timerCounter = 0;
  const schedule = (fn, delay, interval) => {
    const id = ++timerCounter;
    const wait = Math.max(0, Number(delay) || 0);
    const every = interval ? Math.max(1, Number(delay) || 1) : null;
    timers.set(id, { fn, time: monoNow + wait, every });
    return id;
  };
  const fakeSetTimeout = (fn, delay) => schedule(fn, delay, false);
  const fakeSetInterval = (fn, delay) => schedule(fn, delay, true);
  const fakeClear = id => { timers.delete(id); };
  function runDue() {
    let guard = 0;
    while (guard++ < 5000) {
      let nextId = null;
      let nextTimer = null;
      for (const [id, timer] of timers) {
        if (timer.time > monoNow) continue;
        if (!nextTimer || timer.time < nextTimer.time || (timer.time === nextTimer.time && id < nextId)) {
          nextId = id; nextTimer = timer;
        }
      }
      if (!nextTimer) break;
      if (nextTimer.every !== null) nextTimer.time = monoNow + nextTimer.every;
      else timers.delete(nextId);
      nextTimer.fn();
    }
  }
  async function advance(ms) {
    const step = 250;
    let remaining = Math.max(0, Number(ms) || 0);
    while (remaining > 0) {
      const chunk = Math.min(step, remaining);
      monoNow += chunk;
      wallNow += chunk;
      remaining -= chunk;
      runDue();
      await flush(2);
    }
  }

  const player = { MemberNumber: Number(ownId), ExtensionSettings: {} };
  if (options.initial !== undefined) player.ExtensionSettings.PuppetClient = plain(options.initial);
  const doc = {
    activeElement: null,
    body: null,
    head: null,
    documentElement: null,
    createElement(tag) { return new TimerFakeElement(tag, doc); },
    getElementById(id) { return doc.documentElement.children.find(child => child.id === id) || null; }
  };
  doc.documentElement = new TimerFakeElement("html", doc);
  doc.body = new TimerFakeElement("body", doc);
  doc.head = new TimerFakeElement("head", doc);
  doc.documentElement.append = function append(...nodes) {
    for (const node of nodes) {
      if (!node) continue;
      if (node.parentNode) node.parentNode.removeChild(node);
      node.parentNode = this;
      this.children.push(node);
    }
  };
  const resizeListeners = new Set();
  const window = {
    console: { info() {}, warn() {}, error() {} },
    Player: player,
    document: doc,
    localStorage: { getItem: () => null },
    innerWidth: 1280,
    innerHeight: 720,
    PuppetClientAccountStore: null,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClear,
    setInterval: fakeSetInterval,
    clearInterval: fakeClear,
    performance: { now: () => monoNow },
    addEventListener(type, fn) { if (type === "resize") resizeListeners.add(fn); },
    removeEventListener(type, fn) { if (type === "resize") resizeListeners.delete(fn); },
    ServerPlayerExtensionSettingsSync() {}
  };
  window.window = window;
  const context = vm.createContext({
    window, console: window.console, Date: { now: () => wallNow },
    Math, setTimeout: fakeSetTimeout, clearTimeout: fakeClear,
    setInterval: fakeSetInterval, clearInterval: fakeClear, document: doc
  });
  for (const file of [
    "Core/Control-State.js", "Core/Storage.js", "Core/Layers.js",
    "Features/Blindness-Timer.js", "Core/Puppet-Core.js"
  ]) {
    vm.runInContext(read(file), context, { filename: file });
  }
  const store = window.PuppetClientStorage.create(ownId);
  window.PuppetClientAccountStore = store;
  const existing = player.ExtensionSettings.PuppetClient;
  if (!options.skipRelationship && !(existing && existing.relationship && existing.relationship.parent)) {
    const rel = store.getRelationshipRecord();
    rel.parent = { memberNumber: puppeteerId, bondId: "bond:integration" };
    store.saveRelationshipRecord(rel);
  }
  const puppet = window.PuppetClientPuppetCore.create({
    id: ownId,
    authorizePuppeteer: id => String(id) === puppeteerId
  });
  const modules = [];
  window.PuppetClientPuppetFeatures = { registerModule(definition) { modules.push(definition); } };
  vm.runInContext(read("Features/Executors/Blindness.js"), context, { filename: "Features/Executors/Blindness.js" });
  const cleanups = modules.map(module => module.register(puppet));
  let subscriber = null;
  const sent = [];
  puppet.attachTransport({
    subscribe(fn) { subscriber = fn; return () => { if (subscriber === fn) subscriber = null; }; },
    send(packet) { sent.push(plain(packet)); return true; }
  });
  const node = id => doc.documentElement.children.find(child => child.id === id) || null;
  return {
    window, doc, store, puppet, sent, node,
    wall: () => wallNow,
    advance,
    snapshot: () => plain(player.ExtensionSettings.PuppetClient),
    async send(fields) {
      assert.ok(subscriber, "transport must be attached");
      subscriber({
        protocol: "PUPPET/1", version: 1, kind: "command",
        from: puppeteerId, to: ownId, feature: "blindness", sentAt: wallNow,
        ...fields
      });
      await flush();
      return sent.filter(packet => packet.kind === "response" && packet.requestId === fields.requestId).pop() || null;
    },
    stop() {
      for (const cleanup of cleanups) { try { cleanup?.(); } catch {} }
      puppet.stop();
    }
  };
}

function blindnessPayload(visual, timerId) {
  return {
    blurEnabled: false, blackoutEnabled: false,
    blurCoverage: "room", blackoutCoverage: "room",
    blurStrength: 50, blackoutOpacity: 100,
    ...visual,
    timer: { enabled: true, id: timerId, durationMs: 5000, preset: "classic" }
  };
}

test("Timed Blindness expires Black and Blur on the Puppet and reload never restarts an expired timer", async () => {
  for (const mode of [
    { label: "Black", visual: { blackoutEnabled: true }, layer: "pc-blindness-blackout" },
    { label: "Blur", visual: { blurEnabled: true }, layer: "pc-blindness-blur" }
  ]) {
    const env = createBlindnessEnv();
    const reply = await env.send({
      requestId: "req-" + mode.label,
      command: "blindness.set",
      operationId: "op-" + mode.label,
      controlRevision: 1,
      payload: blindnessPayload(mode.visual, "timer-" + mode.label)
    });
    assert.equal(reply.status, "ok", mode.label + ": " + JSON.stringify(reply.error));
    assert.ok(env.node(mode.layer), mode.label + " overlay mounted");
    assert.ok(env.node("pc-blindness-timer"), mode.label + " timer overlay mounted");
    const death = env.store.getImposedControl("2", "blindness").payload.timerState.deadlineAt;

    await env.advance(5000);
    const expired = env.store.getImposedControl("2", "blindness");
    assert.equal(expired.enabled, false, mode.label + " blindness must disappear at expiry");
    assert.equal(expired.payload.timerState.status, "expired");
    assert.equal(expired.payload.timerState.deadlineAt, death);
    assert.equal(env.node(mode.layer), null, mode.label + " overlay removed");
    assert.equal(env.node("pc-blindness-timer"), null, mode.label + " timer overlay removed");
    assert.ok(env.sent.some(packet => packet.kind === "presence" &&
      packet.metadata?.blindnessTimer?.status === "expired" &&
      packet.metadata.blindnessTimer.timerId === "timer-" + mode.label),
      mode.label + " expiry is announced to the Puppeteer");

    // Reload after the deadline: expired blindness must never restart.
    const snapshot = env.snapshot();
    const reloadedAt = env.wall() + 10000;
    env.stop();
    const reloaded = createBlindnessEnv({ initial: snapshot, skipRelationship: true, now: reloadedAt });
    const restored = await reloaded.puppet.restorePersistedCommands();
    assert.deepEqual(Array.from(restored), [], mode.label + " expired record is not re-applied");
    const afterReload = reloaded.store.getImposedControl("2", "blindness");
    assert.equal(afterReload.enabled, false);
    assert.equal(afterReload.payload.timerState.status, "expired");
    assert.equal(reloaded.node(mode.layer), null, mode.label + " overlay stays gone after reload");
    assert.equal(reloaded.node("pc-blindness-timer"), null, mode.label + " timer stays gone after reload");
    await reloaded.advance(2000);
    assert.equal(reloaded.node(mode.layer), null);
    reloaded.stop();
  }
});

// ---------------------------------------------------------------------------
// 5. Orgasm Controller: real permission workflows, timer denial, duplicate and cleanup
// ---------------------------------------------------------------------------

function createClock(start) {
  const clock = {
    now: start,
    nextId: 1,
    timers: new Map(),
    setTimeout(fn, delay, ...args) {
      const id = clock.nextId++;
      const wait = Number.isFinite(Number(delay)) && Number(delay) > 0 ? Number(delay) : 0;
      clock.timers.set(id, { fn, args, at: clock.now + wait });
      return id;
    },
    clearTimeout(id) { clock.timers.delete(id); }
  };
  clock.tick = function tick(amount) {
    const target = clock.now + amount;
    let guard = 0;
    while (guard++ < 5000) {
      let nextId = null;
      let nextTimer = null;
      for (const [id, timer] of clock.timers) {
        if (timer.at > target) continue;
        if (!nextTimer || timer.at < nextTimer.at || (timer.at === nextTimer.at && id < nextId)) {
          nextId = id; nextTimer = timer;
        }
      }
      if (!nextTimer) break;
      clock.timers.delete(nextId);
      clock.now = Math.max(clock.now, nextTimer.at);
      nextTimer.fn(...nextTimer.args);
    }
    clock.now = target;
  };
  return clock;
}

function createOrgasmEnv(options = {}) {
  const ownId = "1";
  const puppeteerId = "2";
  const clock = createClock(options.startAt || 1700000000000);
  const FakeDate = class FakeDate extends Date {
    constructor(...args) { if (args.length) super(...args); else super(clock.now); }
    static now() { return clock.now; }
  };
  const document = makeDocument();
  let elementTag = null;
  const originalCreate = document.createElement.bind(document);
  document.createElement = tag => {
    elementTag = tag;
    return originalCreate(tag);
  };
  const player = {
    MemberNumber: Number(ownId),
    Name: "Sub",
    Nickname: "Sub",
    IsPlayer() { return true; },
    ArousalSettings: { Progress: 0, OrgasmTimer: 0, OrgasmStage: 0, OrgasmCount: 0 },
    ExtensionSettings: {}
  };
  const hooks = new Map();
  const modApi = {
    hookFunction(name, priority, callback) {
      const list = hooks.get(name) || [];
      const entry = { priority, callback };
      list.push(entry);
      hooks.set(name, list);
      return () => {
        const current = hooks.get(name) || [];
        const index = current.indexOf(entry);
        if (index >= 0) current.splice(index, 1);
      };
    }
  };
  const gameCalls = [];
  const gameImpl = {
    setArousal(character, progress) {
      gameCalls.push("ActivitySetArousal");
      character.ArousalSettings.Progress = Math.max(0, Math.min(100, Math.round(Number(progress) || 0)));
    },
    prepare(character, bypass = false) {
      gameCalls.push("ActivityOrgasmPrepare");
      character.ArousalSettings.OrgasmTimer = clock.now + 5000;
      character.ArousalSettings.OrgasmStage = 0;
    },
    start(character) {
      gameCalls.push("ActivityOrgasmStart");
      character.ArousalSettings.OrgasmCount = (character.ArousalSettings.OrgasmCount || 0) + 1;
      character.ArousalSettings.OrgasmTimer = clock.now + 5000;
      character.ArousalSettings.OrgasmStage = 2;
    },
    stop(character, progress) {
      gameCalls.push("ActivityOrgasmStop");
      character.ArousalSettings.OrgasmTimer = 0;
      character.ArousalSettings.OrgasmStage = 0;
      character.ArousalSettings.Progress = Number(progress);
    }
  };
  function runHook(name, args, fallback) {
    const list = (hooks.get(name) || []).slice().sort((a, b) => b.priority - a.priority);
    let next = fallback;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const callback = list[i].callback;
      const previous = next;
      next = currentArgs => callback(currentArgs, previous);
    }
    return next(args);
  }
  const window = {
    console,
    document,
    Player: player,
    Date: FakeDate,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    ServerPlayerExtensionSettingsSync() {},
    PuppetClientAccountStore: null,
    PuppetClientPuppet: null,
    PuppetClientPuppetCore: null,
    PuppetClientPuppetFeatures: null,
    PuppetClientControls: null,
    PuppetClientModSDK: { api: modApi },
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    queueMicrotask
  };
  Object.defineProperty(window, "CurrentTime", { get() { return clock.now; }, configurable: true });
  window.ActivitySetArousal = (character, progress) => gameImpl.setArousal(character, progress);
  window.ActivityOrgasmPrepare = (character, bypass) => runHook(
    "ActivityOrgasmPrepare", [character, bypass], () => gameImpl.prepare(character, bypass)
  );
  window.ActivityOrgasmStart = character => runHook(
    "ActivityOrgasmStart", [character], () => gameImpl.start(character)
  );
  window.ActivityOrgasmStop = (character, progress) => gameImpl.stop(character, progress);

  const context = vm.createContext({
    window, document, console, Date: FakeDate, Math, JSON, Object, Array, Number, String, Boolean,
    Map, Set, RegExp, Promise, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    queueMicrotask
  });
  for (const file of [
    "Core/Control-State.js", "Core/Storage.js", "Core/Puppet-Features.js", "Core/Puppet-Core.js",
    "Features/Orgasm-Controller-Shared.js", "Features/Executors/Orgasm-Controller.js"
  ]) {
    vm.runInContext(read(file), context, { filename: file });
  }
  const store = window.PuppetClientStorage.create(ownId);
  window.PuppetClientAccountStore = store;
  const rel = store.getRelationshipRecord();
  rel.parent = { memberNumber: puppeteerId, bondId: "bond:orgasm-integration" };
  store.saveRelationshipRecord(rel);
  let subscriber = null;
  const sent = [];
  const transport = {
    subscribe(fn) { subscriber = fn; return () => { if (subscriber === fn) subscriber = null; }; },
    send(packet) { sent.push(plain(packet)); return true; }
  };
  const puppet = window.PuppetClientPuppetCore.create({
    id: ownId,
    authorizePuppeteer: id => String(id) === puppeteerId
  });
  window.PuppetClientPuppet = puppet;
  puppet.attachTransport(transport);
  const installed = window.PuppetClientPuppetFeatures.compose(puppet);
  return {
    window, document, player, store, puppet, sent, hooks, clock, gameCalls, installed,
    presence() {
      for (let i = sent.length - 1; i >= 0; i -= 1) {
        const packet = sent[i];
        if (packet.kind === "presence" && packet.metadata && packet.metadata.orgasmController) {
          return packet.metadata.orgasmController;
        }
      }
      return null;
    },
    popupButton(label) {
      return findAll(document.body, node => node.tagName === "BUTTON" && node.textContent === label)[0] || null;
    },
    clickPopup(label) {
      const button = this.popupButton(label);
      assert.ok(button, "Puppet popup button missing: " + label);
      button.click();
    },
    async send(fields) {
      assert.ok(subscriber, "transport subscriber must be attached");
      const before = sent.length;
      subscriber({
        protocol: "PUPPET/1", version: 1, kind: "command",
        from: puppeteerId, to: ownId, feature: "orgasm-controller",
        sentAt: clock.now, ...fields
      });
      await flush();
      return sent.slice(before).find(packet => packet.kind === "response") || null;
    },
    stop() {
      window.PuppetClientPuppetFeatures.stop();
      puppet.stop();
    }
  };
}

async function orgasmSet(env, config, revision) {
  return env.send({
    requestId: "set-" + revision,
    command: "orgasmController.set",
    payload: config,
    controlRevision: revision,
    operationId: "op-set-" + revision
  });
}

function orgasmConfig(patch = {}) {
  return {
    lockEnabled: false,
    permissionMode: "none",
    timer: { enabled: false, intervalMs: 300000, status: "stopped" },
    ...patch,
    timer: { enabled: false, intervalMs: 300000, status: "stopped", ...(patch.timer || {}) }
  };
}

test("Orgasm Controller deduplicates forced actions and never executes after denial, timeout or stale decisions", async () => {
  const env = createOrgasmEnv();
  let rev = 1;
  let reply = await orgasmSet(env, orgasmConfig({ lockEnabled: true }), rev);
  assert.equal(reply.status, "ok", JSON.stringify(reply.error));

  const force1 = await env.send({
    requestId: "force-req-1", command: "orgasmController.force", payload: { operationId: "op-force-1" }
  });
  assert.equal(force1.status, "ok", JSON.stringify(force1.error));
  assert.equal(force1.result.status, "completed");
  const afterFirst = env.gameCalls.filter(name => name === "ActivityOrgasmPrepare").length;
  assert.equal(afterFirst, 1, "forced orgasm executes once");
  const retry = await env.send({
    requestId: "force-req-1-retry", command: "orgasmController.force", payload: { operationId: "op-force-1" }
  });
  assert.equal(retry.status, "ok");
  assert.equal(retry.result.duplicate, true);
  assert.equal(env.gameCalls.filter(name => name === "ActivityOrgasmPrepare").length, afterFirst,
    "duplicate operation ID must not execute a second time");

  // Ask Puppet Before Orgasm: denial and timeout must prevent execution.
  rev += 1;
  await orgasmSet(env, orgasmConfig({ permissionMode: "ask-puppet" }), rev);
  const askDenied = await env.send({
    requestId: "force-ask-deny", command: "orgasmController.force", payload: { operationId: "op-ask-deny" }
  });
  assert.equal(askDenied.status, "ok", JSON.stringify(askDenied.error));
  assert.equal(askDenied.result.status, "pending-approval");
  assert.ok(env.popupButton("Accept") && env.popupButton("Deny"), "Puppet approval popup is shown");
  env.clickPopup("Deny");
  await flush();
  assert.equal(env.presence().lastResult.status, "denied");
  assert.equal(env.gameCalls.filter(name => name === "ActivityOrgasmPrepare").length, afterFirst);

  const askTimeout = await env.send({
    requestId: "force-ask-timeout", command: "orgasmController.force", payload: { operationId: "op-ask-timeout" }
  });
  assert.equal(askTimeout.result.status, "pending-approval");
  env.clock.tick(30000);
  await flush();
  assert.equal(env.presence().lastResult.status, "expired");
  assert.equal(env.gameCalls.filter(name => name === "ActivityOrgasmPrepare").length, afterFirst,
    "timeout must prevent execution");

  // Puppet Asks Puppeteer: only after Puppet asks and Puppeteer accepts.
  rev += 1;
  await orgasmSet(env, orgasmConfig({ permissionMode: "puppet-asks" }), rev);
  const askPuppeteer = await env.send({
    requestId: "force-ask-puppeteer", command: "orgasmController.force", payload: { operationId: "op-ask-puppeteer" }
  });
  assert.equal(askPuppeteer.status, "ok", JSON.stringify(askPuppeteer.error));
  assert.equal(askPuppeteer.result.status, "pending-approval");
  assert.ok(env.popupButton("Ask Puppeteer") && env.popupButton("Deny"));
  env.clickPopup("Ask Puppeteer");
  await flush();
  const pending = env.presence().pending;
  assert.ok(pending && pending.status === "awaiting-puppeteer");
  assert.equal(env.gameCalls.filter(name => name === "ActivityOrgasmPrepare").length, afterFirst,
    "Puppet clicking Ask Puppeteer alone must not execute");
  const accepted = await env.send({
    requestId: "decide-" + pending.requestId,
    command: "orgasmController.decide",
    payload: { requestId: pending.requestId, decision: "deny" }
  });
  assert.equal(accepted.status, "ok", JSON.stringify(accepted.error));
  assert.equal(accepted.result.status, "denied");
  assert.equal(env.gameCalls.filter(name => name === "ActivityOrgasmPrepare").length, afterFirst,
    "Puppeteer denial must prevent execution");
  const stale = await env.send({
    requestId: "decide-stale-" + pending.requestId,
    command: "orgasmController.decide",
    payload: { requestId: pending.requestId, decision: "accept" }
  });
  assert.equal(stale.status, "error");
  assert.equal(stale.error.code, "STALE_REQUEST");
  assert.equal(env.gameCalls.filter(name => name === "ActivityOrgasmPrepare").length, afterFirst,
    "stale approval must never execute a later request");

  // Timer with Ask Puppet: a tick shows a popup; denial prevents execution.
  rev += 1;
  await orgasmSet(env, orgasmConfig({
    permissionMode: "ask-puppet",
    timer: { enabled: true, intervalMs: 1000, status: "running" }
  }), rev);
  const beforeTimer = env.gameCalls.filter(name => name === "ActivityOrgasmPrepare").length;
  env.clock.tick(1000);
  await flush();
  assert.ok(env.popupButton("Deny"), "timer tick reaches the Puppet approval popup");
  env.clickPopup("Deny");
  await flush();
  assert.equal(env.gameCalls.filter(name => name === "ActivityOrgasmPrepare").length, beforeTimer,
    "denied timer event must not execute");

  // Cleanup removes all hooks, popup DOM and command registrations.
  const hookCountBeforeStop = [...env.hooks.values()].reduce((sum, list) => sum + list.length, 0);
  assert.ok(hookCountBeforeStop > 0, "lock hooks were installed");
  env.stop();
  const hookCountAfterStop = [...env.hooks.values()].reduce((sum, list) => sum + list.length, 0);
  assert.equal(hookCountAfterStop, 0, "cleanup removes game hooks");
  assert.equal(findAll(env.document.body, node => (node.className || "").includes("pc-orgasm-popup")).length, 0,
    "cleanup removes the Puppet popup");
});

// ---------------------------------------------------------------------------
// 6. Complete Safemode removal and independent Safeword escape
// ---------------------------------------------------------------------------

test("Safemode and its controls are removed while Safeword remains an independent emergency escape", () => {
  const ui = read("UI/Tethering-Panel.js");
  assert.equal(/safemode/i.test(ui), false, "Tethering UI has no Safemode references");
  assert.equal(/allow puppeteer to use forced speech/i.test(ui), false, "Forced Speech permission checkbox is removed");
  assert.ok(ui.includes("Safeword"), "Safeword action remains separate");
  assert.ok(ui.includes("Block Requests"), "Block Tether Requests remains available");
  assert.ok(ui.includes("Disable Tether Requests"), "Disable Tether Requests remains available");
  const logsUi = read("UI/Logs-Panel.js");
  assert.equal(/safemode/i.test(logsUi), false, "Logs UI has no Safemode text");
  const bondSource = fs.readFileSync(path.join(root, "Core/Bond-Engine.js"), "utf8");
  assert.equal(/setSafemode|getSafemode|setPuppetSafemode|setAllowPuppeteerSafemode|setAllowForcedSpeech/.test(bondSource), false,
    "Safemode and permission engines are removed");
  const sessionSource = fs.readFileSync(path.join(root, "Core/Session.js"), "utf8");
  assert.equal(/safemode-set|safemode-result|puppet-safemode|allowSafemodePermission|type === \"safemode\"|type === \"allowForcedSpeech\"/.test(sessionSource), false,
    "Session has no Safemode or Forced Speech permission actions");
  const storageSource = fs.readFileSync(path.join(root, "Core/Storage.js"), "utf8");
  assert.equal(/isSafemodePermissionLocked|permissionLocked/.test(storageSource), false,
    "Storage has no Safemode permission lock guard");
  const Speech = fs.readFileSync(path.join(root, "Features/Executors/Speech-Controls.js"), "utf8");
  assert.equal(Speech.includes("allowForcedSpeech"), false, "Forced Speech no longer checks a checkbox permission");

  const Bond = require("../Core/Bond-Engine.js");
  const must = result => { assert.equal(result.ok, true, result.code + ": " + result.message); return result.state; };
  let world = Bond.createWorld(["1", "2"]);
  world = must(Bond.requestBond(world, "1", "2", 0, "int-safeword"));
  world = must(Bond.acceptRequest(world, "2", "int-safeword", Bond.ACCEPT_DELAY_MS));
  const readyAt = Bond.ACCEPT_DELAY_MS + Bond.CONFIRM_DELAY_MS;
  world = must(Bond.confirmTransaction(world, "2", "int-safeword", readyAt));
  world = must(Bond.prepareTransaction(world, "1", "int-safeword", readyAt + 1));
  world = must(Bond.prepareTransaction(world, "2", "int-safeword", readyAt + 1));
  world = must(Bond.finalizeTransaction(world, "1", "int-safeword", readyAt + 2));
  world = must(Bond.finalizeTransaction(world, "2", "int-safeword", readyAt + 2));
  assert.equal(Bond.activeBond(world, "1", "2"), true);
  world = must(Bond.setDomBlock(world, "1", "2", true, readyAt + 10));
  world = must(Bond.emergencyRelease(world, "2", readyAt + 20));
  assert.equal(Bond.activeBond(world, "1", "2"), false, "Safeword releases the tether");
  assert.equal(world.accounts["2"].parent, null);
  assert.equal(world.accounts["2"].domBlocked, null, "Safeword clears the Dom block");
  assert.equal(world.accounts["1"].children.length, 0);
});
