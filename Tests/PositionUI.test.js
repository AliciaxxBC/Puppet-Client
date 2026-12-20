"use strict";

// UI tests for the real Position Controller workspace using a fake DOM and
// fake control-panel context. Verifies the visual grid, confirmed-only state,
// pending/error/disconnected feedback, Position Lock toggle and cleanup.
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
  const byPosition = id => all().find(node => node.getAttribute && node.getAttribute("data-position") === id);
  const byClass = className => all().filter(node => hasClass(node, className));
  const shared = window.PuppetClientPositionShared;
  const snapshot = (overrides = {}) => {
    const base = {
      controlId: "position-controller",
      revision: 1,
      positionId: "stand-down",
      lockedPositionId: null,
      lockEnabled: false,
      lockState: "disabled",
      available: true,
      reason: null,
      pose: { active: ["BaseUpper", "BaseLower"], mapping: { BodyUpper: "BaseUpper", BodyLower: "BaseLower" } },
      availability: Object.fromEntries(shared.listPositions().map(item => [item.id, { available: true }])),
      capabilities: { poseApi: true, availabilityApi: true, syncApi: true, lockEnforcement: true, ready: true },
      lastResult: null,
      ...overrides
    };
    if (base.lockEnabled && !base.lockedPositionId && base.positionId) base.lockedPositionId = base.positionId;
    return base;
  };
  return {
    window, dom, workspace, context, sent, all, byAria, byPosition, byClass, shared, snapshot, cleanup,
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

test("Position Controller grid is generated from the shared catalogue with icons, labels and fallback", () => {
  const h = createHarness();
  assert.equal(h.sent.length, 1, "mount requests authoritative state only");
  assert.equal(h.sent[0].command, "positionController.get");
  const tiles = h.byClass("pc-position-tile");
  assert.equal(tiles.length, 25, "all verified positions render");
  assert.equal(h.byClass("pos-group").length, 5, "positions are grouped by verified stance/full body");
  for (const position of h.shared.listPositions()) {
    const tile = h.byPosition(position.id);
    assert.ok(tile, "missing tile " + position.id);
    assert.equal(tile.getAttribute("aria-label"), position.label);
    assert.equal(tile.getAttribute("aria-pressed"), "false");
    assert.equal(tile.title, position.label);
    assert.equal(tile.type, "button");
    const icon = tile.children.find(node => hasClass(node, "pc-position-icon"));
    assert.ok(icon, "missing icon for " + position.id);
    assert.match(icon.src, /^data:image\/svg\+xml;charset=utf-8,/);
    assert.ok(tile.children.some(node => hasClass(node, "pc-position-fallback") && node.hidden === true));
  }
  const target = h.byPosition("stand-up");
  const icon = target.children.find(node => hasClass(node, "pc-position-icon"));
  const fallback = target.children.find(node => hasClass(node, "pc-position-fallback"));
  icon.dispatch("error");
  assert.equal(icon.hidden, true);
  assert.equal(icon.getAttribute("data-fallback"), "true");
  assert.equal(fallback.hidden, false);
  h.cleanup();
});

test("confirmed state updates selected tile, summary and lock only after Puppet response", () => {
  const h = createHarness();
  h.respond({
    command: "positionController.get",
    result: h.snapshot({
      revision: 3, positionId: "stand-up",
      pose: { active: ["OverTheHead", "BaseLower"], mapping: { BodyUpper: "OverTheHead", BodyLower: "BaseLower" } }
    })
  });
  assert.equal(h.byPosition("stand-up").getAttribute("aria-pressed"), "true");
  assert.ok(h.byPosition("stand-up").className.includes("pc-position-tile--selected"));
  assert.match(textOf(h.workspace), /Standing, Arms Up/);
  assert.match(textOf(h.workspace), /Confirmed/);
  assert.equal(h.byAria("Position Lock on or off").checked, false);
  assert.equal(h.sent.filter(item => item.command === "positionController.set").length, 0);
  h.cleanup();
});

test("tile click sends exact payload, shows pending without optimistic highlight, confirms and handles rejection", () => {
  const h = createHarness();
  h.respond({ command: "positionController.get", result: h.snapshot({ revision: 2 }) });
  h.byPosition("stand-back").click();
  const sent = h.lastSent();
  assert.equal(sent.command, "positionController.set");
  assert.equal(sent.participantId, "2");
  assert.deepEqual(plain(sent.payload), { positionId: "stand-back", lockEnabled: false });
  assert.equal(h.byPosition("stand-back").getAttribute("aria-pressed"), "false", "must not optimistically highlight");
  assert.ok(h.byPosition("stand-back").className.includes("pc-position-tile--pending"));
  assert.match(textOf(h.workspace), /Sending Position — Awaiting Puppet Confirmation/);
  assert.equal(h.byPosition("stand-up").disabled, true, "controls wait for confirmation");

  h.respondTo(sent.requestId, {
    command: "positionController.set", status: "error",
    error: { message: "This position is unavailable with the Puppet's current restraints." }
  });
  assert.equal(h.byPosition("stand-back").getAttribute("aria-pressed"), "false");
  assert.match(textOf(h.workspace), /position update was rejected/);
  assert.match(textOf(h.workspace), /unavailable with the Puppet's current restraints/);
  assert.equal(h.byPosition("stand-down").getAttribute("aria-pressed"), "true", "previous confirmed position stays selected");

  h.byPosition("stand-back").click();
  const retry = h.lastSent();
  h.respondTo(retry.requestId, {
    command: "positionController.set", status: "ok",
    result: h.snapshot({
      revision: 4, positionId: "stand-back",
      pose: { active: ["BackBoxTie", "BaseLower"], mapping: { BodyUpper: "BackBoxTie", BodyLower: "BaseLower" } }
    })
  });
  assert.equal(h.byPosition("stand-back").getAttribute("aria-pressed"), "true");
  assert.equal(h.byPosition("stand-down").getAttribute("aria-pressed"), "false");
  assert.match(textOf(h.workspace), /Position Active/);

  const count = h.sent.length;
  h.byPosition("stand-back").click();
  assert.equal(h.sent.length, count, "already active position sends no duplicate command");
  assert.match(textOf(h.workspace), /Position already active/);
  h.cleanup();
});

test("unavailable tiles are disabled with a clear reason and cannot send", () => {
  const h = createHarness();
  const availability = Object.fromEntries(h.shared.listPositions().map(item => [item.id, { available: true }]));
  availability["kneel-yoked"] = { available: false, message: "This position is unavailable with the Puppet's current restraints." };
  h.respond({ command: "positionController.get", result: h.snapshot({ availability }) });
  const tile = h.byPosition("kneel-yoked");
  assert.equal(tile.disabled, true);
  assert.ok(tile.className.includes("pc-position-tile--unavailable"));
  assert.match(tile.title, /unavailable with the Puppet's current restraints/);
  const count = h.sent.length;
  tile.click();
  assert.equal(h.sent.length, count);
  h.cleanup();
});

test("Position Lock toggle is confirmed-only, reverts on rejection and releases cleanly", () => {
  const h = createHarness();
  h.respond({ command: "positionController.get", result: h.snapshot({ revision: 2 }) });
  const lock = h.byAria("Position Lock on or off");
  assert.equal(lock.checked, false);
  lock.checked = true;
  lock.dispatch("change");
  assert.equal(lock.checked, false, "switch must revert until Puppet confirmation");
  let sent = h.lastSent();
  assert.equal(sent.command, "positionController.set");
  assert.deepEqual(plain(sent.payload), { positionId: "stand-down", lockEnabled: true });
  assert.match(textOf(h.workspace), /Enabling Position Lock — Awaiting Puppet Confirmation/);

  h.respondTo(sent.requestId, {
    command: "positionController.set", status: "error",
    error: { message: "The switch could not be enabled." }
  });
  assert.equal(lock.checked, false);
  assert.match(textOf(h.workspace), /Position Lock was rejected/);

  lock.checked = true;
  lock.dispatch("change");
  sent = h.lastSent();
  h.respondTo(sent.requestId, {
    command: "positionController.set", status: "ok",
    result: h.snapshot({ revision: 3, lockEnabled: true, lockState: "active", lockedPositionId: "stand-down" })
  });
  assert.equal(lock.checked, true);
  assert.match(textOf(h.workspace), /Position Lock is ON/);
  assert.match(textOf(h.workspace), /Locked/);

  lock.checked = false;
  lock.dispatch("change");
  assert.equal(lock.checked, true, "must not optimistically turn OFF");
  sent = h.lastSent();
  assert.deepEqual(plain(sent.payload), { positionId: "stand-down", lockEnabled: false });
  h.respondTo(sent.requestId, {
    command: "positionController.set", status: "ok",
    result: h.snapshot({ revision: 4, positionId: "stand-down", lockEnabled: false, lockState: "disabled" })
  });
  assert.equal(lock.checked, false);
  assert.match(textOf(h.workspace), /Lock Released/);
  h.cleanup();
});

test("changing position while locked keeps the lock and preserves the old lock on failure", () => {
  const h = createHarness();
  h.respond({
    command: "positionController.get",
    result: h.snapshot({
      revision: 2, positionId: "stand-up", lockedPositionId: "stand-up",
      lockEnabled: true, lockState: "active",
      pose: { active: ["OverTheHead", "BaseLower"], mapping: { BodyUpper: "OverTheHead", BodyLower: "BaseLower" } }
    })
  });
  assert.equal(h.byAria("Position Lock on or off").checked, true);
  h.byPosition("stand-back").click();
  const sent = h.lastSent();
  assert.deepEqual(plain(sent.payload), { positionId: "stand-back", lockEnabled: true });
  assert.match(textOf(h.workspace), /Updating Locked Position — Awaiting Puppet Confirmation/);
  h.respondTo(sent.requestId, {
    command: "positionController.set", status: "error",
    error: { message: "Bondage Club did not accept this position with the Puppet's current restraints." }
  });
  assert.equal(h.byPosition("stand-up").getAttribute("aria-pressed"), "true");
  assert.equal(h.byPosition("stand-back").getAttribute("aria-pressed"), "false");
  assert.equal(h.byAria("Position Lock on or off").checked, true, "valid lock remains active after failure");
  assert.match(textOf(h.workspace), /Position Lock is ON/);

  h.byPosition("stand-back").click();
  const retry = h.lastSent();
  h.respondTo(retry.requestId, {
    command: "positionController.set", status: "ok",
    result: h.snapshot({
      revision: 3, positionId: "stand-back", lockedPositionId: "stand-back",
      lockEnabled: true, lockState: "active",
      pose: { active: ["BackBoxTie", "BaseLower"], mapping: { BodyUpper: "BackBoxTie", BodyLower: "BaseLower" } }
    })
  });
  assert.equal(h.byPosition("stand-back").getAttribute("aria-pressed"), "true");
  assert.equal(h.byAria("Position Lock on or off").checked, true);
  assert.match(textOf(h.workspace), /Position Lock active/);
  h.cleanup();
});

test("disconnected, no target, unlisted pose and missing capabilities disable controls honestly", () => {
  const disconnected = createHarness({ selected: { id: "2", label: "Alice", bonded: false, metadata: {} } });
  assert.equal(disconnected.sent.length, 0);
  assert.equal(disconnected.byPosition("stand-up").disabled, true);
  assert.equal(disconnected.byAria("Position Lock on or off").disabled, true);
  assert.match(textOf(disconnected.workspace), /Puppet disconnected/);
  disconnected.byPosition("stand-up").click();
  assert.equal(disconnected.sent.length, 0);
  disconnected.cleanup();

  const unlisted = createHarness();
  unlisted.respond({
    command: "positionController.get",
    result: unlisted.snapshot({
      revision: 2, positionId: null,
      pose: { active: ["Hogtied"], mapping: { BodyFull: "Hogtied" } }
    })
  });
  assert.match(textOf(unlisted.workspace), /Unlisted current pose/);
  assert.equal(unlisted.byAria("Position Lock on or off").disabled, true, "must select a supported position before locking");
  const before = unlisted.sent.length;
  unlisted.byAria("Position Lock on or off").checked = true;
  unlisted.byAria("Position Lock on or off").dispatch("change");
  assert.equal(unlisted.sent.length, before);
  unlisted.cleanup();

  const noCaps = createHarness();
  noCaps.respond({
    command: "positionController.get",
    result: noCaps.snapshot({
      revision: 2,
      capabilities: { poseApi: false, availabilityApi: false, syncApi: false, lockEnforcement: false, ready: false }
    })
  });
  assert.equal(noCaps.byPosition("stand-up").disabled, true);
  assert.equal(noCaps.byAria("Position Lock on or off").disabled, true);
  assert.match(textOf(noCaps.workspace), /Position Controller is unavailable/);
  noCaps.cleanup();
});

test("selection switch clears pending work, ignores old peer responses and requests only the new peer", () => {
  const h = createHarness();
  h.respond({ command: "positionController.get", result: h.snapshot({ revision: 2 }) });
  h.byPosition("stand-back").click();
  const oldPending = h.lastSent();
  h.emitSelection({ id: "3", label: "Bea", bonded: true, metadata: {} });
  const gets = h.sent.filter(item => item.command === "positionController.get");
  assert.equal(gets[gets.length - 1].participantId, "3");
  assert.equal(h.byPosition("stand-back").getAttribute("aria-pressed"), "false");
  h.setSelected({ id: "3", label: "Bea", bonded: true, metadata: {} });
  h.respondTo(oldPending.requestId, {
    from: "2", command: "positionController.set", status: "ok",
    result: h.snapshot({ revision: 5, positionId: "stand-back" })
  });
  assert.equal(h.byPosition("stand-back").getAttribute("aria-pressed"), "false", "old peer response must be ignored");
  const newGet = gets[gets.length - 1];
  h.respondTo(newGet.requestId, {
    from: "3", command: "positionController.get", status: "ok",
    result: h.snapshot({
      revision: 6, positionId: "kneel-up",
      pose: { active: ["OverTheHead", "Kneel"], mapping: { BodyUpper: "OverTheHead", BodyLower: "Kneel" } }
    })
  });
  assert.equal(h.byPosition("kneel-up").getAttribute("aria-pressed"), "true");
  assert.match(textOf(h.workspace), /Kneeling, Arms Up/);
  h.cleanup();
});

test("presence updates newer revisions, ignores stale revisions, and reflects temporarily unavailable lock", () => {
  const h = createHarness();
  h.respond({ command: "positionController.get", result: h.snapshot({ revision: 2 }) });
  const peer = {
    id: "2", label: "Alice", bonded: true,
    metadata: {
      positionController: h.snapshot({
        revision: 4, positionId: "stand-up", lockedPositionId: "stand-up",
        lockEnabled: true, lockState: "active",
        pose: { active: ["OverTheHead", "BaseLower"], mapping: { BodyUpper: "OverTheHead", BodyLower: "BaseLower" } }
      })
    }
  };
  h.emitStatus(peer);
  assert.equal(h.byPosition("stand-up").getAttribute("aria-pressed"), "true");
  assert.equal(h.byAria("Position Lock on or off").checked, true);
  const stale = {
    ...peer,
    metadata: {
      positionController: h.snapshot({ revision: 3, positionId: "stand-down" })
    }
  };
  h.emitStatus(stale);
  assert.equal(h.byPosition("stand-up").getAttribute("aria-pressed"), "true", "stale presence ignored");
  const unavailable = {
    ...peer,
    metadata: {
      positionController: h.snapshot({
        revision: 5, positionId: null, lockedPositionId: "stand-up",
        lockEnabled: true, lockState: "temporarily-unavailable",
        available: false, reason: { code: "POSITION_UNAVAILABLE", message: "This position is unavailable with the Puppet's current restraints." },
        pose: { active: ["BaseUpper", "BaseLower"], mapping: { BodyUpper: "BaseUpper", BodyLower: "BaseLower" } }
      })
    }
  };
  h.emitStatus(unavailable);
  assert.match(textOf(h.workspace), /Position Lock could not be maintained/);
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
  h.respondTo(get.requestId, { command: "positionController.get", result: h.snapshot({ positionId: "stand-up" }) });
  h.byPosition("stand-up")?.click();
  assert.equal(h.sent.length, before, "no command after cleanup");
});
