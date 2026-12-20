"use strict";

// Integration tests for the real Orgasm Controller shared model and Puppet
// executor through the real Puppet runtime, Storage, Control-State, fake clock,
// fake game orgasm APIs and Mod SDK hook chain.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const sources = {
  controlState: fs.readFileSync(path.join(root, "Core/Control-State.js"), "utf8"),
  storage: fs.readFileSync(path.join(root, "Core/Storage.js"), "utf8"),
  features: fs.readFileSync(path.join(root, "Core/Puppet-Features.js"), "utf8"),
  puppetCore: fs.readFileSync(path.join(root, "Core/Puppet-Core.js"), "utf8"),
  shared: fs.readFileSync(path.join(root, "Features/Orgasm-Controller-Shared.js"), "utf8"),
  executor: fs.readFileSync(path.join(root, "Features/Executors/Orgasm-Controller.js"), "utf8")
};

function plain(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

async function flush(count = 12) {
  for (let i = 0; i < count; i += 1) await new Promise(resolve => setImmediate(resolve));
}

class FakeElement {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parent = null;
    this.attributes = {};
    this.listeners = {};
    this.className = "";
    this.id = "";
    this.hidden = false;
    this.disabled = false;
    this.textContent = "";
    this.title = "";
    this.type = "";
    this.value = "";
    this.style = {};
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === "id") this.id = String(value);
  }
  getAttribute(name) { return this.attributes[name]; }
  addEventListener(type, handler) { (this.listeners[type] ||= []).push(handler); }
  removeEventListener(type, handler) {
    const list = this.listeners[type];
    if (list) this.listeners[type] = list.filter(item => item !== handler);
  }
  append(...nodes) { for (const node of nodes) this.appendChild(node); }
  appendChild(node) {
    if (node.parent) node.remove();
    node.parent = this;
    this.children.push(node);
    return node;
  }
  replaceChildren(...nodes) {
    for (const child of this.children) child.parent = null;
    this.children = [];
    for (const node of nodes) this.appendChild(node);
  }
  remove() {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter(item => item !== this);
    this.parent = null;
  }
  click() {
    if (this.disabled) return;
    for (const handler of [...(this.listeners.click || [])]) {
      handler({ target: this, preventDefault() {}, stopPropagation() {} });
    }
  }
  focus() {}
  get firstChild() { return this.children[0] || null; }
}

function createClock(start) {
  const clock = {
    now: start,
    nextId: 1,
    timers: new Map(),
    setTimeout(fn, delay, ...args) {
      const id = clock.nextId++;
      const ms = Number(delay);
      const wait = Number.isFinite(ms) && ms > 0 ? ms : 0;
      clock.timers.set(id, { fn, args, at: clock.now + wait });
      return id;
    },
    clearTimeout(id) { clock.timers.delete(id); }
  };
  clock.tick = function tick(amount) {
    const target = clock.now + amount;
    let guard = 0;
    while (guard < 1000) {
      guard += 1;
      let nextId = null;
      let nextTimer = null;
      for (const [id, timer] of clock.timers) {
        if (timer.at > target) continue;
        if (!nextTimer || timer.at < nextTimer.at ||
            (timer.at === nextTimer.at && id < nextId)) {
          nextId = id;
          nextTimer = timer;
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

function findAll(node, predicate, output = []) {
  if (!node || typeof node !== "object") return output;
  if (predicate(node)) output.push(node);
  for (const child of node.children || []) findAll(child, predicate, output);
  return output;
}

function createEnv(options = {}) {
  const ownId = String(options.ownId || "1");
  const puppeteerId = String(options.puppeteerId || "2");
  const clock = createClock(options.startAt || 1700000000000);
  const FakeDate = class FakeDate extends Date {
    constructor(...args) {
      if (args.length) super(...args);
      else super(clock.now);
    }
    static now() { return clock.now; }
  };
  const document = {
    body: new FakeElement("body"),
    documentElement: new FakeElement("html"),
    head: new FakeElement("head"),
    createElement(tag) { return new FakeElement(tag); },
    getElementById(id) {
      return findAll(document.body, node => node.id === id || node.attributes.id === id)[0] || null;
    }
  };
  const player = {
    MemberNumber: Number(ownId),
    Name: "Sub",
    Nickname: "Sub",
    IsPlayer() { return true; },
    ArousalSettings: { Progress: 0, OrgasmTimer: 0, OrgasmStage: 0, OrgasmCount: 0 },
    ExtensionSettings: {}
  };
  if (options.initial !== undefined) {
    player.ExtensionSettings.PuppetClient = plain(options.initial);
  }

  const hooks = new Map();
  const modApi = options.noHookApi ? null : {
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
      gameCalls.push({ name: "ActivitySetArousal", progress });
      const value = Math.max(0, Math.min(100, Math.round(Number(progress) || 0)));
      if (character && character.ArousalSettings) character.ArousalSettings.Progress = value;
    },
    prepare(character, bypass = false) {
      gameCalls.push({ name: "ActivityOrgasmPrepare", bypass });
      if (character === player && !options.refuseOrgasm) {
        character.ArousalSettings.OrgasmTimer = clock.now + 5000;
        character.ArousalSettings.OrgasmStage = 0;
      }
    },
    start(character) {
      gameCalls.push({ name: "ActivityOrgasmStart" });
      if (character === player) {
        character.ArousalSettings.OrgasmCount = (character.ArousalSettings.OrgasmCount || 0) + 1;
        character.ArousalSettings.OrgasmTimer = clock.now + 5000;
        character.ArousalSettings.OrgasmStage = 2;
      }
    },
    stop(character, progress) {
      gameCalls.push({ name: "ActivityOrgasmStop", progress });
      if (character === player) {
        character.ArousalSettings.OrgasmTimer = 0;
        character.ArousalSettings.OrgasmStage = 0;
        character.ArousalSettings.Progress = Number(progress);
      }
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
    PuppetClientModSDK: modApi ? { api: modApi } : null,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    queueMicrotask
  };
  Object.defineProperty(window, "CurrentTime", {
    get() { return clock.now; },
    configurable: true
  });

  if (!options.noGameApi) {
    window.ActivitySetArousal = (character, progress) => gameImpl.setArousal(character, progress);
    window.ActivityOrgasmPrepare = (character, bypass) => runHook(
      "ActivityOrgasmPrepare",
      [character, bypass],
      () => gameImpl.prepare(character, bypass)
    );
    window.ActivityOrgasmStart = character => runHook(
      "ActivityOrgasmStart",
      [character],
      () => gameImpl.start(character)
    );
    window.ActivityOrgasmStop = (character, progress) => gameImpl.stop(character, progress);
  }

  const context = vm.createContext({
    window,
    document,
    console,
    Date: FakeDate,
    Math,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    queueMicrotask
  });
  for (const [key, filename] of [
    ["controlState", "Core/Control-State.js"],
    ["storage", "Core/Storage.js"],
    ["features", "Core/Puppet-Features.js"],
    ["puppetCore", "Core/Puppet-Core.js"],
    ["shared", "Features/Orgasm-Controller-Shared.js"],
    ["executor", "Features/Executors/Orgasm-Controller.js"]
  ]) {
    vm.runInContext(sources[key], context, { filename });
  }

  const store = window.PuppetClientStorage.create(ownId);
  window.PuppetClientAccountStore = store;
  const existing = player.ExtensionSettings.PuppetClient;
  if (!options.skipRelationship &&
      !(existing && existing.relationship && existing.relationship.parent)) {
    const rel = store.getRelationshipRecord();
    rel.parent = { memberNumber: puppeteerId, bondId: "bond:orgasm" };
    store.saveRelationshipRecord(rel);
  }

  let handler = null;
  const sent = [];
  const transport = {
    subscribe(fn) { handler = fn; return () => { if (handler === fn) handler = null; }; },
    send(packet) { sent.push(plain(packet)); return true; }
  };
  const puppet = window.PuppetClientPuppetCore.create({
    id: ownId,
    authorizePuppeteer: id => String(id) === puppeteerId
  });
  window.PuppetClientPuppet = puppet;
  puppet.attachTransport(transport);
  const installed = window.PuppetClientPuppetFeatures.compose(puppet);

  function findPopupButton(label) {
    return findAll(document.body, node =>
      node.tagName === "BUTTON" && node.textContent === label
    )[0] || null;
  }

  return {
    window, player, store, puppet, sent, installed, hooks, document, clock, gameCalls,
    shared: window.PuppetClientOrgasmShared,
    presence() {
      for (let i = sent.length - 1; i >= 0; i -= 1) {
        const packet = sent[i];
        if (packet.kind === "presence" && packet.metadata &&
            packet.metadata.orgasmController) {
          return packet.metadata.orgasmController;
        }
      }
      return null;
    },
    findPopupButton,
    clickPopupButton(label) {
      const button = findPopupButton(label);
      assert.ok(button, "popup button not found: " + label);
      button.click();
    },
    async send(fields) {
      assert.ok(handler, "transport subscriber must be attached");
      const before = sent.length;
      handler({
        protocol: "PUPPET/1", version: 1, kind: "command",
        from: puppeteerId, to: ownId, feature: "orgasm-controller",
        sentAt: clock.now,
        ...fields
      });
      await flush();
      const response = sent.slice(before).find(packet => packet.kind === "response");
      assert.ok(response, "a response packet must be sent");
      return response;
    },
    snapshot: () => plain(player.ExtensionSettings.PuppetClient),
    stop() {
      window.PuppetClientPuppetFeatures.stop();
      puppet.stop();
    }
  };
}

async function setConfig(env, payload, revision, operationId) {
  return env.send({
    requestId: "set-req-" + revision,
    command: "orgasmController.set",
    payload,
    controlRevision: revision,
    operationId: operationId || ("op-set-" + revision)
  });
}

const OFF = {
  lockEnabled: false,
  permissionMode: "none",
  timer: { enabled: false, intervalMs: 300000, status: "stopped" }
};

function configWith(patch) {
  return {
    ...OFF,
    ...patch,
    timer: { ...OFF.timer, ...(patch.timer || {}) }
  };
}

test("shared model validates configuration, sanitises stored data and formats requests", () => {
  const env = createEnv();
  const S = env.shared;
  assert.deepEqual(plain(S.defaultConfig()), OFF);
  const ok = S.validateConfig({
    lockEnabled: true,
    permissionMode: "ask-puppet",
    timer: { enabled: true, intervalMs: 60000, status: "running" }
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(plain(ok.config), {
    lockEnabled: true,
    permissionMode: "ask-puppet",
    timer: { enabled: true, intervalMs: 60000, status: "running" }
  });
  assert.equal(S.validateConfig({ permissionMode: "bogus" }).ok, false);
  assert.equal(S.validateConfig({ timer: { enabled: false, status: "running" } }).ok, false);
  assert.equal(S.validateConfig({ timer: { enabled: true, intervalMs: 999 } }).ok, false);
  assert.equal(S.validateConfig({ timer: { enabled: true, intervalMs: 86400001 } }).ok, false);
  assert.equal(S.validateConfig({ timer: { enabled: true, intervalMs: 1000.5 } }).ok, false);
  const sanitised = S.sanitiseConfig({
    lockEnabled: true,
    permissionMode: "puppet-asks",
    timer: { enabled: true, intervalMs: 60000, status: "running", nextRunAt: 123456, remainingMs: 5000 }
  });
  assert.equal(sanitised.lockEnabled, true);
  assert.equal(sanitised.permissionMode, "puppet-asks");
  assert.equal(sanitised.timer.nextRunAt, 123456);
  assert.equal(sanitised.timer.remainingMs, 5000);
  assert.equal(S.validateForcePayload({ operationId: "op-1" }).ok, true);
  assert.equal(S.validateForcePayload({ operationId: "bad id" }).ok, false);
  assert.equal(S.validateDecisionPayload({ requestId: "or-1", decision: "accept" }).ok, true);
  assert.equal(S.validateDecisionPayload({ requestId: "or-1", decision: "maybe" }).ok, false);
  assert.match(S.createRequestId(), /^or-/);
  assert.equal(S.formatRemaining(65000), "01:05");
  env.stop();
});

test("Orgasm Lock persists, blocks real game hooks, and releases after disabling or restart restore", async () => {
  const env = createEnv();
  const locked = await setConfig(env, configWith({ lockEnabled: true }), 1);
  assert.equal(locked.status, "ok", JSON.stringify(locked.error));
  assert.equal(locked.result.lockEnabled, true);
  assert.equal(locked.result.capabilities.lock, true);
  const record = env.store.getImposedControl("2", "orgasm-controller");
  assert.equal(record.enabled, true);
  assert.equal(record.payload.lockEnabled, true);
  assert.equal(record.applied, true);

  const before = env.gameCalls.length;
  env.window.ActivityOrgasmPrepare(env.player);
  assert.equal(env.player.ArousalSettings.OrgasmTimer, 0);
  assert.equal(env.player.ArousalSettings.Progress, 95);
  assert.equal(env.gameCalls.length, before, "locked Prepare hook must not call the game");

  env.player.ArousalSettings.OrgasmTimer = env.clock.now + 5000;
  env.window.ActivityOrgasmStart(env.player);
  assert.equal(env.player.ArousalSettings.OrgasmTimer, 0);
  assert.equal(env.gameCalls.some(call => call.name === "ActivityOrgasmStart"), false);
  assert.equal(env.gameCalls.some(call => call.name === "ActivityOrgasmStop"), true);

  const snapshot = env.snapshot();
  env.stop();
  assert.equal([...env.hooks.values()].reduce((sum, list) => sum + list.length, 0), 0,
    "cleanup removes all installed hooks");

  const restarted = createEnv({ initial: snapshot, skipRelationship: true });
  assert.equal(restarted.gameCalls.length, 0);
  const restored = await restarted.puppet.restorePersistedCommands();
  assert.deepEqual(plain(restored), ["orgasm-controller"]);
  restarted.window.ActivityOrgasmPrepare(restarted.player);
  assert.equal(restarted.player.ArousalSettings.OrgasmTimer, 0,
    "restored lock blocks before any Puppeteer command");
  assert.equal(restarted.player.ArousalSettings.Progress, 95);

  const unlocked = await setConfig(restarted, configWith({ lockEnabled: false }), 2);
  assert.equal(unlocked.status, "ok", JSON.stringify(unlocked.error));
  restarted.window.ActivityOrgasmPrepare(restarted.player);
  assert.equal(restarted.player.ArousalSettings.OrgasmTimer, restarted.clock.now + 5000,
    "turning the lock off restores normal game behaviour");
  assert.equal(restarted.gameCalls.some(call => call.name === "ActivityOrgasmPrepare"), true);
  restarted.stop();
});

test("missing game APIs are reported honestly and lock activation fails closed", async () => {
  const noHooks = createEnv({ noHookApi: true });
  let info = await noHooks.send({ requestId: "get-1", command: "orgasmController.get", payload: {} });
  assert.equal(info.status, "ok");
  assert.equal(info.result.capabilities.lock, false);
  assert.equal(info.result.capabilities.forced, true);
  const failed = await setConfig(noHooks, configWith({ lockEnabled: true }), 1);
  assert.equal(failed.status, "error");
  assert.match(failed.error.message, /Orgasm Lock cannot be enforced/i);
  assert.equal(noHooks.store.getImposedControl("2", "orgasm-controller"), null);
  noHooks.stop();

  const noGame = createEnv({ noGameApi: true });
  info = await noGame.send({ requestId: "get-2", command: "orgasmController.get", payload: {} });
  assert.equal(info.result.capabilities.lock, false);
  assert.equal(info.result.capabilities.forced, false);
  const force = await noGame.send({
    requestId: "force-missing",
    command: "orgasmController.force",
    payload: { operationId: "op-missing" }
  });
  assert.equal(force.status, "error");
  assert.equal(force.error.code, "GAME_API_UNAVAILABLE");
  assert.equal(noGame.gameCalls.length, 0);
  noGame.stop();
});

test("Forced Orgasm executes through verified APIs, bypasses lock once, and deduplicates retries", async () => {
  const env = createEnv();
  await setConfig(env, configWith({ lockEnabled: true, permissionMode: "none" }), 1);
  const first = await env.send({
    requestId: "force-1",
    command: "orgasmController.force",
    payload: { operationId: "op-force-1" }
  });
  assert.equal(first.status, "ok", JSON.stringify(first.error));
  assert.equal(first.result.status, "completed");
  assert.equal(first.result.operationId, "op-force-1");
  assert.equal(env.gameCalls.filter(call => call.name === "ActivityOrgasmPrepare").length, 1);
  assert.equal(env.gameCalls.filter(call => call.name === "ActivitySetArousal").length, 1);
  assert.equal(env.player.ArousalSettings.OrgasmTimer, env.clock.now + 5000);

  const duplicate = await env.send({
    requestId: "force-1-retry",
    command: "orgasmController.force",
    payload: { operationId: "op-force-1" }
  });
  assert.equal(duplicate.status, "ok");
  assert.equal(duplicate.result.duplicate, true);
  assert.equal(duplicate.result.status, "completed");
  assert.equal(env.gameCalls.filter(call => call.name === "ActivityOrgasmPrepare").length, 1,
    "a duplicate operation ID never executes a second orgasm");

  const state = await env.send({
    requestId: "get-after-force",
    command: "orgasmController.get",
    payload: {}
  });
  assert.equal(state.result.lastResult.status, "completed");
  assert.equal(state.result.pending, null);

  // The one-shot bypass allows the triggered orgasm to start, then the lock resumes.
  env.window.ActivityOrgasmStart(env.player);
  assert.equal(env.player.ArousalSettings.OrgasmCount, 1);
  assert.equal(env.player.ArousalSettings.OrgasmStage, 2);
  assert.equal(env.gameCalls.filter(call => call.name === "ActivityOrgasmStart").length, 1);

  env.player.ArousalSettings.OrgasmTimer = 0;
  env.window.ActivityOrgasmPrepare(env.player);
  assert.equal(env.player.ArousalSettings.OrgasmTimer, 0,
    "spontaneous orgasm remains locked after the one-shot bypass is consumed");

  // A sender whose tether record no longer matches is rejected even if transport authorizes it.
  env.player.ArousalSettings.OrgasmTimer = 0;
  const rel = env.store.getRelationshipRecord();
  rel.parent = { memberNumber: "9", bondId: "bond:wrong" };
  env.store.saveRelationshipRecord(rel);
  const wrong = await env.send({
    requestId: "force-wrong",
    command: "orgasmController.force",
    payload: { operationId: "op-force-wrong" }
  });
  assert.equal(wrong.status, "error");
  assert.equal(wrong.error.code, "NOT_TETHERED");
  assert.equal(env.gameCalls.filter(call => call.name === "ActivityOrgasmPrepare").length, 1);
  env.stop();
});

test("Ask Puppet Before Orgasm handles approval, denial, duplicate protection and timeout", async () => {
  const env = createEnv();
  await setConfig(env, configWith({ permissionMode: "ask-puppet" }), 1);
  const prepareCount = () => env.gameCalls.filter(call => call.name === "ActivityOrgasmPrepare").length;

  const request = await env.send({
    requestId: "force-ask-1",
    command: "orgasmController.force",
    payload: { operationId: "op-ask-1" }
  });
  assert.equal(request.status, "ok", JSON.stringify(request.error));
  assert.equal(request.result.status, "pending-approval");
  const requestId = request.result.requestId;
  assert.ok(env.findPopupButton("Accept"));
  assert.ok(env.findPopupButton("Deny"));
  assert.equal(prepareCount(), 0, "approval mode intercepts before execution");
  assert.equal(env.presence().pending.requestId, requestId);

  const duplicate = await env.send({
    requestId: "force-ask-1-dup",
    command: "orgasmController.force",
    payload: { operationId: "op-ask-1" }
  });
  assert.equal(duplicate.status, "ok");
  assert.equal(duplicate.result.duplicate, true);
  assert.equal(duplicate.result.status, "pending-approval");
  assert.equal(duplicate.result.requestId, requestId);

  const busy = await env.send({
    requestId: "force-ask-busy",
    command: "orgasmController.force",
    payload: { operationId: "op-ask-busy" }
  });
  assert.equal(busy.status, "error");
  assert.equal(busy.error.code, "BUSY");

  const prematureDecision = await env.send({
    requestId: "decide-premature",
    command: "orgasmController.decide",
    payload: { requestId, decision: "accept" }
  });
  assert.equal(prematureDecision.status, "error");
  assert.equal(prematureDecision.error.code, "INVALID_STATE",
    "the Puppeteer cannot bypass Ask Puppet mode");

  env.clickPopupButton("Accept");
  assert.equal(prepareCount(), 1);
  let state = env.presence();
  assert.equal(state.pending, null);
  assert.equal(state.lastResult.requestId, requestId);
  assert.equal(state.lastResult.status, "completed");
  assert.equal(env.findPopupButton("Accept"), null, "popup closes after decision");

  const afterComplete = await env.send({
    requestId: "force-ask-1-again",
    command: "orgasmController.force",
    payload: { operationId: "op-ask-1" }
  });
  assert.equal(afterComplete.result.duplicate, true);
  assert.equal(afterComplete.result.status, "completed");
  assert.equal(prepareCount(), 1);

  // Deny prevents execution.
  env.player.ArousalSettings.OrgasmTimer = 0;
  const denied = await env.send({
    requestId: "force-ask-2",
    command: "orgasmController.force",
    payload: { operationId: "op-ask-2" }
  });
  const deniedId = denied.result.requestId;
  env.clickPopupButton("Deny");
  state = env.presence();
  assert.equal(state.pending, null);
  assert.equal(state.lastResult.status, "denied");
  assert.equal(prepareCount(), 1);
  const staleDecision = await env.send({
    requestId: "decide-denied",
    command: "orgasmController.decide",
    payload: { requestId: deniedId, decision: "accept" }
  });
  assert.equal(staleDecision.status, "error");
  assert.equal(staleDecision.error.code, "STALE_REQUEST");

  // Timeout prevents execution and closes the popup.
  env.player.ArousalSettings.OrgasmTimer = 0;
  const expiring = await env.send({
    requestId: "force-ask-3",
    command: "orgasmController.force",
    payload: { operationId: "op-ask-3" }
  });
  assert.equal(expiring.result.status, "pending-approval");
  assert.ok(env.findPopupButton("Accept"));
  env.clock.tick(30000);
  state = env.presence();
  assert.equal(state.pending, null);
  assert.equal(state.lastResult.status, "expired");
  assert.equal(env.findPopupButton("Accept"), null);
  assert.equal(prepareCount(), 1);
  const lateDecision = await env.send({
    requestId: "decide-expired",
    command: "orgasmController.decide",
    payload: { requestId: expiring.result.requestId, decision: "accept" }
  });
  assert.equal(lateDecision.status, "error");
  assert.equal(lateDecision.error.code, "STALE_REQUEST");
  assert.equal(prepareCount(), 1);
  env.stop();
});

test("Puppet Asks Puppeteer requires both approvals and rejects stale, wrong-state and expired decisions", async () => {
  const env = createEnv();
  await setConfig(env, configWith({ permissionMode: "puppet-asks" }), 1);
  const prepareCount = () => env.gameCalls.filter(call => call.name === "ActivityOrgasmPrepare").length;

  const request = await env.send({
    requestId: "force-pa-1",
    command: "orgasmController.force",
    payload: { operationId: "op-pa-1" }
  });
  assert.equal(request.status, "ok", JSON.stringify(request.error));
  assert.equal(request.result.status, "pending-approval");
  const requestId = request.result.requestId;
  assert.ok(env.findPopupButton("Ask Puppeteer"));
  assert.ok(env.findPopupButton("Deny"));
  assert.equal(env.findPopupButton("Accept"), null);

  const tooEarly = await env.send({
    requestId: "decide-too-early",
    command: "orgasmController.decide",
    payload: { requestId, decision: "accept" }
  });
  assert.equal(tooEarly.status, "error");
  assert.equal(tooEarly.error.code, "INVALID_STATE");

  env.clickPopupButton("Ask Puppeteer");
  assert.equal(env.presence().pending.status, "awaiting-puppeteer");
  assert.equal(env.presence().pending.requestId, requestId);
  assert.equal(env.findPopupButton("Ask Puppeteer"), null);
  assert.equal(prepareCount(), 0);

  const wrongId = await env.send({
    requestId: "decide-wrong-id",
    command: "orgasmController.decide",
    payload: { requestId: "or-wrong", decision: "accept" }
  });
  assert.equal(wrongId.status, "error");
  assert.equal(wrongId.error.code, "STALE_REQUEST");

  const accepted = await env.send({
    requestId: "decide-accept-1",
    command: "orgasmController.decide",
    payload: { requestId, decision: "accept" }
  });
  assert.equal(accepted.status, "ok", JSON.stringify(accepted.error));
  assert.equal(accepted.result.status, "completed");
  assert.equal(prepareCount(), 1);
  assert.equal(env.presence().pending, null);
  assert.equal(env.presence().lastResult.status, "completed");

  // Puppeteer denial.
  env.player.ArousalSettings.OrgasmTimer = 0;
  const second = await env.send({
    requestId: "force-pa-2",
    command: "orgasmController.force",
    payload: { operationId: "op-pa-2" }
  });
  const secondId = second.result.requestId;
  env.clickPopupButton("Ask Puppeteer");
  const denied = await env.send({
    requestId: "decide-deny-2",
    command: "orgasmController.decide",
    payload: { requestId: secondId, decision: "deny" }
  });
  assert.equal(denied.status, "ok");
  assert.equal(denied.result.status, "denied");
  assert.equal(prepareCount(), 1);
  const stale = await env.send({
    requestId: "decide-stale-2",
    command: "orgasmController.decide",
    payload: { requestId: secondId, decision: "accept" }
  });
  assert.equal(stale.status, "error");
  assert.equal(stale.error.code, "STALE_REQUEST");
  assert.equal(prepareCount(), 1);

  // Timeout while waiting for the Puppeteer.
  env.player.ArousalSettings.OrgasmTimer = 0;
  const third = await env.send({
    requestId: "force-pa-3",
    command: "orgasmController.force",
    payload: { operationId: "op-pa-3" }
  });
  const thirdId = third.result.requestId;
  env.clickPopupButton("Ask Puppeteer");
  env.clock.tick(30000);
  assert.equal(env.presence().pending, null);
  assert.equal(env.presence().lastResult.status, "expired");
  const expired = await env.send({
    requestId: "decide-expired-3",
    command: "orgasmController.decide",
    payload: { requestId: thirdId, decision: "accept" }
  });
  assert.equal(expired.status, "error");
  assert.equal(expired.error.code, "STALE_REQUEST");
  assert.equal(prepareCount(), 1);
  env.stop();
});

test("Automatic Timer runs on the Puppet grid, pauses/resumes, changes interval without duplicates, and stops", async () => {
  const env = createEnv();
  const prepareCount = () => env.gameCalls.filter(call => call.name === "ActivityOrgasmPrepare").length;
  const startAt = env.clock.now;
  const running = {
    lockEnabled: false,
    permissionMode: "none",
    timer: { enabled: true, intervalMs: 1000, status: "running" }
  };

  const set1 = await setConfig(env, running, 1);
  assert.equal(set1.status, "ok", JSON.stringify(set1.error));
  assert.equal(set1.result.timer.nextRunAt, startAt + 1000);
  assert.equal(
    env.store.getImposedControl("2", "orgasm-controller").payload.timer.nextRunAt,
    startAt + 1000,
    "timer schedule is persisted in the control payload"
  );
  assert.equal(prepareCount(), 0);

  env.clock.tick(1000);
  assert.equal(prepareCount(), 1);
  assert.equal(env.presence().timer.nextRunAt, startAt + 2000);

  env.player.ArousalSettings.OrgasmTimer = 0;
  env.clock.tick(1000);
  assert.equal(prepareCount(), 2, "exactly one execution per interval, no duplicate timers");
  assert.equal(env.presence().timer.nextRunAt, startAt + 3000);

  // Pause preserves the remaining time and stops executions.
  env.player.ArousalSettings.OrgasmTimer = 0;
  const paused = await setConfig(env, {
    lockEnabled: false,
    permissionMode: "none",
    timer: { enabled: true, intervalMs: 1000, status: "paused" }
  }, 2);
  assert.equal(paused.status, "ok", JSON.stringify(paused.error));
  assert.equal(paused.result.timer.status, "paused");
  assert.equal(paused.result.timer.remainingMs, 1000);
  env.clock.tick(5000);
  assert.equal(prepareCount(), 2, "a paused timer never executes");

  // Resume schedules the preserved remaining time.
  const resumed = await setConfig(env, {
    lockEnabled: false,
    permissionMode: "none",
    timer: { enabled: true, intervalMs: 1000, status: "running" }
  }, 3);
  assert.equal(resumed.status, "ok");
  assert.equal(resumed.result.timer.nextRunAt, env.clock.now + 1000);
  env.clock.tick(999);
  assert.equal(prepareCount(), 2);
  env.clock.tick(1);
  assert.equal(prepareCount(), 3);
  env.player.ArousalSettings.OrgasmTimer = 0;

  // Changing the interval while running replaces the old schedule without duplicates.
  const changed = await setConfig(env, {
    lockEnabled: false,
    permissionMode: "none",
    timer: { enabled: true, intervalMs: 5000, status: "running" }
  }, 4);
  assert.equal(changed.status, "ok");
  assert.equal(changed.result.timer.nextRunAt, env.clock.now + 5000);
  env.clock.tick(1000);
  assert.equal(prepareCount(), 3, "the old 1 second schedule was removed");
  env.clock.tick(3999);
  assert.equal(prepareCount(), 3);
  env.clock.tick(1);
  assert.equal(prepareCount(), 4);
  env.player.ArousalSettings.OrgasmTimer = 0;

  // Stop disables scheduling.
  const stopped = await setConfig(env, {
    lockEnabled: false,
    permissionMode: "none",
    timer: { enabled: true, intervalMs: 5000, status: "stopped" }
  }, 5);
  assert.equal(stopped.status, "ok");
  assert.equal(stopped.result.timer.nextRunAt, null);
  env.clock.tick(20000);
  assert.equal(prepareCount(), 4);
  env.stop();
});

test("Automatic Timer recovers after restart without a stale burst and waits for permission without duplicate events", async () => {
  const running = {
    lockEnabled: false,
    permissionMode: "none",
    timer: { enabled: true, intervalMs: 1000, status: "running" }
  };
  const env = createEnv();
  await setConfig(env, running, 1);
  const snapshot = env.snapshot();
  env.stop();

  const restarted = createEnv({ initial: snapshot, skipRelationship: true });
  const prepareCount = () => restarted.gameCalls.filter(call => call.name === "ActivityOrgasmPrepare").length;
  const restored = await restarted.puppet.restorePersistedCommands();
  assert.deepEqual(plain(restored), ["orgasm-controller"]);
  const restoredPresence = restarted.puppet.getPresence().orgasmController;
  assert.equal(restoredPresence.timer.status, "running");
  assert.equal(restoredPresence.timer.nextRunAt, snapshot.controls["2"]["orgasm-controller"].payload.timer.nextRunAt);
  assert.equal(prepareCount(), 0, "restore itself does not trigger an event");
  restarted.clock.tick(1000);
  assert.equal(prepareCount(), 1);
  restarted.stop();

  // Overdue running timer on reload advances to the next future grid slot and does not burst missed events.
  const overdueSnapshot = plain(snapshot);
  overdueSnapshot.controls["2"]["orgasm-controller"].payload.timer.nextRunAt = 1000;
  const overdue = createEnv({ initial: overdueSnapshot, skipRelationship: true });
  const overduePrepare = () => overdue.gameCalls.filter(call => call.name === "ActivityOrgasmPrepare").length;
  await overdue.puppet.restorePersistedCommands();
    const presence = overdue.puppet.getPresence().orgasmController;
  assert.equal(presence.timer.status, "running");
  assert.ok(presence.timer.nextRunAt > overdue.clock.now,
    "an overdue persisted deadline is moved to the next future slot");
  assert.equal(overduePrepare(), 0, "missed intervals are not replayed as a burst");
  overdue.clock.tick(presence.timer.nextRunAt - overdue.clock.now);
  assert.equal(overduePrepare(), 1);
  overdue.stop();

  // Timer tick during a pending approval is skipped, not duplicated.
  const ask = createEnv();
  const askPrepare = () => ask.gameCalls.filter(call => call.name === "ActivityOrgasmPrepare").length;
  const started = await setConfig(ask, {
    lockEnabled: false,
    permissionMode: "ask-puppet",
    timer: { enabled: true, intervalMs: 1000, status: "running" }
  }, 1);
  assert.equal(started.status, "ok", JSON.stringify(started.error));
  ask.clock.tick(1000);
  const firstPending = ask.presence().pending;
  assert.ok(firstPending);
  assert.equal(firstPending.source, "timer");
  assert.equal(askPrepare(), 0);
  assert.ok(ask.findPopupButton("Accept"));
  ask.clock.tick(1000);
  assert.equal(ask.presence().pending.requestId, firstPending.requestId,
    "a pending request is not duplicated by the next timer tick");
  assert.equal(ask.findPopupButton("Accept") !== null, true);
  ask.clickPopupButton("Accept");
  assert.equal(askPrepare(), 1);
  assert.equal(ask.presence().pending, null);
  assert.equal(ask.presence().lastResult.status, "completed");
  ask.player.ArousalSettings.OrgasmTimer = 0;
  ask.clock.tick(1000);
  assert.equal(askPrepare(), 1, "the next scheduled tick creates a new pending request");
  assert.equal(ask.presence().pending.source, "timer");
  ask.clickPopupButton("Deny");
  ask.clock.tick(1000);
  assert.ok(ask.presence().pending, "timer continues after denial");
  ask.clickPopupButton("Deny");
  ask.stop();
});

test("orgasmController.clear cancels pending work and disables lock and timer", async () => {
  const env = createEnv();
  await setConfig(env, {
    lockEnabled: true,
    permissionMode: "ask-puppet",
    timer: { enabled: true, intervalMs: 1000, status: "running" }
  }, 1);
  const force = await env.send({
    requestId: "force-before-clear",
    command: "orgasmController.force",
    payload: { operationId: "op-before-clear" }
  });
  assert.equal(force.result.status, "pending-approval");
  assert.ok(env.findPopupButton("Accept"));
  const cleared = await env.send({
    requestId: "clear-1",
    command: "orgasmController.clear",
    payload: {},
    controlRevision: 2,
    operationId: "op-clear"
  });
  assert.equal(cleared.status, "ok", JSON.stringify(cleared.error));
  assert.equal(cleared.result.lockEnabled, false);
  assert.equal(cleared.result.permissionMode, "none");
  assert.equal(cleared.result.timer.enabled, false);
  assert.equal(cleared.result.timer.status, "stopped");
  assert.equal(cleared.result.pending, null);
  assert.equal(env.findPopupButton("Accept"), null);
  assert.equal(env.presence().pending, null);
  const record = env.store.getImposedControl("2", "orgasm-controller");
  assert.equal(record.enabled, false);
  assert.equal(record.status, "disabled");
  const before = env.gameCalls.length;
  env.clock.tick(5000);
  assert.equal(env.gameCalls.length, before, "no timer or pending action survives clear");
  env.window.ActivityOrgasmPrepare(env.player);
  assert.equal(env.gameCalls.filter(call => call.name === "ActivityOrgasmPrepare").length, 1,
    "clearing the lock restores normal game behaviour");
  env.stop();
});

test("cleanup cancels timers, requests, popup and commands without stale execution", async () => {
  const env = createEnv();
  await setConfig(env, {
    lockEnabled: true,
    permissionMode: "ask-puppet",
    timer: { enabled: true, intervalMs: 1000, status: "running" }
  }, 1);
  const force = await env.send({
    requestId: "force-cleanup",
    command: "orgasmController.force",
    payload: { operationId: "op-cleanup" }
  });
  assert.equal(force.result.status, "pending-approval");
  assert.ok(env.findPopupButton("Accept"));
  assert.ok([...env.hooks.values()].some(list => list.length > 0));
  env.stop();
  assert.equal([...env.hooks.values()].reduce((sum, list) => sum + list.length, 0), 0);
  assert.equal(env.findPopupButton("Accept"), null);
  assert.equal(env.clock.timers.size, 0, "all feature timers were cleared");
  assert.equal(env.puppet.getCommands().some(name => name.startsWith("orgasmController.")), false);
  const before = env.gameCalls.length;
  env.clock.tick(120000);
  assert.equal(env.gameCalls.length, before, "nothing executes after cleanup");
});

test("Forced Orgasm reports failed instead of completed when Bondage Club refuses to start one", async () => {
  const env = createEnv({ refuseOrgasm: true });
  await setConfig(env, configWith({ lockEnabled: true, permissionMode: "none" }), 1);
  const response = await env.send({
    requestId: "force-refused-1",
    command: "orgasmController.force",
    payload: { operationId: "op-refused-1" }
  });
  assert.equal(response.status, "ok", JSON.stringify(response.error));
  assert.equal(response.result.status, "failed");
  assert.equal(response.result.completed, undefined);
  assert.match(response.result.message, /did not start an orgasm/i);
  assert.equal(env.player.ArousalSettings.OrgasmTimer, 0);
  assert.equal(env.presence().lastResult.status, "failed");
  assert.notEqual(env.presence().lastResult.status, "completed");

  // The failed one-shot must not leave a lock bypass armed.
  env.window.ActivityOrgasmPrepare(env.player);
  assert.equal(env.player.ArousalSettings.OrgasmTimer, 0,
    "the lock still blocks after a failed forced attempt");
  env.stop();
});

test("Puppeteer decision notice is visible to the Puppet and cancel prevents late execution", async () => {
  const env = createEnv();
  await setConfig(env, configWith({ permissionMode: "puppet-asks" }), 1);
  const prepareCount = () => env.gameCalls.filter(call => call.name === "ActivityOrgasmPrepare").length;

  const request = await env.send({
    requestId: "force-cancel-1",
    command: "orgasmController.force",
    payload: { operationId: "op-cancel-1" }
  });
  const requestId = request.result.requestId;
  env.clickPopupButton("Ask Puppeteer");
  assert.equal(env.presence().pending.status, "awaiting-puppeteer");
  assert.equal(env.presence().pending.requestId, requestId);

  const cancelled = await env.send({
    requestId: "cancel-1",
    command: "orgasmController.cancel",
    payload: { requestId }
  });
  assert.equal(cancelled.status, "ok", JSON.stringify(cancelled.error));
  assert.equal(cancelled.result.status, "cancelled");
  assert.equal(cancelled.result.requestId, requestId);
  assert.equal(env.presence().pending, null);
  assert.equal(env.presence().lastResult.status, "cancelled");
  const notice = env.document.getElementById("pc-orgasm-notice");
  assert.ok(notice, "the Puppet sees a cancellation notice");
  assert.match(notice.textContent, /cancelled/i);

  const late = await env.send({
    requestId: "decide-after-cancel",
    command: "orgasmController.decide",
    payload: { requestId, decision: "accept" }
  });
  assert.equal(late.status, "error");
  assert.equal(late.error.code, "STALE_REQUEST");
  assert.equal(prepareCount(), 0, "a cancelled request can never execute");

  const staleCancel = await env.send({
    requestId: "cancel-stale",
    command: "orgasmController.cancel",
    payload: { requestId }
  });
  assert.equal(staleCancel.status, "error");
  assert.equal(staleCancel.error.code, "STALE_REQUEST");

  const invalidCancel = await env.send({
    requestId: "cancel-invalid",
    command: "orgasmController.cancel",
    payload: { requestId: "bad id" }
  });
  assert.equal(invalidCancel.status, "error");
  assert.equal(invalidCancel.error.code, "INVALID_PAYLOAD");

  // Puppeteer approval is visibly reported to the Puppet.
  const acceptedReq = await env.send({
    requestId: "force-cancel-2",
    command: "orgasmController.force",
    payload: { operationId: "op-cancel-2" }
  });
  env.clickPopupButton("Ask Puppeteer");
  const accepted = await env.send({
    requestId: "decide-cancel-2",
    command: "orgasmController.decide",
    payload: { requestId: acceptedReq.result.requestId, decision: "accept" }
  });
  assert.equal(accepted.status, "ok");
  assert.equal(accepted.result.status, "completed");
  assert.equal(prepareCount(), 1);
  const approvedNotice = env.document.getElementById("pc-orgasm-notice");
  assert.ok(approvedNotice);
  assert.match(approvedNotice.textContent, /approved/i);

  // Puppeteer denial is visibly reported too.
  env.player.ArousalSettings.OrgasmTimer = 0;
  const deniedReq = await env.send({
    requestId: "force-cancel-3",
    command: "orgasmController.force",
    payload: { operationId: "op-cancel-3" }
  });
  env.clickPopupButton("Ask Puppeteer");
  const denied = await env.send({
    requestId: "decide-cancel-3",
    command: "orgasmController.decide",
    payload: { requestId: deniedReq.result.requestId, decision: "deny" }
  });
  assert.equal(denied.status, "ok");
  assert.equal(denied.result.status, "denied");
  const deniedNotice = env.document.getElementById("pc-orgasm-notice");
  assert.ok(deniedNotice);
  assert.match(deniedNotice.textContent, /denied/i);
  assert.equal(prepareCount(), 1);
  env.stop();
});

test("pausing or stopping the automatic timer cancels a pending timer-sourced request", async () => {
  const env = createEnv();
  const prepareCount = () => env.gameCalls.filter(call => call.name === "ActivityOrgasmPrepare").length;
  const running = {
    lockEnabled: false,
    permissionMode: "ask-puppet",
    timer: { enabled: true, intervalMs: 1000, status: "running" }
  };
  await setConfig(env, running, 1);
  env.clock.tick(1000);
  const pending = env.presence().pending;
  assert.ok(pending);
  assert.equal(pending.source, "timer");
  assert.ok(env.findPopupButton("Accept"));

  const paused = await setConfig(env, {
    lockEnabled: false,
    permissionMode: "ask-puppet",
    timer: { enabled: true, intervalMs: 1000, status: "paused" }
  }, 2);
  assert.equal(paused.status, "ok", JSON.stringify(paused.error));
  assert.equal(paused.result.pending, null);
  assert.equal(env.presence().lastResult.status, "cancelled");
  assert.equal(env.findPopupButton("Accept"), null, "pending popup closes when the timer pauses");
  env.clock.tick(5000);
  assert.equal(prepareCount(), 0, "no stale timer approval can execute after pause");

  // Resume, fire one pending request, then stop the timer.
  const resumed = await setConfig(env, running, 3);
  assert.equal(resumed.status, "ok");
  env.clock.tick(1000);
  assert.ok(env.presence().pending);
  assert.equal(env.presence().pending.source, "timer");
  const stopped = await setConfig(env, {
    lockEnabled: false,
    permissionMode: "ask-puppet",
    timer: { enabled: false, intervalMs: 1000, status: "stopped" }
  }, 4);
  assert.equal(stopped.status, "ok", JSON.stringify(stopped.error));
  assert.equal(stopped.result.pending, null);
  assert.equal(env.presence().lastResult.status, "cancelled");
  assert.equal(env.findPopupButton("Accept"), null);
  const lateDecision = await env.send({
    requestId: "decide-stopped-timer",
    command: "orgasmController.decide",
    payload: { requestId: pending.requestId, decision: "accept" }
  });
  assert.equal(lateDecision.status, "error");
  assert.equal(lateDecision.error.code, "STALE_REQUEST");
  env.clock.tick(5000);
  assert.equal(prepareCount(), 0, "stopping the timer prevents approval from executing");
  env.stop();
});

test("operation dedupe is cleared on clear and scoped to the current relationship", async () => {
  const env = createEnv();
  const prepareCount = () => env.gameCalls.filter(call => call.name === "ActivityOrgasmPrepare").length;
  await setConfig(env, configWith({ permissionMode: "none" }), 1);
  const first = await env.send({
    requestId: "force-dedupe-1",
    command: "orgasmController.force",
    payload: { operationId: "op-reuse-1" }
  });
  assert.equal(first.result.status, "completed");
  assert.equal(prepareCount(), 1);

  // New relationship bond ID: the old operation ID must execute again.
  env.player.ArousalSettings.OrgasmTimer = 0;
  const rel = env.store.getRelationshipRecord();
  rel.parent.bondId = "bond:orgasm-new";
  env.store.saveRelationshipRecord(rel);
  const second = await env.send({
    requestId: "force-dedupe-2",
    command: "orgasmController.force",
    payload: { operationId: "op-reuse-1" }
  });
  assert.equal(second.status, "ok", JSON.stringify(second.error));
  assert.equal(second.result.status, "completed");
  assert.notEqual(second.result.duplicate, true);
  assert.equal(prepareCount(), 2, "another tether cannot reuse the old cached result");

  // Clear resets dedupe memory; the same operation ID executes again after clear.
  env.player.ArousalSettings.OrgasmTimer = 0;
  const cleared = await env.send({
    requestId: "clear-dedupe",
    command: "orgasmController.clear",
    payload: {},
    controlRevision: 2,
    operationId: "op-clear-dedupe"
  });
  assert.equal(cleared.status, "ok");
  await setConfig(env, configWith({ permissionMode: "none" }), 3);
  const third = await env.send({
    requestId: "force-dedupe-3",
    command: "orgasmController.force",
    payload: { operationId: "op-reuse-1" }
  });
  assert.equal(third.status, "ok");
  assert.equal(third.result.status, "completed");
  assert.notEqual(third.result.duplicate, true);
  assert.equal(prepareCount(), 3);
  env.stop();
});

test("Puppet-side orgasm popup offsets below a visible tether popup", async () => {
  const env = createEnv();
  const tether = env.document.createElement("div");
  tether.id = "pc-tether-popup";
  tether.hidden = false;
  env.document.body.appendChild(tether);
  await setConfig(env, configWith({ permissionMode: "ask-puppet" }), 1);
  const request = await env.send({
    requestId: "force-stack-1",
    command: "orgasmController.force",
    payload: { operationId: "op-stack-1" }
  });
  assert.equal(request.result.status, "pending-approval");
  const popup = env.document.getElementById("pc-orgasm-popup");
  assert.ok(popup);
  assert.match(popup.style.cssText, /calc\(50% \+ 180px\)/);
  env.stop();
});
