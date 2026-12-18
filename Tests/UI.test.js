"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const profileMenuSource = fs.readFileSync(path.join(root, "UI/Profile-Menu.js"), "utf8");
const dialogsSource = fs.readFileSync(path.join(root, "UI/Bond-Dialogs.js"), "utf8");
const storageSource = fs.readFileSync(path.join(root, "Core/Storage.js"), "utf8");

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function loadProfileMenu(options = {}) {
  const hooks = new Map();
  const dialogCalls = { own: [], peer: [], message: [], close: 0 };
  let blocked = options.blocked === true;
  const window = {
    console,
    Player: { MemberNumber: 1, Name: "Me" },
    DialogMenuMode: "items",
    DialogMenuButton: [],
    ChatRoomCharacter: [
      { MemberNumber: 2, Name: "Other", Nickname: "OtherNick" }
    ],
    CharacterGetCurrent: options.character || (() => ({ MemberNumber: 1, Name: "Me", Nickname: "Me", FocusGroup: true })),
    MouseIn: options.mouseIn || (() => false),
    PuppetClientModSDK: {
      api: {
        hookFunction(name, priority, handler) {
          hooks.set(name, { priority, handler });
          return () => hooks.delete(name);
        }
      }
    },
    PuppetBondSession: {
      isLocallyBlocked: () => blocked,
      getVerifiedRecord: () => ({ parent: null, children: [], blocked: false, allowRequests: true })
    },
    PuppetBondDialogs: {
      showMenu(value) { dialogCalls.own.push(value); },
      showPeerMenu(value) { dialogCalls.peer.push(value); },
      showMessage(...value) { dialogCalls.message.push(value); },
      close() { dialogCalls.close += 1; }
    },
    PuppetClientShowError() {}
  };
  const context = vm.createContext({ window, console });
  vm.runInContext(profileMenuSource, context, { filename: "UI/Profile-Menu.js" });
  return {
    window,
    hooks,
    dialogCalls,
    setBlocked(value) { blocked = value; }
  };
}

function buildMenu(env, existingButtons, character) {
  const hook = env.hooks.get("DialogMenuButtonBuild");
  assert.ok(hook, "build hook must be registered");
  const buttons = Array.isArray(existingButtons) ? existingButtons : [];
  env.window.DialogMenuButton = buttons;
  const target = character || { MemberNumber: 1, Name: "Me", Nickname: "Me", FocusGroup: true };
  hook.handler([target], args => {
    env.window.DialogMenuButton = buttons;
    return buttons;
  });
  return env.window.DialogMenuButton;
}

test("profile entry is placed to the left of existing menu icons and routes clicks to own and peer menus", () => {
  const env = loadProfileMenu();
  const buttons = buildMenu(env, ["Profile", "BCXButton"]);
  assert.deepEqual(buttons, ["Profile", "BCXButton", "PuppetClient"]);

  // Click hitbox is derived from the live array index: x = 1885 - index*110.
  let clicked = null;
  env.window.MouseIn = (x, y, w, h) => {
    clicked = { x, y, w, h };
    return x === 1885 - 2 * 110 && y === 15 && w === 90 && h === 90;
  };
  const clickHook = env.hooks.get("DialogMenuButtonClick");
  const consumed = clickHook.handler([], () => false);
  assert.equal(consumed, true);
  assert.deepEqual(clicked, { x: 1665, y: 15, w: 90, h: 90 });
  assert.equal(env.dialogCalls.own.length, 1);
  assert.equal(env.dialogCalls.own[0].own, undefined);
  assert.equal(env.dialogCalls.own[0].memberNumber, 1);

  // Peer profile opens the Request Tether peer menu.
  env.window.CharacterGetCurrent = () => ({ MemberNumber: 2, Name: "Other", Nickname: "OtherNick", FocusGroup: true });
  assert.equal(clickHook.handler([], () => false), true);
  assert.equal(env.dialogCalls.peer.length, 1);
  assert.equal(env.dialogCalls.peer[0].targetMemberNumber, 2);
  assert.equal(env.dialogCalls.peer[0].targetName, "OtherNick");
});

test("profile entry does not duplicate and falls back to the start of the menu when the left slot is full", () => {
  const env = loadProfileMenu();
  let buttons = buildMenu(env, ["Profile", "PuppetClient"]);
  assert.deepEqual(buttons, ["Profile", "PuppetClient"]);
  buildMenu(env, buttons);
  assert.equal(buttons.filter(item => item === "PuppetClient").length, 1);

  const full = Array.from({ length: 18 }, (_, index) => "GameButton" + index);
  buttons = buildMenu(env, full);
  assert.equal(buttons.length, 19);
  assert.equal(buttons[0], "PuppetClient");
  assert.equal(buttons.filter(item => item === "PuppetClient").length, 1);
  // Index 0 is always visible in the live grid.
  assert.ok(1885 - buttons.indexOf("PuppetClient") * 110 >= 15);
});

test("profile entry is removed when Block Puppeteer is active and stop cleans hooks", () => {
  const env = loadProfileMenu({ blocked: true });
  const buttons = buildMenu(env, ["Profile", "PuppetClient"]);
  assert.deepEqual(buttons, ["Profile"]);
  const api = env.window.PuppetProfileMenu;
  assert.ok(api);
  api.stop();
  assert.equal(env.hooks.size, 0);
  assert.equal(env.dialogCalls.close, 1);
  assert.equal(env.window.PuppetProfileMenu, undefined);
});

function createDomHarness() {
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
      this._classes = new Set();
      this.classList = {
        toggle: (name, force) => {
          const next = force === undefined ? !this._classes.has(name) : !!force;
          if (next) this._classes.add(name); else this._classes.delete(name);
          return next;
        },
        contains: name => this._classes.has(name)
      };
    }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name]; }
    addEventListener(type, handler) {
      (this.listeners[type] ||= []).push(handler);
    }
    removeEventListener(type, handler) {
      const list = this.listeners[type];
      if (!list) return;
      this.listeners[type] = list.filter(item => item !== handler);
    }
    dispatch(type, event = {}) {
      for (const handler of [...(this.listeners[type] || [])]) handler({ target: this, preventDefault() {}, ...event });
    }
    click() {
      if (this.disabled) return;
      this.dispatch("click");
    }
    append(...nodes) {
      for (const node of nodes) this.appendChild(node);
    }
    appendChild(node) {
      if (node.parent) node.remove();
      node.parent = this;
      this.children.push(node);
      return node;
    }
    remove() {
      if (!this.parent) return;
      this.parent.children = this.parent.children.filter(item => item !== this);
      this.parent = null;
    }
    focus() {}
  }

  function findById(node, id) {
    if (node.id === id) return node;
    for (const child of node.children || []) {
      const found = findById(child, id);
      if (found) return found;
    }
    return null;
  }

  function collect(node, output = []) {
    output.push(node);
    for (const child of node.children || []) collect(child, output);
    return output;
  }

  const head = new FakeElement("head");
  const body = new FakeElement("body");
  const document = {
    head,
    body,
    documentElement: head,
    createElement(tag) { return new FakeElement(tag); },
    getElementById(id) { return findById(head, id) || findById(body, id); }
  };
  const windowListeners = {};
  const window = {
    addEventListener(type, handler) { (windowListeners[type] ||= []).push(handler); },
    removeEventListener(type, handler) {
      windowListeners[type] = (windowListeners[type] || []).filter(item => item !== handler);
    }
  };
  function setTimeoutFn(fn, delay) {
    const id = ++timerId;
    timers.set(id, { at: clock.now + Math.max(0, Number(delay) || 0), fn });
    return id;
  }
  function clearTimeoutFn(id) { timers.delete(id); }
  function advance(ms) {
    const target = clock.now + ms;
    while (true) {
      const due = [...timers.entries()]
        .filter(([, timer]) => timer.at <= target)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      clock.now = due[1].at;
      due[1].fn();
    }
    clock.now = target;
  }

  const context = vm.createContext({
    window,
    document,
    console,
    setTimeout: setTimeoutFn,
    clearTimeout: clearTimeoutFn,
    Date: { now: () => clock.now }
  });
  vm.runInContext(dialogsSource, context, { filename: "UI/Bond-Dialogs.js" });

  function overlay() { return document.body.children.find(node => node.id === "puppet-bond-overlay") || null; }
  function allElements() { return overlay() ? collect(overlay()) : []; }
  function button(label) {
    return allElements().find(node => node.tagName === "BUTTON" && node.textContent === label) || null;
  }
  function texts() { return allElements().map(node => node.textContent).filter(Boolean); }
  function safetyDock() {
    return document.body.children.find(node => node.id === "puppet-safety-dock") || null;
  }
  function safetyButton(label) {
    const dock = safetyDock();
    if (!dock) return null;
    return collect(dock).find(node => node.tagName === "BUTTON" && node.textContent === label) || null;
  }
  return {
    clock,
    advance,
    window,
    document,
    dialogs: window.PuppetBondDialogs,
    overlay,
    texts,
    button,
    safetyDock,
    safetyButton,
    windowListeners
  };
}

test("incoming Puppeteer Request uses a disabled Yes gate and a separate five-second Confirm screen", () => {
  const env = createDomHarness();
  const actions = [];
  env.dialogs.setActionHandler(action => {
    actions.push(action);
    if (action.type === "accept") return { ok: true, confirmReadyAt: env.clock.now + 5000 };
    return { ok: true };
  });
  assert.equal(env.dialogs.showIncomingRequest({
    requesterMemberNumber: 2,
    requesterName: "Alice",
    transactionId: "tx-1",
    readyAt: env.clock.now + 5000
  }), true);
  assert.ok(env.texts().includes("Puppeteer Request"));
  assert.ok(env.texts().includes("Alice (2) wants to become your sole Puppeteer."));
  const no = env.button("No");
  const yes = env.button("Yes (5)");
  assert.ok(no && yes);
  assert.equal(no.disabled, false, "No must be available immediately");
  assert.equal(yes.disabled, true, "Yes must be disabled during the five-second gate");
  env.button("Yes (5)").click();
  assert.equal(actions.length, 0, "a disabled Yes must not send Accept");
  env.button("No").click();
  assert.deepEqual(plain(actions.at(-1)), { type: "decline", transactionId: "tx-1" });

  // Fresh popup for the full accept flow.
  env.dialogs.showIncomingRequest({
    requesterMemberNumber: 2,
    requesterName: "Alice",
    transactionId: "tx-2",
    readyAt: env.clock.now + 5000
  });
  env.advance(4999);
  const almost = env.button("Yes (1)");
  assert.ok(almost, "Yes keeps a 1-second label just before the gate ends");
  assert.equal(almost.disabled, true, "Yes is still disabled at 4999ms");
  assert.equal(env.button("Yes"), null, "Yes has no enabled label before five seconds");
  env.advance(1);
  const readyYes = env.button("Yes");
  assert.ok(readyYes, "Yes label appears after five seconds");
  assert.equal(readyYes.disabled, false);
  actions.length = 0;
  readyYes.click();
  assert.deepEqual(plain(actions), [{ type: "accept", transactionId: "tx-2" }]);

  // Separate confirmation screen with its own countdown.
  assert.ok(env.texts().includes("Confirm Tether"));
  const confirm = env.button("Confirm (5)");
  assert.ok(confirm);
  assert.equal(confirm.disabled, true);
  env.button("Confirm (5)").click();
  assert.equal(actions.length, 1, "disabled Confirm must not send");
  env.advance(4999);
  assert.equal(env.button("Confirm"), null);
  env.advance(1);
  const readyConfirm = env.button("Confirm");
  assert.ok(readyConfirm);
  assert.equal(readyConfirm.disabled, false);
  readyConfirm.click();
  assert.deepEqual(plain(actions.at(-1)), { type: "confirm", transactionId: "tx-2" });
  assert.equal(env.button("Confirm"), null, "confirmation screen is replaced by waiting state");
});

test("own profile shows the Puppeteer Control Centre and persists the Allow Tether Requests toggle", () => {
  const env = createDomHarness();
  const actions = [];
  let record = {
    parent: null, children: [], blocked: false, allowRequests: true,
    blockedMembers: [], pendingTransaction: null
  };
  env.window.PuppetBondSession = {
    getVerifiedRecord: () => record,
    isLocallyBlocked: () => record.blocked === true,
    isRequestsAllowed: () => record.allowRequests !== false
  };
  env.dialogs.setActionHandler(action => {
    actions.push(action);
    if (action.type === "allowRequests") {
      record = { ...record, allowRequests: action.enabled };
      return { ok: true, allowRequests: action.enabled };
    }
    return { ok: true };
  });
  env.dialogs.showMenu({
    memberNumber: 1,
    playerName: "Me",
    roomPlayers: [],
    record
  });
  assert.ok(env.texts().includes("Puppeteer Control Centre"));
  assert.ok(env.texts().includes("TETHERED BY"));
  assert.ok(env.texts().includes("YOUR PUPPETS"));
  assert.ok(env.texts().includes("Not tethered"));
  assert.ok(env.button("Enable Block Puppeteer"), "Block Puppeteer is available while unconnected");
  const disable = env.button("Disable Tether Requests");
  assert.ok(disable);
  disable.click();
  assert.deepEqual(plain(actions[0]), { type: "allowRequests", enabled: false });
  assert.ok(env.button("Enable Tether Requests"));
  assert.ok(env.texts().includes("Disabled"));
  const enable = env.button("Enable Tether Requests");
  enable.click();
  assert.deepEqual(plain(actions[1]), { type: "allowRequests", enabled: true });
  assert.ok(env.button("Disable Tether Requests"));
});

test("peer profile shows Request Tether and gives clear feedback after sending", () => {
  const env = createDomHarness();
  const actions = [];
  env.dialogs.setActionHandler(action => {
    actions.push(action);
    return { ok: true };
  });
  env.dialogs.showPeerMenu({
    memberNumber: 1,
    playerName: "Me",
    targetMemberNumber: 2,
    targetName: "Alice",
    record: { parent: null, children: [], blocked: false, allowRequests: true, blockedMembers: [] }
  });
  assert.ok(env.texts().includes("Request Tether"));
  assert.ok(env.texts().some(text => text.includes("You are requesting to become their sole Puppeteer.")));
  const request = env.button("Request Tether");
  assert.ok(request);
  assert.equal(request.disabled, false);
  request.click();
  assert.deepEqual(plain(actions[0]), { type: "request", targetMemberNumber: 2, targetName: "Alice" });
  assert.ok(env.texts().some(text => text.includes("Tether request sent to Alice")));
});

test("Safeword and Unblock controls remain available in the persistent safety dock", () => {
  const env = createDomHarness();
  const actions = [];
  env.dialogs.setActionHandler(action => {
    actions.push(action);
    return { ok: true };
  });
  env.dialogs.syncSafety({ hasPuppetBond: true, locallyBlocked: false });
  let dock = env.safetyDock();
  assert.ok(dock);
  assert.equal(dock.hidden, false);
  const safeword = env.safetyButton("Safeword");
  assert.ok(safeword);
  assert.equal(safeword.hidden, false);
  assert.equal(safeword.disabled, false);
  safeword.click();
  assert.deepEqual(plain(actions[0]), { type: "safeword" });

  env.dialogs.syncSafety({ hasPuppetBond: false, locallyBlocked: true });
  dock = env.safetyDock();
  assert.equal(dock.hidden, false);
  assert.equal(env.safetyButton("Safeword").hidden, true);
  const unblock = env.safetyButton("Disable Block Puppeteer");
  assert.ok(unblock);
  assert.equal(unblock.hidden, false);
  unblock.click();
  assert.deepEqual(plain(actions.at(-1)), { type: "localBlock", enabled: false });
});

function loadStorage(initialRecord) {
  const player = { MemberNumber: 1, ExtensionSettings: { PuppetClient: initialRecord } };
  let syncCalls = 0;
  const window = {
    console,
    Player: player,
    localStorage: { getItem: () => null },
    ServerPlayerExtensionSettingsSync() { syncCalls += 1; }
  };
  const context = vm.createContext({ window, console });
  vm.runInContext(storageSource, context, { filename: "Core/Storage.js" });
  return {
    window,
    player,
    create: () => window.PuppetClientStorage.create(1),
    syncCalls: () => syncCalls
  };
}

test("storage migrates old account records without allowRequests and preserves feature settings", () => {
  const oldRecord = {
    schemaVersion: 1,
    memberNumber: "1",
    revision: 3,
    relationship: {
      schemaVersion: 1,
      memberNumber: "1",
      revision: 2,
      parent: null,
      children: [],
      seal: null,
      sealedPuppets: [],
      blockedMembers: [],
      cooldowns: {},
      pendingTransactionId: null,
      pendingTransaction: null,
      pendingBond: null,
      settings: {}
    },
    peers: {},
    features: { sedate: { enabled: true }, "text-overlay": { text: "kept" } },
    controlSettings: {},
    panelPositions: null,
    migrations: { textOverlay: true, panelPositions: true }
  };
  const env = loadStorage(oldRecord);
  const store = env.create();
  const snapshot = store.getSnapshot();
  assert.equal(snapshot.relationship.allowRequests, true);
  assert.equal(snapshot.relationship.blocked, false);
  assert.deepEqual(plain(snapshot.features), oldRecord.features);
  assert.equal(env.syncCalls() >= 1, true);
});
