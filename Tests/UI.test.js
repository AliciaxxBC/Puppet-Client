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
  assert.equal(collect(env.workspace).some(node => node.id === "pc-tether-safemode-toggle"), false,
    "Safemode toggle is removed from Safety");
  assert.equal(collect(env.workspace).some(node => node.id === "pc-tether-allow-safemode"), false,
    "Safemode permission checkbox is removed");
  assert.equal(collect(env.workspace).some(node => node.id === "pc-tether-allow-forced-speech"), false,
    "Forced Speech permission checkbox is removed");
  for (const label of ["Enable Safemode", "Temporary Override", "Permanent Override", "Restore Safemode", "Safemode On", "Safemode Off"]) {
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
  const releaseGateButton = env.button("Release (3)");
  assert.equal(releaseGateButton.disabled, true);
  env.advance(1000);
  assert.equal(env.button("Release (2)"), releaseGateButton, "countdown tick must update the existing button");
  assert.equal(releaseGateButton.disabled, true);
  env.advance(1999);
  assert.equal(env.button("Release (1)"), releaseGateButton);
  assert.equal(releaseGateButton.disabled, true);
  env.advance(1);
  assert.equal(env.button("Confirm Release"), releaseGateButton, "ready state must reuse the same button");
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

test("Tethering panel confirmation gates tick in place and reset after expiry", () => {
  const env = createHarness();
  const session = createFakeSession({
    snapshot: baseSnapshot({
      parent: { memberNumber: "2", name: "Alice" },
      children: [{ memberNumber: "3", name: "Bob" }]
    }, { verifiedPeers: ["2", "3"] }),
    world: { accounts: { "3": { children: [], domBlocked: null } } }
  });
  env.window.PuppetBondSession = session.api;
  const mounted = env.mount();
  const actionCount = session.actions.length;
  env.button("Release").click();
  const gateButton = env.button("Release (3)");
  env.advance(1000);
  assert.equal(env.button("Release (2)"), gateButton, "tick keeps the same button element");
  assert.equal(gateButton.disabled, true);
  env.advance(2000);
  assert.equal(env.button("Confirm Release"), gateButton, "ready state keeps the same button element");
  assert.equal(gateButton.disabled, false);
  env.advance(60001);
  gateButton.click();
  assert.equal(session.actions.length, actionCount, "an expired gate must not send an action");
  assert.equal(env.button("Release").disabled, false, "the expired gate returns to its initial state");
  mounted.unmount();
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

test("Safety section keeps Safeword beside the control-restriction permission toggle with no Safemode or Forced Speech controls", () => {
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
  const safetyNodes = collect(safety);
  assert.equal(safetyNodes.some(node => node.id === "pc-tether-safemode-toggle"), false);
  assert.equal(safetyNodes.some(node => node.id === "pc-tether-allow-safemode"), false);
  assert.equal(safetyNodes.some(node => node.id === "pc-tether-allow-forced-speech"), false);
  assert.equal(safetyNodes.some(node => node.tagName === "INPUT"), false, "no permission or Safemode switches remain in Safety");
  assert.equal(env.allTexts().some(text => /safemode/i.test(text)), false, "no Safemode text is rendered anywhere");
  assert.equal(env.allTexts().some(text => /allow puppeteer to use forced speech/i.test(text)), false, "Forced Speech checkbox label is removed");
  const safeword = collect(safety).find(node => node.tagName === "BUTTON" && node.textContent === "Safeword");
  assert.ok(safeword, "Safeword remains in Safety");
  assert.equal(safeword.disabled, false, "Safeword stays available");
  const permissionToggle = collect(safety).find(node =>
    node.id === "pc-tether-restriction-permission");
  assert.ok(permissionToggle, "Puppet-side permission toggle sits beside Safeword");
  assert.equal(permissionToggle.textContent, "Allow Puppeteer to restrict controls");
  assert.equal(permissionToggle.disabled, false, "permission toggle is interactive when no restriction is active");
  assert.equal(permissionToggle.getAttribute("aria-pressed"), "false", "permission starts OFF");
  safeword.click();
  assert.deepEqual(session.actions.at(-1), { type: "safeword" });
  mounted.unmount();
});

test("Safeword remains available while Dom Client is blocked and no Safemode chip appears", () => {
  const env = createHarness();
  const session = createFakeSession({
    snapshot: baseSnapshot({ parent: { memberNumber: "2", name: "Alice" }, domBlocked: { by: "2", at: 10 } }, {
      domBlocked: true
    })
  });
  env.window.PuppetBondSession = session.api;
  const mounted = env.mount();
  assert.equal(env.allTexts().some(text => /safemode/i.test(text)), false);
  assert.equal(collect(env.workspace).some(node => node.id && /safemode/i.test(node.id)), false);
  const safeword = env.button("Safeword");
  assert.ok(safeword && safeword.disabled === false, "Safeword works while Dom Client is blocked");
  safeword.click();
  assert.deepEqual(session.actions.at(-1), { type: "safeword" });
  mounted.unmount();
});

test("Block Requests and Disable Tether Requests remain available outside the Safety section", () => {
  const ui = panelSource;
  assert.ok(ui.includes("Block Requests"), "per-player Block Requests remains available");
  assert.ok(ui.includes("Unblock Requests"), "per-player Unblock Requests remains available");
  assert.ok(ui.includes("Disable Tether Requests"), "global Disable Tether Requests remains available");
  assert.ok(ui.includes("Enable Tether Requests"), "global Enable Tether Requests remains available");
  assert.equal(ui.includes("pc-tether-safemode-toggle"), false, "Safemode toggle source is removed");
  assert.equal(ui.includes("pc-tether-puppet-safemode-"), false, "Puppeteer Safemode toggle source is removed");
  assert.equal(ui.includes("pc-tether-allow-safemode"), false, "Safemode permission UI source is removed");
  assert.equal(ui.includes("Allow Puppeteer to use Forced Speech"), false, "Forced Speech permission checkbox UI is removed");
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
