"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const panelSource = fs.readFileSync(path.join(root, "UI/Tethering-Panel.js"), "utf8");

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
      getParticipants() { return [{ id: "2", bonded: true }, { id: "3", bonded: true }]; }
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
  return { window, document, workspace, mount, buttons, button, allTexts, statuses };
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
  return { api, actions, listeners };
}

function baseSnapshot(recordOverrides = {}, overrides = {}) {
  return {
    record: {
      parent: null, children: [], blockedMembers: [], pendingTransaction: null,
      pendingTransactionId: null, allowRequests: true, blocked: false,
      domBlocked: null, seal: null, allowControlRestriction: false,
      restrictionPermissionRevision: 0, controlRestriction: null,
      restrictionRevision: 0, lastRestrictionOperationId: null,
      allowSafewordBlock: false, safewordBlockPermissionRevision: 0,
      safewordBlock: null, safewordBlockRevision: 0,
      lastSafewordBlockOperationId: null,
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
    safewordBlockPermission: false,
    safewordBlockActive: false,
    safewordBlock: null,
    safewordBlockState: "permission-disabled",
    safewordBlockError: null,
    safewordBlockPeers: {},
    ...overrides
  };
}

test("Puppet sees the exact Safeword-block permission toggle immediately after Safeword and can change it", () => {
  const env = createTetheringHarness();
  const session = createFakeSession({
    snapshot: baseSnapshot({
      parent: { memberNumber: "2", name: "Alice", bondId: "bond:one" }
    }, { safewordBlockState: "permission-disabled" })
  });
  const mounted = env.mount(session.api);
  const safety = collect(env.workspace).find(node =>
    node.tagName === "SECTION" && collect(node).some(child => child.textContent === "Safety")
  );
  assert.ok(safety, "Safety section exists");
  const safeword = env.button("Safeword", safety);
  const blockToggle = collect(safety).find(node =>
    node.id === "pc-tether-safeword-block-permission");
  assert.ok(blockToggle, "Safeword-block permission toggle exists");
  assert.equal(blockToggle.textContent, "Allow Puppeteer to block Safeword");
  assert.equal(blockToggle.getAttribute("role"), "switch");
  assert.equal(blockToggle.getAttribute("aria-pressed"), "false");
  assert.equal(blockToggle.getAttribute("aria-checked"), "false");
  assert.equal(blockToggle.disabled, false);
  assert.equal(safeword.parent.children.indexOf(blockToggle.parent),
    safeword.parent.children.indexOf(safeword) + 1,
    "Safeword-block permission toggle sits immediately after Safeword");
  assert.ok(env.allTexts(safety).includes("OFF"));
  assert.equal(safeword.disabled, false);
  blockToggle.click();
  assert.deepEqual(session.actions.at(-1), { type: "safewordBlockPermission", enabled: true });

  // Pending confirmation is visible and the toggle remains interactive.
  session.api.emit(baseSnapshot({
    parent: { memberNumber: "2", name: "Alice", bondId: "bond:one" },
    allowSafewordBlock: true
  }, {
    safewordBlockPermission: true,
    safewordBlockState: "permission-pending"
  }));
  let nextToggle = env.button("Allow Puppeteer to block Safeword");
  assert.equal(nextToggle.getAttribute("aria-pressed"), "true");
  assert.equal(nextToggle.disabled, false);
  assert.ok(env.allTexts().join(" | ").includes("Pending confirmation"));
  assert.ok(env.allTexts().some(text =>
    text.includes("Waiting for your Puppeteer to confirm the Safeword block permission")));

  // Confirmed ON: the Puppet can revoke while no block is active.
  session.api.emit(baseSnapshot({
    parent: { memberNumber: "2", name: "Alice", bondId: "bond:one" },
    allowSafewordBlock: true
  }, {
    safewordBlockPermission: true,
    safewordBlockState: "permission-enabled"
  }));
  nextToggle = env.button("Allow Puppeteer to block Safeword");
  assert.equal(nextToggle.getAttribute("aria-pressed"), "true");
  assert.equal(nextToggle.disabled, false);
  const before = session.actions.length;
  nextToggle.click();
  assert.equal(session.actions.length, before + 1);
  assert.deepEqual(session.actions.at(-1), { type: "safewordBlockPermission", enabled: false });
  mounted.unmount();
});

test("Active Safeword block greys out and disables Safeword plus the Puppet permission toggle, then unlocks on release", () => {
  const env = createTetheringHarness();
  const activeBlock = {
    active: true, by: "2", bondId: "bond:one",
    operationId: "sb-2-1-op", permissionRevision: 1, startedAt: 10
  };
  const session = createFakeSession({
    snapshot: baseSnapshot({
      parent: { memberNumber: "2", name: "Alice", bondId: "bond:one" },
      allowSafewordBlock: true,
      safewordBlock: activeBlock
    }, {
      safewordBlockPermission: true,
      safewordBlockActive: true,
      safewordBlock: activeBlock,
      safewordBlockState: "block-active"
    })
  });
  const mounted = env.mount(session.api);
  const safeword = env.button("Safeword");
  assert.equal(safeword.disabled, true, "Safeword button is disabled while blocked");
  assert.match(safeword.className, /\bpc-tether-safeword-block\b/);
  assert.match(safeword.title, /has your Safeword button blocked/);
  assert.match(safeword.title, /emergency release path stays intact/i);
  const toggle = env.button("Allow Puppeteer to block Safeword");
  assert.equal(toggle.disabled, true, "permission toggle is locked while block is active");
  assert.equal(toggle.getAttribute("aria-pressed"), "true", "locked toggle stays visibly ON");
  assert.match(toggle.className, /\blocked\b/);
  assert.match(toggle.title, /Safeword button blocked/);
  assert.match(toggle.title, /release the block before/);
  assert.ok(env.allTexts().includes("ON"));
  assert.ok(env.allTexts().includes("Locked"));
  assert.ok(env.allTexts().some(text =>
    text.includes("underlying emergency release mechanism remains intact")));
  const before = session.actions.length;
  safeword.click();
  toggle.click();
  assert.equal(session.actions.length, before, "blocked Safeword and locked toggle send no actions");

  // A failed release keeps the active state and shows the error instead of hiding it.
  session.api.emit(baseSnapshot({
    parent: { memberNumber: "2", name: "Alice", bondId: "bond:one" },
    allowSafewordBlock: true,
    safewordBlock: activeBlock
  }, {
    safewordBlockPermission: true,
    safewordBlockActive: true,
    safewordBlock: activeBlock,
    safewordBlockState: "block-active",
    safewordBlockError: "The Safeword block change could not be saved."
  }));
  assert.ok(env.allTexts().some(text =>
    text.includes("Safeword block change failed: The Safeword block change could not be saved.")));

  // Releasing the block unlocks both controls; the permission remains ON until revoked.
  session.api.emit(baseSnapshot({
    parent: { memberNumber: "2", name: "Alice", bondId: "bond:one" },
    allowSafewordBlock: true,
    safewordBlock: null
  }, {
    safewordBlockPermission: true,
    safewordBlockActive: false,
    safewordBlockState: "permission-enabled"
  }));
  const unlockedSafeword = env.button("Safeword");
  assert.equal(unlockedSafeword.disabled, false);
  assert.doesNotMatch(unlockedSafeword.className, /\bpc-tether-safeword-block\b/);
  const unlockedToggle = env.button("Allow Puppeteer to block Safeword");
  assert.equal(unlockedToggle.disabled, false);
  assert.doesNotMatch(unlockedToggle.className, /\blocked\b/);
  assert.equal(unlockedToggle.getAttribute("aria-pressed"), "true");
  unlockedSafeword.click();
  assert.deepEqual(session.actions.at(-1), { type: "safeword" });
  unlockedToggle.click();
  assert.deepEqual(session.actions.at(-1), { type: "safewordBlockPermission", enabled: false });
  mounted.unmount();
});

test("Dom Client blocked view keeps Safeword-block safety state and permission control", () => {
  const env = createTetheringHarness();
  const activeBlock = {
    active: true, by: "2", bondId: "bond:one",
    operationId: "sb-dom-1", permissionRevision: 1, startedAt: 10
  };
  const session = createFakeSession({
    snapshot: baseSnapshot({
      parent: { memberNumber: "2", name: "Alice", bondId: "bond:one" },
      domBlocked: { by: "2", at: 10 },
      allowSafewordBlock: true,
      safewordBlock: activeBlock
    }, {
      domBlocked: true,
      safewordBlockPermission: true,
      safewordBlockActive: true,
      safewordBlock: activeBlock,
      safewordBlockState: "block-active"
    })
  });
  const mounted = env.mount(session.api);
  const safeword = env.button("Safeword");
  assert.equal(safeword.disabled, true);
  assert.match(safeword.className, /\bpc-tether-safeword-block\b/);
  const toggle = env.button("Allow Puppeteer to block Safeword");
  assert.equal(toggle.disabled, true);
  assert.match(toggle.className, /\blocked\b/);
  assert.equal(env.buttons("Transfer Control").length, 0);
  mounted.unmount();
});

test("Puppeteer Block Safeword toggle sits beside Transfer Control and follows permission, pending, active, release, failure and disconnect states", () => {
  const env = createTetheringHarness();
  const worldWith = (peerOverrides = {}) => ({
    accounts: {
      "3": {
        memberNumber: "3", parent: { memberNumber: "1", bondId: "bond:13" },
        children: [], domBlocked: null, allowControlRestriction: false,
        restrictionPermissionRevision: 0, controlRestriction: null,
        restrictionRevision: 0, lastRestrictionOperationId: null,
        allowSafewordBlock: false, safewordBlockPermissionRevision: 0,
        safewordBlock: null, safewordBlockRevision: 0,
        lastSafewordBlockOperationId: null,
        ...peerOverrides
      }
    }
  });
  const session = createFakeSession({
    snapshot: baseSnapshot({
      children: [{ memberNumber: "3", name: "Bob" }]
    }, {
      verifiedPeers: ["1", "3"],
      restrictionPeers: { "3": { state: "permission-disabled", pending: false, error: null, allowed: false, active: false } },
      safewordBlockPeers: {
        "3": { state: "permission-disabled", pending: false, error: null, allowed: false, active: false }
      }
    }),
    world: worldWith()
  });
  const mounted = env.mount(session.api);
  let button = env.button("Block Safeword");
  assert.equal(button.id, "pc-tether-block-safeword-3");
  assert.equal(button.disabled, true, "unavailable without explicit permission");
  assert.equal(button.getAttribute("aria-pressed"), "false");
  assert.match(button.title, /has not allowed you to block their Safeword button/);
  assert.ok(env.allTexts().some(text =>
    text.includes("has not allowed you to block their Safeword button")));
  const transfer = env.button("Transfer Control");
  assert.ok(transfer.parent, "Transfer Control remains in the same action row");
  assert.equal(transfer.parent.children.indexOf(button),
    transfer.parent.children.indexOf(transfer) - 1,
    "Block Safeword sits directly before Transfer Control");
  assert.ok(env.buttons("Restrict Puppet Controls").length > 0,
    "existing control restriction toggle remains available");

  // Permission granted and confirmed: toggle becomes available.
  session.api.emit(baseSnapshot({
    children: [{ memberNumber: "3", name: "Bob" }]
  }, {
    verifiedPeers: ["1", "3"],
    restrictionPeers: { "3": { state: "permission-disabled", pending: false, error: null, allowed: false, active: false } },
    safewordBlockPeers: {
      "3": { state: "permission-enabled", pending: false, error: null, allowed: true, active: false }
    }
  }), worldWith({ allowSafewordBlock: true, safewordBlockPermissionRevision: 1 }));
  button = env.button("Block Safeword");
  assert.equal(button.disabled, false);
  assert.equal(button.getAttribute("aria-pressed"), "false");
  assert.ok(env.allTexts().some(text =>
    text.includes("This Puppet allows you to block their Safeword button")));
  const before = session.actions.length;
  button.click();
  assert.equal(session.actions.length, before + 1);
  assert.deepEqual(session.actions.at(-1), {
    type: "blockPuppetSafeword", puppetMemberNumber: 3, enabled: true
  });
  assert.ok(env.allTexts().some(text =>
    text.includes("Waiting for Bob") && text.includes("apply and confirm")));
  assert.ok(!env.allTexts().some(text => text.includes("Safeword blocked by you")),
    "no confirmed active state is claimed before acknowledgement");

  // Pending activation: disabled and honest waiting text.
  session.api.emit(baseSnapshot({
    children: [{ memberNumber: "3", name: "Bob" }]
  }, {
    verifiedPeers: ["1", "3"],
    safewordBlockPeers: {
      "3": { state: "block-pending", pending: true, error: null, allowed: true, active: false }
    }
  }), worldWith({ allowSafewordBlock: true, safewordBlockPermissionRevision: 1 }));
  button = env.button("Block Safeword");
  assert.equal(button.disabled, true);
  assert.ok(env.allTexts().some(text =>
    text.includes("Waiting for the Puppet to confirm the Safeword block…")));

  // Confirmed active: pressed, release request available and note explains lock.
  session.api.emit(baseSnapshot({
    children: [{ memberNumber: "3", name: "Bob" }]
  }, {
    verifiedPeers: ["1", "3"],
    safewordBlockPeers: {
      "3": { state: "block-active", pending: false, error: null, allowed: true, active: true }
    }
  }), worldWith({
    allowSafewordBlock: true, safewordBlockPermissionRevision: 1,
    safewordBlockRevision: 1,
    safewordBlock: {
      active: true, by: "1", bondId: "bond:13",
      operationId: "sb-1-3-op1", permissionRevision: 1, startedAt: 20
    }
  }));
  button = env.button("Block Safeword");
  assert.equal(button.disabled, false);
  assert.equal(button.getAttribute("aria-pressed"), "true");
  assert.ok(env.allTexts().some(text =>
    text.includes("Safeword blocked by you") && text.includes("permission toggle is locked ON")));
  button.click();
  assert.deepEqual(session.actions.at(-1), {
    type: "blockPuppetSafeword", puppetMemberNumber: 3, enabled: false
  });

  // Failed release keeps the confirmed active state and shows the persistent error.
  session.api.emit(baseSnapshot({
    children: [{ memberNumber: "3", name: "Bob" }]
  }, {
    verifiedPeers: ["1", "3"],
    safewordBlockPeers: {
      "3": {
        state: "block-active", pending: false,
        error: "The Safeword block change could not be saved on the Puppet.",
        allowed: true, active: true
      }
    }
  }), worldWith({
    allowSafewordBlock: true, safewordBlockPermissionRevision: 1,
    safewordBlockRevision: 1,
    safewordBlock: {
      active: true, by: "1", bondId: "bond:13",
      operationId: "sb-1-3-op1", permissionRevision: 1, startedAt: 20
    }
  }));
  assert.ok(env.allTexts().some(text =>
    text.includes("Safeword block release failed: The Safeword block change could not be saved on the Puppet.")));

  // Releasing pending state.
  session.api.emit(baseSnapshot({
    children: [{ memberNumber: "3", name: "Bob" }]
  }, {
    verifiedPeers: ["1", "3"],
    safewordBlockPeers: {
      "3": { state: "block-releasing", pending: true, error: null, allowed: true, active: true }
    }
  }), worldWith({
    allowSafewordBlock: true, safewordBlockPermissionRevision: 1,
    safewordBlockRevision: 1,
    safewordBlock: {
      active: true, by: "1", bondId: "bond:13",
      operationId: "sb-1-3-op1", permissionRevision: 1, startedAt: 20
    }
  }));
  button = env.button("Block Safeword");
  assert.equal(button.disabled, true);
  assert.ok(env.allTexts().some(text =>
    text.includes("Waiting for the Puppet to confirm the Safeword block release…")));

  // Failure: error shown and retry is possible.
  session.api.emit(baseSnapshot({
    children: [{ memberNumber: "3", name: "Bob" }]
  }, {
    verifiedPeers: ["1", "3"],
    safewordBlockPeers: {
      "3": {
        state: "block-failed", pending: false,
        error: "The Puppet rejected the Safeword block request.", allowed: true, active: false
      }
    }
  }), worldWith({ allowSafewordBlock: true, safewordBlockPermissionRevision: 1 }));
  button = env.button("Block Safeword");
  assert.equal(button.disabled, false, "retry remains possible after failure");
  assert.ok(env.allTexts().some(text =>
    text.includes("Safeword block failed: The Puppet rejected")));

  // Disconnected: disabled.
  session.api.emit(baseSnapshot({
    children: [{ memberNumber: "3", name: "Bob" }]
  }, {
    verifiedPeers: [],
    peerConnections: { "3": { state: "unavailable", lastSeenAt: 0 } },
    safewordBlockPeers: {
      "3": { state: "disconnected", pending: false, error: null, allowed: true, active: false }
    }
  }), worldWith({ allowSafewordBlock: true }));
  button = env.button("Block Safeword");
  assert.equal(button.disabled, true);
  mounted.unmount();
});
