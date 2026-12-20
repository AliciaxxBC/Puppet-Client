"use strict";

// Integration checks owned by the integration work package: build wiring,
// module registration/cleanup and Position Lock lifecycle across real core
// modules in Node VM. Detailed executor/UI coverage lives in the dedicated
// PositionController and PositionUI test files.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const read = relative => fs.readFileSync(path.join(root, relative), "utf8");
const plain = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

async function flush(count = 12) {
  for (let i = 0; i < count; i += 1) await new Promise(resolve => setImmediate(resolve));
}

class FakeElement {
  constructor(tag, document) {
    this.tagName = String(tag).toUpperCase();
    this.ownerDocument = document || null;
    this.children = [];
    this.parentNode = null;
    this.attributes = {};
    this.listeners = {};
    this.dataset = {};
    this.className = "";
    this.id = "";
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.textContent = "";
    this.title = "";
    this.type = "";
    this.value = "";
    this.src = "";
    this.style = {};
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
      const find = node => {
        if (!node) return null;
        if (node.id === id) return node;
        for (const child of node.children || []) {
          const found = find(child);
          if (found) return found;
        }
        return null;
      };
      return find(document.body) || find(document.documentElement);
    },
    querySelector() { return null; },
    querySelectorAll() { return []; }
  };
  document.body = new FakeElement("body", document);
  document.head = new FakeElement("head", document);
  document.documentElement = new FakeElement("html", document);
  document.documentElement.append = function append(...nodes) {
    for (const node of nodes) {
      if (!node) continue;
      if (node.parentNode) node.parentNode.removeChild(node);
      node.parentNode = this;
      this.children.push(node);
    }
  };
  return document;
}

test("Position Controller is wired in safe build order and package test scripts", () => {
  const config = require("../scripts/build-config.js");
  assert.doesNotThrow(() => config.validateBuildConfig());
  const runtime1 = [...config.BUNDLES["dist/Puppet-Client.runtime-1.js"]];
  const runtime2 = [...config.BUNDLES["dist/Puppet-Client.runtime-2.js"]];
  const runtime3 = [...config.BUNDLES["dist/Puppet-Client.runtime-3.js"]];
  assert.ok(runtime1.includes("Core/Logo.js"), "eager startup logo must be in runtime-1");
  assert.ok(runtime1.indexOf("Core/Logo.js") < runtime1.indexOf("Core/Puppeteer-Core.js"),
    "eager logo must load before the panel creates the minimised control");
  assert.ok(runtime3.includes("Core/Branding.js"), "full Branding remains in deferred runtime-3");
  assert.equal(runtime1.includes("Core/Branding.js"), false, "full Branding is not eagerly loaded in runtime-1");
  const sharedIndex = runtime2.indexOf("Features/Position-Controller-Shared.js");
  const executorIndex = runtime2.indexOf("Features/Executors/Position-Controller.js");
  const controlIndex = runtime3.indexOf("Features/Controls/Position-Controller.js");
  assert.ok(sharedIndex >= 0, "Position shared model must be in runtime-2");
  assert.ok(executorIndex > sharedIndex, "Position executor must load after its shared model");
  assert.ok(controlIndex >= 0, "Position Controller workspace must be in runtime-3");
  const all = Object.values(config.BUNDLES).flat();
  assert.equal(new Set(all).size, all.length, "no source module may be bundled twice");
  for (const modulePath of all) {
    assert.equal(fs.existsSync(path.join(root, modulePath)), true, "missing configured module: " + modulePath);
  }
  const packageJson = JSON.parse(read("package.json"));
  for (const file of ["Tests/PositionController.test.js", "Tests/PositionUI.test.js", "Tests/PositionIntegration.test.js"]) {
    assert.match(packageJson.scripts.test, new RegExp(file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
});

test("all configured feature modules load, register Position Controller once, and stop cleanly", () => {
  const config = require("../scripts/build-config.js");
  const document = makeDocument();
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
    Date, Math, JSON, Object, Array, Number, String, Boolean, RegExp, Map, Set, Promise, Intl,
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
  puppet.attachTransport({ subscribe: () => () => {}, send: () => true });

  const runtime2Features = config.BUNDLES["dist/Puppet-Client.runtime-2.js"].filter(file => file.startsWith("Features/"));
  const runtime3Features = config.BUNDLES["dist/Puppet-Client.runtime-3.js"].filter(file => file.startsWith("Features/"));
  for (const file of [...runtime2Features, ...runtime3Features]) {
    assert.doesNotThrow(() => vm.runInContext(read(file), context, { filename: file }), file + " must load");
  }

  const results = window.PuppetClientPuppetFeatures.compose(puppet);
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
  const positionControl = controls.find(control => control.id === "position-controller");
  assert.equal(positionControl.title, "Position Controller");
  for (const command of ["positionController.set", "positionController.clear", "positionController.get"]) {
    assert.ok(puppet.getCommands().includes(command), "missing Position command: " + command);
  }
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
  const remainingFeatureCommands = puppet.getCommands().filter(name => name !== "controlState.get");
  assert.equal(remainingFeatureCommands.length, 0, "feature cleanup removes every feature command; left: " + remainingFeatureCommands.join(", "));
  assert.equal(puppet.getCommands().includes("positionController.set"), false, "Position set command is removed on stop");
  puppet.stop();
});

function createPositionEnv() {
  const ownId = "1";
  const puppeteerId = "2";
  const clockNow = 1700000000000;
  const document = makeDocument();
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
  const player = {
    MemberNumber: Number(ownId),
    Name: "Sub",
    Nickname: "Sub",
    IsPlayer() { return true; },
    ActivePoseMapping: { BodyUpper: "BaseUpper", BodyLower: "BaseLower" },
    PoseMapping: { BodyUpper: "BaseUpper", BodyLower: "BaseLower" },
    get ActivePose() { return Object.values(this.PoseMapping); },
    AllowedActivePose: [
      "BaseUpper", "Yoked", "OverTheHead", "BackBoxTie", "BackElbowTouch", "BackCuffs",
      "BaseLower", "LegsClosed", "Kneel", "KneelingSpread", "AllFours"
    ],
    AllowedActivePoseMapping: {},
    ExtensionSettings: {}
  };
  const poseCalls = [];
  const poseCallDetails = [];
  const refreshCalls = [];
  const syncCalls = [];
  const poseFemale3DCG = [
    { Name: "BaseUpper", Category: "BodyUpper", AllowMenu: true },
    { Name: "Yoked", Category: "BodyUpper", AllowMenu: true },
    { Name: "OverTheHead", Category: "BodyUpper", AllowMenu: true },
    { Name: "BackBoxTie", Category: "BodyUpper", AllowMenu: true },
    { Name: "BackElbowTouch", Category: "BodyUpper", AllowMenu: true },
    { Name: "BackCuffs", Category: "BodyUpper", AllowMenu: true },
    { Name: "BaseLower", Category: "BodyLower", AllowMenu: true },
    { Name: "LegsClosed", Category: "BodyLower", AllowMenu: true },
    { Name: "Kneel", Category: "BodyLower", AllowMenu: true },
    { Name: "KneelingSpread", Category: "BodyLower", AllowMenu: true },
    { Name: "Spread", Category: "BodyLower", AllowMenu: false },
    { Name: "AllFours", Category: "BodyFull", AllowMenuTransient: true },
    { Name: "Hogtied", Category: "BodyFull", AllowMenu: false },
    { Name: "TapedHands", Category: "BodyHands", AllowMenu: false },
    { Name: "Suspension", Category: "BodyAddon", AllowMenu: false }
  ];
  const poseRecord = Object.fromEntries(poseFemale3DCG.map(entry => [entry.Name, entry]));
  function effectivePoseMapping(active) {
    const result = {};
    const allowedMapping = player.AllowedActivePoseMapping || {};
    for (const [category, name] of Object.entries(active || {})) {
      const allowed = allowedMapping[category];
      if (!Array.isArray(allowed) || allowed.includes(name)) result[category] = name;
    }
    if (result.BodyFull) {
      delete result.BodyUpper;
      delete result.BodyLower;
    } else {
      if (!result.BodyUpper) result.BodyUpper = "BaseUpper";
      if (!result.BodyLower) result.BodyLower = "BaseLower";
    }
    return result;
  }
  let refreshForPose = () => {};
  const game = {
    PoseSetActive(character, poseName, forceChange = false, refreshDialog = true) {
      poseCalls.push(poseName);
      poseCallDetails.push({ poseName, forceChange, refreshDialog });
      if (character !== player) return;
      const before = { ...character.ActivePoseMapping };
      const record = poseName == null ? null : poseRecord[poseName];
      if (!record) {
        character.ActivePoseMapping = { BodyUpper: "BaseUpper", BodyLower: "BaseLower" };
      } else if (record.Category === "BodyFull" || forceChange) {
        character.ActivePoseMapping = { [record.Category]: record.Name };
      } else {
        const next = { ...character.ActivePoseMapping };
        for (const [category, name] of Object.entries(next)) {
          const entry = poseRecord[name];
          const menuSelectable = !!entry && (entry.AllowMenu === true || entry.AllowMenuTransient === true);
          if (!entry || !menuSelectable || entry.Category === "BodyFull") delete next[category];
        }
        next[record.Category] = record.Name;
        character.ActivePoseMapping = next;
      }
      if (character.ActivePoseMapping.BodyFull) {
        delete character.ActivePoseMapping.BodyUpper;
        delete character.ActivePoseMapping.BodyLower;
      } else {
        if (!character.ActivePoseMapping.BodyUpper) character.ActivePoseMapping.BodyUpper = "BaseUpper";
        if (!character.ActivePoseMapping.BodyLower) character.ActivePoseMapping.BodyLower = "BaseLower";
      }
      character.PoseMapping = effectivePoseMapping(character.ActivePoseMapping);
      if (JSON.stringify(before) !== JSON.stringify(character.ActivePoseMapping)) {
        refreshForPose(character, false);
      }
    },
    PoseAvailable(character, category, poseName) {
      const list = character && character.AllowedActivePoseMapping
        ? character.AllowedActivePoseMapping[category] : null;
      return !Array.isArray(list) || list.includes(poseName);
    },
    PoseCategoryAvailable(character, category) {
      if (!character) return false;
      const list = character.AllowedActivePoseMapping
        ? character.AllowedActivePoseMapping[category] : null;
      return !Array.isArray(list) || list.length > 0;
    },
    PoseCanChangeUnaidedStatus() { return 3; },
    ChatRoomOwnerPresenceRule() { return false; },
    CharacterRefresh(character, push) {
      refreshCalls.push({ character, push });
      if (character === player) character.PoseMapping = effectivePoseMapping(character.ActivePoseMapping);
    },
    ServerSend(type, payload) { syncCalls.push({ type, payload: plain(payload) }); }
  };
  const window = {
    console: { info() {}, warn() {}, error() {} },
    document,
    Player: player,
    Date: { now: () => clockNow },
    Math, JSON, Object, Array, Number, String, Boolean, RegExp, Map, Set, Promise,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    CurrentScreen: "ChatRoom",
    ServerSend: (type, payload) => game.ServerSend(type, payload),
    ServerPlayerExtensionSettingsSync() {},
    PoseFemale3DCG: poseFemale3DCG,
    PoseSetActive: (character, poseName, forceChange, refreshDialog) => game.PoseSetActive(character, poseName, forceChange, refreshDialog),
    PoseAvailable: (character, category, poseName) => game.PoseAvailable(character, category, poseName),
    PoseCategoryAvailable: (character, category) => game.PoseCategoryAvailable(character, category),
    PoseCanChangeUnaidedStatus: (character, poseName) => game.PoseCanChangeUnaidedStatus(character, poseName),
    ChatRoomOwnerPresenceRule: (rule, character) => game.ChatRoomOwnerPresenceRule(rule, character),
    CharacterRefresh: (character, push, refreshDialog) => {
      game.CharacterRefresh(character, push);
      return runHook("CharacterRefresh", [character, push, refreshDialog],
        () => game.CharacterRefresh(character, push));
    },
    DialogSelfMenuMapping: { Pose: { _ClickButton() {} } },
    ChatRoomToggleKneel() {},
    ChatRoomAttemptStandMinigameEnd() {},
    ChatRoomKneelStandAssist() {},
    PuppetClientModSDK: { api: modApi },
    setTimeout,
    clearTimeout
  };
  window.window = window;
  refreshForPose = (character, push) => window.CharacterRefresh(character, push, false);
  const context = vm.createContext({
    window, document, console: window.console, Date: window.Date, Math, JSON, Object, Array, Number,
    String, Boolean, RegExp, Map, Set, Promise, setTimeout, clearTimeout
  });
  for (const file of [
    "Core/Layers.js", "Core/Compatibility.js", "Core/Control-State.js", "Core/Storage.js",
    "Core/Puppet-Core.js", "Core/Puppet-Features.js", "Features/Position-Controller-Shared.js",
    "Features/Executors/Position-Controller.js"
  ]) {
    vm.runInContext(read(file), context, { filename: file });
  }
  const store = window.PuppetClientStorage.create(ownId);
  window.PuppetClientAccountStore = store;
  const rel = store.getRelationshipRecord();
  rel.parent = { memberNumber: puppeteerId, bondId: "bond:position-integration" };
  store.saveRelationshipRecord(rel);
  let subscriber = null;
  const sent = [];
  const puppet = window.PuppetClientPuppetCore.create({
    id: ownId,
    authorizePuppeteer: id => String(id) === puppeteerId
  });
  window.PuppetClientPuppet = puppet;
  puppet.attachTransport({
    subscribe(fn) { subscriber = fn; return () => { if (subscriber === fn) subscriber = null; }; },
    send(packet) { sent.push(plain(packet)); return true; }
  });
  const installed = window.PuppetClientPuppetFeatures.compose(puppet);
  function countHooks() {
    return [...hooks.values()].reduce((sum, list) => sum + list.length, 0);
  }
  return {
    window, document, player, store, puppet, sent, hooks, poseCalls, poseCallDetails, refreshCalls,
    syncCalls, poseFemale3DCG, installed, runHook, countHooks,
    presence() {
      for (let i = sent.length - 1; i >= 0; i -= 1) {
        const packet = sent[i];
        if (packet.kind === "presence" && packet.metadata && packet.metadata.positionController) {
          return packet.metadata.positionController;
        }
      }
      return null;
    },
    async send(fields) {
      assert.ok(subscriber, "transport subscriber must be attached");
      const before = sent.length;
      subscriber({
        protocol: "PUPPET/1", version: 1, kind: "command",
        from: puppeteerId, to: ownId, feature: "position-controller",
        sentAt: clockNow, ...fields
      });
      await flush();
      return sent.slice(before).find(packet => packet.kind === "response") ||
        sent.slice(before).filter(packet => packet.kind === "response").pop() || null;
    },
    stop() {
      window.PuppetClientPuppetFeatures.stop();
      puppet.stop();
    }
  };
}

test("Position Lock blocks manual pose paths and untether reset restores normal pose selection", async () => {
  const env = createPositionEnv();
  const failed = env.installed.filter(result => !result.installed);
  assert.equal(failed.length, 0, "Position executor must install: " + JSON.stringify(failed));
  const reply = await env.send({
    requestId: "req-position-lock",
    command: "positionController.set",
    controlRevision: 1,
    operationId: "op-position-lock",
    payload: { upperPose: "Yoked", lowerPose: "Kneel", fullPose: null, lockEnabled: true }
  });
  assert.ok(reply, "set must produce a response");
  assert.equal(reply.status, "ok", JSON.stringify(reply.error));
  assert.equal(reply.result.upperPose, "Yoked");
  assert.equal(reply.result.lowerPose, "Kneel");
  assert.equal(reply.result.fullPose, null);
  assert.equal(reply.result.lockEnabled, true);
  assert.equal(reply.result.mode, undefined, "legacy mode is not returned");
  assert.equal(reply.result.armPosition, undefined, "legacy armPosition is not returned");
  assert.equal(reply.result.legPosition, undefined, "legacy legPosition is not returned");
  assert.equal(env.player.PoseMapping.BodyUpper, "Yoked");
  assert.equal(env.player.PoseMapping.BodyLower, "Kneel");
  assert.ok(env.poseCalls.includes("Yoked"), "PoseSetActive is used for the confirmed BodyUpper pose");
  assert.ok(env.poseCalls.includes("Kneel"), "PoseSetActive is used for the confirmed BodyLower pose");
  assert.equal(env.poseCallDetails.every(call => call.forceChange === false), true,
    "individual BodyUpper/BodyLower application never uses ForceChange=true");
  const yokedCall = env.poseCallDetails.find(call => call.poseName === "Yoked");
  const kneelCall = env.poseCallDetails.find(call => call.poseName === "Kneel");
  assert.ok(yokedCall && kneelCall, "both category PoseSetActive calls are recorded");
  assert.ok(env.poseCalls.indexOf("Kneel") < env.poseCalls.indexOf("Yoked"),
    "individual poses apply lower before upper, matching LSCG Assume Pose");
  assert.ok(env.refreshCalls.length >= 1, "CharacterRefresh is called before applying poses");
  assert.ok(env.syncCalls.some(call => call.type === "ChatRoomCharacterPoseUpdate"),
    "pose update is synchronised in the chat room");
  assert.ok(env.countHooks() > 0, "lock enforcement hooks are installed");

  let menuFallback = 0;
  env.runHook("DialogSelfMenuMapping.Pose._ClickButton",
    [{}, env.player, { Category: "BodyUpper", Name: "BackCuffs" }],
    () => { menuFallback += 1; });
  assert.equal(menuFallback, 0, "manual pose menu click is blocked while locked");

  let kneelFallback = 0;
  env.runHook("ChatRoomToggleKneel", [], () => { kneelFallback += 1; });
  assert.equal(kneelFallback, 0, "manual kneel/stand toggle is blocked while locked");

  let standEndFallback = 0;
  env.runHook("ChatRoomAttemptStandMinigameEnd", [], () => { standEndFallback += 1; });
  assert.equal(standEndFallback, 0, "manual stand minigame completion is blocked while locked");

  let assistFallback = 0;
  env.runHook("ChatRoomKneelStandAssist", [env.player], () => { assistFallback += 1; });
  assert.equal(assistFallback, 0, "manual kneel/stand assist on the Player is blocked while locked");

  // Untether/Safeword cleanup calls resetPuppetControls, which invokes the
  // clear handler and must release normal pose selection immediately.
  await env.puppet.resetPuppetControls("2");
  await flush();
  env.runHook("ChatRoomToggleKneel", [], () => { kneelFallback += 1; });
  assert.equal(kneelFallback, 1, "normal kneel/stand works again after untether reset");
  env.runHook("DialogSelfMenuMapping.Pose._ClickButton",
    [{}, env.player, { Category: "BodyUpper", Name: "BackCuffs" }],
    () => { menuFallback += 1; });
  assert.equal(menuFallback, 1, "normal pose menu works again after untether reset");

  env.stop();
  assert.equal(env.countHooks(), 0, "stopping features removes every hook");
});

test("All Fours Full Pose lock prevents manual exits, allows an authorised upper change, rejects stale commands and releases on untether", async () => {
  const env = createPositionEnv();
  const failed = env.installed.filter(result => !result.installed);
  assert.equal(failed.length, 0, "Position executor must install: " + JSON.stringify(failed));
  const set = await env.send({
    requestId: "req-full-lock",
    command: "positionController.set",
    controlRevision: 1,
    operationId: "op-full-lock",
    payload: { fullPose: "AllFours", lockEnabled: true }
  });
  assert.ok(set, "Full Pose set must produce a response");
  assert.equal(set.status, "ok", JSON.stringify(set.error));
  assert.equal(set.result.fullPose, "AllFours");
  assert.equal(set.result.upperPose, null);
  assert.equal(set.result.lowerPose, null);
  assert.equal(set.result.lockEnabled, true);
  assert.equal(env.player.PoseMapping.BodyFull, "AllFours");
  assert.equal(env.player.PoseMapping.BodyUpper, undefined);
  assert.equal(env.player.PoseMapping.BodyLower, undefined);
  const fullCall = env.poseCallDetails.find(call => call.poseName === "AllFours");
  assert.ok(fullCall, "PoseSetActive is called with the real BodyFull AllFours pose");
  assert.equal(fullCall.forceChange, false, "All Fours uses the natural BodyFull override, not ForceChange=true");
  assert.ok(env.poseFemale3DCG.some(entry => entry.Name === "AllFours" && entry.Category === "BodyFull"),
    "AllFours comes from the verified BodyFull catalogue entry");
  assert.ok(env.syncCalls.some(call => call.type === "ChatRoomCharacterPoseUpdate"),
    "Full Pose change is synchronised once in the chat room");

  let menuFallback = 0;
  env.runHook("DialogSelfMenuMapping.Pose._ClickButton",
    [{}, env.player, { Category: "BodyUpper", Name: "BaseUpper" }],
    () => { menuFallback += 1; });
  assert.equal(menuFallback, 0, "manual upper-body change is blocked while locked in All Fours");
  let kneelFallback = 0;
  env.runHook("ChatRoomToggleKneel", [], () => { kneelFallback += 1; });
  assert.equal(kneelFallback, 0, "manual kneel/stand change is blocked while locked in All Fours");

  const leave = await env.send({
    requestId: "req-leave-full",
    command: "positionController.set",
    controlRevision: 2,
    operationId: "op-leave-full",
    payload: { upperPose: "OverTheHead", lockEnabled: true }
  });
  assert.ok(leave, "leaving Full Pose must produce a response");
  assert.equal(leave.status, "ok", JSON.stringify(leave.error));
  assert.equal(leave.result.fullPose, null);
  assert.equal(leave.result.upperPose, "OverTheHead");
  assert.equal(leave.result.lowerPose, "BaseLower");
  assert.equal(leave.result.lockEnabled, true);
  assert.equal(env.player.PoseMapping.BodyUpper, "OverTheHead");
  assert.equal(env.player.PoseMapping.BodyLower, "BaseLower");
  assert.equal(env.player.PoseMapping.BodyFull, undefined);
  assert.ok(env.poseCalls.indexOf("BaseLower") < env.poseCalls.lastIndexOf("OverTheHead") ||
    env.poseCallDetails.some(call => call.poseName === "BaseLower") &&
    env.poseCallDetails.some(call => call.poseName === "OverTheHead"),
  "leaving All Fours applies a valid lower pose and the requested upper pose");
  const leaveCalls = env.poseCallDetails.map(call => call.poseName);
  assert.ok(leaveCalls.includes("OverTheHead"), "authorised upper pose is applied while locked");
  assert.ok(leaveCalls.includes("BaseLower"), "restored valid lower pose is applied");
  assert.equal(env.poseCallDetails.every(call => call.forceChange === false), true,
    "leaving Full Pose never uses ForceChange=true");

  const stale = await env.send({
    requestId: "req-stale-position",
    command: "positionController.set",
    controlRevision: 1,
    operationId: "op-stale-position",
    payload: { upperPose: "BackCuffs", lockEnabled: true }
  });
  assert.notEqual(stale && stale.status, "ok", "stale revision command is rejected");
  assert.equal(env.player.PoseMapping.BodyUpper, "OverTheHead", "stale command does not change the pose");
  assert.equal(env.player.PoseMapping.BodyLower, "BaseLower");

  let stillBlocked = 0;
  env.runHook("DialogSelfMenuMapping.Pose._ClickButton",
    [{}, env.player, { Category: "BodyUpper", Name: "BackCuffs" }],
    () => { stillBlocked += 1; });
  assert.equal(stillBlocked, 0, "manual upper-body change stays blocked after the authorised change");

  await env.puppet.resetPuppetControls("2");
  await flush();
  let released = 0;
  env.runHook("DialogSelfMenuMapping.Pose._ClickButton",
    [{}, env.player, { Category: "BodyUpper", Name: "BackCuffs" }],
    () => { released += 1; });
  assert.equal(released, 1, "normal pose selection returns after untether reset");
  env.stop();
  assert.equal(env.countHooks(), 0, "stopping features removes every hook");
});

test("stored legacy compact Position Controller lock migrates to BodyUpper/BodyLower state on reconnect restore", async () => {
  const env = createPositionEnv();
  const failed = env.installed.filter(result => !result.installed);
  assert.equal(failed.length, 0, "Position executor must install: " + JSON.stringify(failed));
  const record = env.window.PuppetClientControls.createRecord({
    controlId: "position-controller",
    enabled: true,
    puppetAccountId: "1",
    puppeteerAccountId: "2",
    relationshipId: "bond:position-integration",
    revision: 1,
    updatedAt: 1700000000000,
    updatedBy: "2",
    source: "puppeteer",
    status: "active",
    payload: { mode: "individual", armPosition: "yoked", legPosition: "kneel", lockEnabled: true },
    applied: true,
    appliedAt: 1700000000000,
    operationId: "legacy-position-op"
  });
  env.store.saveImposedControl(record);
  const restored = await env.puppet.restorePersistedCommands();
  await flush();
  assert.ok(restored.includes("position-controller"), "enabled legacy Position Controller lock is restored");
  assert.equal(env.player.PoseMapping.BodyUpper, "Yoked");
  assert.equal(env.player.PoseMapping.BodyLower, "Kneel");
  assert.ok(env.poseCalls.includes("Yoked") && env.poseCalls.includes("Kneel"),
    "legacy keys are mapped to real BodyUpper/BodyLower pose names and applied");
  const stored = env.store.getImposedControl("2", "position-controller");
  assert.ok(stored, "restored control record remains stored");
  assert.equal(stored.payload.upperPose, "Yoked");
  assert.equal(stored.payload.lowerPose, "Kneel");
  assert.equal(stored.payload.fullPose, null);
  assert.equal(stored.payload.lockEnabled, true);
  assert.equal(stored.payload.mode, undefined, "old mode field is removed from stored payload");
  assert.equal(stored.payload.armPosition, undefined, "old armPosition field is removed from stored payload");
  assert.equal(stored.payload.legPosition, undefined, "old legPosition field is removed from stored payload");
  let menuFallback = 0;
  env.runHook("DialogSelfMenuMapping.Pose._ClickButton",
    [{}, env.player, { Category: "BodyUpper", Name: "BackCuffs" }],
    () => { menuFallback += 1; });
  assert.equal(menuFallback, 0, "restored migrated lock still blocks manual pose changes");
  env.stop();
  assert.equal(env.countHooks(), 0);
});
