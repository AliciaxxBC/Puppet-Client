"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const controlSource = fs.readFileSync(path.join(root, "Features/Controls/Orgasm-Controller.js"), "utf8");
const popupSource = fs.readFileSync(path.join(root, "Features/Orgasm-Request-Popup.js"), "utf8");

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
    this.name = "";
    this.min = "";
    this.max = "";
    this.step = "";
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
    head,
    body,
    documentElement: body,
    createElement(tag) { return new FakeElement(tag); },
    getElementById(id) {
      return [...collect(head), ...collect(body)].find(node => node.id === id) || null;
    }
  };
  return { document, head, body };
}

function createTimers() {
  let nextId = 1;
  const active = new Map();
  return {
    setInterval(callback) {
      const id = nextId++;
      active.set(id, callback);
      return { id, unref() {} };
    },
    clearInterval(handle) { if (handle) active.delete(handle.id); },
    setTimeout(callback) {
      const id = nextId++;
      active.set(id, callback);
      return { id, unref() {} };
    },
    clearTimeout(handle) { if (handle) active.delete(handle.id); },
    active
  };
}

function createSharedStub() {
  return {
    CONTROL_ID: "orgasm-controller",
    PERMISSION_MODES: ["none", "ask-puppet", "puppet-asks"],
    TIMER_STATUSES: ["stopped", "running", "paused"],
    LIMITS: { MIN_INTERVAL_MS: 1000, MAX_INTERVAL_MS: 86400000, DEFAULT_INTERVAL_MS: 300000, PERMISSION_TIMEOUT_MS: 30000 },
    validateConfig(input) {
      if (!input || typeof input !== "object") return { ok: false, errors: ["bad config"] };
      if (!Number.isFinite(input.timer && input.timer.intervalMs)) return { ok: false, errors: ["bad interval"] };
      return { ok: true, errors: [], config: plain(input) };
    },
    formatRemaining(ms) {
      const total = Math.max(0, Math.ceil((Number.isFinite(ms) ? ms : 0) / 1000));
      return String(Math.floor(total / 60)).padStart(2, "0") + ":" + String(total % 60).padStart(2, "0");
    }
  };
}

function createControlHarness(options = {}) {
  const dom = createDocument();
  const workspace = new FakeElement("section");
  const timers = createTimers();
  const sent = [];
  let requestSeq = 0;
  let responseHandler = null;
  let selectionHandler = null;
  let statusHandler = null;
  let control = null;
  let selected = options.selected || { id: "2", label: "Alice", bonded: true, metadata: {} };
  let controlRecord = options.controlRecord || null;
  const windowListeners = {};
  const window = {
    console,
    document: dom.document,
    PuppetClientOrgasmShared: options.noShared ? undefined : createSharedStub(),
    PuppetBondSession: options.session || undefined,
    addEventListener(type, handler) { (windowListeners[type] ||= []).push(handler); },
    removeEventListener(type, handler) {
      const list = windowListeners[type];
      if (list) windowListeners[type] = list.filter(item => item !== handler);
    },
    PuppetClientControlPanel: {
      registerControl(definition) { control = definition; return () => { control = null; }; }
    }
  };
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
    setSetting() {}
  };
  const sandbox = vm.createContext({
    window,
    document: dom.document,
    console,
    Date,
    Math,
    JSON,
    Object,
    Array,
    Number,
    String,
    Boolean,
    RegExp,
    Map,
    Set,
    Promise,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval
  });
  vm.runInContext(controlSource, sandbox, { filename: "Features/Controls/Orgasm-Controller.js" });
  assert.ok(control, "Orgasm Controller control must register");
  const cleanup = control.mount(context, workspace);
  const all = () => collect(workspace);
  const byAria = label => all().find(node => node.getAttribute && node.getAttribute("aria-label") === label);
  const byText = text => all().find(node => node.tagName === "BUTTON" && node.textContent === text);
  const byClass = className => all().filter(node => hasClass(node, className));
  return {
    window, dom, workspace, context, timers, sent, all, byAria, byText, byClass,
    cleanup,
    setSelected(peer) { selected = peer; },
    setControlRecord(record) { controlRecord = record; },
    emitSelection(peer) { if (peer !== undefined) selected = peer; if (selectionHandler) selectionHandler(selected); },
    emitStatus(peer) { if (statusHandler) statusHandler(peer); },
    respond(message) {
      const last = sent[sent.length - 1];
      const payload = {
        from: "2",
        requestId: last ? last.requestId : "req-0",
        command: last ? last.command : "",
        status: "ok",
        result: null,
        error: null,
        ...message
      };
      if (responseHandler) responseHandler(payload);
    },
    respondTo(requestId, message) {
      const entry = sent.find(item => item.requestId === requestId);
      const payload = {
        from: "2",
        requestId,
        command: entry ? entry.command : "",
        status: "ok",
        result: null,
        error: null,
        ...message
      };
      if (responseHandler) responseHandler(payload);
    },
    lastSent() { return sent[sent.length - 1]; }
  };
}

function snapshot(overrides = {}) {
  return {
    lockEnabled: false,
    permissionMode: "none",
    timer: { enabled: false, intervalMs: 300000, status: "stopped", nextRunAt: null, remainingMs: null },
    revision: 1,
    pending: null,
    lastResult: null,
    capabilities: { lock: true, forced: true },
    ...overrides
  };
}

test("Orgasm Controller loads confirmed state without sending saved settings automatically", () => {
  const h = createControlHarness();
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].command, "orgasmController.get");
  assert.equal(h.byAria("Orgasm Lock on or off").checked, false);
  h.respond({
    result: snapshot({
      permissionMode: "ask-puppet",
      timer: { enabled: false, intervalMs: 60000, status: "stopped", nextRunAt: null, remainingMs: null },
      revision: 3
    })
  });
  assert.equal(h.byAria("Orgasm Lock on or off").checked, false);
  const ask = h.byAria("Ask Puppet Before Orgasm");
  assert.equal(ask.checked, true);
  assert.equal(h.sent.filter(item => item.command === "orgasmController.set").length, 0);
  assert.match(textOf(h.workspace), /Received the Puppet's current Orgasm Controller state/);
  h.cleanup();
});

test("Orgasm Lock toggle sends full confirmed config and updates only after confirmation", () => {
  const h = createControlHarness();
  h.respond({ result: snapshot({ permissionMode: "ask-puppet", revision: 2 }) });
  const lock = h.byAria("Orgasm Lock on or off");
  lock.checked = true;
  lock.dispatch("change");
  assert.equal(lock.checked, false, "switch must not claim an unconfirmed ON state");
  const sent = h.lastSent();
  assert.equal(sent.command, "orgasmController.set");
  assert.deepEqual(plain(sent.payload), {
    lockEnabled: true,
    permissionMode: "ask-puppet",
    timer: { enabled: false, intervalMs: 300000, status: "stopped" }
  });
  assert.equal(h.byAria("Orgasm Lock on or off").disabled, true);
  h.respond({ result: snapshot({ lockEnabled: true, permissionMode: "ask-puppet", revision: 3 }) });
  assert.equal(h.byAria("Orgasm Lock on or off").checked, true);
  assert.equal(h.byAria("Orgasm Lock on or off").disabled, false);
  assert.match(textOf(h.workspace), /Orgasm Lock is ON/);
  h.cleanup();
});

test("failed setting reverts to the last confirmed state and reports the reason", () => {
  const h = createControlHarness();
  h.respond({ result: snapshot({ revision: 2 }) });
  const lock = h.byAria("Orgasm Lock on or off");
  lock.checked = true;
  lock.dispatch("change");
  h.respond({ status: "error", error: { code: "GAME_API_UNAVAILABLE", message: "Game API unavailable on this Puppet." } });
  assert.equal(lock.checked, false);
  assert.match(textOf(h.workspace), /could not apply.*Game API unavailable/i);
  assert.equal(lock.disabled, false);
  h.cleanup();
});

test("permission modes are distinct and send the selected mode", () => {
  const h = createControlHarness();
  h.respond({ result: snapshot({ revision: 2 }) });
  const ask = h.byAria("Ask Puppet Before Orgasm");
  const puppetAsks = h.byAria("Puppet Asks Puppeteer");
  assert.equal(ask.name, puppetAsks.name, "radio options share one group");
  assert.notEqual(ask.value, puppetAsks.value);
  puppetAsks.checked = true;
  puppetAsks.dispatch("change");
  assert.equal(h.lastSent().payload.permissionMode, "puppet-asks");
  h.respond({ result: snapshot({ permissionMode: "puppet-asks", revision: 3 }) });
  assert.equal(h.byAria("Puppet Asks Puppeteer").checked, true);
  assert.equal(h.byAria("Ask Puppet Before Orgasm").checked, false);
  assert.match(textOf(h.workspace), /second popup/);
  h.cleanup();
});

test("forced orgasm sends a unique operation, waits for confirmation, and shows Completed only after Puppet confirmation", () => {
  const h = createControlHarness();
  h.respond({ result: snapshot({ revision: 2 }) });
  const button = () => h.byText("Force Orgasm");
  button().click();
  const first = h.lastSent();
  assert.equal(first.command, "orgasmController.force");
  assert.match(first.payload.operationId, /^[A-Za-z0-9._:-]{1,160}$/);
  assert.equal(button().disabled, true, "duplicate clicks are blocked while pending");
  assert.match(textOf(h.workspace), /awaiting Puppet confirmation/i);
  assert.doesNotMatch(textOf(h.workspace), /forced orgasm completed/i);

  h.respond({
    result: {
      requestId: "or-req-1",
      operationId: first.payload.operationId,
      status: "pending-approval",
      expiresAt: Date.now() + 30000
    }
  });
  assert.match(textOf(h.workspace), /Waiting for the Puppet to Accept or Deny/i);
  assert.equal(button().disabled, true);
  assert.doesNotMatch(textOf(h.workspace), /forced orgasm completed/i);

  h.emitStatus({
    id: "2",
    label: "Alice",
    bonded: true,
    metadata: {
      orgasmController: snapshot({
        revision: 2,
        pending: null,
        lastResult: {
          requestId: "or-req-1",
          operationId: first.payload.operationId,
          status: "completed",
          at: Date.now(),
          message: "Orgasm executed."
        }
      })
    }
  });
  assert.match(textOf(h.workspace), /Puppet confirmed: forced orgasm completed/i);
  assert.equal(button().disabled, false);
  h.cleanup();
});

test("denied and expired forced orgasm results never report completion", () => {
  const h = createControlHarness();
  h.respond({ result: snapshot({ revision: 2 }) });
  h.byText("Force Orgasm").click();
  const first = h.lastSent();
  h.respond({
    result: { requestId: "or-deny", operationId: first.payload.operationId, status: "denied", message: "Puppet denied it." }
  });
  assert.match(textOf(h.workspace), /Denied by the Puppet/i);
  assert.doesNotMatch(textOf(h.workspace), /forced orgasm completed/i);
  assert.equal(h.byText("Force Orgasm").disabled, false);

  h.byText("Force Orgasm").click();
  const second = h.lastSent();
  assert.notEqual(second.payload.operationId, first.payload.operationId, "each click uses a new operation ID");
  h.respond({
    result: { requestId: "or-expire", operationId: second.payload.operationId, status: "expired" }
  });
  assert.match(textOf(h.workspace), /Expired/i);
  assert.doesNotMatch(textOf(h.workspace), /forced orgasm completed/i);
  h.cleanup();
});

test("Puppet Asks Puppeteer waiting state is shown and resolved from presence metadata", () => {
  const h = createControlHarness();
  h.respond({ result: snapshot({ permissionMode: "puppet-asks", revision: 2 }) });
  h.byText("Force Orgasm").click();
  const op = h.lastSent().payload.operationId;
  h.respond({
    result: { requestId: "or-ask-1", operationId: op, status: "awaiting-puppeteer", expiresAt: Date.now() + 30000 }
  });
  assert.match(textOf(h.workspace), /asks you for permission/i);
  h.emitStatus({
    id: "2",
    label: "Alice",
    bonded: true,
    metadata: {
      orgasmController: snapshot({
        permissionMode: "puppet-asks",
        revision: 2,
        pending: { requestId: "or-ask-1", status: "awaiting-puppeteer", expiresAt: Date.now() + 30000, source: "manual" },
        lastResult: { requestId: "or-ask-1", operationId: op, status: "completed", at: Date.now() }
      })
    }
  });
  assert.match(textOf(h.workspace), /forced orgasm completed/i);
  h.cleanup();
});

test("automatic timer sends interval and start/pause/resume/stop configs, one schedule update each", () => {
  const h = createControlHarness();
  h.respond({ result: snapshot({ revision: 2 }) });
  const interval = h.byAria("Orgasm timer interval");
  interval.value = "2";
  interval.dispatch("change");
  let sent = h.lastSent();
  assert.equal(sent.command, "orgasmController.set");
  assert.equal(sent.payload.timer.intervalMs, 120000);
  assert.equal(sent.payload.timer.enabled, false);
  assert.equal(sent.payload.timer.status, "stopped");
  h.respond({ result: snapshot({ timer: { enabled: false, intervalMs: 120000, status: "stopped" }, revision: 3 }) });

  h.byText("Start").click();
  sent = h.lastSent();
  assert.equal(sent.command, "orgasmController.set");
  assert.deepEqual(plain(sent.payload.timer), { enabled: true, intervalMs: 120000, status: "running" });
  assert.equal(h.byText("Start").disabled, true);
  h.respond({
    result: snapshot({
      timer: { enabled: true, intervalMs: 120000, status: "running", nextRunAt: Date.now() + 120000, remainingMs: null },
      revision: 4
    })
  });
  assert.match(textOf(h.workspace), /Next scheduled event in/);
  assert.match(textOf(h.workspace), /Running/);

  h.byText("Pause").click();
  sent = h.lastSent();
  assert.deepEqual(plain(sent.payload.timer), { enabled: true, intervalMs: 120000, status: "paused" });
  h.respond({
    result: snapshot({
      timer: { enabled: true, intervalMs: 120000, status: "paused", nextRunAt: null, remainingMs: 45000 },
      revision: 5
    })
  });
  assert.match(textOf(h.workspace), /Paused/);
  assert.match(textOf(h.workspace), /45 remaining|00:45/);

  h.byText("Resume").click();
  sent = h.lastSent();
  assert.deepEqual(plain(sent.payload.timer), { enabled: true, intervalMs: 120000, status: "running" });
  h.respond({
    result: snapshot({
      timer: { enabled: true, intervalMs: 120000, status: "running", nextRunAt: Date.now() + 120000, remainingMs: null },
      revision: 6
    })
  });

  h.byText("Stop").click();
  sent = h.lastSent();
  assert.deepEqual(plain(sent.payload.timer), { enabled: false, intervalMs: 120000, status: "stopped" });
  h.respond({ result: snapshot({ timer: { enabled: false, intervalMs: 120000, status: "stopped" }, revision: 7 }) });
  assert.match(textOf(h.workspace), /Disabled/);
  assert.equal(h.byText("Start").disabled, false);

  const setCount = h.sent.filter(item => item.command === "orgasmController.set").length;
  assert.equal(setCount, 5, "each action sends exactly one schedule update");
  h.cleanup();
});

test("changing interval while running keeps the timer running and does not duplicate schedules", () => {
  const h = createControlHarness();
  h.respond({
    result: snapshot({
      timer: { enabled: true, intervalMs: 300000, status: "running", nextRunAt: Date.now() + 300000, remainingMs: null },
      revision: 2
    })
  });
  const interval = h.byAria("Orgasm timer interval");
  interval.value = "1";
  interval.dispatch("change");
  const sent = h.lastSent();
  assert.deepEqual(plain(sent.payload.timer), { enabled: true, intervalMs: 60000, status: "running" });
  assert.equal(h.sent.filter(item => item.command === "orgasmController.set").length, 1);
  h.cleanup();
});

test("invalid interval is rejected locally without sending", () => {
  const h = createControlHarness();
  h.respond({ result: snapshot({ revision: 2 }) });
  const interval = h.byAria("Orgasm timer interval");
  interval.value = "0";
  interval.dispatch("change");
  assert.equal(h.sent.filter(item => item.command === "orgasmController.set").length, 0);
  assert.match(textOf(h.workspace), /whole interval/i);
  h.cleanup();
});

test("disconnected Puppet disables controls and reports disconnection", () => {
  const h = createControlHarness({ selected: { id: "2", label: "Alice", bonded: false, metadata: {} } });
  assert.equal(h.byAria("Orgasm Lock on or off").disabled, true);
  assert.equal(h.byText("Force Orgasm").disabled, true);
  assert.equal(h.byAria("Orgasm timer interval").disabled, true);
  assert.match(textOf(h.workspace), /Puppet disconnected/i);
  h.byText("Force Orgasm").click();
  assert.equal(h.sent.filter(item => item.command === "orgasmController.force").length, 0);
  h.cleanup();
});

test("game API capability warning disables lock and forced orgasm", () => {
  const h = createControlHarness();
  h.respond({ result: snapshot({ revision: 2, capabilities: { lock: false, forced: false } }) });
  assert.equal(h.byAria("Orgasm Lock on or off").disabled, true);
  assert.equal(h.byText("Force Orgasm").disabled, true);
  assert.match(textOf(h.workspace), /game API is unavailable or unverified/i);
  assert.match(textOf(h.workspace), /cannot be enforced/i);
  h.cleanup();
});

test("unsupported get response explains that the Puppet client needs an update", () => {
  const h = createControlHarness();
  h.respond({ status: "unsupported", error: { code: "UNKNOWN_COMMAND", message: "No handler." } });
  assert.match(textOf(h.workspace), /does not support the Orgasm Controller/i);
  h.cleanup();
});

test("selection change loads saved control state but never sends it", () => {
  const h = createControlHarness();
  h.respond({ result: snapshot({ revision: 2 }) });
  const before = h.sent.length;
  h.setControlRecord({
    controlId: "orgasm-controller",
    status: "confirmed",
    revision: 4,
    enabled: true,
    payload: {
      lockEnabled: true,
      permissionMode: "puppet-asks",
      timer: { enabled: true, intervalMs: 90000, status: "running", nextRunAt: Date.now() + 90000 }
    }
  });
  h.emitSelection({ id: "9", label: "Bob", bonded: true, metadata: {} });
  assert.equal(h.byAria("Orgasm Lock on or off").checked, true);
  assert.equal(h.byAria("Puppet Asks Puppeteer").checked, true);
  assert.equal(h.byText("Force Orgasm").disabled, false);
  const newCommands = h.sent.slice(before);
  assert.ok(newCommands.every(item => item.command === "orgasmController.get"), "selection must not send saved config");
  assert.equal(newCommands.every(item => item.command !== "orgasmController.set"), true);
  h.cleanup();
});

function createPopupHarness(options = {}) {
  const dom = createDocument();
  const timers = createTimers();
  const sent = [];
  let seq = 0;
  let statusHandler = null;
  let responseHandler = null;
  let selectionHandler = null;
  const participants = options.participants ? [...options.participants] : [];
  const puppeteer = {
    getParticipants: () => participants.map(item => ({ ...item, metadata: { ...(item.metadata || {}) } })),
    sendCommand(command, payload, participantId) {
      seq += 1;
      const requestId = "pup-" + seq;
      sent.push({ command, payload: plain(payload), participantId: String(participantId), requestId });
      if (options.throwOnSend) throw new Error("Transport failed");
      return requestId;
    },
    onParticipantStatus(handler) { statusHandler = handler; return () => { if (statusHandler === handler) statusHandler = null; }; },
    onResponse(handler) { responseHandler = handler; return () => { if (responseHandler === handler) responseHandler = null; }; },
    onSelectionChange(handler) { selectionHandler = handler; return () => { if (selectionHandler === handler) selectionHandler = null; }; }
  };
  const window = {
    console,
    document: dom.document,
    Date,
    Math,
    PuppetClientLayers: { POPUP: 2147483400 },
    PuppetClientPuppeteer: puppeteer,
    addEventListener() {},
    removeEventListener() {}
  };
  const sandbox = vm.createContext({
    window,
    document: dom.document,
    console,
    Date,
    Math,
    JSON,
    Object,
    Array,
    Number,
    String,
    Boolean,
    RegExp,
    Map,
    Set,
    Promise,
    queueMicrotask: typeof queueMicrotask === "function" ? queueMicrotask : (fn => fn()),
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval
  });
  vm.runInContext(popupSource, sandbox, { filename: "Features/Orgasm-Request-Popup.js" });
  const popup = () => dom.document.getElementById("pc-orgasm-popup");
  return {
    window, dom, timers, sent, participants, popup, all: () => collect(dom.body),
    emitStatus(peer) {
      const index = participants.findIndex(item => String(item.id) === String(peer.id));
      if (index >= 0) participants[index] = peer;
      else if (peer.bonded === true) participants.push(peer);
      if (statusHandler) statusHandler(peer);
    },
    respond(message) {
      const last = sent[sent.length - 1];
      if (responseHandler) responseHandler({
        from: last ? last.participantId : "2",
        requestId: last ? last.requestId : "pup-0",
        command: last ? last.command : "orgasmController.decide",
        status: "ok",
        result: null,
        error: null,
        ...message
      });
    },
    stop() {
      try { window.PuppetClientOrgasmPopup && window.PuppetClientOrgasmPopup.stop(); } catch {}
    }
  };
}

function pendingPeer(requestId, overrides = {}) {
  return {
    id: "2",
    label: "Alice",
    bonded: true,
    metadata: {
      orgasmController: {
        pending: {
          requestId,
          status: "awaiting-puppeteer",
          expiresAt: Date.now() + 25000,
          source: "manual",
          ...overrides
        }
      }
    }
  };
}

test("Puppeteer popup appears for a Puppet permission request without executing anything", () => {
  const h = createPopupHarness();
  assert.equal(h.popup(), null);
  h.emitStatus(pendingPeer("or-popup-1"));
  const root = h.popup();
  assert.ok(root, "popup must be created on demand");
  assert.equal(root.hidden, false);
  assert.equal(root.getAttribute("role"), "dialog");
  assert.match(textOf(root), /Alice/);
  assert.match(textOf(root), /Accept or Deny/);
  assert.match(textOf(root), /Expires in \d\d:\d\d/);
  const accept = h.all().find(node => node.tagName === "BUTTON" && node.textContent === "Accept");
  const deny = h.all().find(node => node.tagName === "BUTTON" && node.textContent === "Deny");
  assert.ok(accept && deny);
  assert.equal(accept.disabled, false);
  assert.equal(h.sent.length, 0, "showing the popup must not approve or execute anything");
  h.stop();
});

test("popup Accept sends one decide command for the exact Puppet and closes only after confirmation", () => {
  const h = createPopupHarness({ participants: [pendingPeer("or-popup-2")] });
  const accept = () => h.all().find(node => node.tagName === "BUTTON" &&
    (node.textContent === "Accept" || node.textContent === "Accepting…"));
  assert.ok(accept());
  accept().click();
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].command, "orgasmController.decide");
  assert.deepEqual(plain(h.sent[0].payload), { requestId: "or-popup-2", decision: "accept" });
  assert.equal(h.sent[0].participantId, "2");
  assert.equal(accept().disabled, true, "duplicate decisions are blocked while in flight");
  assert.equal(h.popup().hidden, false);
  h.respond({ result: { requestId: "or-popup-2", status: "completed" } });
  assert.equal(h.popup() === null || h.popup().hidden === true, true);
  h.stop();
});

test("popup Deny sends deny and handles stale or failed decisions without executing", () => {
  const h = createPopupHarness();
  h.emitStatus(pendingPeer("or-popup-3"));
  const deny = () => h.all().find(node => node.tagName === "BUTTON" && node.textContent === "Deny");
  deny().click();
  assert.deepEqual(plain(h.sent[0].payload), { requestId: "or-popup-3", decision: "deny" });
  h.respond({ status: "error", error: { code: "STALE_REQUEST", message: "Request expired." } });
  assert.equal(h.popup().hidden, true);
  assert.equal(h.sent.length, 1);
  h.stop();
});

test("popup shows an error and allows retry after a non-stale failure", () => {
  const h = createPopupHarness();
  h.emitStatus(pendingPeer("or-popup-4"));
  h.all().find(node => node.tagName === "BUTTON" && node.textContent === "Accept").click();
  h.respond({ status: "error", error: { code: "TEMPORARY", message: "Try again." } });
  const root = h.popup();
  assert.equal(root.hidden, false);
  assert.match(textOf(root), /Try again/);
  const accept = h.all().find(node => node.tagName === "BUTTON" && node.textContent === "Accept");
  assert.equal(accept.disabled, false);
  accept.click();
  assert.equal(h.sent.length, 2);
  h.stop();
});

test("popup deduplicates repeated presence updates and ignores expired requests", () => {
  const h = createPopupHarness();
  h.emitStatus(pendingPeer("or-popup-5"));
  const firstRoot = h.popup();
  h.emitStatus(pendingPeer("or-popup-5"));
  assert.equal(h.dom.body.children.filter(node => node.id === "pc-orgasm-popup").length, 1);
  assert.equal(h.popup(), firstRoot, "one popup DOM node is reused");
  h.emitStatus(pendingPeer("or-popup-expired", { expiresAt: Date.now() - 1 }));
  assert.equal(h.popup() === null || h.popup().hidden === true, true);
  assert.equal(h.sent.length, 0);
  h.stop();
});

test("popup closes when the tether ends or pending clears, and offsets when the tether popup is visible", () => {
  const h = createPopupHarness();
  h.emitStatus(pendingPeer("or-popup-6"));
  const tether = h.dom.document.createElement("div");
  tether.id = "pc-tether-popup";
  tether.hidden = false;
  h.dom.body.appendChild(tether);
  if (h.window.PuppetClientOrgasmPopup) h.window.PuppetClientOrgasmPopup.refresh();
  assert.equal(hasClass(h.popup(), "stacked"), true);
  h.emitStatus({ id: "2", label: "Alice", bonded: false, metadata: {} });
  assert.equal(h.popup() === null || h.popup().hidden === true, true);
  h.stop();
});

test("popup cleanup removes DOM, style and listeners", () => {
  const h = createPopupHarness();
  h.emitStatus(pendingPeer("or-popup-7"));
  assert.ok(h.popup());
  h.stop();
  assert.equal(h.dom.document.getElementById("pc-orgasm-popup"), null);
  assert.equal(h.dom.document.getElementById("pc-orgasm-popup-style"), null);
  h.emitStatus(pendingPeer("or-popup-8"));
  assert.equal(h.popup(), null, "stopped popup must not react to later status updates");
});

test("popup report send failure without closing on transport error", () => {
  const h = createPopupHarness({ throwOnSend: true });
  h.emitStatus(pendingPeer("or-popup-9"));
  h.all().find(node => node.tagName === "BUTTON" && node.textContent === "Accept").click();
  assert.match(textOf(h.popup()), /Could not send your decision.*Transport failed/);
  assert.equal(h.popup().hidden, false);
  h.stop();
});

test("Cancel Pending Request sends cancel only after confirmation and clears the pending state", () => {
  const h = createControlHarness();
  h.respond({ result: snapshot({ permissionMode: "ask-puppet", revision: 2 }) });
  assert.equal(h.byText("Cancel Pending Request").hidden, true, "cancel is hidden with no pending request");
  h.byText("Force Orgasm").click();
  const forceRequest = h.lastSent();
  h.respond({
    result: {
      requestId: "or-cancel-ui-1",
      operationId: forceRequest.payload.operationId,
      status: "pending-approval",
      expiresAt: Date.now() + 30000
    }
  });
  const cancel = h.byText("Cancel Pending Request");
  assert.equal(cancel.hidden, false);
  assert.equal(cancel.disabled, false);
  cancel.click();
  const cancelRequest = h.lastSent();
  assert.equal(cancelRequest.command, "orgasmController.cancel");
  assert.deepEqual(plain(cancelRequest.payload), { requestId: "or-cancel-ui-1" });
  const cancelling = h.byText("Cancelling…");
  assert.ok(cancelling);
  assert.equal(cancelling.disabled, true, "duplicate cancel clicks are blocked while in flight");
  assert.equal(h.byText("Force Orgasm").disabled, true, "no new force is allowed before cancellation is confirmed");

  h.respond({
    result: {
      requestId: "or-cancel-ui-1",
      operationId: forceRequest.payload.operationId,
      status: "cancelled",
      source: "manual",
      message: "The Puppeteer cancelled the orgasm request."
    }
  });
  assert.match(textOf(h.workspace), /cancelled/i);
  assert.match(textOf(h.workspace), /Puppet confirmed: the orgasm request was cancelled/i);
  assert.equal(h.byText("Cancel Pending Request").hidden, true);
  assert.equal(h.byText("Force Orgasm").disabled, false);
  h.cleanup();
});

test("failed cancellation reports the reason and keeps the pending request visible", () => {
  const h = createControlHarness();
  h.respond({ result: snapshot({ permissionMode: "puppet-asks", revision: 2 }) });
  h.byText("Force Orgasm").click();
  const forceRequest = h.lastSent();
  h.respond({
    result: {
      requestId: "or-cancel-ui-2",
      operationId: forceRequest.payload.operationId,
      status: "pending-approval",
      expiresAt: Date.now() + 30000
    }
  });
  h.emitStatus({
    id: "2",
    label: "Alice",
    bonded: true,
    metadata: {
      orgasmController: snapshot({
        permissionMode: "puppet-asks",
        revision: 2,
        pending: { requestId: "or-cancel-ui-2", status: "awaiting-puppeteer", expiresAt: Date.now() + 30000, source: "manual" }
      })
    }
  });
  h.byText("Cancel Pending Request").click();
  assert.equal(h.lastSent().command, "orgasmController.cancel");
  h.respond({ status: "error", error: { code: "STALE_REQUEST", message: "The request already expired." } });
  assert.match(textOf(h.workspace), /Could not cancel the orgasm request.*already expired/i);
  assert.equal(h.byText("Cancel Pending Request").hidden, false);
  h.cleanup();
});
