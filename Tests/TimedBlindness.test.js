"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const sharedSource = fs.readFileSync(path.join(root, "Features/Blindness-Timer.js"), "utf8");
const controlSource = fs.readFileSync(path.join(root, "Features/Controls/Blindness.js"), "utf8");
const executorSource = fs.readFileSync(path.join(root, "Features/Executors/Blindness.js"), "utf8");
const textOverlaySharedSource = fs.readFileSync(path.join(root, "Features/Text-Overlay-Shared.js"), "utf8");
const textOverlayExecutorSource = fs.readFileSync(path.join(root, "Features/Executors/Text-Overlay.js"), "utf8");
const coreSource = fs.readFileSync(path.join(root, "Core/Puppet-Core.js"), "utf8");
const puppeteerSource = fs.readFileSync(path.join(root, "Core/Puppeteer-Core.js"), "utf8");
const storageSource = fs.readFileSync(path.join(root, "Core/Storage.js"), "utf8");
const layersSource = fs.readFileSync(path.join(root, "Core/Layers.js"), "utf8");
const stateSource = fs.readFileSync(path.join(root, "Core/Control-State.js"), "utf8");

class FakeElement {
  constructor(tag, doc) {
    this.tagName = String(tag).toUpperCase();
    this.ownerDocument = doc;
    this.children = [];
    this.parentNode = null;
    this.attributes = {};
    this.dataset = {};
    this.style = { remove() {} };
    this.listeners = {};
    this.className = "";
    this._text = "";
    this.value = "";
    this.checked = false;
    this.disabled = false;
    this.type = "";
    this.clientWidth = 320;
    this.clientHeight = 200;
    this.naturalWidth = 0;
    this.naturalHeight = 0;
  }
  get firstChild() { return this.children[0] || null; }
  get textContent() {
    if (!this.children.length) return this._text;
    return this._text + this.children.map(child => child.textContent || "").join("");
  }
  set textContent(value) {
    this._text = String(value ?? "");
    this.children = [];
  }
  setAttribute(name, value) { this.attributes[String(name)] = String(value); }
  getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null; }
  append(...nodes) {
    for (const node of nodes) {
      if (!node) continue;
      if (node.parentNode) node.parentNode.removeChild(node);
      node.parentNode = this;
      this.children.push(node);
    }
  }
  appendChild(node) { this.append(node); return node; }
  removeChild(node) {
    const index = this.children.indexOf(node);
    if (index >= 0) this.children.splice(index, 1);
    if (node) node.parentNode = null;
    return node;
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  addEventListener(type, handler) {
    if (!this.listeners[type]) this.listeners[type] = [];
    this.listeners[type].push(handler);
  }
  dispatch(type) {
    const event = { type, target: this, currentTarget: this, preventDefault() {} };
    for (const handler of this.listeners[type] || []) handler.call(this, event);
    return event;
  }
  click() {
    if (this.disabled) return;
    this.dispatch("click");
  }
  querySelectorAll() { return []; }
  querySelector() { return null; }
}

function createDom() {
  const doc = {
    activeElement: null,
    createElement(tag) { return new FakeElement(tag, doc); }
  };
  const workspace = new FakeElement("div", doc);
  return { doc, workspace };
}

function walk(node, visit) {
  visit(node);
  for (const child of node.children || []) walk(child, visit);
}

function findAll(rootNode, predicate) {
  const found = [];
  walk(rootNode, node => { if (predicate(node)) found.push(node); });
  return found;
}

function findByText(rootNode, text) {
  return findAll(rootNode, node => node.textContent === text && !node.children.length)[0] || null;
}

function findLabelRow(rootNode, labelText) {
  const heading = findByText(rootNode, labelText);
  let node = heading;
  while (node && !(node.className || "").includes("lb-toggle-row")) node = node.parentNode;
  return node;
}

function findToggle(rootNode, labelText) {
  const row = findLabelRow(rootNode, labelText);
  assert.ok(row, "missing toggle row " + labelText);
  return findAll(row, node => node.tagName === "INPUT" && node.type === "checkbox")[0];
}

function createTimerWindow() {
  const safeSetInterval = (handler, ms) => {
    const handle = setInterval(handler, ms);
    if (handle && typeof handle.unref === "function") handle.unref();
    return handle;
  };
  const window = {
    console: { info() {}, warn() {}, error() {} },
    setInterval: safeSetInterval,
    clearInterval
  };
  window.window = window;
  const context = vm.createContext({ window, console: window.console, setInterval: safeSetInterval, clearInterval });
  vm.runInContext(sharedSource, context, { filename: "Features/Blindness-Timer.js" });
  return { window, context, timer: window.PuppetClientBlindnessTimer };
}

function createUiHarness() {
  const { window, context } = createTimerWindow();
  const { doc, workspace } = createDom();
  window.document = doc;
  context.document = doc;
  window.document = doc;
  const registrations = [];
  window.PuppetClientControlPanel = {
    registerControl(definition) { registrations.push(definition); return () => {}; }
  };
  vm.runInContext(controlSource, context, { filename: "Features/Controls/Blindness.js" });
  assert.equal(registrations.length, 1);
  const settings = {};
  const sent = [];
  let selected = { id: "2", label: "Alice", bonded: true, metadata: {} };
  let record = null;
  let responseHandler = null;
  let statusHandler = null;
  let selectionHandler = null;
  const contextApi = {
    getSelectedParticipant: () => selected ? { ...selected, metadata: { ...(selected.metadata || {}) } } : null,
    getSetting(key, fallback, participantId) {
      if (key === "state" && record) return JSON.parse(JSON.stringify(record.payload));
      const stored = settings[participantId + ":" + key];
      return stored === undefined ? fallback : JSON.parse(JSON.stringify(stored));
    },
    setSetting(key, value, participantId) {
      settings[participantId + ":" + key] = JSON.parse(JSON.stringify(value));
      return value;
    },
    getControlState(controlId, participantId) {
      return record && controlId === "blindness" && participantId === selected?.id ? JSON.parse(JSON.stringify(record)) : null;
    },
    getControlStatus(controlId, participantId) {
      if (!record || controlId !== "blindness" || participantId !== selected?.id) {
        return { status: "none", label: "Not set", enabled: false, revision: 0, applied: false, pending: false, error: null };
      }
      return {
        controlId: "blindness",
        status: record.status,
        label: record.status,
        enabled: record.enabled === true,
        revision: record.revision,
        applied: record.applied === true,
        pending: record.status === "pending",
        failed: record.status === "failed",
        error: record.lastError || null
      };
    },
    sendCommand(command, payload, participantId) {
      sent.push({ command, payload: JSON.parse(JSON.stringify(payload)), participantId });
      return true;
    },
    onSelectionChange(callback) { selectionHandler = callback; return () => { selectionHandler = null; }; },
    onResponse(callback) { responseHandler = callback; return () => { responseHandler = null; }; },
    onParticipantStatus(callback) { statusHandler = callback; return () => { statusHandler = null; }; }
  };
  const cleanup = registrations[0].mount(contextApi, workspace);
  return {
    window, context, doc, workspace, settings, sent, contextApi, cleanup,
    getRecord: () => record,
    setRecord: value => { record = value; },
    setSelected: value => { selected = value; if (selectionHandler) selectionHandler(selected); },
    setParticipant: value => { selected = value; },
    emitResponse: message => { if (responseHandler) responseHandler(message); },
    emitStatus: participant => { if (statusHandler) statusHandler(participant); },
    root: () => workspace.children.find(node => node.tagName !== "STYLE")
  };
}

function makeRecord(overrides = {}) {
  return {
    schemaVersion: 1,
    controlId: "blindness",
    enabled: true,
    puppetAccountId: "2",
    puppeteerAccountId: "1",
    relationshipId: "pc-1-2",
    revision: 1,
    updatedAt: Date.now(),
    updatedBy: "1",
    source: "puppeteer",
    status: "confirmed",
    applied: true,
    appliedAt: Date.now(),
    payload: {
      blurEnabled: true,
      blackoutEnabled: false,
      blurCoverage: "room",
      blackoutCoverage: "room",
      blurStrength: 50,
      blackoutOpacity: 100
    },
    ...overrides
  };
}

test("shared timer model validates durations, presets, custom styles and countdown formats", () => {
  const { timer: T } = createTimerWindow();
  assert.deepEqual(Array.from(T.PRESET_NAMES), ["minimal", "classic", "bold", "elegant", "custom"]);
  assert.equal(T.formatCountdown(299000), "04:59");
  assert.equal(T.formatCountdown(0), "00:00");
  assert.equal(T.formatCountdown(-5000), "00:00");
  assert.equal(T.formatCountdown(5049000), "1:24:09");
  assert.equal(T.formatCountdown(3600000), "1:00:00");
  assert.equal(T.formatDurationLabel(300000), "5 minutes");
  for (const bad of [-1, 0, 999, NaN, Infinity, "60000", 24 * 60 * 60 * 1000 + 1]) {
    assert.equal(T.validateDuration(bad).ok, false, "duration should be rejected: " + String(bad));
  }
  assert.equal(T.validateDuration(1000).ok, true);
  assert.equal(T.validateDuration(24 * 60 * 60 * 1000).ok, true);
  for (const preset of T.BUILT_IN_PRESETS) {
    const result = T.validateTimer({ enabled: true, id: "timer-1", durationMs: 60000, preset, style: { color: "#ff0000", fontSize: 2 } });
    assert.equal(result.ok, true, preset + " should be valid");
    assert.deepEqual(JSON.parse(JSON.stringify(result.timer.style)), JSON.parse(JSON.stringify(T.presetStyle(preset))), "built-in presets use their canonical style");
  }
  const custom = T.validateTimer({
    enabled: true, id: "timer-custom", durationMs: 30000, preset: "custom",
    style: { color: "#ffd6f0", fontSize: 36, position: "bottom-right", background: false, outline: true }
  });
  assert.equal(custom.ok, true);
  assert.equal(custom.timer.style.position, "bottom-right");
  for (const position of T.POSITIONS) {
    const checked = T.validateStyle({ position }, T.PRESETS.classic.style);
    assert.equal(checked.ok, true, position + " should be supported");
  }
  assert.equal(T.validateStyle({ color: "#ffffff", fontSize: 13 }, T.PRESETS.classic.style).ok, false);
  assert.equal(T.validateStyle({ color: "#ffffff", fontSize: 73 }, T.PRESETS.classic.style).ok, false);
  assert.equal(T.validateStyle({ color: "#ffffff", fontSize: 20.5 }, T.PRESETS.classic.style).ok, false);
  assert.equal(T.validateStyle({ color: "#000000" }, T.PRESETS.classic.style).ok, false, "black timer text is unreadable over blackout");
  assert.equal(T.validateStyle({ color: "#0000ff" }, T.PRESETS.classic.style).ok, false, "dark blue timer text lacks contrast");
  assert.equal(T.validateStyle({ color: "#ff0000" }, T.PRESETS.classic.style).ok, true, "bright red has enough contrast on black");
  assert.equal(T.validateStyle({ color: "red" }, T.PRESETS.classic.style).ok, false);
  assert.equal(T.validateStyle({ position: "somewhere" }, T.PRESETS.classic.style).ok, false);
  assert.equal(T.validateTimer({ enabled: false, id: "bad", durationMs: -1 }).timer, null);
  assert.equal(T.validateTimer({ enabled: true, id: "bad id", durationMs: 60000, preset: "classic" }).ok, false);
  assert.equal(T.validateTimer({ enabled: true, id: "timer", durationMs: 60000, preset: "unknown" }).ok, false);
  assert.equal(T.validateTimer("timer").ok, false);
  assert.equal(T.sanitiseTimer({ enabled: true, id: "timer-ok", durationMs: 30000, preset: "minimal" }).id, "timer-ok");
  assert.equal(T.sanitiseTimer({ enabled: true, id: "timer-ok", durationMs: -5, preset: "minimal" }), null);
});

test("Blindness workspace previews and saves timer preferences without sending commands or starting a timer", () => {
  const ui = createUiHarness();
  const root = ui.root();
  const timerSection = findAll(root, node => (node.className || "").includes("tb-section"))[0];
  assert.ok(timerSection, "Timed Blindness section is part of the existing Blindness workspace");
  assert.equal(ui.sent.length, 0, "mounting the workspace sends no commands");
  const timerToggle = findToggle(timerSection, "Enable timer");
  assert.ok(timerToggle);
  assert.equal(timerToggle.checked, false);
  assert.ok(findByText(timerSection, "Custom appearance"), "custom appearance is progressively disclosed");
  const preview = findAll(timerSection, node => (node.className || "").includes("tb-preview-timer"))[0];
  assert.equal(preview.textContent, "04:59");

  timerToggle.checked = true;
  timerToggle.dispatch("change");
  assert.equal(ui.sent.length, 0, "enabling the timer is configuration only");
  assert.equal(timerToggle.checked, true);

  const presetButtons = findAll(timerSection, node => node.tagName === "BUTTON" && node.textContent === "30s");
  presetButtons[0].click();
  assert.equal(preview.textContent, "00:29");
  assert.equal(ui.sent.length, 0, "duration preset selection does not send a timer");

  const customDuration = findAll(timerSection, node => node.tagName === "INPUT" && node.getAttribute("aria-label") === "Custom timer duration in seconds")[0];
  customDuration.value = "90";
  customDuration.dispatch("input");
  assert.equal(preview.textContent, "01:29");
  assert.equal(ui.sent.length, 0);

  const appearance = findAll(timerSection, node => node.tagName === "SELECT" && node.getAttribute("aria-label") === "Timer appearance preset")[0];
  appearance.value = "preset:bold";
  appearance.dispatch("change");
  assert.equal(preview.style.fontSize, Math.round(44 * 0.55) + "px");
  assert.equal(preview.style.color, "#ffffff");
  appearance.value = "preset:minimal";
  appearance.dispatch("change");
  assert.equal(preview.style.background, "transparent");

  const colorInput = findAll(timerSection, node => node.tagName === "INPUT" && node.getAttribute("aria-label") === "Timer text colour")[0];
  colorInput.value = "#000000";
  colorInput.dispatch("change");
  const errorNode = findAll(timerSection, node => (node.className || "").includes("tb-error"))[0];
  assert.match(errorNode.textContent, /light enough|contrast|readable/i);
  assert.notEqual(preview.style.color, "#000000", "unreadable custom colour is not applied");
  colorInput.value = "#ffd6f0";
  colorInput.dispatch("change");
  assert.equal(preview.style.color, "#ffd6f0");

  const sizeInput = findAll(timerSection, node => node.tagName === "INPUT" && node.getAttribute("aria-label") === "Timer text size number")[0];
  sizeInput.value = "36";
  sizeInput.dispatch("change");
  assert.equal(preview.style.fontSize, Math.round(36 * 0.55) + "px");

  const placement = findAll(timerSection, node => node.tagName === "SELECT" && node.getAttribute("aria-label") === "Timer placement")[0];
  placement.value = "bottom-right";
  placement.dispatch("change");
  assert.equal(preview.style.right, "10px");
  assert.equal(preview.style.bottom, "10px");

  const saveName = findAll(timerSection, node => node.getAttribute("aria-label") === "Saved preset name")[0];
  const saveButton = findAll(timerSection, node => node.tagName === "BUTTON" && node.textContent === "Save preset")[0];
  saveName.value = "My Pink";
  saveButton.click();
  const prefs = ui.settings["2:timerPrefs"];
  assert.equal(prefs.savedPresets.length, 1);
  assert.equal(prefs.savedPresets[0].name, "My Pink");
  assert.equal(prefs.savedPresets[0].style.color, "#ffd6f0");
  assert.ok(findAll(appearance, node => node.tagName === "OPTION" && node.textContent === "Saved · My Pink").length === 1);

  const applyButton = findAll(timerSection, node => node.tagName === "BUTTON" && node.textContent === "Apply Timer")[0];
  applyButton.click();
  assert.equal(ui.sent.length, 0, "applying a timer without active visual blindness sends nothing");
  const timerStatus = findAll(timerSection, node => node.dataset && node.dataset.timerState)[0];
  assert.equal(timerStatus.dataset.timerState, "configuring");
  assert.match(timerStatus.textContent, /Apply Black or Blur/i);

  ui.cleanup();
});

test("Blindness UI applies, preserves and removes timers with honest statuses and saved presets", () => {
  const ui = createUiHarness();
  const root = ui.root();
  const timerSection = findAll(root, node => (node.className || "").includes("tb-section"))[0];
  const timerStatus = findAll(timerSection, node => node.dataset && node.dataset.timerState)[0];
  const enableBlur = findToggle(root, "Enable blur");
  enableBlur.checked = true;
  enableBlur.dispatch("change");
  assert.equal(ui.sent.length, 1);
  assert.equal(ui.sent[0].payload.blurEnabled, true);
  assert.equal(ui.sent[0].payload.timer, null, "visual change sends no timer unless one is attached");

  const timerToggle = findToggle(timerSection, "Enable timer");
  timerToggle.checked = true;
  timerToggle.dispatch("change");
  assert.equal(ui.sent.length, 1, "enabling timer is still draft-only");
  const presetButton = findAll(timerSection, node => node.tagName === "BUTTON" && node.textContent === "1m")[0];
  presetButton.click();
  const appearance = findAll(timerSection, node => node.tagName === "SELECT" && node.getAttribute("aria-label") === "Timer appearance preset")[0];
  appearance.value = "preset:elegant";
  appearance.dispatch("change");

  const applyButton = findAll(timerSection, node => node.tagName === "BUTTON" && node.textContent === "Apply Timer")[0];
  applyButton.click();
  assert.equal(ui.sent.length, 2);
  const timerPayload = ui.sent[1].payload;
  assert.equal(timerPayload.blurEnabled, true);
  assert.equal(timerPayload.timer.enabled, true);
  assert.equal(timerPayload.timer.durationMs, 60000);
  assert.equal(timerPayload.timer.preset, "elegant");
  assert.equal(timerPayload.timer.style.position, "bottom-center");
  assert.match(timerPayload.timer.id, /^tb-/);
  assert.equal(timerStatus.dataset.timerState, "awaiting-confirmation");
  assert.match(timerStatus.textContent, /awaiting/i);

  const firstTimerId = timerPayload.timer.id;
  const deadline = Date.now() + 60000;
  ui.setRecord(makeRecord({ payload: { ...timerPayload, timerState: { status: "active", timerId: firstTimerId, deadlineAt: deadline, durationMs: 60000, sessionId: "s1" } } }));
  ui.emitResponse({ command: "blindness.set", from: "2", status: "ok", result: { timerState: { status: "active", timerId: firstTimerId, deadlineAt: deadline, durationMs: 60000, sessionId: "s1" } } });
  assert.equal(timerStatus.dataset.timerState, "active");
  assert.match(timerStatus.textContent, /remaining/i);

  // Switching Black/Blur preserves the attached timer ID.
  const enableBlackout = findToggle(root, "Enable blackout");
  enableBlackout.checked = true;
  enableBlackout.dispatch("change");
  assert.equal(ui.sent.length, 3);
  assert.equal(ui.sent[2].payload.timer.id, firstTimerId, "visual mode change preserves the timer operation");
  assert.equal(ui.sent[2].payload.blackoutEnabled, true);

  // Updating duration creates a new timer operation.
  timerToggle.checked = true;
  const durationButton = findAll(timerSection, node => node.tagName === "BUTTON" && node.textContent === "5m")[0];
  durationButton.click();
  const updateButton = findAll(timerSection, node => node.tagName === "BUTTON" && node.textContent === "Update Timer")[0];
  updateButton.click();
  assert.equal(ui.sent.length, 4);
  assert.notEqual(ui.sent[3].payload.timer.id, firstTimerId);
  assert.equal(ui.sent[3].payload.timer.durationMs, 300000);

  // Removing the timer keeps blindness active.
  const removeButton = findAll(timerSection, node => node.tagName === "BUTTON" && node.textContent === "Remove Timer")[0];
  removeButton.click();
  assert.equal(ui.sent.length, 5);
  assert.equal(ui.sent[4].payload.blurEnabled, true);
  assert.equal(ui.sent[4].payload.blackoutEnabled, true);
  assert.equal(ui.sent[4].payload.timer, null);
  assert.equal(timerStatus.dataset.timerState, "cancelled");
  assert.match(timerStatus.textContent, /blindness remains active/i);

  // Expired status comes from the Puppet, not a local timer.
  const expiredParticipant = { id: "2", label: "Alice", bonded: true, metadata: { blindnessTimer: { status: "expired", timerId: firstTimerId, expiredAt: Date.now() } } };
  ui.setParticipant(expiredParticipant);
  ui.emitStatus(expiredParticipant);
  assert.equal(timerStatus.dataset.timerState, "expired");
  assert.match(timerStatus.textContent, /expired/i);

  // Disconnected state is honest and disables controls.
  const offlineParticipant = { id: "2", label: "Alice", bonded: false, metadata: {} };
  ui.setParticipant(offlineParticipant);
  ui.emitStatus(offlineParticipant);
  assert.equal(timerStatus.dataset.timerState, "disconnected");
  assert.equal(enableBlackout.disabled, true);

  // Saved preset and appearance survive remounting the workspace.
  const remountWorkspace = createDom();
  const savedPrefs = { enabled: true, durationMs: 90000, preset: "custom", style: { color: "#ffd6f0", fontSize: 36, position: "bottom-right", background: false, outline: true }, savedPresets: [{ name: "My Pink", style: { color: "#ffd6f0", fontSize: 36, position: "bottom-right", background: false, outline: true } }], savedPresetName: "My Pink" };
  ui.settings["2:timerPrefs"] = savedPrefs;
  ui.setRecord(null);
  const registration = [];
  ui.window.PuppetClientControlPanel.registerControl = def => { registration.push(def); return () => {}; } ;
  // The original registration is already stored; mount a fresh definition directly.
  const doc = remountWorkspace.doc;
  ui.window.document = doc;
  ui.context.document = doc;
  const freshContext = {
    ...ui.contextApi,
    getSetting: (key, fallback, participantId) => {
      if (key === "state") return fallback;
      const stored = ui.settings[participantId + ":" + key];
      return stored === undefined ? fallback : JSON.parse(JSON.stringify(stored));
    }
  };
  // Re-run the control source to get a fresh registerControl and mount.
  vm.runInContext(controlSource, ui.context, { filename: "Features/Controls/Blindness.js" });
  assert.equal(registration.length, 1);
  const cleanup = registration[0].mount(freshContext, remountWorkspace.workspace);
  const remountedRoot = remountWorkspace.workspace.children.find(node => node.tagName !== "STYLE");
  const remountedPreview = findAll(remountedRoot, node => (node.className || "").includes("tb-preview-timer"))[0];
  assert.equal(remountedPreview.textContent, "01:29");
  assert.equal(remountedPreview.style.color, "#ffd6f0");
  assert.equal(remountedPreview.style.fontSize, Math.round(36 * 0.55) + "px");
  const remountedSelect = findAll(remountedRoot, node => node.tagName === "SELECT" && node.getAttribute("aria-label") === "Timer appearance preset")[0];
  assert.equal(remountedSelect.value, "saved:My Pink");
  cleanup();
  ui.cleanup();
});

function plain(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

async function flush() {
  for (let i = 0; i < 8; i += 1) await new Promise(resolve => setImmediate(resolve));
}

function createExecutorEnv(options = {}) {
  const ownId = String(options.ownId || "1");
  const puppeteerId = String(options.puppeteerId || "2");
  const layersSource = fs.readFileSync(path.join(root, "Core/Layers.js"), "utf8");
  let wallNow = Number.isFinite(options.now) ? options.now : 1700000000000;
  let monoNow = 0;
  const timers = new Map();
  let timerCounter = 0;
  const schedule = (fn, delay, interval) => {
    const id = ++timerCounter;
    const wait = Math.max(0, Number(delay) || 0);
    const every = interval ? Math.max(1, Number(delay) || 1) : null;
    timers.set(id, { fn, time: monoNow + wait, every });
    return id;
  };
  const fakeSetTimeout = (fn, delay) => schedule(fn, delay, false);
  const fakeSetInterval = (fn, delay) => schedule(fn, delay, true);
  const fakeClear = id => { timers.delete(id); };
  function runDue() {
    let guard = 0;
    while (guard++ < 20000) {
      let nextId = null;
      let nextTimer = null;
      for (const [id, timer] of timers) {
        if (timer.time > monoNow) continue;
        if (!nextTimer || timer.time < nextTimer.time || (timer.time === nextTimer.time && id < nextId)) {
          nextId = id; nextTimer = timer;
        }
      }
      if (!nextTimer) break;
      if (nextTimer.every !== null) nextTimer.time = monoNow + nextTimer.every;
      else timers.delete(nextId);
      nextTimer.fn();
    }
  }
  async function advance(ms) {
    monoNow += ms; wallNow += ms;
    runDue();
    await flush();
  }
  async function setWallClock(value) {
    wallNow = value;
    await flush();
  }
  async function setMonoClock(value) {
    monoNow = value;
    runDue();
    await flush();
  }

  const player = { MemberNumber: Number(ownId), ExtensionSettings: {} };
  if (options.initial !== undefined) player.ExtensionSettings.PuppetClient = plain(options.initial);
  let failuresRemaining = options.failSyncs || 0;
  let syncCalls = 0;
  const { doc, documentElement } = (() => {
    const d = {
      activeElement: null,
      createElement(tag) { return new FakeElement(tag, d); }
    };
    d.documentElement = new FakeElement("html", d);
    return { doc: d, documentElement: d.documentElement };
  })();
  const resizeListeners = new Set();
  const window = {
    console: { info() {}, warn() {}, error() {} },
    Player: player,
    document: doc,
    localStorage: { getItem: () => null },
    innerWidth: 1280,
    innerHeight: 720,
    PuppetClientAccountStore: null,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClear,
    setInterval: fakeSetInterval,
    clearInterval: fakeClear,
    performance: { now: () => monoNow },
    addEventListener(type, fn) { if (type === "resize") resizeListeners.add(fn); },
    removeEventListener(type, fn) { if (type === "resize") resizeListeners.delete(fn); },
    ServerPlayerExtensionSettingsSync() {
      syncCalls += 1;
      if (failuresRemaining > 0) {
        failuresRemaining -= 1;
        throw new Error("simulated account sync failure");
      }
    }
  };
  window.window = window;
  const context = vm.createContext({
    window, console: window.console, Date: { now: () => wallNow },
    Math, setTimeout: fakeSetTimeout, clearTimeout: fakeClear,
    setInterval: fakeSetInterval, clearInterval: fakeClear, document: doc
  });
  vm.runInContext(stateSource, context, { filename: "Core/Control-State.js" });
  vm.runInContext(fs.readFileSync(path.join(root, "Core/Storage.js"), "utf8"), context, { filename: "Core/Storage.js" });
  vm.runInContext(layersSource, context, { filename: "Core/Layers.js" });
  vm.runInContext(sharedSource, context, { filename: "Features/Blindness-Timer.js" });
  vm.runInContext(coreSource, context, { filename: "Core/Puppet-Core.js" });
  const store = window.PuppetClientStorage.create(ownId);
  window.PuppetClientAccountStore = store;
  const existing = player.ExtensionSettings.PuppetClient;
  if (!options.skipRelationship && !(existing && existing.relationship && existing.relationship.parent)) {
    const rel = store.getRelationshipRecord();
    rel.parent = { memberNumber: puppeteerId, bondId: "bond:r1" };
    store.saveRelationshipRecord(rel);
  }
  const puppet = window.PuppetClientPuppetCore.create({
    id: ownId,
    authorizePuppeteer: id => String(id) === puppeteerId
  });
  const modules = [];
  window.PuppetClientPuppetFeatures = {
    registerModule(definition) { modules.push(definition); }
  };
  vm.runInContext(executorSource, context, { filename: "Features/Executors/Blindness.js" });
  if (options.withTextOverlay) {
    vm.runInContext(textOverlaySharedSource, context, { filename: "Features/Text-Overlay-Shared.js" });
    vm.runInContext(textOverlayExecutorSource, context, { filename: "Features/Executors/Text-Overlay.js" });
  }
  assert.ok(modules.some(module => module.id === "blindness"), "blindness executor module registered");
  const cleanups = modules.map(module => module.register(puppet));
  const cleanup = () => { for (const fn of cleanups) { try { fn?.(); } catch {} } };
  let subscriber = null;
  let sendEnabled = true;
  const sent = [];
  const transport = {
    subscribe(fn) { subscriber = fn; return () => { if (subscriber === fn) subscriber = null; }; },
    send(packet) {
      if (!sendEnabled) return false;
      sent.push(plain(packet));
      return true;
    }
  };
  puppet.attachTransport(transport);
  const env = {
    window, context, doc, documentElement, player, store, puppet, sent, cleanup,
    wall: () => wallNow,
    mono: () => monoNow,
    advance,
    setWallClock,
    setMonoClock,
    snapshot: () => plain(player.ExtensionSettings.PuppetClient),
    setFailures(value) { failuresRemaining = value; },
    syncCalls: () => syncCalls,
    setSendEnabled(value) { sendEnabled = value; },
    attachTransport(next) { puppet.attachTransport(next); },
    packets: () => plain(sent),
    node: id => documentElement.children.find(child => child.id === id) || null,
    nodes: id => documentElement.children.filter(child => child.id === id),
    async send(fields) {
      assert.ok(subscriber, "transport subscriber must be attached");
      subscriber({
        protocol: "PUPPET/1", version: 1, kind: "command",
        from: puppeteerId, to: ownId, feature: "blindness", sentAt: wallNow,
        ...fields
      });
      await flush();
      const matches = sent.filter(packet => packet.kind === "response" && packet.requestId === fields.requestId);
      return matches[matches.length - 1] || null;
    },
    async rawPacket(fields) {
      assert.ok(subscriber, "transport subscriber must be attached");
      subscriber({ protocol: "PUPPET/1", version: 1, kind: "command", to: ownId, sentAt: wallNow, ...fields });
      await flush();
      return sent.filter(packet => packet.kind === "response" && packet.requestId === fields.requestId).pop() || null;
    },
    stop() {
      cleanup?.();
      puppet.stop();
    }
  };
  return env;
}

function visualPayload(overrides = {}) {
  return {
    blurEnabled: false, blackoutEnabled: false,
    blurCoverage: "room", blackoutCoverage: "room",
    blurStrength: 50, blackoutOpacity: 100,
    ...overrides
  };
}

function timerConfig(id, options = {}) {
  const preset = options.preset || "classic";
  const style = options.style || (preset === "custom"
    ? { color: "#ffd6f0", fontSize: 36, position: "bottom-right", background: false, outline: true }
    : undefined);
  return {
    enabled: true, id,
    durationMs: options.durationMs === undefined ? 30000 : options.durationMs,
    preset,
    ...(style ? { style } : {})
  };
}

function commandFields(requestId, revision, operationId, payload) {
  return {
    requestId, command: "blindness.set", operationId,
    controlRevision: revision, payload
  };
}

async function startBlindnessTimer(env, options = {}) {
  const visual = visualPayload(options.visual || { blurEnabled: true });
  const payload = { ...visual, timer: options.timer === null ? null : timerConfig(options.timerId || "timer-1", options.timer || { durationMs: 30000 }) };
  const reply = await env.send(commandFields(options.requestId || "req-1", options.revision || 1, options.operationId || "op-1", payload));
  return { reply, payload };
}

test("Puppet applies a timed Black blindness, renders countdown above it and expires once automatically", async () => {
  const env = createExecutorEnv();
  const otherOverlay = new FakeElement("div", env.doc); otherOverlay.id = "pc-text-overlay";
  const watermark = new FakeElement("div", env.doc); watermark.id = "pc-watermark-overlay";
  env.documentElement.append(otherOverlay, watermark);
  const { reply } = await startBlindnessTimer(env, {
    visual: { blackoutEnabled: true, blackoutOpacity: 100 },
    timer: { durationMs: 30000, preset: "classic" }
  });
  assert.equal(reply.status, "ok");
  assert.equal(reply.controlRevision, 1);
  assert.equal(reply.result.timerState.status, "active");
  assert.equal(reply.result.timerState.timerId, "timer-1");
  assert.equal(reply.result.timerState.deadlineAt, env.wall() + 30000);
  const record = env.store.getImposedControl("2", "blindness");
  assert.equal(record.enabled, true);
  assert.equal(record.status, "active");
  assert.equal(record.payload.blackoutEnabled, true);
  assert.equal(record.payload.timer.id, "timer-1");
  assert.equal(record.payload.timerState.status, "active");
  assert.ok(env.node("pc-blindness-blackout"), "blackout overlay is mounted");
  const timerLayer = env.node("pc-blindness-timer");
  assert.ok(timerLayer, "countdown is mounted over blindness");
  assert.equal(timerLayer.textContent, "00:30");
  assert.ok(Number(timerLayer.style.zIndex) > 2147483000, "timer sits above existing blindness layer");
  assert.equal(timerLayer.style.color, "#ffffff");
  assert.equal(timerLayer.style.pointerEvents, "none");
  assert.ok(env.nodes("pc-blindness-timer").length === 1);
  await env.advance(1000);
  assert.equal(timerLayer.textContent, "00:29");
  assert.equal(env.store.getImposedControl("2", "blindness").status, "active");
  await env.advance(29000);
  assert.equal(env.store.getImposedControl("2", "blindness").enabled, false);
  const expired = env.store.getImposedControl("2", "blindness");
  assert.equal(expired.status, "disabled");
  assert.equal(expired.applied, false);
  assert.equal(expired.payload.blurEnabled, false);
  assert.equal(expired.payload.blackoutEnabled, false);
  assert.equal(expired.payload.timer, null);
  assert.equal(expired.payload.timerState.status, "expired");
  assert.equal(expired.payload.timerState.timerId, "timer-1");
  assert.equal(env.node("pc-blindness-blackout"), null);
  assert.equal(env.node("pc-blindness-blur"), null);
  assert.equal(env.node("pc-blindness-timer"), null);
  assert.ok(env.node("pc-text-overlay"), "Text Overlay is untouched by blindness expiry");
  assert.ok(env.node("pc-watermark-overlay"), "Watermark is untouched by blindness expiry");
  assert.deepEqual(Array.from(env.puppet.getControlStatus()), []);
  assert.ok(env.sent.some(packet => packet.kind === "presence" && packet.metadata?.blindnessTimer?.status === "expired" && packet.metadata.blindnessTimer.timerId === "timer-1"), "Puppet announces expiry status");
  assert.ok(env.store.getControlHistory().some(entry => entry.action === "clear" && entry.status === "disabled"), "expiry is recorded in control history");
  await env.advance(5000);
  assert.equal(env.store.getImposedControl("2", "blindness").payload.timerState.expiredAt, expired.payload.timerState.expiredAt, "expiry happens exactly once");
  env.stop();
});

test("Blur with timer works and every appearance preset and placement renders safely", async () => {
  const env = createExecutorEnv();
  const presets = env.window.PuppetClientBlindnessTimer.PRESETS;
  let revision = 1;
  for (const presetName of ["minimal", "classic", "bold", "elegant"]) {
    const id = "preset-" + presetName;
    const reply = await env.send(commandFields("req-" + revision, revision, "op-" + revision, {
      ...visualPayload({ blurEnabled: true, blurCoverage: "both", blurStrength: 70 }),
      timer: timerConfig(id, { preset: presetName, durationMs: 60000 })
    }));
    assert.equal(reply.status, "ok", presetName);
    const layer = env.node("pc-blindness-timer");
    assert.ok(layer);
    const expected = plain(env.window.PuppetClientBlindnessTimer.presetStyle(presetName));
    assert.equal(layer.style.fontSize, expected.fontSize + "px", presetName + " font size");
    assert.equal(layer.style.color, expected.color, presetName + " colour");
    assert.equal(layer.style.background, expected.background ? "rgba(8,7,12,.72)" : "transparent", presetName + " backing");
    assert.equal(env.nodes("pc-blindness-timer").length, 1, "no duplicate countdown elements");
    assert.ok(env.node("pc-blindness-blur"), "blur layer remains mounted under countdown");
    revision += 1;
  }
  const customStyle = { color: "#ffd6f0", fontSize: 36, position: "bottom-right", background: false, outline: false };
  let reply = await env.send(commandFields("req-custom", revision, "op-custom", {
    ...visualPayload({ blurEnabled: true }),
    timer: timerConfig("custom-timer", { preset: "custom", style: customStyle, durationMs: 60000 })
  }));
  assert.equal(reply.status, "ok");
  let layer = env.node("pc-blindness-timer");
  assert.equal(layer.style.color, "#ffd6f0");
  assert.equal(layer.style.fontSize, "36px");
  assert.equal(layer.style.background, "transparent");
  assert.equal(layer.style.textShadow, "none");
  assert.equal(layer.style.right, "12px");
  assert.equal(layer.style.bottom, "12px");
  revision += 1;
  for (const position of Array.from(env.window.PuppetClientBlindnessTimer.POSITIONS)) {
    reply = await env.send(commandFields("req-place-" + position, revision, "op-place-" + position, {
      ...visualPayload({ blurEnabled: true }),
      timer: timerConfig("place-" + position, { preset: "custom", style: { ...customStyle, position }, durationMs: 60000 })
    }));
    assert.equal(reply.status, "ok", position);
    layer = env.node("pc-blindness-timer");
    assert.ok(layer);
    if (position === "top-left") { assert.equal(layer.style.top, "12px"); assert.equal(layer.style.left, "12px"); }
    if (position === "top-center") { assert.equal(layer.style.top, "12px"); assert.equal(layer.style.left, "50%"); assert.equal(layer.style.transform, "translateX(-50%)"); }
    if (position === "top-right") { assert.equal(layer.style.top, "12px"); assert.equal(layer.style.right, "12px"); }
    if (position === "center") { assert.equal(layer.style.top, "50%"); assert.equal(layer.style.left, "50%"); assert.equal(layer.style.transform, "translate(-50%,-50%)"); }
    if (position === "bottom-left") { assert.equal(layer.style.bottom, "12px"); assert.equal(layer.style.left, "12px"); }
    if (position === "bottom-center") { assert.equal(layer.style.bottom, "12px"); assert.equal(layer.style.left, "50%"); assert.equal(layer.style.transform, "translateX(-50%)"); }
    if (position === "bottom-right") { assert.equal(layer.style.bottom, "12px"); assert.equal(layer.style.right, "12px"); }
    if (position === "middle-left") { assert.equal(layer.style.top, "50%"); assert.equal(layer.style.transform, "translateY(-50%)"); }
    if (position === "middle-right") { assert.equal(layer.style.right, "12px"); assert.equal(layer.style.transform, "translateY(-50%)"); }
    assert.equal(env.nodes("pc-blindness-timer").length, 1);
    revision += 1;
  }
  env.stop();
});

test("switching Black and Blur keeps the timer deadline while a new timer replaces the old timer", async () => {
  const env = createExecutorEnv();
  const first = await startBlindnessTimer(env, { visual: { blurEnabled: true }, timer: { durationMs: 60000 }, timerId: "timer-A" });
  assert.equal(first.reply.status, "ok");
  const original = env.store.getImposedControl("2", "blindness");
  const originalDeadline = original.payload.timerState.deadlineAt;
  const originalSession = original.payload.timerState.sessionId;
  await env.advance(10000);
  const switched = await env.send(commandFields("req-switch", 2, "op-switch", {
    ...visualPayload({ blackoutEnabled: true, blackoutOpacity: 100 }),
    timer: timerConfig("timer-A", { durationMs: 60000 })
  }));
  assert.equal(switched.status, "ok");
  const same = env.store.getImposedControl("2", "blindness");
  assert.equal(same.payload.timerState.deadlineAt, originalDeadline, "mode switch does not restart timer");
  assert.equal(same.payload.timerState.sessionId, originalSession, "session association is preserved");
  assert.equal(same.payload.blackoutEnabled, true);
  assert.equal(same.payload.blurEnabled, false);
  assert.equal(env.node("pc-blindness-timer").textContent, "00:50");
  await env.advance(5000);
  const replacement = await env.send(commandFields("req-new-timer", 3, "op-new-timer", {
    ...visualPayload({ blackoutEnabled: true, blackoutOpacity: 100 }),
    timer: timerConfig("timer-B", { durationMs: 20000, preset: "bold" })
  }));
  assert.equal(replacement.status, "ok");
  const replaced = env.store.getImposedControl("2", "blindness");
  assert.equal(replaced.payload.timer.id, "timer-B");
  assert.equal(replaced.payload.timerState.timerId, "timer-B");
  assert.equal(replaced.payload.timerState.deadlineAt, env.wall() + 20000);
  await env.advance(19000);
  assert.equal(env.store.getImposedControl("2", "blindness").enabled, true);
  assert.equal(env.node("pc-blindness-timer").textContent, "00:01");
  await env.advance(1000);
  const expired = env.store.getImposedControl("2", "blindness");
  assert.equal(expired.enabled, false);
  assert.equal(expired.payload.timerState.timerId, "timer-B");
  assert.equal(env.node("pc-blindness-timer"), null);
  env.stop();
});

test("duplicate timer delivery is idempotent and stale or conflicting revisions cannot alter the timer", async () => {
  const env = createExecutorEnv();
  const payload = {
    ...visualPayload({ blurEnabled: true }),
    timer: timerConfig("timer-1", { durationMs: 60000 })
  };
  const first = await env.send(commandFields("req-1", 1, "op-1", payload));
  assert.equal(first.status, "ok");
  const deadline = env.store.getImposedControl("2", "blindness").payload.timerState.deadlineAt;
  await env.advance(5000);
  const repeatRequest = await env.send(commandFields("req-1", 1, "op-1", payload));
  assert.equal(repeatRequest.status, "ok");
  assert.equal(repeatRequest.result.timerState.deadlineAt, deadline, "cached request replay does not restart timer");
  const duplicateOperation = await env.send(commandFields("req-2", 1, "op-1", payload));
  assert.equal(duplicateOperation.status, "ok");
  assert.equal(duplicateOperation.duplicate, true, "same revision and operation is idempotent");
  assert.equal(env.store.getImposedControl("2", "blindness").payload.timerState.deadlineAt, deadline);
  assert.equal(env.nodes("pc-blindness-timer").length, 1);
  const conflict = await env.send(commandFields("req-3", 1, "op-other", { ...payload, timer: timerConfig("timer-x", { durationMs: 10000 }) }));
  assert.equal(conflict.status, "error");
  assert.equal(conflict.error.code, "CONTROL_REVISION_CONFLICT");
  assert.equal(env.store.getImposedControl("2", "blindness").payload.timer.id, "timer-1");
  const next = await env.send(commandFields("req-4", 2, "op-2", {
    ...visualPayload({ blurEnabled: true }),
    timer: timerConfig("timer-2", { durationMs: 10000 })
  }));
  assert.equal(next.status, "ok");
  const stale = await env.send(commandFields("req-5", 1, "op-old", {
    ...visualPayload({ blurEnabled: true }),
    timer: timerConfig("timer-old", { durationMs: 5000 })
  }));
  assert.equal(stale.status, "error");
  assert.equal(stale.error.code, "STALE_CONTROL_REVISION");
  const current = env.store.getImposedControl("2", "blindness");
  assert.equal(current.revision, 2);
  assert.equal(current.payload.timer.id, "timer-2");
  assert.equal(current.payload.timerState.deadlineAt, env.wall() + 10000);
  await env.advance(10000);
  assert.equal(env.store.getImposedControl("2", "blindness").payload.timerState.timerId, "timer-2");
  assert.equal(env.store.getImposedControl("2", "blindness").enabled, false);
  env.stop();
});

test("a stale timer from an old blindness session cannot expire or affect a new session", async () => {
  const env = createExecutorEnv();
  const old = await startBlindnessTimer(env, { visual: { blurEnabled: true }, timer: { durationMs: 5000 }, timerId: "old-timer" });
  assert.equal(old.reply.status, "ok");
  const oldSession = env.store.getImposedControl("2", "blindness").payload.timerState.sessionId;
  await env.advance(1000);
  const removed = await env.send(commandFields("req-remove", 2, "op-remove", {
    ...visualPayload({ blurEnabled: false, blackoutEnabled: false }), timer: null
  }));
  assert.equal(removed.status, "ok");
  assert.equal(env.store.getImposedControl("2", "blindness").enabled, false);
  const fresh = await env.send(commandFields("req-fresh", 3, "op-fresh", {
    ...visualPayload({ blurEnabled: true }), timer: timerConfig("new-timer", { durationMs: 30000 })
  }));
  assert.equal(fresh.status, "ok");
  const current = env.store.getImposedControl("2", "blindness");
  assert.equal(current.payload.timer.id, "new-timer");
  assert.notEqual(current.payload.timerState.sessionId, oldSession, "new blindness session has a new session ID");
  const delayedOld = await env.send(commandFields("req-delayed-old", 1, "op-old", {
    ...visualPayload({ blurEnabled: true }), timer: timerConfig("old-timer", { durationMs: 5000 })
  }));
  assert.equal(delayedOld.status, "error");
  assert.equal(delayedOld.error.code, "STALE_CONTROL_REVISION");
  await env.advance(10000);
  const still = env.store.getImposedControl("2", "blindness");
  assert.equal(still.enabled, true, "old timer expiry time passing does not remove the new session");
  assert.equal(still.payload.timerState.timerId, "new-timer");
  assert.equal(still.payload.timerState.status, "active");
  assert.ok(env.node("pc-blindness-timer"));
  await env.advance(20000);
  const expired = env.store.getImposedControl("2", "blindness");
  assert.equal(expired.enabled, false);
  assert.equal(expired.payload.timerState.timerId, "new-timer");
  env.stop();
});

test("removing a timer leaves blindness active while manual removal and Safeword reset clear both", async () => {
  const env = createExecutorEnv();
  await startBlindnessTimer(env, { visual: { blurEnabled: true }, timer: { durationMs: 30000 } });
  const cancelledReply = await env.send(commandFields("req-cancel", 2, "op-cancel", {
    ...visualPayload({ blurEnabled: true }), timer: null
  }));
  assert.equal(cancelledReply.status, "ok");
  const cancelled = env.store.getImposedControl("2", "blindness");
  assert.equal(cancelled.enabled, true, "timer cancellation does not remove blindness");
  assert.equal(cancelled.payload.blurEnabled, true);
  assert.equal(cancelled.payload.timer, null);
  assert.equal(cancelled.payload.timerState.status, "cancelled");
  assert.equal(env.node("pc-blindness-timer"), null);
  assert.ok(env.node("pc-blindness-blur"));
  assert.equal(env.node("pc-blindness-blur").style.display, "block");
  await env.advance(40000);
  assert.equal(env.store.getImposedControl("2", "blindness").enabled, true, "cancelled timer cannot expire blindness later");
  assert.ok(env.node("pc-blindness-blur"));

  const reattached = await env.send(commandFields("req-readd", 3, "op-readd", {
    ...visualPayload({ blurEnabled: true }), timer: timerConfig("timer-2", { durationMs: 10000 })
  }));
  assert.equal(reattached.status, "ok");
  assert.ok(env.node("pc-blindness-timer"));
  const manual = await env.send(commandFields("req-manual-off", 4, "op-manual-off", {
    ...visualPayload({ blurEnabled: false, blackoutEnabled: false }), timer: null
  }));
  assert.equal(manual.status, "ok");
  const removed = env.store.getImposedControl("2", "blindness");
  assert.equal(removed.enabled, false);
  assert.equal(removed.payload.timer, null);
  assert.equal(removed.payload.timerState.status, "cancelled");
  assert.equal(env.node("pc-blindness-blur"), null);
  assert.equal(env.node("pc-blindness-timer"), null);

  const armed = await env.send(commandFields("req-armed", 5, "op-armed", {
    ...visualPayload({ blackoutEnabled: true, blackoutOpacity: 100 }), timer: timerConfig("timer-3", { durationMs: 10000 })
  }));
  assert.equal(armed.status, "ok");
  assert.ok(env.node("pc-blindness-timer"));
  await env.puppet.resetPuppetControls("2");
  env.store.clearControlsForPeer("2");
  await flush();
  assert.equal(env.node("pc-blindness-blackout"), null, "Safeword/release clears blindness immediately");
  assert.equal(env.node("pc-blindness-timer"), null, "Safeword/release clears the timer immediately");
  assert.equal(env.store.getImposedControl("2", "blindness"), null);
  await env.advance(15000);
  assert.equal(env.node("pc-blindness-blackout"), null, "a cleared timer never reapplies blindness");
  assert.equal(env.node("pc-blindness-timer"), null);
  env.stop();
});

test("reload during countdown preserves the remaining time and never restarts the timer", async () => {
  const env = createExecutorEnv();
  await startBlindnessTimer(env, { visual: { blurEnabled: true }, timer: { durationMs: 60000 }, timerId: "reload-timer" });
  const deadline = env.store.getImposedControl("2", "blindness").payload.timerState.deadlineAt;
  const sessionId = env.store.getImposedControl("2", "blindness").payload.timerState.sessionId;
  await env.advance(20000);
  const snapshot = env.snapshot();
  const reloadWall = env.wall();
  env.stop();

  const restarted = createExecutorEnv({ initial: snapshot, skipRelationship: true, now: reloadWall });
  const restored = await restarted.puppet.restorePersistedCommands();
  assert.deepEqual(Array.from(restored), ["blindness"]);
  const record = restarted.store.getImposedControl("2", "blindness");
  assert.equal(record.enabled, true);
  assert.equal(record.payload.timerState.status, "active");
  assert.equal(record.payload.timerState.deadlineAt, deadline, "deadline survives reload unchanged");
  assert.equal(record.payload.timerState.sessionId, sessionId);
  assert.ok(restarted.node("pc-blindness-blur"));
  const timerLayer = restarted.node("pc-blindness-timer");
  assert.ok(timerLayer);
  assert.equal(timerLayer.textContent, "00:40", "countdown resumes from remaining time, not 60 seconds");
  await restarted.advance(1000);
  assert.equal(restarted.node("pc-blindness-timer").textContent, "00:39");
  await restarted.advance(38500);
  assert.equal(restarted.store.getImposedControl("2", "blindness").enabled, true);
  await restarted.advance(500);
  assert.equal(restarted.store.getImposedControl("2", "blindness").enabled, false);
  assert.equal(restarted.store.getImposedControl("2", "blindness").payload.timerState.status, "expired");
  assert.equal(restarted.node("pc-blindness-timer"), null);
  restarted.stop();
});

test("reload after the deadline expires immediately and clamps invalid persisted deadlines", async () => {
  const base = createExecutorEnv();
  await startBlindnessTimer(base, { visual: { blurEnabled: true }, timer: { durationMs: 60000 }, timerId: "elapsed-timer" });
  const elapsedSnapshot = base.snapshot();
  const baseWall = base.wall();
  base.stop();

  const afterDeadline = createExecutorEnv({ initial: elapsedSnapshot, skipRelationship: true, now: baseWall + 61000 });
  const restored = await afterDeadline.puppet.restorePersistedCommands();
  assert.deepEqual(Array.from(restored), [], "expired restore does not reapply blindness");
  const expired = afterDeadline.store.getImposedControl("2", "blindness");
  assert.equal(expired.enabled, false);
  assert.equal(expired.status, "disabled");
  assert.equal(expired.applied, false);
  assert.equal(expired.payload.blurEnabled, false);
  assert.equal(expired.payload.timer, null);
  assert.equal(expired.payload.timerState.status, "expired");
  assert.equal(expired.payload.timerState.reason, "elapsed");
  assert.equal(expired.revision, 2, "expiry advances to a disabled tombstone revision");
  assert.equal(afterDeadline.node("pc-blindness-blur"), null);
  assert.equal(afterDeadline.node("pc-blindness-timer"), null);
  await afterDeadline.advance(10000);
  assert.equal(afterDeadline.node("pc-blindness-blur"), null);
  afterDeadline.stop();

  // A far-future deadline is clamped to the configured timer duration.
  const clampSnapshot = plain(elapsedSnapshot);
  clampSnapshot.controls["2"].blindness.payload.timerState.deadlineAt = baseWall + 60 * 60 * 1000;
  const clamped = createExecutorEnv({ initial: clampSnapshot, skipRelationship: true, now: baseWall + 10000 });
  await clamped.puppet.restorePersistedCommands();
  const clampRecord = clamped.store.getImposedControl("2", "blindness");
  assert.equal(clampRecord.enabled, true);
  assert.ok(clampRecord.payload.timerState.deadlineAt <= clamped.wall() + 60000);
  assert.ok(clampRecord.payload.timerState.deadlineAt >= clamped.wall() + 59000);
  await clamped.advance(59000);
  assert.equal(clamped.store.getImposedControl("2", "blindness").enabled, true);
  await clamped.advance(1000);
  assert.equal(clamped.store.getImposedControl("2", "blindness").enabled, false);
  clamped.stop();

  // Missing/invalid expiry data fails closed by expiring rather than running indefinitely.
  const invalidSnapshot = plain(elapsedSnapshot);
  invalidSnapshot.controls["2"].blindness.payload.timerState.deadlineAt = "not-a-number";
  delete invalidSnapshot.controls["2"].blindness.payload.timerState.startedAt;
  const invalid = createExecutorEnv({ initial: invalidSnapshot, skipRelationship: true, now: baseWall + 10000 });
  await invalid.puppet.restorePersistedCommands();
  const failClosed = invalid.store.getImposedControl("2", "blindness");
  assert.equal(failClosed.enabled, false);
  assert.equal(failClosed.payload.timerState.status, "expired");
  assert.equal(invalid.node("pc-blindness-blur"), null);
  invalid.stop();

  const corruptExpiredSnapshot = plain(elapsedSnapshot);
  corruptExpiredSnapshot.controls["2"].blindness.payload.timer = null;
  corruptExpiredSnapshot.controls["2"].blindness.payload.timerState = { status: "expired", timerId: "elapsed-timer", expiredAt: baseWall + 60000 };
  const corruptExpired = createExecutorEnv({ initial: corruptExpiredSnapshot, skipRelationship: true, now: baseWall + 10000 });
  await corruptExpired.puppet.restorePersistedCommands();
  assert.equal(corruptExpired.store.getImposedControl("2", "blindness").enabled, false, "corrupt enabled record with expired timer fails closed");
  assert.equal(corruptExpired.node("pc-blindness-blur"), null);
  corruptExpired.stop();
});

test("expiry while the transport is offline persists and reconnects with an expired snapshot", async () => {
  const env = createExecutorEnv();
  const Controls = env.window.PuppetClientControls;
  const relation = Controls.imposedRelationshipFor(env.store, "2", "1");
  env.store.saveImposedControl(Controls.createRecord({
    controlId: "luck", enabled: true, puppetAccountId: "1", puppeteerAccountId: "2",
    relationshipId: relation.relationshipId, revision: 1, updatedAt: env.wall(),
    updatedBy: "2", source: "puppeteer", status: "active", payload: { enabled: true },
    applied: true, appliedAt: env.wall(), lastError: null, operationId: "op-luck"
  }));
  await startBlindnessTimer(env, { visual: { blackoutEnabled: true, blackoutOpacity: 100 }, timer: { durationMs: 5000 } });
  env.setSendEnabled(false);
  await env.advance(6000);
  assert.equal(env.store.getImposedControl("2", "blindness").enabled, false);
  assert.equal(env.store.getImposedControl("2", "blindness").payload.timerState.status, "expired");
  assert.equal(env.node("pc-blindness-timer"), null);
  assert.equal(env.store.getImposedControl("2", "luck").enabled, true, "unrelated controls are untouched by blindness expiry");
  env.setSendEnabled(true);
  const sync = await env.send({ requestId: "sync-1", command: "controlState.get", payload: {} });
  assert.equal(sync.status, "ok");
  const blindness = sync.result.controls.find(item => item.controlId === "blindness");
  assert.equal(blindness.enabled, false);
  assert.equal(blindness.applied, false);
  assert.equal(blindness.payload.timerState.status, "expired");
  assert.ok(sync.result.controls.some(item => item.controlId === "luck" && item.enabled === true));
  env.stop();
});

test("persistence failure rolls back to the previous timer without restarting its deadline", async () => {
  const env = createExecutorEnv();
  await startBlindnessTimer(env, { visual: { blurEnabled: true }, timer: { durationMs: 60000 }, timerId: "rollback-timer" });
  const original = env.store.getImposedControl("2", "blindness");
  const deadline = original.payload.timerState.deadlineAt;
  const sessionId = original.payload.timerState.sessionId;
  await env.advance(10000);
  env.setFailures(3);
  const failed = await env.send(commandFields("req-fail", 2, "op-fail", {
    ...visualPayload({ blackoutEnabled: true, blackoutOpacity: 100 }),
    timer: timerConfig("rollback-timer", { durationMs: 60000 })
  }));
  assert.equal(failed.status, "error");
  assert.equal(failed.error.code, "PERSISTENCE_FAILED");
  const restored = env.store.getImposedControl("2", "blindness");
  assert.equal(restored.revision, 1);
  assert.equal(restored.enabled, true);
  assert.equal(restored.payload.timerState.deadlineAt, deadline, "rollback keeps the original deadline");
  assert.equal(restored.payload.timerState.sessionId, sessionId);
  assert.equal(restored.payload.blurEnabled, true);
  assert.equal(env.node("pc-blindness-timer").textContent, "00:50", "rollback resumes remaining time, not 60 seconds");
  await env.advance(50000);
  assert.equal(env.store.getImposedControl("2", "blindness").enabled, false);
  env.stop();
});

test("invalid timer payloads and unauthorized senders do not change the active timer", async () => {
  const env = createExecutorEnv();
  await startBlindnessTimer(env, { visual: { blurEnabled: true }, timer: { durationMs: 30000 }, timerId: "valid-timer" });
  const before = env.store.getImposedControl("2", "blindness");
  const deadline = before.payload.timerState.deadlineAt;
  const badPayloads = [
    { ...visualPayload({ blurEnabled: true }), timer: timerConfig("bad-duration-neg", { durationMs: -1000 }) },
    { ...visualPayload({ blurEnabled: true }), timer: timerConfig("bad-duration-zero", { durationMs: 0 }) },
    { ...visualPayload({ blurEnabled: true }), timer: { enabled: true, id: "bad-string", durationMs: "60000", preset: "classic" } },
    { ...visualPayload({ blurEnabled: true }), timer: { enabled: true, id: "bad-nan", durationMs: NaN, preset: "classic" } },
    { ...visualPayload({ blurEnabled: true }), timer: { enabled: true, id: "bad-inf", durationMs: Infinity, preset: "classic" } },
    { ...visualPayload({ blurEnabled: true }), timer: timerConfig("bad-colour", { preset: "custom", style: { color: "#000000", fontSize: 30, position: "center", background: true, outline: true }, durationMs: 30000 }) },
    { ...visualPayload({ blurEnabled: true }), timer: timerConfig("bad-size", { preset: "custom", style: { color: "#ffffff", fontSize: 4, position: "center", background: true, outline: true }, durationMs: 30000 }) },
    { ...visualPayload({ blurEnabled: true }), timer: timerConfig("bad-pos", { preset: "custom", style: { color: "#ffffff", fontSize: 30, position: "nowhere", background: true, outline: true }, durationMs: 30000 }) },
    { ...visualPayload({ blurEnabled: true }), timer: { enabled: true, id: "bad preset", durationMs: 30000, preset: "classic" } },
    { ...visualPayload({ blurEnabled: true }), timer: { enabled: true, id: "bad-preset-name", durationMs: 30000, preset: "sparkly" } },
    { ...visualPayload({ blurEnabled: "yes" }), timer: null }
  ];
  for (let index = 0; index < badPayloads.length; index += 1) {
    const reply = await env.send(commandFields("bad-req-" + index, 2, "bad-op-" + index, badPayloads[index]));
    assert.equal(reply.status, "error", "invalid payload " + index + " must be rejected");
    assert.equal(reply.error.code, "EXECUTION_ERROR");
  }
  const unchanged = env.store.getImposedControl("2", "blindness");
  assert.equal(unchanged.revision, 1);
  assert.equal(unchanged.payload.timer.id, "valid-timer");
  assert.equal(unchanged.payload.timerState.deadlineAt, deadline);
  assert.equal(env.nodes("pc-blindness-timer").length, 1);
  assert.equal(env.node("pc-blindness-timer").textContent, "00:30");
  const unauthorized = await env.rawPacket({
    from: "9", requestId: "unauth-1", command: "blindness.set",
    controlRevision: 2, operationId: "unauth-op",
    payload: { ...visualPayload({ blurEnabled: true }), timer: timerConfig("unauth-timer", { durationMs: 5000 }) }
  });
  assert.equal(unauthorized, null, "unauthorized senders receive no response");
  assert.equal(env.store.getImposedControl("2", "blindness").revision, 1);
  assert.equal(env.store.getImposedControl("2", "blindness").payload.timer.id, "valid-timer");
  await env.advance(30000);
  assert.equal(env.store.getImposedControl("2", "blindness").payload.timerState.timerId, "valid-timer");
  env.stop();
});

test("expiry keeps working when the countdown overlay fails to mount", async () => {
  const env = createExecutorEnv();
  const originalAppend = env.documentElement.append.bind(env.documentElement);
  env.documentElement.append = (...nodes) => {
    if (nodes.some(node => node.id === "pc-blindness-timer")) throw new Error("simulated timer mount failure");
    return originalAppend(...nodes);
  };
  const started = await startBlindnessTimer(env, { visual: { blurEnabled: true }, timer: { durationMs: 5000 }, timerId: "headless-timer" });
  assert.equal(started.reply.status, "ok");
  assert.equal(env.node("pc-blindness-timer"), null, "timer display did not mount");
  assert.ok(env.node("pc-blindness-blur"), "blindness still mounted");
  await env.advance(5000);
  assert.equal(env.store.getImposedControl("2", "blindness").enabled, false, "expiry still occurs without the timer display");
  assert.equal(env.store.getImposedControl("2", "blindness").payload.timerState.status, "expired");
  assert.equal(env.node("pc-blindness-blur"), null);
  env.stop();
});

test("a delayed command cannot regain blindness at the expiry revision; a newer revision and fresh timer ID work", async () => {
  const env = createExecutorEnv();
  await startBlindnessTimer(env, { visual: { blurEnabled: true }, timer: { durationMs: 5000 }, timerId: "first-timer" });
  await env.advance(5000);
  const tombstone = env.store.getImposedControl("2", "blindness");
  assert.equal(tombstone.enabled, false);
  assert.equal(tombstone.revision, 2);
  assert.equal(tombstone.payload.timerState.status, "expired");
  assert.equal(tombstone.payload.timerState.controlRevision, 2);
  // An old replay is stale.
  const oldReplay = await env.send(commandFields("req-old-replay", 1, "op-1", {
    ...visualPayload({ blurEnabled: true }), timer: timerConfig("first-timer", { durationMs: 5000 })
  }));
  assert.equal(oldReplay.status, "error");
  assert.equal(oldReplay.error.code, "STALE_CONTROL_REVISION");
  // A delayed command using the same revision as the expiry tombstone is rejected.
  const delayedSameRevision = await env.send(commandFields("req-after-expiry-same", 2, "op-after-expiry", {
    ...visualPayload({ blackoutEnabled: true, blackoutOpacity: 100 }),
    timer: timerConfig("second-timer", { durationMs: 10000 })
  }));
  assert.equal(delayedSameRevision.status, "error");
  assert.equal(delayedSameRevision.error.code, "CONTROL_REVISION_CONFLICT");
  assert.equal(env.store.getImposedControl("2", "blindness").enabled, false, "late command does not regain blindness");
  // A newer revision that reuses the expired timer ID applies only the visual change.
  const staleTimerId = await env.send(commandFields("req-stale-id", 3, "op-stale-id", {
    ...visualPayload({ blackoutEnabled: true, blackoutOpacity: 100 }),
    timer: timerConfig("first-timer", { durationMs: 5000 })
  }));
  assert.equal(staleTimerId.status, "ok");
  const visualOnly = env.store.getImposedControl("2", "blindness");
  assert.equal(visualOnly.enabled, true);
  assert.equal(visualOnly.payload.timer, null, "ended timer ID is not restarted");
  assert.ok(env.node("pc-blindness-blackout"));
  assert.equal(env.node("pc-blindness-timer"), null);
  // A genuinely new timer ID on a newer revision starts a new countdown.
  const next = await env.send(commandFields("req-after-expiry", 4, "op-new-session", {
    ...visualPayload({ blackoutEnabled: true, blackoutOpacity: 100 }),
    timer: timerConfig("second-timer", { durationMs: 10000 })
  }));
  assert.equal(next.status, "ok");
  assert.equal(next.controlRevision, 4);
  const active = env.store.getImposedControl("2", "blindness");
  assert.equal(active.enabled, true);
  assert.equal(active.revision, 4);
  assert.equal(active.payload.timer.id, "second-timer");
  assert.equal(active.payload.timerState.status, "active");
  assert.ok(env.node("pc-blindness-timer"));
  await env.advance(10000);
  assert.equal(env.store.getImposedControl("2", "blindness").enabled, false);
  assert.equal(env.store.getImposedControl("2", "blindness").payload.timerState.timerId, "second-timer");
  env.stop();
});

function createPuppeteerTimerHarness() {
  const player = { MemberNumber: 1, ExtensionSettings: {} };
  const window = {
    console: { info() {}, warn() {}, error() {} },
    Player: player,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    ServerPlayerExtensionSettingsSync() {},
    PuppetClientAccountStore: null,
    PuppetBondSession: null
  };
  window.window = window;
  const context = vm.createContext({ window, console: window.console, Date, Math, setTimeout, clearTimeout });
  vm.runInContext(layersSource, context, { filename: "Core/Layers.js" });
  vm.runInContext(stateSource, context, { filename: "Core/Control-State.js" });
  vm.runInContext(storageSource, context, { filename: "Core/Storage.js" });
  vm.runInContext(puppeteerSource, context, { filename: "Core/Puppeteer-Core.js" });
  const store = window.PuppetClientStorage.create("1");
  const rel = store.getRelationshipRecord();
  rel.children = [{ memberNumber: "2", bondId: "bond:out" }];
  store.saveRelationshipRecord(rel);
  window.PuppetClientAccountStore = store;
  let handler = null;
  const sent = [];
  const transport = {
    subscribe(fn) { handler = fn; return () => { if (handler === fn) handler = null; }; },
    send(packet) { sent.push(plain(packet)); return true; }
  };
  const journal = new Map();
  window.PuppetBondSession = {
    queueControlCommand(input) {
      const id = "ctrl-" + input.requestId;
      journal.set(id, { ...plain(input.packet), kind: "command", to: input.puppetId });
      return id;
    },
    acknowledgeControlCommand(requestId) {
      return journal.delete("ctrl-" + requestId);
    },
    cancelControlCommand(requestId) {
      return journal.delete("ctrl-" + requestId);
    }
  };
  const puppeteer = window.PuppetClientPuppeteerCore.create({ id: "1" });
  context.document = { getElementById: () => null };
  puppeteer.setAuthorization(id => id === "2");
  puppeteer.attachTransport(transport);
  puppeteer.syncBondedParticipants([{ memberNumber: "2", name: "Puppet Two" }]);
  sent.length = 0;
  return {
    window, store, puppeteer, sent, journal,
    deliver(packet) {
      assert.ok(handler);
      handler({ protocol: "PUPPET/1", version: 1, ...packet });
    },
    stop() { puppeteer.stop(); }
  };
}

test("Puppeteer requests a timer, confirms activation and merges the Puppet's expired snapshot", async () => {
  const env = createPuppeteerTimerHarness();
  const payload = {
    ...visualPayload({ blurEnabled: true }), timer: timerConfig("ui-timer", { durationMs: 60000, preset: "elegant" })
  };
  const requestId = env.puppeteer.sendCommand("blindness.set", payload, "2");
  assert.equal(typeof requestId, "string");
  const requested = env.store.getRequestedControl("2", "blindness");
  assert.equal(requested.revision, 1);
  assert.equal(requested.status, "pending");
  const packet = env.sent.find(item => item.requestId === requestId);
  assert.ok(packet);
  assert.equal(packet.controlRevision, 1);
  assert.equal(packet.payload.timer.id, "ui-timer");
  const deadline = Date.now() + 60000;
  const timerState = { status: "active", timerId: "ui-timer", sessionId: "bs-1", durationMs: 60000, startedAt: Date.now(), deadlineAt: deadline, controlRevision: 1 };
  env.deliver({
    kind: "response", from: "2", to: "1", requestId, feature: "",
    command: "blindness.set", status: "ok", controlId: "blindness",
    controlRevision: 1, relationshipId: "bond:out",
    result: { ...visualPayload({ blurEnabled: true }), timer: payload.timer, timerState }
  });
  const confirmed = env.store.getRequestedControl("2", "blindness");
  assert.equal(confirmed.status, "confirmed");
  assert.equal(confirmed.applied, true);
  assert.equal(confirmed.payload.timer.id, "ui-timer");
  assert.equal(env.journal.size, 0, "journal acknowledged after Puppeteer confirmation");

  const expiredPresence = {
    status: "expired", timerId: "ui-timer", sessionId: "bs-1",
    durationMs: 60000, deadlineAt: deadline, expiredAt: Date.now() + 60000, controlRevision: 2
  };
  env.deliver({
    kind: "presence", from: "2", to: "1",
    metadata: { blindnessTimer: expiredPresence }
  });
  const syncPacket = env.sent.filter(item => item.command === "controlState.get").pop();
  assert.ok(syncPacket, "expiry presence automatically asks the Puppet for authoritative control state");
  env.deliver({
    kind: "response", from: "2", to: "1", requestId: syncPacket.requestId,
    feature: "control-sync", command: "controlState.get", status: "ok",
    result: {
      relationshipId: "bond:out", puppetAccountId: "2",
      controls: [{
        controlId: "blindness", enabled: false, revision: 2, status: "disabled",
        applied: false, appliedAt: null, updatedAt: Date.now() + 60000,
        operationId: "timer-expire-ui-timer-12345678",
        payload: { ...visualPayload({ blurEnabled: false }), timer: null, timerState: { status: "expired", timerId: "ui-timer", sessionId: "bs-1", expiredAt: Date.now() + 60000 } }
      }]
    }
  });
  await flush();
  const merged = env.store.getRequestedControl("2", "blindness");
  assert.equal(merged.enabled, false, "Puppeteer records blindness removed after expiry");
  assert.equal(merged.revision, 2, "expired tombstone revision is merged");
  assert.equal(merged.payload.timerState.status, "expired");
  assert.equal(merged.payload.timerState.timerId, "ui-timer");
  const next = env.puppeteer.sendCommand("blindness.set", {
    ...visualPayload({ blackoutEnabled: true, blackoutOpacity: 100 }),
    timer: timerConfig("ui-timer-2", { durationMs: 30000 })
  }, "2");
  const nextPacket = env.sent.filter(item => item.requestId === next).pop();
  assert.equal(nextPacket.controlRevision, 3, "new timer request follows the merged revision");
  env.stop();
});

test("Timed Blindness expiry does not interfere with Text Overlay, Watermark or other control executors", async () => {
  const env = createExecutorEnv({ withTextOverlay: true });
  const overlayPayload = {
    enabled: true, text: "Timer-safe overlay", color: "#ffffff", font: "system",
    fontSize: 4, position: "center", offsetX: 0, offsetY: 0
  };
  const watermarkPayload = {
    enabled: true, text: "PUPPET WATERMARK", color: "#ffffff", fontSize: 4,
    opacity: 12, angle: -30, spacingX: 35, spacingY: 18
  };
  const overlayReply = await env.send({
    requestId: "overlay-1", command: "textOverlay.set", feature: "text-overlay",
    controlRevision: 1, operationId: "op-overlay-1", payload: overlayPayload
  });
  assert.equal(overlayReply.status, "ok");
  const watermarkReply = await env.send({
    requestId: "watermark-1", command: "textOverlay.watermark.set", feature: "text-overlay",
    controlRevision: 1, operationId: "op-watermark-1", payload: watermarkPayload
  });
  assert.equal(watermarkReply.status, "ok");
  assert.ok(env.node("pc-text-overlay"));
  assert.ok(env.node("pc-watermark-overlay"));
  assert.equal(env.node("pc-text-overlay").children[0].textContent, "Timer-safe overlay");
  await startBlindnessTimer(env, { visual: { blurEnabled: true }, timer: { durationMs: 5000 }, timerId: "coexist-timer" });
  assert.ok(env.node("pc-blindness-timer"));
  await env.advance(5000);
  assert.equal(env.store.getImposedControl("2", "blindness").enabled, false);
  assert.ok(env.node("pc-text-overlay"), "Text Overlay survives blindness timer expiry");
  assert.ok(env.node("pc-watermark-overlay"), "Watermark survives blindness timer expiry");
  assert.equal(env.node("pc-text-overlay").children[0].textContent, "Timer-safe overlay");
  const overlayRecord = env.store.getImposedControl("2", "text-overlay");
  assert.equal(overlayRecord.enabled, true);
  assert.equal(overlayRecord.payload.text, "Timer-safe overlay");
  const watermarkRecord = env.store.getImposedControl("2", "text-overlay-watermark");
  assert.equal(watermarkRecord.enabled, true);
  assert.equal(watermarkRecord.payload.text, "PUPPET WATERMARK");
  const cleared = await env.send({
    requestId: "overlay-clear", command: "textOverlay.clear", feature: "text-overlay",
    controlRevision: 2, operationId: "op-overlay-clear", payload: {}
  });
  assert.equal(cleared.status, "ok");
  assert.equal(env.node("pc-text-overlay"), null, "Text Overlay control still works after timer expiry");
  assert.ok(env.node("pc-watermark-overlay"));
  env.stop();
});

