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
const coreSource = fs.readFileSync(path.join(root, "Core/Puppet-Core.js"), "utf8");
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
