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
    timers.set(id, { at: clock.now + step, fn, repeat: step });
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
  const controlCalls = [];
  let selectedParticipant = null;
  let selectionHandler = null;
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
      selectParticipant(id) { selectedParticipant = String(id); return true; },
      selectParticipantAndOpen(id, featureId) {
        controlCalls.push([String(id), featureId === undefined ? "control" : String(featureId)]);
        selectedParticipant = String(id);
        if (selectionHandler) selectionHandler({ id: selectedParticipant, bonded: true });
        return true;
      },
      getSelectedParticipant() {
        return selectedParticipant ? { id: selectedParticipant, bonded: true } : null;
      },
      onSelectionChange(handler) {
        selectionHandler = handler;
        return () => { if (selectionHandler === handler) selectionHandler = null; };
      },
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
  function button(label, scope = workspace) {
    const found = buttons(label, scope);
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
  function popupRoot() {
    return document.body.children.find(node => node.id === "pc-tether-popup") || null;
  }
  return {
    window, document, workspace, clock, advance, buttons, button, allTexts,
    mount, statuses, popupRoot, controlCalls,
    get selectedParticipant() { return selectedParticipant; },
    setSelectedParticipant(id) {
      selectedParticipant = id == null ? null : String(id);
      if (selectionHandler) selectionHandler(selectedParticipant ? { id: selectedParticipant, bonded: true } : null);
    },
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
    requestsAllowed: true,
    safemode: { enabled: false, protected: false, overridden: false, mode: null, expiresAt: null, remainingMs: null },
    pendingOutgoing: [], syncingPeers: [], names: {},
    journal: [], journalHealth: { count: 0, softLimit: 80, healthy: true }
  });
  const actions = [];
  const listeners = new Set();
  let world = plain(options.world || { accounts: {} });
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
    }
  };
  return { api, actions, listeners, setWorld(next) { world = plain(next); } };
}

function baseSnapshot(recordOverrides = {}, overrides = {}) {
  return {
    record: {
      parent: null, children: [], blockedMembers: [], pendingTransaction: null,
      pendingTransactionId: null, allowRequests: true, blocked: false, domBlocked: null, seal: null,
      ...recordOverrides
    },
    verifiedRecord: null,
    verifiedPeers: [],
    notice: null,
    domBlocked: false,
    requestsAllowed: true,
    safemode: { enabled: false, protected: false, overridden: false, mode: null, expiresAt: null, remainingMs: null },
    pendingOutgoing: [],
    syncingPeers: [],
    names: {},
    journal: [],
    journalHealth: { count: 0, softLimit: 80, healthy: true },
    ...overrides
  };
}

test("Open Control selects the exact Puppet, opens the Control workspace and reflects the active selection", () => {
  const env = createHarness();
  const session = createFakeSession({
    snapshot: baseSnapshot({
      parent: { memberNumber: "2", name: "Alice" },
      children: [
        { memberNumber: "3", name: "Bob" },
        { memberNumber: "4", name: "Cara" }
      ]
    }, { verifiedPeers: ["2", "3", "4"] }),
    world: {
      accounts: {
        "3": { children: [], domBlocked: null },
        "4": { children: [], domBlocked: null }
      }
    }
  });
  env.window.PuppetBondSession = session.api;
  const mounted = env.mount();
  const openButtons = env.buttons("Open Control");
  assert.ok(openButtons.length >= 2, "each connected Puppet has an Open Control button");
  openButtons[0].click();
  assert.deepEqual(env.controlCalls[0], ["3", "control"], "the button targets its own Puppet");
  assert.equal(env.selectedParticipant, "3", "selection is synchronised before navigation");
  assert.ok(env.statuses.some(text => text.includes("Bob") && text.includes("Control")));
  assert.ok(env.allTexts().some(text => text.includes("Control opened")));
  const selectedButtons = env.buttons("Open Control · Selected");
  assert.equal(selectedButtons.length, 1, "only the selected Puppet shows the selected state");
  assert.equal(selectedButtons[0].getAttribute("aria-pressed"), "true");
  mounted.unmount();
});

test("Tethering tab is simplified, has no manual reconcile, and wires release and management actions", () => {
  const env = createHarness();
  const session = createFakeSession({
    snapshot: baseSnapshot({
      parent: { memberNumber: "2", name: "Alice" },
      children: [
        { memberNumber: "3", name: "Bob" },
        { memberNumber: "4", name: "Cara" }
      ]
    }, { verifiedPeers: ["2", "3"] }),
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
  const mounted = env.mount();
  const texts = env.allTexts();

  assert.equal(env.feature.id, "tethering");
  assert.ok(texts.includes("Tethering"));
  assert.ok(texts.includes("Your Relationship Status"));
  assert.ok(texts.includes("Your Puppeteer"));
  assert.ok(texts.includes("Your Puppets"));
  assert.ok(texts.includes("Manage Tethers"));
  assert.ok(texts.includes("Safety"));
  assert.ok(collect(env.workspace).some(node => node.id === "pc-tether-safemode-toggle"),
    "one clear Safemode toggle is present in Safety");
  for (const label of ["Enable Safemode", "Temporary Override", "Permanent Override", "Restore Safemode"]) {
    assert.equal(env.buttons(label).length, 0, label + " must not appear in Tethering");
  }
  assert.equal(texts.includes("Synchronisation"), false, "bottom Synchronisation menu is removed");
  assert.ok(!texts.some(text => /reconcile/i.test(text)), "no manual reconcile text or button");
  assert.equal(env.buttons("Reconcile Now", env.document.body).length, 0);
  assert.ok(texts.some(text => text.includes("Alice")));
  assert.ok(texts.some(text => text.includes("Connected")));

  // A tethered player must not see Disable/Enable Tether Requests.
  assert.equal(env.buttons("Disable Tether Requests").length, 0);
  assert.equal(env.buttons("Enable Tether Requests").length, 0);
  assert.equal(texts.includes("Preferences"), false);

  // Blocking Dom Client is offered only for a Puppet with no own Puppets.
  const blockButtons = env.buttons("Block Dom Client");
  assert.equal(blockButtons.length, 2);
  assert.equal(blockButtons[0].disabled, false);
  assert.equal(blockButtons[1].disabled, true, "a Puppet with own Puppets must not be blockable");
  assert.ok(texts.some(text => text.includes("Dom Client cannot be blocked: this Puppet controls 1 of their own")));
  blockButtons[0].click();
  assert.deepEqual(session.actions.at(-1), { type: "dom-block", puppetMemberNumber: 3 });

  // Release and Transfer Control use the same button with a three-second
  // countdown and a second deliberate click.
  const releaseStartedAt = env.clock.now;
  env.button("Release").click();
  assert.equal(session.actions.length, 1, "first click must not release");
  assert.equal(env.button("Release (3)").disabled, true);
  env.advance(2999);
  assert.equal(env.button("Release (1)").disabled, true);
  env.advance(1);
  env.button("Confirm Release").click();
  assert.deepEqual(session.actions.at(-1), {
    type: "release", puppetMemberNumber: 3, initiatedAt: releaseStartedAt
  });

  const transferStartedAt = env.clock.now;
  env.button("Transfer Control").click();
  assert.equal(session.actions.length, 2, "first click must not send the transfer");
  assert.equal(env.button("Transfer Control (3)").disabled, true);
  env.advance(3000);
  env.button("Confirm Transfer").click();
  assert.deepEqual(session.actions.at(-1), {
    type: "transfer", puppetMemberNumber: 3, initiatedAt: transferStartedAt
  });
  const safeword = env.button("Safeword");
  assert.equal(safeword.disabled, false);
  safeword.click();
  assert.deepEqual(session.actions.at(-1), { type: "safeword" });

  // Room player selection uses stable member numbers; Block Requests is in management area.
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
  assert.ok(env.allTexts().some(text => text.includes("Block Requests stops new tether requests")));
  env.button("Block Requests").click();
  assert.deepEqual(session.actions.at(-1), { type: "block", memberNumber: 5 });

  mounted.unmount();
  assert.equal(session.listeners.size, 0, "all change subscriptions must be removed on cleanup");
  assert.equal(env.workspace.children.length, 0, "panel content must be removed on cleanup");
  assert.equal(env.popupRoot(), null, "popup is removed on cleanup");
});

test("an untethered player sees Preferences and can toggle requests", () => {
  const env = createHarness();
  const session = createFakeSession();
  env.window.PuppetBondSession = session.api;
  const mounted = env.mount();
  assert.ok(env.allTexts().includes("Preferences"));
  env.button("Disable Tether Requests").click();
  assert.deepEqual(session.actions.at(-1), { type: "allowRequests", enabled: false });
  mounted.unmount();
});

test("incoming request popup is centered, independent of the menu, and only Confirm has a three-second gate", () => {
  const env = createHarness();
  const session = createFakeSession();
  env.window.PuppetBondSession = session.api;
  const mounted = env.mount();
  // Simulate the Tethering menu closed and another section active.
  env.workspace.hidden = true;

  const start = env.clock.now;
  const pending = {
    id: "tx-1", kind: "bond", requester: "2", target: "1", phase: "requested",
    acceptReadyAt: start, confirmReadyAt: null, acceptedBy: [], confirmedBy: [],
    expiresAt: start + 60000
  };
  session.api.emit(baseSnapshot({
    pendingTransaction: pending,
    pendingTransactionId: "tx-1"
  }));

  const popup = env.popupRoot();
  assert.ok(popup, "popup is mounted on the page body");
  assert.equal(popup.hidden, false);
  assert.ok(popup.parent === env.document.body, "popup is not hidden inside a menu workspace");
  const popupStyle = env.document.head.children.find(node => node.id === "pc-tethering-popup-style");
  assert.ok(popupStyle && popupStyle.textContent.includes("z-index:2147483400"), "popup sits above the panel and overlays");
  const texts = env.allTexts(popup);
  assert.ok(texts.includes("Incoming Tether Request"));
  assert.ok(texts.some(text => text.includes("Alice (2)")));
  assert.ok(texts.some(text => text.includes("2")), "stable requester ID is shown");

  const no = env.button("No", popup);
  const yes = env.button("Yes", popup);
  assert.equal(no.disabled, false, "No is available immediately");
  assert.equal(yes.disabled, false, "Yes is available immediately with no countdown");
  assert.equal(env.buttons("Yes (5)", popup).length, 0, "no countdown on Yes");
  assert.equal(env.allTexts(popup).some(text => text.includes("Yes available in")), false);
  yes.click();
  assert.deepEqual(session.actions.at(-1), { type: "accept", transactionId: "tx-1" });

  // Separate confirmation screen inside the popup with its own three-second gate.
  const confirmReadyAt = env.clock.now + 3000;
  session.api.emit(baseSnapshot({
    pendingTransaction: { ...pending, phase: "accepted", confirmReadyAt },
    pendingTransactionId: "tx-1"
  }));
  const confirmPopup = env.popupRoot();
  assert.equal(confirmPopup.hidden, false);
  assert.ok(env.allTexts(confirmPopup).includes("Confirm Tether"));
  const confirm = env.button("Confirm (3)", confirmPopup);
  assert.equal(confirm.disabled, true);
  confirm.click();
  assert.equal(session.actions.length, 1, "disabled Confirm must not call the engine");
  env.advance(2999);
  assert.equal(env.buttons("Confirm", confirmPopup).length, 0);
  env.advance(1);
  const readyConfirm = env.button("Confirm", confirmPopup);
  assert.equal(readyConfirm.disabled, false);
  readyConfirm.click();
  assert.deepEqual(session.actions.at(-1), { type: "confirm", transactionId: "tx-1" });

  // Incoming Transfer Control is an immediate Accept/Decline with no countdown
  // and no second confirmation screen for the receiving Puppet.
  session.api.emit(baseSnapshot({
    pendingTransaction: {
      id: "tx-transfer", kind: "swap", requester: "2", target: "1",
      phase: "requested", acceptReadyAt: env.clock.now, confirmReadyAt: null,
      acceptedBy: ["2"], confirmedBy: ["2"], expiresAt: env.clock.now + 60000
    },
    pendingTransactionId: "tx-transfer"
  }));
  const transferPopup = env.popupRoot();
  assert.ok(env.allTexts(transferPopup).includes("Incoming Transfer Control Request"));
  assert.equal(env.buttons("Accept", transferPopup)[0].disabled, false);
  assert.equal(env.buttons("Decline", transferPopup)[0].disabled, false);
  env.buttons("Accept", transferPopup)[0].click();
  assert.deepEqual(session.actions.at(-1), { type: "accept", transactionId: "tx-transfer" });
  session.api.emit(baseSnapshot());

  // Decline path removes the popup.
  session.api.emit(baseSnapshot({
    pendingTransaction: { ...pending, id: "tx-2" },
    pendingTransactionId: "tx-2"
  }));
  assert.equal(env.popupRoot().hidden, false);
  env.button("No", env.popupRoot()).click();
  assert.deepEqual(session.actions.at(-1), { type: "decline", transactionId: "tx-2" });
  session.api.emit(baseSnapshot());
  assert.equal(env.popupRoot().hidden, true, "popup hides when no valid request remains");

  mounted.unmount();
});

test("Dom Client blocked state removes all Dom-side controls while keeping the Puppet interface and Safeword", () => {
  const env = createHarness();
  const session = createFakeSession({
    snapshot: baseSnapshot({
      parent: { memberNumber: "2", name: "Alice" },
      children: [{ memberNumber: "3", name: "Bob" }],
      domBlocked: { by: "2", at: 10 }
    }, { verifiedPeers: ["2", "3"], domBlocked: true }),
    world: { accounts: { "3": { children: [], domBlocked: null } } }
  });
  env.window.PuppetBondSession = session.api;
  const mounted = env.mount();
  const texts = env.allTexts();
  assert.ok(texts.some(text => text.includes("blocked your Dom Client")));
  assert.ok(texts.includes("Your Puppeteer"));
  assert.ok(texts.some(text => text.includes("Alice")));
  for (const label of [
    "Transfer Control", "Request Tether", "Release", "Block Dom Client",
    "Unblock Dom Client", "Open Control", "Disable Tether Requests", "Enable Tether Requests"
  ]) {
    assert.equal(env.buttons(label).length, 0, label + " must be removed while blocked");
  }
  assert.equal(collect(env.workspace).some(node => node.tagName === "SELECT"), false, "no player selection while blocked");
  assert.equal(texts.includes("Your Puppets"), false, "no outgoing Puppet management while blocked");
  assert.equal(texts.includes("Manage Tethers"), false);
  const safeword = env.button("Safeword");
  assert.equal(safeword.disabled, false, "Safeword stays available");
  safeword.click();
  assert.deepEqual(session.actions.at(-1), { type: "safeword" });
  mounted.unmount();
});

test("saved relationships are not labelled verified until the peer is actually verified", () => {
  const env = createHarness();
  const session = createFakeSession({
    snapshot: baseSnapshot({
      parent: { memberNumber: "2", name: "Alice" },
      children: [{ memberNumber: "3", name: "Bob" }]
    }, { verifiedPeers: [] }),
    world: { accounts: { "3": { children: [], domBlocked: null } } }
  });
  env.window.PuppetBondSession = session.api;
  const mounted = env.mount();
  const texts = env.allTexts();
  assert.ok(texts.some(text => text.includes("Alice")));
  assert.ok(texts.some(text => text.includes("Bob")));
  assert.ok(texts.some(text => text.includes("Awaiting verification")) || texts.some(text => text.includes("Offline")));
  assert.ok(texts.some(text => text.includes("Saved relationship · Puppet")));
  assert.equal(texts.some(text => text.includes("Verified tether")), false);
  assert.equal(texts.some(text => text.includes("Active tether")), false);

  // Once both peers are verified, labels switch to Connected and Active tether.
  session.api.emit(baseSnapshot({
    parent: { memberNumber: "2", name: "Alice" },
    children: [{ memberNumber: "3", name: "Bob" }]
  }, { verifiedPeers: ["2", "3"] }));
  const nextTexts = env.allTexts();
  assert.ok(nextTexts.includes("Connected"));
  assert.ok(nextTexts.some(text => text.includes("Active tether · Puppet")));
  mounted.unmount();
});

test("Safety has one clear Safemode toggle while Safeword stays a separate emergency action", () => {
  const env = createHarness();
  const session = createFakeSession({
    snapshot: baseSnapshot({ parent: { memberNumber: "2", name: "Alice" } })
  });
  env.window.PuppetBondSession = session.api;
  const mounted = env.mount();
  const safety = collect(env.workspace).find(node =>
    node.tagName === "SECTION" && collect(node).some(child => child.textContent === "Safety")
  );
  assert.ok(safety, "Safety section exists");
  const toggle = collect(safety).find(node => node.id === "pc-tether-safemode-toggle");
  assert.ok(toggle, "one Safemode toggle exists in Safety");
  assert.equal(toggle.type, "checkbox");
  assert.equal(toggle.checked, false, "toggle reflects confirmed state");
  assert.equal(collect(safety).filter(node => node.id === "pc-tether-safemode-toggle").length, 1,
    "only one Safemode toggle is rendered");
  for (const label of ["Enable Safemode", "Temporary Override", "Permanent Override", "Restore Safemode"]) {
    assert.equal(env.buttons(label).length, 0, label + " must not appear in Tethering");
  }
  toggle.checked = true;
  toggle.dispatch("change");
  assert.deepEqual(session.actions.at(-1), { type: "safemode", enabled: true });
  const safeword = env.button("Safeword");
  assert.equal(safeword.disabled, false, "Safeword stays available");
  safeword.click();
  assert.deepEqual(session.actions.at(-1), { type: "safeword" });
  mounted.unmount();
});

test("Safemode toggle follows confirmed state and reverts with a reason when rejected", () => {
  const env = createHarness();
  const session = createFakeSession({
    snapshot: baseSnapshot({ parent: { memberNumber: "2", name: "Alice" } }),
    onAction(action) {
      if (action.type === "safemode" && action.enabled === true) {
        return { ok: false, message: "Safemode change was refused." };
      }
      return undefined;
    }
  });
  env.window.PuppetBondSession = session.api;
  const mounted = env.mount();
  const toggle = collect(env.workspace).find(node => node.id === "pc-tether-safemode-toggle");
  assert.equal(toggle.checked, false);
  toggle.checked = true;
  toggle.dispatch("change");
  assert.deepEqual(session.actions.at(-1), { type: "safemode", enabled: true });
  const rejected = collect(env.workspace).find(node => node.id === "pc-tether-safemode-toggle");
  assert.equal(rejected.checked, false, "toggle reverts to confirmed state on failure");
  const texts = env.allTexts();
  assert.ok(texts.some(text => text.includes("Safemode change was refused.")));

  session.api.emit(baseSnapshot({ parent: { memberNumber: "2", name: "Alice" } }, {
    safemode: { enabled: true, protected: true, overridden: false, mode: null, expiresAt: null, remainingMs: null }
  }));
  const confirmed = collect(env.workspace).find(node => node.id === "pc-tether-safemode-toggle");
  assert.equal(confirmed.checked, true, "toggle reflects confirmed Safemode ON");
  confirmed.checked = false;
  confirmed.dispatch("change");
  assert.deepEqual(session.actions.at(-1), { type: "safemode", enabled: false });
  mounted.unmount();
});

test("Allow Puppeteer to turn off Safemode checkbox sits beside Safeword and defaults off", () => {
  const env = createHarness();
  const session = createFakeSession({
    snapshot: baseSnapshot({ parent: { memberNumber: "2", name: "Alice" } })
  });
  env.window.PuppetBondSession = session.api;
  const mounted = env.mount();
  const texts = env.allTexts();
  assert.ok(texts.includes("Allow Puppeteer to turn off Safemode"), "exact label is shown");
  const safety = collect(env.workspace).find(node =>
    node.tagName === "SECTION" && collect(node).some(child => child.textContent === "Safety")
  );
  assert.ok(safety, "Safety section exists");
  assert.ok(collect(safety).some(node => node.tagName === "BUTTON" && node.textContent === "Safeword"));
  const checkbox = collect(safety).find(node => node.id === "pc-tether-allow-safemode");
  assert.ok(checkbox, "permission checkbox exists beside Safeword");
  assert.equal(checkbox.checked, false, "permission defaults off");
  assert.equal(checkbox.disabled, false, "unchecked permission is editable");
  assert.ok(collect(safety).some(node => node.textContent === "Allow Puppeteer to turn off Safemode"));
  checkbox.checked = true;
  checkbox.dispatch("change");
  assert.deepEqual(session.actions.at(-1), { type: "allowSafemodePermission", enabled: true });
  session.api.emit(baseSnapshot({ parent: { memberNumber: "2", name: "Alice" }, allowPuppeteerSafemode: true }, {
    allowPuppeteerSafemode: true
  }));
  const checked = collect(env.workspace).find(node => node.id === "pc-tether-allow-safemode");
  assert.equal(checked.checked, true, "enabled permission stays checked");
  checked.checked = false;
  checked.dispatch("change");
  assert.deepEqual(session.actions.at(-1), { type: "allowSafemodePermission", enabled: false });
  mounted.unmount();
});

test("permission checkbox locks ON while the DOM blocks Safeword and unlocks without turning OFF", () => {
  const env = createHarness();
  const session = createFakeSession({
    snapshot: baseSnapshot({
      parent: { memberNumber: "2", name: "Alice" },
      domBlocked: { by: "2", at: 10 },
      allowPuppeteerSafemode: true
    }, {
      verifiedPeers: ["2"],
      domBlocked: true,
      allowPuppeteerSafemode: true,
      safemodePermissionLocked: true
    })
  });
  env.window.PuppetBondSession = session.api;
  const mounted = env.mount();
  const texts = env.allTexts();
  assert.ok(texts.includes("Locked"), "lock indicator is visible");
  assert.ok(texts.some(text => text.includes("Locked while your Safeword is blocked by your DOM.")));
  const lockedBox = collect(env.workspace).find(node => node.id === "pc-tether-allow-safemode");
  assert.equal(lockedBox.checked, true, "locked permission remains checked");
  assert.equal(lockedBox.disabled, true, "locked permission cannot be changed");
  assert.equal(lockedBox.title, "Locked while your Safeword is blocked by your DOM.");
  // Direct checkbox manipulation cannot call the action while locked.
  lockedBox.checked = false;
  lockedBox.dispatch("change");
  assert.equal(session.actions.length, 0, "locked checkbox does not send a disable action");
  assert.equal(lockedBox.checked, true, "locked checkbox is forced back ON");
  assert.ok(env.allTexts().some(text => text.includes("Permission locked")));

  // DOM allows Safeword again: unlock without clearing the saved permission.
  session.api.emit(baseSnapshot({
    parent: { memberNumber: "2", name: "Alice" },
    allowPuppeteerSafemode: true
  }, {
    verifiedPeers: ["2"],
    domBlocked: false,
    allowPuppeteerSafemode: true,
    safemodePermissionLocked: false
  }));
  const unlockedBox = collect(env.workspace).find(node => node.id === "pc-tether-allow-safemode");
  assert.equal(unlockedBox.checked, true, "permission stays ON after unlocking");
  assert.equal(unlockedBox.disabled, false, "checkbox is editable again");
  assert.equal(env.allTexts().includes("Locked"), false, "lock indicator is removed");
  unlockedBox.checked = false;
  unlockedBox.dispatch("change");
  assert.deepEqual(session.actions.at(-1), { type: "allowSafemodePermission", enabled: false });

  // OFF + blocked stays unchecked and editable.
  session.api.emit(baseSnapshot({
    parent: { memberNumber: "2", name: "Alice" },
    domBlocked: { by: "2", at: 10 },
    allowPuppeteerSafemode: false
  }, {
    verifiedPeers: ["2"],
    domBlocked: true,
    allowPuppeteerSafemode: false,
    safemodePermissionLocked: false
  }));
  const offBlockedBox = collect(env.workspace).find(node => node.id === "pc-tether-allow-safemode");
  assert.equal(offBlockedBox.checked, false, "blocking does not enable the permission");
  assert.equal(offBlockedBox.disabled, false, "unchecked permission remains editable");
  mounted.unmount();
});

test("Puppeteer has one confirmed Safemode toggle per Puppet and permission still applies", () => {
  const env = createHarness();
  const session = createFakeSession({
    snapshot: baseSnapshot({
      children: [
        { memberNumber: "3", name: "Bob" },
        { memberNumber: "4", name: "Cara" }
      ]
    }, { verifiedPeers: ["3", "4"] }),
    world: {
      accounts: {
        "3": {
          children: [], domBlocked: null,
          allowPuppeteerSafemode: true,
          safemode: { enabled: false, override: null, highWater: 0 }
        },
        "4": {
          children: [], domBlocked: null,
          allowPuppeteerSafemode: false,
          safemode: { enabled: false, override: null, highWater: 0 }
        }
      }
    }
  });
  env.window.PuppetBondSession = session.api;
  const mounted = env.mount();
  const texts = env.allTexts();
  assert.ok(texts.some(text => text.includes("Safemode: Off · Allowed by this Puppet.")));
  assert.ok(texts.some(text => text.includes("This Puppet has not allowed you to change Safemode.")));
  assert.equal(env.buttons("Safemode On").length, 0, "old On button is removed");
  assert.equal(env.buttons("Safemode Off").length, 0, "old Off button is removed");
  const allowedId = "pc-tether-puppet-safemode-3";
  const deniedId = "pc-tether-puppet-safemode-4";
  const allowed = collect(env.workspace).find(node => node.id === allowedId);
  const denied = collect(env.workspace).find(node => node.id === deniedId);
  assert.ok(allowed && denied);
  assert.equal(collect(env.workspace).filter(node => node.id === allowedId).length, 1,
    "one Safemode toggle per allowed Puppet");
  assert.equal(allowed.checked, false, "toggle reflects confirmed OFF state");
  assert.equal(allowed.disabled, false, "allowed connected Puppet toggle is usable");
  assert.equal(denied.disabled, true, "permission is required to change Safemode");
  allowed.checked = true;
  allowed.dispatch("change");
  assert.deepEqual(session.actions.at(-1), {
    type: "puppet-safemode", puppetMemberNumber: 3, enabled: true
  });
  session.setWorld({
    accounts: {
      "3": {
        children: [], domBlocked: null,
        allowPuppeteerSafemode: true,
        safemode: { enabled: true, override: null, highWater: 0 }
      },
      "4": {
        children: [], domBlocked: null,
        allowPuppeteerSafemode: false,
        safemode: { enabled: false, override: null, highWater: 0 }
      }
    }
  });
  session.api.emit(baseSnapshot({
    children: [
      { memberNumber: "3", name: "Bob" },
      { memberNumber: "4", name: "Cara" }
    ]
  }, { verifiedPeers: ["3", "4"] }));
  const confirmedOn = collect(env.workspace).find(node => node.id === allowedId);
  assert.equal(confirmedOn.checked, true, "toggle reflects confirmed ON state");
  confirmedOn.checked = false;
  confirmedOn.dispatch("change");
  assert.deepEqual(session.actions.at(-1), {
    type: "puppet-safemode", puppetMemberNumber: 3, enabled: false
  });
  mounted.unmount();
});

test("rejected Puppeteer Safemode request reverts the toggle and shows the reason", () => {
  const env = createHarness();
  const session = createFakeSession({
    snapshot: baseSnapshot({ children: [{ memberNumber: "3", name: "Bob" }] }, { verifiedPeers: ["3"] }),
    world: {
      accounts: {
        "3": {
          children: [], domBlocked: null,
          allowPuppeteerSafemode: true,
          safemode: { enabled: false, override: null, highWater: 0 }
        }
      }
    },
    onAction(action) {
      if (action.type === "puppet-safemode") {
        return { ok: false, message: "This Puppet has not allowed their Puppeteer to change Safemode." };
      }
      return undefined;
    }
  });
  env.window.PuppetBondSession = session.api;
  const mounted = env.mount();
  const toggle = collect(env.workspace).find(node => node.id === "pc-tether-puppet-safemode-3");
  toggle.checked = true;
  toggle.dispatch("change");
  const after = collect(env.workspace).find(node => node.id === "pc-tether-puppet-safemode-3");
  assert.equal(after.checked, false, "failed request does not show an unconfirmed ON state");
  assert.ok(env.allTexts().some(text => text.includes("Safemode") && text.includes("not allowed")));
  mounted.unmount();
});

test("journal health warning is shown without deleting events or exposing a manual button", () => {
  const env = createHarness();
  const session = createFakeSession({
    snapshot: baseSnapshot({}, {
      journal: [{ id: "ev-1", kind: "release", peer: "3", createdAt: 1, payload: { kind: "release", puppet: "3" } }],
      journalHealth: { count: 81, softLimit: 80, healthy: false }
    })
  });
  env.window.PuppetBondSession = session.api;
  const mounted = env.mount();
  const texts = env.allTexts();
  assert.ok(texts.some(text => text.includes("Synchronisation error")));
  assert.ok(texts.some(text => text.includes("No event was deleted")));
  assert.equal(env.buttons("Reconcile Now").length, 0);
  mounted.unmount();
});
