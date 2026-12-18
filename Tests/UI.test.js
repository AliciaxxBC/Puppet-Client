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

function createHarness() {
  const clock = { now: 1_000_000 };
  let timerId = 0;
  const timers = new Map();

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
    click() {
      if (this.disabled) return;
      this.dispatch("click");
    }
    append(...nodes) { for (const node of nodes) this.appendChild(node); }
    appendChild(node) {
      if (node.parent) node.remove();
      node.parent = this;
      this.children.push(node);
      return node;
    }
    replaceChildren(...nodes) {
      for (const child of [...this.children]) {
        child.parent = null;
      }
      this.children = [];
      for (const node of nodes) this.appendChild(node);
    }
    remove() {
      if (!this.parent) return;
      this.parent.children = this.parent.children.filter(item => item !== this);
      this.parent = null;
    }
    focus() {}
  }

  const head = new FakeElement("head");
  const body = new FakeElement("body");
  const document = {
    head,
    body,
    documentElement: head,
    createElement(tag) { return new FakeElement(tag); }
  };
  const workspace = new FakeElement("section");

  function setTimeoutFn(fn, delay) {
    const id = ++timerId;
    timers.set(id, { at: clock.now + Math.max(0, Number(delay) || 0), fn, repeat: null });
    return id;
  }
  function setIntervalFn(fn, delay) {
    const id = ++timerId;
    const step = Math.max(1, Number(delay) || 1);
    timers.set(id, { at: clock.now + step, fn, repeat: step, next: clock.now + step });
    return id;
  }
  function clearTimerFn(id) { timers.delete(id); }
  function advance(ms) {
    const target = clock.now + ms;
    while (true) {
      const due = [...timers.entries()]
        .filter(([, timer]) => timer.at <= target)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      const [id, timer] = due;
      clock.now = timer.at;
      if (timer.repeat) {
        timer.at = clock.now + timer.repeat;
        timer.fn();
      } else {
        timers.delete(id);
        timer.fn();
      }
    }
    clock.now = target;
  }

  let feature = null;
  const statuses = [];
  const window = {
    console,
    document,
    Player: { MemberNumber: 1, Name: "Me", Nickname: "Me" },
    ChatRoomCharacter: [
      { MemberNumber: 2, Name: "Alice", Nickname: "Alice" },
      { MemberNumber: 3, Name: "Bob", Nickname: "Bob" },
      { MemberNumber: 4, Name: "Cara", Nickname: "Cara" },
      { MemberNumber: 5, Name: "Dan", Nickname: "Dan" }
    ],
    PuppetClientPuppeteer: {
      registerFeature(definition) {
        feature = definition;
        return () => { feature = null; };
      },
      selectParticipant() { return true; },
      getParticipants() {
        return [{ id: "2", bonded: true }, { id: "3", bonded: true }, { id: "4", bonded: true }];
      }
    }
  };

  const context = vm.createContext({
    window,
    document,
    console,
    setTimeout: setTimeoutFn,
    clearTimeout: clearTimerFn,
    setInterval: setIntervalFn,
    clearInterval: clearTimerFn,
    Date: { now: () => clock.now },
    Math
  });
  vm.runInContext(panelSource, context, { filename: "UI/Tethering-Panel.js" });

  function buttons(label, scope = workspace) {
    return collect(scope).filter(node =>
      node.tagName === "BUTTON" && (label === undefined || node.textContent === label)
    );
  }
  function button(label) {
    const found = buttons(label);
    assert.ok(found.length > 0, "button not found: " + label);
    return found[0];
  }
  function allTexts(scope = workspace) {
    return collect(scope).map(node => node.textContent).filter(Boolean);
  }
  function mount(apiRef) {
    assert.ok(feature, "Tethering feature must register");
    const featureApi = {
      setStatus(message) { statuses.push(String(message)); },
      ...(apiRef || {})
    };
    const unmount = feature.mount(featureApi, workspace);
    return { unmount, featureApi };
  }
  function hasTimer() { return timers.size > 0; }

  return {
    window, document, workspace, clock, advance, buttons, button, allTexts,
    mount, hasTimer, statuses,
    get feature() { return feature; },
    tethering: window.PuppetClientTethering
  };
}

function createFakeSession(options = {}) {
  let snapshot = plain(options.snapshot || {
    record: {
      parent: null, children: [], blockedMembers: [], pendingTransaction: null,
      pendingTransactionId: null, allowRequests: true, blocked: false, domBlocked: null, seal: null
    },
    verifiedRecord: null, verifiedPeers: [], notice: null, domBlocked: false,
    requestsAllowed: true, pendingOutgoing: [], journal: []
  });
  const actions = [];
  const listeners = new Set();
  let world = plain(options.world || { accounts: {} });
  let reconcileCalls = 0;
  const api = {
    memberNumber: options.memberNumber || "1",
    subscribeChanges(handler) {
      listeners.add(handler);
      return () => listeners.delete(handler);
    },
    emit(next) {
      if (next) snapshot = plain(next);
      for (const handler of [...listeners]) handler(api.getUiSnapshot());
    },
    getUiSnapshot() { return plain(snapshot); },
    getWorld() { return plain(world); },
    canBlockDom(id) {
      return options.canBlockDom
        ? options.canBlockDom(String(id))
        : { ok: true, code: "OK", message: "" };
    },
    handleAction(action) {
      actions.push(plain(action));
      if (options.onAction) {
        const result = options.onAction(action, api);
        if (result !== undefined) return result;
      }
      return { ok: true };
    },
    reconcile() { reconcileCalls += 1; },
    getReconcileCalls: () => reconcileCalls
  };
  return { api, actions, listeners, setWorld(next) { world = plain(next); } };
}

test("Tethering tab registers inside the existing panel and renders status, Puppets and room selection", () => {
  const env = createHarness();
  const session = createFakeSession({
    snapshot: {
      record: {
        parent: { memberNumber: "2", name: "Alice" },
        children: [
          { memberNumber: "3", name: "Bob" },
          { memberNumber: "4", name: "Cara" }
        ],
        blockedMembers: [], pendingTransaction: null, pendingTransactionId: null,
        allowRequests: true, blocked: false, domBlocked: null, seal: null
      },
      verifiedPeers: ["2", "3"],
      verifiedRecord: null,
      notice: null,
      domBlocked: false,
      requestsAllowed: true,
      pendingOutgoing: [],
      journal: []
    },
    world: {
      accounts: {
        "3": { children: [], domBlocked: null },
        "4": { children: [{ memberNumber: "5", bondId: "bond:x" }], domBlocked: null }
      }
    },
    canBlockDom(id) {
      return id === "4"
        ? { ok: false, code: "TARGET_HAS_PUPPETS", message: "This Puppet controls one or more Puppets of their own." }
        : { ok: true, code: "OK", message: "" };
    }
  });
  env.window.PuppetBondSession = session.api;
  assert.equal(env.feature.id, "tethering");
  assert.equal(env.feature.title, "Tethering");
  const mounted = env.mount();
  const texts = env.allTexts();
  assert.ok(texts.includes("Tethering"));
  assert.ok(texts.includes("Tethered By"));
  assert.ok(texts.includes("Your Puppets"));
  assert.ok(texts.some(text => text.includes("Alice")));
  assert.ok(texts.some(text => text.includes("Connected")));
  assert.ok(texts.some(text => text.includes("Awaiting reconciliation")) || texts.some(text => text.includes("Offline")));

  // Blocking Dom Client is offered only for a Puppet with no own Puppets.
  const blockButtons = env.buttons("Block Dom Client");
  assert.equal(blockButtons.length, 2);
  assert.equal(blockButtons[0].disabled, false);
  assert.equal(blockButtons[1].disabled, true, "a Puppet with own Puppets must not be blockable");
  assert.ok(texts.some(text => text.includes("Dom Client cannot be blocked: this Puppet controls 1 of their own")));
  blockButtons[0].click();
  assert.deepEqual(session.actions.at(-1), { type: "dom-block", puppetMemberNumber: 3 });

  // Release and Swap Control are wired to the engine action handler.
  env.button("Release").click();
  assert.deepEqual(session.actions.at(-1), { type: "release", puppetMemberNumber: 3 });
  env.button("Swap Control").click();
  assert.deepEqual(session.actions.at(-1), { type: "swap", puppetMemberNumber: 3 });

  // Allow Tether Requests toggle.
  env.button("Disable Tether Requests").click();
  const lastAllow = session.actions.filter(action => action.type === "allowRequests").at(-1);
  assert.deepEqual(lastAllow, { type: "allowRequests", enabled: false });

  // Safeword is available while tethered to a Puppeteer.
  const safeword = env.button("Safeword");
  assert.equal(safeword.disabled, false);
  safeword.click();
  assert.deepEqual(session.actions.at(-1), { type: "safeword" });

  // Room player selection uses stable member numbers, not names.
  const select = collect(env.workspace).find(node => node.tagName === "SELECT");
  assert.ok(select);
  assert.ok(!collect(select).some(option => option.value === "1"), "own account must not be selectable");
  select.value = "5";
  select.dispatch("change");
  const request = env.button("Request Tether");
  assert.equal(request.disabled, false);
  request.click();
  assert.deepEqual(session.actions.at(-1), {
    type: "request", targetMemberNumber: 5, targetName: "Dan"
  });

  // Block Requests toggles through the existing block action.
  select.value = "5";
  select.dispatch("change");
  env.button("Block Requests").click();
  assert.deepEqual(session.actions.at(-1), { type: "block", memberNumber: 5 });

  mounted.unmount();
  assert.equal(session.listeners.size, 0, "change subscription must be removed on cleanup");
  assert.equal(env.workspace.children.length, 0, "panel content must be removed on cleanup");
});

test("incoming request enforces both five-second gates and uses a separate confirm screen", () => {
  const env = createHarness();
  const session = createFakeSession();
  env.window.PuppetBondSession = session.api;
  const mounted = env.mount();

  const start = env.clock.now;
  const pending = {
    id: "tx-1", kind: "bond", requester: "2", target: "1", phase: "requested",
    acceptReadyAt: start + 5000, confirmReadyAt: null, acceptedBy: [], confirmedBy: []
  };
  session.api.emit({
    record: {
      parent: null, children: [], blockedMembers: [], pendingTransaction: pending,
      pendingTransactionId: "tx-1", allowRequests: true, blocked: false, domBlocked: null, seal: null
    },
    verifiedPeers: [], notice: null, domBlocked: false, requestsAllowed: true,
    pendingOutgoing: [], journal: []
  });
  const texts = env.allTexts();
  assert.ok(texts.includes("Incoming Tether Request"));
  assert.ok(texts.some(text => text.includes("Alice (2) wants to become your sole Puppeteer.")));

  const no = env.button("No");
  const yes = env.button("Yes (5)");
  assert.equal(no.disabled, false, "No must be available immediately");
  assert.equal(yes.disabled, true, "Yes must be disabled during the five-second gate");
  yes.click();
  assert.equal(session.actions.length, 0, "a disabled Yes must not call the engine");

  env.advance(4999);
  assert.equal(env.buttons("Yes").length, 0);
  const almost = env.button("Yes (1)");
  assert.equal(almost.disabled, true);
  env.advance(1);
  const readyYes = env.button("Yes");
  assert.equal(readyYes.disabled, false);
  readyYes.click();
  assert.deepEqual(session.actions.at(-1), { type: "accept", transactionId: "tx-1" });

  // The engine now exposes the separate confirmation gate.
  const confirmReadyAt = env.clock.now + 5000;
  session.api.emit({
    record: {
      parent: null, children: [], blockedMembers: [],
      pendingTransaction: { ...pending, phase: "accepted", acceptReadyAt: start + 5000, confirmReadyAt },
      pendingTransactionId: "tx-1", allowRequests: true, blocked: false, domBlocked: null, seal: null
    },
    verifiedPeers: [], notice: null, domBlocked: false, requestsAllowed: true,
    pendingOutgoing: [], journal: []
  });
  assert.ok(env.allTexts().some(text => text.includes("Confirm Tether")));
  const mainView = collect(env.workspace).find(node => node.className === "pc-tether-main");
  const confirmView = collect(env.workspace).find(node => node.className === "pc-tether-confirm");
  assert.equal(mainView.hidden, true, "confirm screen replaces the main tethering view");
  assert.equal(confirmView.hidden, false);
  const confirm = env.button("Confirm (5)");
  assert.equal(confirm.disabled, true, "Confirm must be disabled for its own five seconds");
  confirm.click();
  assert.equal(session.actions.length, 1, "a disabled Confirm must not call the engine");
  env.advance(4999);
  assert.equal(env.buttons("Confirm").length, 0);
  env.advance(1);
  const readyConfirm = env.button("Confirm");
  assert.equal(readyConfirm.disabled, false);
  readyConfirm.click();
  assert.deepEqual(session.actions.at(-1), { type: "confirm", transactionId: "tx-1" });

  // No must always be able to decline in the incoming view.
  session.api.emit({
    record: {
      parent: null, children: [], blockedMembers: [],
      pendingTransaction: { ...pending, id: "tx-2" },
      pendingTransactionId: "tx-2", allowRequests: true, blocked: false, domBlocked: null, seal: null
    },
    verifiedPeers: [], notice: null, domBlocked: false, requestsAllowed: true,
    pendingOutgoing: [], journal: []
  });
  env.button("No").click();
  assert.deepEqual(session.actions.at(-1), { type: "decline", transactionId: "tx-2" });

  mounted.unmount();
});

test("Dom Client blocked state disables Dom actions while keeping safeword and Puppet interface", () => {
  const env = createHarness();
  const session = createFakeSession({
    snapshot: {
      record: {
        parent: { memberNumber: "2", name: "Alice" },
        children: [{ memberNumber: "3", name: "Bob" }],
        blockedMembers: [], pendingTransaction: null, pendingTransactionId: null,
        allowRequests: true, blocked: false, domBlocked: { by: "2", at: 10 }, seal: null
      },
      verifiedPeers: ["2", "3"],
      verifiedRecord: null,
      notice: null,
      domBlocked: true,
      requestsAllowed: true,
      pendingOutgoing: [],
      journal: []
    },
    world: { accounts: { "3": { children: [], domBlocked: { by: "1", at: 20 } } } }
  });
  env.window.PuppetBondSession = session.api;
  env.mount();
  const texts = env.allTexts();
  assert.ok(texts.some(text => text.includes("blocked your Dom Client")));
  assert.equal(env.button("Swap Control").disabled, true);
  assert.equal(env.button("Request Tether").disabled, true);
  assert.equal(env.button("Safeword").disabled, false, "Safeword stays available");
  assert.equal(env.button("Unblock Dom Client").disabled, false);
  env.button("Unblock Dom Client").click();
  assert.deepEqual(session.actions.at(-1), { type: "dom-unblock", puppetMemberNumber: 3 });
});

test("saved relationships show immediately from saved records and mark unverified peers", () => {
  const env = createHarness();
  const session = createFakeSession({
    snapshot: {
      record: {
        parent: { memberNumber: "2", name: "Alice" },
        children: [{ memberNumber: "3", name: "Bob" }],
        blockedMembers: [], pendingTransaction: null, pendingTransactionId: null,
        allowRequests: true, blocked: false, domBlocked: null, seal: null
      },
      verifiedPeers: [],
      verifiedRecord: { parent: null, children: [] },
      notice: null,
      domBlocked: false,
      requestsAllowed: true,
      pendingOutgoing: [],
      journal: [{ id: "ev-1", kind: "release", peer: "3", createdAt: 1, payload: { kind: "release", puppet: "3" } }]
    },
    world: { accounts: { "3": { children: [], domBlocked: null } } }
  });
  env.window.PuppetBondSession = session.api;
  env.mount();
  const texts = env.allTexts();
  assert.ok(texts.some(text => text.includes("Alice")), "saved Puppeteer appears before reconciliation");
  assert.ok(texts.some(text => text.includes("Bob")), "saved Puppet appears before reconciliation");
  assert.ok(texts.some(text => text.includes("Awaiting reconciliation")));
  assert.ok(texts.some(text => text.includes("Pending Synchronisation")));
  env.button("Reconcile Now").click();
  assert.equal(session.api.getReconcileCalls(), 1);
});
