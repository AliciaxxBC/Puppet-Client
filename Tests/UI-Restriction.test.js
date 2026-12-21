"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const panelSource = fs.readFileSync(path.join(root, "UI/Tethering-Panel.js"), "utf8");
const coreSource = fs.readFileSync(path.join(root, "Core/Puppeteer-Core.js"), "utf8");

function plain(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function collect(node, output = []) {
  output.push(node);
  for (const child of node.children || []) collect(child, output);
  return output;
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
    this.dataset = {};
    this.style = {};
    this.tabIndex = 0;
    this.offsetWidth = 0;
    this.offsetHeight = 0;
    const self = this;
    this.classList = {
      toggle(name, value) {
        const set = new Set(String(self.className || "").split(" ").filter(Boolean));
        if (value === undefined ? !set.has(name) : value) set.add(name);
        else set.delete(name);
        self.className = [...set].join(" ");
      },
      add(name) {
        const set = new Set(String(self.className || "").split(" ").filter(Boolean));
        set.add(name);
        self.className = [...set].join(" ");
      },
      remove(name) {
        const set = new Set(String(self.className || "").split(" ").filter(Boolean));
        set.delete(name);
        self.className = [...set].join(" ");
      }
    };
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name]; }
  addEventListener(type, handler) { (this.listeners[type] ||= []).push(handler); }
  removeEventListener(type, handler) {
    const list = this.listeners[type];
    if (list) this.listeners[type] = list.filter(item => item !== handler);
  }
  dispatch(type, event = {}) {
    for (const handler of [...(this.listeners[type] || [])]) {
      handler({ target: this, preventDefault() {}, ...event });
    }
  }
  click() { if (!this.disabled) this.dispatch("click"); }
  append(...nodes) { for (const node of nodes) this.appendChild(node); }
  appendChild(node) {
    if (node.parent) node.remove();
    node.parent = this;
    this.children.push(node);
    return node;
  }
  replaceChildren(...nodes) {
    for (const child of [...this.children]) child.parent = null;
    this.children = [];
    for (const node of nodes) this.appendChild(node);
  }
  remove() {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter(item => item !== this);
    this.parent = null;
  }
  focus() {}
  get firstChild() { return this.children[0] || null; }
  get lastChild() { return this.children[this.children.length - 1] || null; }
  closest() { return null; }
  setPointerCapture() {}
  getBoundingClientRect() { return { left: 0, top: 0 }; }
}

function createTetheringHarness() {
  const clock = { now: 1_000_000 };
  let timerId = 0;
  const timers = new Map();
  function setTimeoutFn(fn, delay) {
    const id = ++timerId;
    timers.set(id, { at: clock.now + Math.max(0, Number(delay) || 0), fn });
    return id;
  }
  function setIntervalFn(fn, delay) {
    const id = ++timerId;
    const step = Math.max(1, Number(delay) || 1);
    timers.set(id, { at: clock.now + step, fn, repeat: step });
    return id;
  }
  function clearTimerFn(id) { timers.delete(id); }

  const head = new FakeElement("head");
  const body = new FakeElement("body");
  const document = {
    head, body, documentElement: head,
    createElement(tag) { return new FakeElement(tag); }
  };
  const workspace = new FakeElement("section");
  let feature = null;
  const statuses = [];
  const window = {
    console,
    document,
    Player: { MemberNumber: 1, Name: "Me", Nickname: "Me" },
    ChatRoomCharacter: [
      { MemberNumber: 2, Name: "Alice", Nickname: "Alice" },
      { MemberNumber: 3, Name: "Bob", Nickname: "Bob" }
    ],
    PuppetClientPuppeteer: {
      registerFeature(definition) {
        feature = definition;
        return () => { feature = null; };
      },
      selectParticipantAndOpen() { return true; },
      getSelectedParticipant() { return null; },
      onSelectionChange() { return () => {}; },
      getParticipants() { return [{ id: "3", bonded: true }]; }
    }
  };
  const context = vm.createContext({
    window, document, console,
    setTimeout: setTimeoutFn, clearTimeout: clearTimerFn,
    setInterval: setIntervalFn, clearInterval: clearTimerFn,
    Date: { now: () => clock.now }, Math
  });
  vm.runInContext(panelSource, context, { filename: "UI/Tethering-Panel.js" });

  function buttons(label, scope = workspace) {
    return collect(scope).filter(node =>
      node.tagName === "BUTTON" && (label === undefined || node.textContent === label)
    );
  }
  function button(label, scope = workspace) {
    const found = buttons(label, scope);
    assert.ok(found.length > 0, "button not found: " + label);
    return found[0];
  }
  function allTexts(scope = workspace) {
    return collect(scope).map(node => node.textContent).filter(Boolean);
  }
  function mount(session) {
    window.PuppetBondSession = session;
    const featureApi = { setStatus(message) { statuses.push(String(message)); } };
    const unmount = feature.mount(featureApi, workspace);
    return { unmount, featureApi };
  }
  return {
    window, document, workspace, mount, buttons, button, allTexts, statuses
  };
}

function createFakeSession(options = {}) {
  let snapshot = plain(options.snapshot);
  let world = plain(options.world || { accounts: {} });
  const actions = [];
  const listeners = new Set();
  const api = {
    memberNumber: options.memberNumber || "1",
    subscribeChanges(handler) {
      listeners.add(handler);
      return () => listeners.delete(handler);
    },
    emit(next, nextWorld) {
      if (next) snapshot = plain(next);
      if (nextWorld !== undefined) world = plain(nextWorld);
      for (const handler of [...listeners]) handler(api.getUiSnapshot());
    },
    getUiSnapshot() { return plain(snapshot); },
    getWorld() { return plain(world); },
    canBlockDom() { return { ok: true, code: "OK", message: "" }; },
    handleAction(action) {
      actions.push(plain(action));
      if (options.onAction) {
        const result = options.onAction(action, api);
        if (result !== undefined) return result;
      }
      return { ok: true, pending: true };
    }
  };
  return {
    api, actions, listeners,
    setWorld(next) { world = plain(next); }
  };
}

function baseSnapshot(recordOverrides = {}, overrides = {}) {
  return {
    record: {
      parent: null, children: [], blockedMembers: [], pendingTransaction: null,
      pendingTransactionId: null, allowRequests: true, blocked: false,
      domBlocked: null, seal: null, allowControlRestriction: false,
      restrictionPermissionRevision: 0, controlRestriction: null,
      restrictionRevision: 0, lastRestrictionOperationId: null,
      ...recordOverrides
    },
    verifiedRecord: null,
    verifiedPeers: [],
    notice: null,
    domBlocked: false,
    requestsAllowed: true,
    pendingOutgoing: [],
    syncingPeers: [],
    names: {},
    journal: [],
    journalHealth: { count: 0, softLimit: 80, healthy: true },
    restrictionPermission: false,
    restrictionActive: false,
    restriction: null,
    restrictionState: "permission-disabled",
    restrictionError: null,
    restrictionPeers: {},
    ...overrides
  };
}

test("Puppet permission toggle sits beside Safeword and sends explicit ON/OFF permission", () => {
  const env = createTetheringHarness();
  const session = createFakeSession({
    snapshot: baseSnapshot({
      parent: { memberNumber: "2", name: "Alice", bondId: "bond:one" }
    }, { restrictionState: "permission-disabled" })
  });
  const mounted = env.mount(session.api);
  const safety = collect(env.workspace).find(node =>
    node.tagName === "SECTION" && collect(node).some(child => child.textContent === "Safety")
  );
  assert.ok(safety, "Safety section exists");
  const safeword = env.button("Safeword", safety);
  const safewordBlockToggle = collect(safety).find(node =>
    node.id === "pc-tether-safeword-block-permission");
  assert.ok(safewordBlockToggle, "Safeword-block permission toggle exists beside Safeword");
  assert.equal(safewordBlockToggle.textContent, "Allow Puppeteer to block Safeword");
  const toggle = collect(safety).find(node => node.id === "pc-tether-restriction-permission");
  assert.ok(toggle, "permission toggle exists beside Safeword");
  const actionRow = safeword.parent;
  assert.equal(toggle.parent.parent, actionRow, "toggle and Safeword share the Safety action row");
  assert.equal(actionRow.children.indexOf(safewordBlockToggle.parent),
    actionRow.children.indexOf(safeword) + 1,
    "Safeword-block permission toggle sits immediately after Safeword");
  assert.equal(actionRow.children.indexOf(toggle.parent),
    actionRow.children.indexOf(safewordBlockToggle.parent) + 1,
    "control-restriction permission toggle remains directly beside the Safeword-block toggle");
  assert.equal(toggle.textContent, "Allow Puppeteer to restrict controls");
  assert.equal(toggle.getAttribute("aria-pressed"), "false");
  assert.equal(toggle.disabled, false);
  assert.ok(env.allTexts(safety).includes("OFF"));
  toggle.click();
  assert.deepEqual(session.actions.at(-1), { type: "restrictionPermission", enabled: true });

  // Pending confirmation state is visible and still not locked.
  session.api.emit(baseSnapshot({
    parent: { memberNumber: "2", name: "Alice", bondId: "bond:one" },
    allowControlRestriction: true
  }, { restrictionPermission: true, restrictionState: "permission-pending" }));
  let nextToggle = env.button("Allow Puppeteer to restrict controls");
  assert.equal(nextToggle.getAttribute("aria-pressed"), "true");
  assert.equal(nextToggle.disabled, false);
  assert.ok(env.allTexts().join(" | ").includes("Pending confirmation"));
  assert.ok(env.allTexts().some(text => text.includes("Waiting for your Puppeteer to confirm")));

  // Permission enabled: ON, interactive.
  session.api.emit(baseSnapshot({
    parent: { memberNumber: "2", name: "Alice", bondId: "bond:one" },
    allowControlRestriction: true
  }, { restrictionPermission: true, restrictionState: "permission-enabled" }));
  nextToggle = env.button("Allow Puppeteer to restrict controls");
  assert.equal(nextToggle.getAttribute("aria-pressed"), "true");
  assert.equal(nextToggle.disabled, false);
  const before = session.actions.length;
  nextToggle.click();
  assert.equal(session.actions.length, before + 1);
  assert.deepEqual(session.actions.at(-1), { type: "restrictionPermission", enabled: false });
  mounted.unmount();
});

test("Puppet toggle locks visually while restrictions are active and unlocks after release", () => {
  const env = createTetheringHarness();
  const activeRestriction = {
    active: true, by: "2", bondId: "bond:one",
    operationId: "cr-2-1-op", permissionRevision: 1, startedAt: 10
  };
  const session = createFakeSession({
    snapshot: baseSnapshot({
      parent: { memberNumber: "2", name: "Alice", bondId: "bond:one" },
      allowControlRestriction: true,
      controlRestriction: activeRestriction
    }, { restrictionPermission: true, restrictionActive: true, restrictionState: "restriction-active" })
  });
  const mounted = env.mount(session.api);
  const toggle = env.button("Allow Puppeteer to restrict controls");
  assert.equal(toggle.disabled, true, "locked while active");
  assert.equal(toggle.getAttribute("aria-pressed"), "true", "visibly ON while locked");
  assert.match(toggle.className, /\blocked\b/);
  assert.match(toggle.title, /Restrictions are currently active/);
  assert.match(toggle.title, /release them before/);
  assert.ok(env.allTexts().includes("ON"));
  assert.ok(env.allTexts().includes("Locked"));
  assert.ok(env.allTexts().some(text =>
    text.includes("Restrictions are active") && text.includes("Safeword has its own separate permission")));
  const safeword = env.button("Safeword");
  assert.equal(safeword.disabled, false, "Ordinary control restrictions do not block the Safeword button");
  const before = session.actions.length;
  toggle.click();
  assert.equal(session.actions.length, before, "locked toggle cannot send revoke");
  safeword.click();
  assert.deepEqual(session.actions.at(-1), { type: "safeword" });

  // Puppeteer releases: toggle becomes interactive again and the Puppet can revoke.
  session.api.emit(baseSnapshot({
    parent: { memberNumber: "2", name: "Alice", bondId: "bond:one" },
    allowControlRestriction: true,
    controlRestriction: null
  }, { restrictionPermission: true, restrictionActive: false, restrictionState: "permission-enabled" }));
  const released = env.button("Allow Puppeteer to restrict controls");
  assert.equal(released.disabled, false);
  assert.doesNotMatch(released.className, /\blocked\b/);
  assert.equal(released.getAttribute("aria-pressed"), "true");
  released.click();
  assert.deepEqual(session.actions.at(-1), { type: "restrictionPermission", enabled: false });
  mounted.unmount();
});

test("Dom Client blocked view keeps Safeword and permission toggle while still locked when restricted", () => {
  const env = createTetheringHarness();
  const session = createFakeSession({
    snapshot: baseSnapshot({
      parent: { memberNumber: "2", name: "Alice", bondId: "bond:one" },
      domBlocked: { by: "2", at: 10 },
      allowControlRestriction: true,
      controlRestriction: {
        active: true, by: "2", bondId: "bond:one",
        operationId: "cr-2-1-dom", permissionRevision: 1, startedAt: 10
      }
    }, {
      domBlocked: true, restrictionPermission: true,
      restrictionActive: true, restrictionState: "restriction-active"
    })
  });
  const mounted = env.mount(session.api);
  const safeword = env.button("Safeword");
  assert.equal(safeword.disabled, false);
  const toggle = env.button("Allow Puppeteer to restrict controls");
  assert.equal(toggle.disabled, true);
  assert.match(toggle.className, /\blocked\b/);
  assert.equal(env.buttons("Transfer Control").length, 0);
  safeword.click();
  assert.deepEqual(session.actions.at(-1), { type: "safeword" });
  mounted.unmount();
});

test("Puppeteer Restrict Puppet Controls toggle follows permission, pending, active, release and failure states", () => {
  const env = createTetheringHarness();
  const worldWith = (peerOverrides = {}) => ({
    accounts: {
      "3": {
        memberNumber: "3", parent: { memberNumber: "1", bondId: "bond:13" },
        children: [], domBlocked: null, allowControlRestriction: false,
        restrictionPermissionRevision: 0, controlRestriction: null,
        restrictionRevision: 0, lastRestrictionOperationId: null,
        ...peerOverrides
      }
    }
  });
  const session = createFakeSession({
    snapshot: baseSnapshot({
      children: [{ memberNumber: "3", name: "Bob" }]
    }, {
      verifiedPeers: ["1", "3"],
      restrictionPeers: { "3": { state: "permission-disabled", pending: false, error: null, allowed: false, active: false } }
    }),
    world: worldWith()
  });
  const mounted = env.mount(session.api);
  let button = env.button("Restrict Puppet Controls");
  assert.equal(button.id, "pc-tether-restrict-3");
  assert.equal(button.disabled, true, "unavailable without permission");
  assert.ok(env.allTexts().some(text => text.includes("has not allowed control restrictions")));
  assert.ok(env.buttons("Transfer Control").length > 0, "Transfer Control remains in the same row");

  // Permission granted and confirmed: toggle becomes available.
  session.api.emit(baseSnapshot({
    children: [{ memberNumber: "3", name: "Bob" }]
  }, {
    verifiedPeers: ["1", "3"],
    restrictionPeers: { "3": { state: "permission-enabled", pending: false, error: null, allowed: true, active: false } }
  }), worldWith({ allowControlRestriction: true, restrictionPermissionRevision: 1 }));
  button = env.button("Restrict Puppet Controls");
  assert.equal(button.disabled, false);
  assert.equal(button.getAttribute("aria-pressed"), "false");
  assert.ok(env.allTexts().some(text => text.includes("This Puppet allows control restrictions")));
  const before = session.actions.length;
  button.click();
  assert.equal(session.actions.length, before + 1);
  assert.deepEqual(session.actions.at(-1), {
    type: "restrictPuppetControls", puppetMemberNumber: 3, enabled: true
  });
  assert.ok(env.allTexts().some(text => text.includes("Waiting for Bob")));
  assert.ok(!env.allTexts().some(text => text.includes("Controls restricted by you")),
    "no confirmed state is claimed before acknowledgement");

  // Pending: disabled and honest waiting text.
  session.api.emit(baseSnapshot({
    children: [{ memberNumber: "3", name: "Bob" }]
  }, {
    verifiedPeers: ["1", "3"],
    restrictionPeers: { "3": { state: "restriction-pending", pending: true, error: null, allowed: true, active: false } }
  }), worldWith({ allowControlRestriction: true, restrictionPermissionRevision: 1 }));
  button = env.button("Restrict Puppet Controls");
  assert.equal(button.disabled, true);
  assert.ok(env.allTexts().some(text => text.includes("Waiting for the Puppet to confirm")));

  // Confirmed active: pressed, release request available.
  session.api.emit(baseSnapshot({
    children: [{ memberNumber: "3", name: "Bob" }]
  }, {
    verifiedPeers: ["1", "3"],
    restrictionPeers: { "3": { state: "restriction-active", pending: false, error: null, allowed: true, active: true } }
  }), worldWith({
    allowControlRestriction: true, restrictionPermissionRevision: 1, restrictionRevision: 1,
    controlRestriction: {
      active: true, by: "1", bondId: "bond:13",
      operationId: "cr-1-3-op1", permissionRevision: 1, startedAt: 20
    }
  }));
  button = env.button("Restrict Puppet Controls");
  assert.equal(button.disabled, false);
  assert.equal(button.getAttribute("aria-pressed"), "true");
  assert.ok(env.allTexts().some(text => text.includes("Controls restricted by you")));
  assert.ok(env.allTexts().some(text => text.includes("Safeword is controlled by its own separate permission")));
  button.click();
  assert.deepEqual(session.actions.at(-1), {
    type: "restrictPuppetControls", puppetMemberNumber: 3, enabled: false
  });

  // Releasing pending state.
  session.api.emit(baseSnapshot({
    children: [{ memberNumber: "3", name: "Bob" }]
  }, {
    verifiedPeers: ["1", "3"],
    restrictionPeers: { "3": { state: "restriction-releasing", pending: true, error: null, allowed: true, active: true } }
  }), worldWith({
    allowControlRestriction: true, restrictionPermissionRevision: 1, restrictionRevision: 1,
    controlRestriction: {
      active: true, by: "1", bondId: "bond:13",
      operationId: "cr-1-3-op1", permissionRevision: 1, startedAt: 20
    }
  }));
  button = env.button("Restrict Puppet Controls");
  assert.equal(button.disabled, true);
  assert.ok(env.allTexts().some(text => text.includes("Waiting for the Puppet to confirm release")));

  // Failed activation: error shown and retry available.
  session.api.emit(baseSnapshot({
    children: [{ memberNumber: "3", name: "Bob" }]
  }, {
    verifiedPeers: ["1", "3"],
    restrictionPeers: {
      "3": {
        state: "restriction-failed", pending: false,
        error: "The Puppet rejected the restriction request.", allowed: true, active: false
      }
    }
  }), worldWith({ allowControlRestriction: true, restrictionPermissionRevision: 1 }));
  button = env.button("Restrict Puppet Controls");
  assert.equal(button.disabled, false, "retry remains possible after failure");
  assert.ok(env.allTexts().some(text => text.includes("Restriction failed: The Puppet rejected")));

  // Disconnected: disabled.
  session.api.emit(baseSnapshot({
    children: [{ memberNumber: "3", name: "Bob" }]
  }, {
    verifiedPeers: [],
    peerConnections: { "3": { state: "unavailable", lastSeenAt: 0 } },
    restrictionPeers: { "3": { state: "disconnected", pending: false, error: null, allowed: true, active: false } }
  }), worldWith({ allowControlRestriction: true }));
  button = env.button("Restrict Puppet Controls");
  assert.equal(button.disabled, true);
  mounted.unmount();
});

function createCoreHarness() {
  const head = new FakeElement("head");
  const body = new FakeElement("body");
  function walk(node, output = []) {
    output.push(node);
    for (const child of node.children || []) walk(child, output);
    return output;
  }
  function matchesSelector(node, selector) {
    if (selector === "button[data-feature]") {
      return node.tagName === "BUTTON" && node.dataset && node.dataset.feature !== undefined;
    }
    if (selector.startsWith("[data-")) {
      const key = selector.slice(1, -1).replace(/^data-/, "");
      return !!node.dataset && node.dataset[key] !== undefined;
    }
    if (selector.startsWith("#")) return node.id === selector.slice(1);
    if (selector.startsWith(".")) {
      return String(node.className || "").split(" ").includes(selector.slice(1));
    }
    if (selector === "[aria-label='Dashboard']" || selector.startsWith("[aria-label=")) {
      const expected = selector.slice("[aria-label='".length, -2);
      return node.attributes && node.attributes["aria-label"] === expected;
    }
    return node.tagName === selector.toUpperCase();
  }
  const document = {
    head, body, documentElement: head,
    createElement(tag) { return new FakeElement(tag); },
    getElementById(id) { return walk(body).concat(walk(head)).find(node => node.id === id) || null; }
  };
  FakeElement.prototype.querySelectorAll = function (selector) {
    return walk(this).filter(node => node !== this && matchesSelector(node, selector));
  };
  FakeElement.prototype.querySelector = function (selector) {
    return walk(this).find(node => node !== this && matchesSelector(node, selector)) || null;
  };
  const window = {
    console,
    document,
    localStorage: { getItem: () => null, setItem() {} },
    Player: { MemberNumber: "1" },
    innerWidth: 1200,
    innerHeight: 800,
    setTimeout,
    clearTimeout,
    Date,
    Math,
    PuppetClientPuppeteer: { placeholder: true }
  };
  const context = vm.createContext({
    window, document, console, setTimeout, clearTimeout, Date, Math,
    innerWidth: 1200, innerHeight: 800
  });
  vm.runInContext(coreSource, context, { filename: "Core/Puppeteer-Core.js" });
  return { window, document, body, context };
}

test("core restriction state shows a warning banner, blocks ordinary control commands and keeps Tethering available", () => {
  const env = createCoreHarness();
  const core = env.window.PuppetClientPuppeteerCore.create({ id: "1" });
  let tetherMounts = 0;
  core.registerFeature({ id: "tethering", title: "Tethering", mount() { tetherMounts += 1; } });
  core.registerFeature({ id: "control", title: "Control", mount() {} });
  assert.equal(tetherMounts, 1, "Tethering stays registered");
  const banner = env.body.querySelector("#pc-restriction-notice");
  assert.ok(banner, "restriction banner exists in the panel");
  assert.equal(banner.hidden, true);
  assert.match(banner.textContent, /Safeword is controlled separately in Tethering/);
  assert.equal(core.isControlsRestricted(), false);

  assert.equal(core.setControlsRestricted(true), true, "state change is reported");
  assert.equal(core.isControlsRestricted(), true);
  assert.equal(banner.hidden, false, "banner becomes visible");
  assert.throws(() => core.sendCommand("luck.set", { enabled: true }, "2"),
    /restricted your controls/i);
  assert.equal(core.getFeatureIds().includes("tethering"), true, "Tethering feature remains installed");
  const tetherNav = env.body.querySelectorAll("button[data-feature]")
    .find(node => node.dataset.feature === "tethering");
  assert.equal(tetherNav.hidden, false, "Tethering tab remains reachable");
  assert.equal(core.selectParticipantAndOpen("2", "tethering"), false,
    "ineligible participant is rejected normally");
  core.setControlsRestricted(true);
  assert.equal(core.setControlsRestricted(false), true);
  assert.equal(banner.hidden, true, "banner hides after release");
  assert.equal(core.isControlsRestricted(), false);
  assert.throws(() => core.sendCommand("luck.set", { enabled: true }, "2"),
    error => !/restricted your controls/i.test(error.message),
    "ordinary control gating is lifted after release");

  // Account switch resets restriction state without stale UI.
  core.setControlsRestricted(true);
  assert.equal(banner.hidden, false);
  core.setIdentity("2");
  assert.equal(core.isControlsRestricted(), false);
  assert.equal(banner.hidden, true);
  core.stop();
  assert.equal(env.document.getElementById("pc-restriction-notice"), null,
    "banner is removed with the panel");
});
