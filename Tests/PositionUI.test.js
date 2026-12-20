"use strict";

// UI tests for the compact Position Controller workspace using a fake DOM and
// fake control-panel context: independent arm/leg columns, All Fours, confirmed
// only state, pending/error/disconnected feedback, Position Lock and cleanup.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
const sharedSource = read("Features/Position-Controller-Shared.js");
const controlSource = read("Features/Controls/Position-Controller.js");

function plain(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function collect(node, output = []) {
  if (!node) return output;
  output.push(node);
  for (const child of node.children || []) collect(child, output);
  return output;
}

function textOf(node) {
  return collect(node).map(item => String(item.textContent || "")).join(" ");
}

function hasClass(node, name) {
  return String(node.className || "").split(/\s+/).includes(name);
}

class FakeElement {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parent = null;
    this.attributes = {};
    this.dataset = {};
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
    this.src = "";
    this.style = {};
    const self = this;
    this.classList = {
      add(...names) {
        const set = new Set(String(self.className || "").split(/\s+/).filter(Boolean));
        for (const name of names) set.add(name);
        self.className = [...set].join(" ");
      },
      remove(...names) {
        const set = new Set(String(self.className || "").split(/\s+/).filter(Boolean));
        for (const name of names) set.delete(name);
        self.className = [...set].join(" ");
      },
      toggle(name, value) {
        const set = new Set(String(self.className || "").split(/\s+/).filter(Boolean));
        if (value === undefined ? !set.has(name) : value) set.add(name);
        else set.delete(name);
        self.className = [...set].join(" ");
      },
      contains(name) { return hasClass(self, name); }
    };
  }
  setAttribute(name, value) {
    this.attributes[String(name)] = String(value);
    if (name === "id") this.id = String(value);
    if (String(name).startsWith("data-")) {
      const camel = String(name).slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
      this.dataset[camel] = String(value);
    }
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
    for (const handler of [...(this.listeners[type] || [])]) {
      handler({ target: this, preventDefault() {}, stopPropagation() {}, ...event });
    }
  }
  click() {
    if (this.disabled) return;
    this.dispatch("click");
  }
  append(...nodes) { for (const node of nodes) this.appendChild(node); }
  appendChild(node) {
    if (!node) return node;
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
}

function createDocument() {
  const head = new FakeElement("head");
  const body = new FakeElement("body");
  const document = {
    head, body, documentElement: body,
    createElement(tag) { return new FakeElement(tag); },
    getElementById(id) {
      return [...collect(head), ...collect(body)].find(node => node.id === id) || null;
    }
  };
  return { document, head, body };
}

function createHarness(options = {}) {
  const dom = createDocument();
  const workspace = new FakeElement("section");
  const sent = [];
  let requestSeq = 0;
  let responseHandler = null;
  let selectionHandler = null;
  let statusHandler = null;
  let control = null;
  let selected = options.selected === undefined
    ? { id: "2", label: "Alice", bonded: true, metadata: {} }
    : options.selected;
  let controlRecord = options.controlRecord || null;
  const window = {
    console,
    document: dom.document,
    PuppetBondSession: options.session,
    addEventListener() {},
    removeEventListener() {},
    PuppetClientControlPanel: {
      registerControl(definition) { control = definition; return () => {}; }
    }
  };
  window.window = window;
  const context = {
    getSelectedParticipant: () => selected,
    getParticipants: () => (selected ? [selected] : []),
    sendCommand(command, payload, participantId) {
      requestSeq += 1;
      const requestId = "req-" + requestSeq;
      sent.push({ command, payload: plain(payload), participantId: String(participantId), requestId });
      return requestId;
    },
    onResponse(handler) { responseHandler = handler; return () => { if (responseHandler === handler) responseHandler = null; }; },
    onSelectionChange(handler) { selectionHandler = handler; return () => { if (selectionHandler === handler) selectionHandler = null; }; },
    onParticipantStatus(handler) { statusHandler = handler; return () => { if (statusHandler === handler) statusHandler = null; }; },
    getControlState() { return controlRecord; },
    getControlStatus() { return controlRecord ? { status: controlRecord.status, revision: controlRecord.revision } : null; },
    getSetting() { return null; },
    setSetting() {},
    setStatus() {}
  };
  const sandbox = vm.createContext({
    window, document: dom.document, console, Date, Math, JSON, Object, Array, Number,
    String, Boolean, RegExp, Map, Set, Promise, encodeURIComponent,
    setTimeout, clearTimeout
  });
  vm.runInContext(sharedSource, sandbox, { filename: "Features/Position-Controller-Shared.js" });
  vm.runInContext(controlSource, sandbox, { filename: "Features/Controls/Position-Controller.js" });
  assert.ok(control, "Position Controller control must register");
  const cleanup = control.mount(context, workspace);
  const all = () => collect(workspace);
  const byAria = label => all().find(node => node.getAttribute && node.getAttribute("aria-label") === label);
  const byClass = className => all().filter(node => hasClass(node, className));
  const shared = window.PuppetClientPositionShared;

  function availability(overrides = {}) {
    const arms = Object.fromEntries(shared.ARM_POSITIONS.map(item => [item.key, { available: true, code: null, message: null }]));
    const legs = Object.fromEntries(shared.LEG_POSITIONS.map(item => [item.key, { available: true, code: null, message: null }]));
    return {
      arms: { ...arms, ...(overrides.arms || {}) },
      legs: { ...legs, ...(overrides.legs || {}) },
      allfours: { available: true, code: null, message: null, ...(overrides.allfours || {}) }
    };
  }

  const snapshot = (overrides = {}) => {
    const mode = overrides.mode || "individual";
    const base = {
      controlId: "position-controller",
      revision: 1,
      mode,
      armPosition: mode === "allfours" ? null : "down",
      legPosition: mode === "allfours" ? null : "stand",
      lockEnabled: false,
      locked: false,
      lockState: "disabled",
      available: true,
      reason: null,
      pose: mode === "allfours"
        ? { active: ["AllFours"], mapping: { BodyFull: "AllFours" } }
        : { active: ["BaseUpper", "BaseLower"], mapping: { BodyUpper: "BaseUpper", BodyLower: "BaseLower" } },
      availability: availability(),
      capabilities: { poseApi: true, availabilityApi: true, syncApi: true, lockEnforcement: true, ready: true },
      lastResult: null,
      ...overrides
    };
    if (mode === "allfours" && !("armPosition" in overrides)) base.armPosition = null;
    if (mode === "allfours" && !("legPosition" in overrides)) base.legPosition = null;
    if (base.lockEnabled) base.locked = true;
    return base;
  };

  const isSelected = node => {
    if (!node) return false;
    const cls = String(node.className || "");
    return node.getAttribute("aria-pressed") === "true" ||
      (/selected/i.test(cls) && !/unselected/i.test(cls));
  };
  const isPending = node => !!node && /pending/i.test(String(node.className || ""));
  const armTile = key => {
    const item = shared.ARM_POSITIONS.find(entry => entry.key === key);
    return all().find(node => node.getAttribute && node.getAttribute("data-arm-position") === key) ||
      all().find(node => node.tagName === "BUTTON" && item && [item.label, item.title, item.shortLabel]
        .filter(Boolean).some(text => node.getAttribute("aria-label") === text || node.title === text));
  };
  const legTile = key => {
    const item = shared.LEG_POSITIONS.find(entry => entry.key === key);
    return all().find(node => node.getAttribute && node.getAttribute("data-leg-position") === key) ||
      all().find(node => node.tagName === "BUTTON" && item && [item.label, item.title, item.shortLabel]
        .filter(Boolean).some(text => node.getAttribute("aria-label") === text || node.title === text));
  };
  const allFoursTile = () => all().find(node =>
    (node.getAttribute && node.getAttribute("data-all-fours") !== null) ||
    (node.tagName === "BUTTON" && /all fours/i.test(node.getAttribute("aria-label") || "") &&
      !(node.getAttribute("data-arm-position") || node.getAttribute("data-leg-position")))
  ) || all().find(node => node.tagName === "BUTTON" && /all fours/i.test(textOf(node)) &&
    !/arm|leg/i.test(textOf(node)));
  const lockToggle = () => all().find(node => node.tagName === "INPUT" &&
    (/position lock/i.test(node.getAttribute("aria-label") || "") ||
      /position lock/i.test(node.title || ""))) ||
    all().find(node => node.tagName === "INPUT" && node.parent && /position lock/i.test(textOf(node.parent)));

  return {
    window, dom, workspace, context, sent, all, byAria, byClass, shared, snapshot, availability,
    armTile, legTile, allFoursTile, lockToggle, isSelected, isPending, cleanup,
    setSelected(peer) { selected = peer; },
    emitSelection(peer) { if (peer !== undefined) selected = peer; if (selectionHandler) selectionHandler(selected); },
    emitStatus(peer) {
      if (peer !== undefined) selected = peer;
      if (statusHandler) statusHandler(peer === undefined ? selected : peer);
    },
    respond(message) {
      const last = sent[sent.length - 1];
      const payload = {
        from: last ? last.participantId : "2",
        requestId: last ? last.requestId : "req-0",
        command: last ? last.command : "",
        status: "ok", result: null, error: null, ...message
      };
      if (responseHandler) responseHandler(payload);
    },
    respondTo(requestId, message) {
      const entry = sent.find(item => item.requestId === requestId);
      const payload = {
        from: entry ? entry.participantId : "2",
        requestId,
        command: entry ? entry.command : "",
        status: "ok", result: null, error: null, ...message
      };
      if (responseHandler) responseHandler(payload);
    },
    lastSent() { return sent[sent.length - 1]; }
  };
}

test("workspace renders compact arm and leg columns, ordered compact tiles and a distinct All Fours action", () => {
  const h = createHarness();
  assert.equal(h.sent.length, 1, "mount requests authoritative state only");
  assert.equal(h.sent[0].command, "positionController.get");
  for (const arm of h.shared.ARM_POSITIONS) {
    const tile = h.armTile(arm.key);
    assert.ok(tile, "missing arm tile " + arm.key);
    assert.equal(tile.tagName, "BUTTON");
    assert.equal(tile.type, "button");
    assert.equal(tile.getAttribute("aria-pressed"), "false");
    assert.ok(tile.getAttribute("aria-label") || tile.title, "tile has accessible label " + arm.key);
    const icon = collect(tile).some(node => node.tagName === "IMG" && /^data:image\/svg\+xml/.test(node.src || ""));
    assert.ok(icon, "arm tile has an icon for " + arm.key);
  }
  for (const leg of h.shared.LEG_POSITIONS) {
    const tile = h.legTile(leg.key);
    assert.ok(tile, "missing leg tile " + leg.key);
    assert.equal(tile.tagName, "BUTTON");
    assert.equal(tile.getAttribute("aria-pressed"), "false");
    assert.ok(tile.getAttribute("aria-label") || tile.title, "tile has accessible label " + leg.key);
    const icon = collect(tile).some(node => node.tagName === "IMG" && /^data:image\/svg\+xml/.test(node.src || ""));
    assert.ok(icon, "leg tile has an icon for " + leg.key);
  }
  const armTiles = h.all().filter(node => node.getAttribute && node.getAttribute("data-arm-position") !== null);
  const legTiles = h.all().filter(node => node.getAttribute && node.getAttribute("data-leg-position") !== null);
  assert.equal(armTiles.length, 6, "exactly six arm options render");
  assert.equal(legTiles.length, 4, "exactly four leg options render");
  assert.deepEqual(armTiles.map(node => node.getAttribute("data-arm-position")),
    ["down", "yoked", "up", "back", "elbows", "wrists"]);
  assert.deepEqual(legTiles.map(node => node.getAttribute("data-leg-position")),
    ["stand", "closed", "kneel", "kneelspread"]);
  const allFours = h.allFoursTile();
  assert.ok(allFours, "one All Fours button renders");
  assert.equal(allFours.tagName, "BUTTON");
  assert.equal(allFours.getAttribute("data-arm-position"), null, "All Fours is not an arm tile");
  assert.equal(allFours.getAttribute("data-leg-position"), null, "All Fours is not a leg tile");
  assert.equal(h.all().filter(node => node.tagName === "BUTTON" && /all fours/i.test(
    (node.getAttribute("aria-label") || "") + " " + textOf(node))).filter(node =>
    node.getAttribute("data-arm-position") === null && node.getAttribute("data-leg-position") === null).length >= 1, true);
  assert.equal(h.all().some(node => node.getAttribute && node.getAttribute("data-position") !== null), false,
    "old 25-combination full-body grid is gone");
  h.cleanup();
});

test("confirmed screenshot state highlights second arm (yoked), third leg (kneel) and not All Fours", () => {
  const h = createHarness();
  h.respond({
    command: "positionController.get",
    result: h.snapshot({ revision: 3, armPosition: "yoked", legPosition: "kneel" })
  });
  assert.equal(h.isSelected(h.armTile("yoked")), true, "second arm is highlighted");
  assert.equal(h.isSelected(h.armTile("down")), false);
  assert.equal(h.isSelected(h.legTile("kneel")), true, "third leg is highlighted");
  assert.equal(h.isSelected(h.legTile("closed")), false);
  assert.equal(h.isSelected(h.legTile("stand")), false);
  assert.equal(h.isSelected(h.allFoursTile()), false, "All Fours is not highlighted");
  assert.equal(h.armTile("yoked").getAttribute("aria-pressed"), "true");
  assert.equal(h.legTile("kneel").getAttribute("aria-pressed"), "true");
  assert.equal(h.allFoursTile().getAttribute("aria-pressed"), "false");
  const text = textOf(h.workspace);
  assert.match(text, /individual/i);
  assert.match(text, /Yoked|Arms Spread/i);
  assert.match(text, /Kneel/i);
  const lock = h.lockToggle();
  assert.ok(lock, "Position Lock toggle exists");
  assert.equal(lock.checked, false);
  assert.equal(h.sent.filter(item => item.command === "positionController.set").length, 0);
  h.cleanup();
});

test("arm click sends an arm-only delta, shows pending without optimistic highlight, confirms and handles rejection", () => {
  const h = createHarness();
  h.respond({ command: "positionController.get", result: h.snapshot({ revision: 2 }) });
  h.armTile("yoked").click();
  const sent = h.lastSent();
  assert.equal(sent.command, "positionController.set");
  assert.equal(sent.participantId, "2");
  assert.equal(sent.payload.armPosition, "yoked");
  assert.equal(sent.payload.lockEnabled, false);
  assert.equal(sent.payload.legPosition, undefined, "arm click must not send a stale leg component");
  assert.equal(h.isSelected(h.armTile("yoked")), false, "must not optimistically highlight");
  assert.equal(h.isPending(h.armTile("yoked")), true, "requested arm is pending");
  assert.match(textOf(h.workspace), /Sending Position|Awaiting Puppet Confirmation/i);
  assert.equal(h.armTile("up").disabled, true, "controls wait for confirmation");

  h.respondTo(sent.requestId, {
    command: "positionController.set", status: "error",
    error: { message: "This position is unavailable with the Puppet's current restraints." }
  });
  assert.equal(h.isSelected(h.armTile("yoked")), false);
  assert.match(textOf(h.workspace), /rejected/i);
  assert.match(textOf(h.workspace), /unavailable with the Puppet's current restraints/);
  assert.equal(h.isSelected(h.armTile("down")), true, "previous confirmed arm stays selected");
  assert.equal(h.isSelected(h.legTile("stand")), true, "leg stays selected");

  h.armTile("yoked").click();
  const retry = h.lastSent();
  h.respondTo(retry.requestId, {
    command: "positionController.set", status: "ok",
    result: h.snapshot({ revision: 4, armPosition: "yoked", legPosition: "stand" })
  });
  assert.equal(h.isSelected(h.armTile("yoked")), true);
  assert.equal(h.isSelected(h.armTile("down")), false);
  assert.match(textOf(h.workspace), /Position Active|Confirmed|active/i);

  const count = h.sent.length;
  h.armTile("yoked").click();
  assert.equal(h.sent.length, count, "already active arm sends no duplicate command");
  h.cleanup();
});

test("leg click sends a leg-only delta and leaves the selected arm independent", () => {
  const h = createHarness();
  h.respond({
    command: "positionController.get",
    result: h.snapshot({ revision: 2, armPosition: "yoked", legPosition: "stand" })
  });
  assert.equal(h.isSelected(h.armTile("yoked")), true);
  h.legTile("kneel").click();
  const sent = h.lastSent();
  assert.equal(sent.command, "positionController.set");
  assert.equal(sent.payload.legPosition, "kneel");
  assert.equal(sent.payload.lockEnabled, false);
  assert.equal(sent.payload.armPosition, undefined, "leg click must not send a stale arm component");
  assert.equal(h.isSelected(h.legTile("kneel")), false, "must not optimistically highlight");
  assert.equal(h.isPending(h.legTile("kneel")), true);
  assert.equal(h.isSelected(h.armTile("yoked")), true, "arm highlight stays visible while leg is pending");
  h.respondTo(sent.requestId, {
    command: "positionController.set", status: "ok",
    result: h.snapshot({ revision: 3, armPosition: "yoked", legPosition: "kneel" })
  });
  assert.equal(h.isSelected(h.armTile("yoked")), true, "arm highlight is preserved after leg confirmation");
  assert.equal(h.isSelected(h.legTile("kneel")), true);
  assert.equal(h.isSelected(h.allFoursTile()), false);
  h.cleanup();
});

test("All Fours sends a combined mode command, clears both highlights and leaving restores individual highlights", () => {
  const h = createHarness();
  h.respond({
    command: "positionController.get",
    result: h.snapshot({ revision: 2, armPosition: "yoked", legPosition: "kneel" })
  });
  h.allFoursTile().click();
  const sent = h.lastSent();
  assert.equal(sent.command, "positionController.set");
  assert.deepEqual(plain(sent.payload), { mode: "allfours", lockEnabled: false });
  assert.equal(h.isSelected(h.allFoursTile()), false, "must not optimistically highlight All Fours");
  assert.equal(h.isPending(h.allFoursTile()), true);
  assert.equal(h.isSelected(h.armTile("yoked")), true, "previous individual highlight remains confirmed until response");
  h.respondTo(sent.requestId, {
    command: "positionController.set", status: "ok",
    result: h.snapshot({ revision: 3, mode: "allfours" })
  });
  assert.equal(h.isSelected(h.allFoursTile()), true, "All Fours is highlighted");
  for (const arm of h.shared.ARM_POSITIONS) assert.equal(h.isSelected(h.armTile(arm.key)), false, "arm highlight cleared " + arm.key);
  for (const leg of h.shared.LEG_POSITIONS) assert.equal(h.isSelected(h.legTile(leg.key)), false, "leg highlight cleared " + leg.key);
  assert.match(textOf(h.workspace), /All Fours/);

  h.armTile("up").click();
  const leave = h.lastSent();
  assert.equal(leave.command, "positionController.set");
  assert.equal(leave.payload.armPosition, "up");
  assert.equal(leave.payload.lockEnabled, false);
  assert.equal(leave.payload.mode === undefined || leave.payload.mode === "individual", true);
  h.respondTo(leave.requestId, {
    command: "positionController.set", status: "ok",
    result: h.snapshot({ revision: 4, mode: "individual", armPosition: "up", legPosition: "kneel" })
  });
  assert.equal(h.isSelected(h.allFoursTile()), false, "All Fours highlight is removed");
  assert.equal(h.isSelected(h.armTile("up")), true);
  assert.equal(h.isSelected(h.legTile("kneel")), true);

  h.allFoursTile().click();
  const reenter = h.lastSent();
  h.respondTo(reenter.requestId, {
    command: "positionController.set", status: "ok",
    result: h.snapshot({ revision: 5, mode: "allfours" })
  });
  h.legTile("closed").click();
  const leaveLeg = h.lastSent();
  assert.equal(leaveLeg.payload.legPosition, "closed");
  h.respondTo(leaveLeg.requestId, {
    command: "positionController.set", status: "ok",
    result: h.snapshot({ revision: 6, mode: "individual", armPosition: "up", legPosition: "closed" })
  });
  assert.equal(h.isSelected(h.armTile("up")), true);
  assert.equal(h.isSelected(h.legTile("closed")), true);
  assert.equal(h.isSelected(h.allFoursTile()), false);
  h.cleanup();
});

test("unavailable arm, leg and All Fours controls are disabled with reasons and cannot send", () => {
  const h = createHarness();
  h.respond({
    command: "positionController.get",
    result: h.snapshot({
      availability: h.availability({
        arms: { yoked: { available: false, code: "POSITION_UNAVAILABLE", message: "Arms are restrained." } },
        legs: { kneel: { available: false, code: "POSITION_UNAVAILABLE", message: "Legs are restrained." } },
        allfours: { available: false, code: "POSITION_UNAVAILABLE", message: "All Fours is unavailable with the Puppet's current restraints." }
      })
    })
  });
  const arm = h.armTile("yoked");
  assert.equal(arm.disabled, true);
  assert.match(String(arm.className), /unavailable|disabled/);
  assert.match(arm.title + " " + (arm.getAttribute("aria-label") || ""), /restrained/);
  const leg = h.legTile("kneel");
  assert.equal(leg.disabled, true);
  assert.match(String(leg.className), /unavailable|disabled/);
  const allFours = h.allFoursTile();
  assert.equal(allFours.disabled, true);
  assert.match(String(allFours.className), /unavailable|disabled/);
  const count = h.sent.length;
  arm.click();
  leg.click();
  allFours.click();
  assert.equal(h.sent.length, count, "unavailable options cannot send");
  assert.equal(h.armTile("down").disabled, false, "available arm tiles remain usable");
  h.cleanup();
});

test("Position Lock toggle is confirmed-only, reverts on rejection and releases cleanly", () => {
  const h = createHarness();
  h.respond({ command: "positionController.get", result: h.snapshot({ revision: 2, armPosition: "yoked", legPosition: "kneel" }) });
  const lock = h.lockToggle();
  assert.ok(lock, "Position Lock toggle exists");
  assert.equal(lock.checked, false);
  lock.checked = true;
  lock.dispatch("change");
  assert.equal(lock.checked, false, "switch must revert until Puppet confirmation");
  let sent = h.lastSent();
  assert.equal(sent.command, "positionController.set");
  assert.equal(sent.payload.lockEnabled, true);
  assert.match(textOf(h.workspace), /Enabling Position Lock|Awaiting Puppet Confirmation/i);

  h.respondTo(sent.requestId, {
    command: "positionController.set", status: "error",
    error: { message: "The switch could not be enabled." }
  });
  assert.equal(lock.checked, false);
  assert.match(textOf(h.workspace), /Position Lock was rejected/i);

  lock.checked = true;
  lock.dispatch("change");
  sent = h.lastSent();
  h.respondTo(sent.requestId, {
    command: "positionController.set", status: "ok",
    result: h.snapshot({ revision: 3, armPosition: "yoked", legPosition: "kneel", lockEnabled: true, lockState: "active" })
  });
  assert.equal(h.isSelected(h.armTile("yoked")), true);
  assert.equal(h.isSelected(h.legTile("kneel")), true);
  assert.equal(lock.checked, true);
  assert.match(textOf(h.workspace), /Position Lock is ON|Locked/i);

  lock.checked = false;
  lock.dispatch("change");
  assert.equal(lock.checked, true, "must not optimistically turn OFF");
  sent = h.lastSent();
  assert.equal(sent.payload.lockEnabled, false);
  h.respondTo(sent.requestId, {
    command: "positionController.set", status: "ok",
    result: h.snapshot({ revision: 4, armPosition: "yoked", legPosition: "kneel", lockEnabled: false, lockState: "disabled" })
  });
  assert.equal(lock.checked, false);
  assert.match(textOf(h.workspace), /Lock Released|Position Lock is OFF|disabled/i);
  h.cleanup();
});

test("changing arm while locked keeps the lock and preserves the old lock on failure", () => {
  const h = createHarness();
  h.respond({
    command: "positionController.get",
    result: h.snapshot({ revision: 2, armPosition: "yoked", legPosition: "kneel", lockEnabled: true, lockState: "active" })
  });
  assert.equal(h.lockToggle().checked, true);
  h.armTile("back").click();
  const sent = h.lastSent();
  assert.equal(sent.payload.armPosition, "back");
  assert.equal(sent.payload.lockEnabled, true, "locked arm change keeps lockEnabled");
  assert.match(textOf(h.workspace), /Updating Locked Position|Awaiting Puppet Confirmation/i);
  h.respondTo(sent.requestId, {
    command: "positionController.set", status: "error",
    error: { message: "Bondage Club did not accept this position with the Puppet's current restraints." }
  });
  assert.equal(h.isSelected(h.armTile("yoked")), true, "previous arm stays selected");
  assert.equal(h.isSelected(h.armTile("back")), false);
  assert.equal(h.isSelected(h.legTile("kneel")), true, "leg stays selected");
  assert.equal(h.lockToggle().checked, true, "valid lock remains active after failure");
  assert.match(textOf(h.workspace), /Position Lock is ON|Locked/i);

  h.armTile("back").click();
  const retry = h.lastSent();
  h.respondTo(retry.requestId, {
    command: "positionController.set", status: "ok",
    result: h.snapshot({ revision: 3, armPosition: "back", legPosition: "kneel", lockEnabled: true, lockState: "active" })
  });
  assert.equal(h.isSelected(h.armTile("back")), true);
  assert.equal(h.isSelected(h.legTile("kneel")), true);
  assert.equal(h.lockToggle().checked, true);
  assert.match(textOf(h.workspace), /Position Lock active|Position Lock is ON|Locked/i);
  h.cleanup();
});

test("disconnected, no target and missing capabilities disable all controls honestly", () => {
  const disconnected = createHarness({ selected: { id: "2", label: "Alice", bonded: false, metadata: {} } });
  assert.equal(disconnected.sent.length, 0);
  assert.equal(disconnected.armTile("yoked").disabled, true);
  assert.equal(disconnected.legTile("kneel").disabled, true);
  assert.equal(disconnected.allFoursTile().disabled, true);
  assert.equal(disconnected.lockToggle().disabled, true);
  assert.match(textOf(disconnected.workspace), /Puppet disconnected/i);
  disconnected.armTile("yoked").click();
  assert.equal(disconnected.sent.length, 0);
  disconnected.cleanup();

  const blockedTarget = createHarness();
  blockedTarget.respond({
    command: "positionController.get",
    result: blockedTarget.snapshot({
      revision: 2, armPosition: "yoked", legPosition: "kneel", available: false,
      reason: { code: "POSITION_UNAVAILABLE", message: "This combination is unavailable with the Puppet's current restraints." },
      availability: blockedTarget.availability({
        arms: { yoked: { available: false, code: "POSITION_UNAVAILABLE", message: "Arms are restrained." } }
      })
    })
  });
  assert.equal(blockedTarget.lockToggle().disabled, true, "unavailable current target cannot be locked");
  const before = blockedTarget.sent.length;
  blockedTarget.lockToggle().checked = true;
  blockedTarget.lockToggle().dispatch("change");
  assert.equal(blockedTarget.sent.length, before);
  blockedTarget.cleanup();

  const noCaps = createHarness();
  noCaps.respond({
    command: "positionController.get",
    result: noCaps.snapshot({
      revision: 2,
      capabilities: { poseApi: false, availabilityApi: false, syncApi: false, lockEnforcement: false, ready: false }
    })
  });
  assert.equal(noCaps.armTile("yoked").disabled, true);
  assert.equal(noCaps.legTile("kneel").disabled, true);
  assert.equal(noCaps.allFoursTile().disabled, true);
  assert.equal(noCaps.lockToggle().disabled, true);
  assert.match(textOf(noCaps.workspace), /Position Controller is unavailable|unavailable/i);
  noCaps.cleanup();
});

test("selection switch clears pending work, ignores old peer responses and requests only the new peer", () => {
  const h = createHarness();
  h.respond({ command: "positionController.get", result: h.snapshot({ revision: 2 }) });
  h.armTile("back").click();
  const oldPending = h.lastSent();
  h.emitSelection({ id: "3", label: "Bea", bonded: true, metadata: {} });
  const gets = h.sent.filter(item => item.command === "positionController.get");
  assert.equal(gets[gets.length - 1].participantId, "3");
  assert.equal(h.isPending(h.armTile("back")), false, "pending work is cleared on selection switch");
  h.setSelected({ id: "3", label: "Bea", bonded: true, metadata: {} });
  h.respondTo(oldPending.requestId, {
    from: "2", command: "positionController.set", status: "ok",
    result: h.snapshot({ revision: 5, armPosition: "back", legPosition: "stand" })
  });
  assert.equal(h.isSelected(h.armTile("back")), false, "old peer response must be ignored");
  const newGet = gets[gets.length - 1];
  h.respondTo(newGet.requestId, {
    from: "3", command: "positionController.get", status: "ok",
    result: h.snapshot({ revision: 6, armPosition: "up", legPosition: "closed" })
  });
  assert.equal(h.isSelected(h.armTile("up")), true);
  assert.equal(h.isSelected(h.legTile("closed")), true);
  assert.match(textOf(h.workspace), /Up|OverTheHead/i);
  assert.match(textOf(h.workspace), /Closed/i);
  h.cleanup();
});

test("presence updates newer revisions, ignores stale revisions, and reflects temporarily unavailable lock", () => {
  const h = createHarness();
  h.respond({ command: "positionController.get", result: h.snapshot({ revision: 2 }) });
  const peer = {
    id: "2", label: "Alice", bonded: true,
    metadata: {
      positionController: h.snapshot({
        revision: 4, armPosition: "up", legPosition: "closed", lockEnabled: true, lockState: "active"
      })
    }
  };
  h.emitStatus(peer);
  assert.equal(h.isSelected(h.armTile("up")), true);
  assert.equal(h.isSelected(h.legTile("closed")), true);
  assert.equal(h.lockToggle().checked, true);
  const stale = {
    ...peer,
    metadata: {
      positionController: h.snapshot({ revision: 3, armPosition: "yoked", legPosition: "kneel" })
    }
  };
  h.emitStatus(stale);
  assert.equal(h.isSelected(h.armTile("up")), true, "stale presence ignored");
  assert.equal(h.isSelected(h.legTile("closed")), true);
  const unavailable = {
    ...peer,
    metadata: {
      positionController: h.snapshot({
        revision: 5, armPosition: "up", legPosition: "closed",
        lockEnabled: true, lockState: "temporarily-unavailable",
        available: false, reason: { code: "POSITION_UNAVAILABLE", message: "This position is unavailable with the Puppet's current restraints." },
        pose: { active: ["BaseUpper", "BaseLower"], mapping: { BodyUpper: "BaseUpper", BodyLower: "BaseLower" } }
      })
    }
  };
  h.emitStatus(unavailable);
  assert.match(textOf(h.workspace), /Position Lock could not be maintained|cannot currently|unavailable/i);
  assert.match(textOf(h.workspace), /unavailable with the Puppet's current restraints/);
  assert.doesNotMatch(textOf(h.workspace), /Position Lock is ON — the Puppet confirmed/);
  h.cleanup();
});

test("cleanup removes DOM and listeners and ignores late responses", () => {
  const h = createHarness();
  const get = h.lastSent();
  assert.ok(h.workspace.children.length > 0);
  h.cleanup();
  assert.equal(h.workspace.children.length, 0, "cleanup removes mounted nodes");
  const before = h.sent.length;
  h.respondTo(get.requestId, { command: "positionController.get", result: h.snapshot({ armPosition: "up" }) });
  h.armTile("up")?.click();
  assert.equal(h.sent.length, before, "no command after cleanup");
});
