"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const storageSource = fs.readFileSync(path.join(root, "Core/Storage.js"), "utf8");
const controlSource = fs.readFileSync(path.join(root, "Features/Controls/Text-Overlay.js"), "utf8");
const sharedSource = fs.readFileSync(path.join(root, "Features/Text-Overlay-Shared.js"), "utf8");
const executorSource = fs.readFileSync(path.join(root, "Features/Executors/Text-Overlay.js"), "utf8");

function plain(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function collect(node, output = []) {
  output.push(node);
  for (const child of node.children || []) collect(child, output);
  return output;
}

function loadStorage(memberNumber, initial) {
  const player = { MemberNumber: memberNumber, ExtensionSettings: {} };
  if (initial !== undefined) player.ExtensionSettings.PuppetClient = initial;
  const window = {
    console,
    Player: player,
    localStorage: { getItem: () => null },
    ServerPlayerExtensionSettingsSync(key) {
      // Keep the value written by the store; browser sync is outside this test.
      if (!window.Player.ExtensionSettings[key]) throw new Error("missing settings");
    }
  };
  const context = vm.createContext({ window, console });
  vm.runInContext(storageSource, context, { filename: "Core/Storage.js" });
  return { window, player, create: () => window.PuppetClientStorage.create(memberNumber) };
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
    this.style = {};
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
  get firstChild() { return this.children[0] || null; }
  get lastChild() { return this.children[this.children.length - 1] || null; }
  focus() {}
}

function createControlHarness(options = {}) {
  const document = {
    head: new FakeElement("head"),
    body: new FakeElement("body"),
    createElement(tag) { return new FakeElement(tag); }
  };
  const workspace = new FakeElement("section");
  const library = options.library || {};
  const sent = [];
  const statuses = [];
  const windowListeners = {};
  let responseHandler = null;
  let selectionHandler = null;
  let statusHandler = null;
  let control = null;
  let selected = { id: "2", label: "Alice", bonded: true };
  let requestSeq = 0;
  const controlSettings = {};
  const window = {
    console,
    document,
    addEventListener(type, handler) { (windowListeners[type] ||= []).push(handler); },
    removeEventListener(type, handler) {
      const list = windowListeners[type];
      if (list) windowListeners[type] = list.filter(item => item !== handler);
    },
    requestAnimationFrame(callback) {
      window.__frames.push(callback);
      return window.__frames.length;
    },
    cancelAnimationFrame() {},
    __frames: [],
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
    getSetting(key, fallback) { return key in controlSettings ? controlSettings[key] : fallback; },
    setSetting(key, value) { controlSettings[key] = plain(value); return value; },
    getLibrary() { return library.value ? plain(library.value) : null; },
    setLibrary(value) { library.value = plain(value); return value; },
    setStatus(message) { statuses.push(String(message)); }
  };
  const sandbox = vm.createContext({ window, document, console, requestAnimationFrame: window.requestAnimationFrame, cancelAnimationFrame: window.cancelAnimationFrame, Date, Math, setTimeout, clearTimeout });
  vm.runInContext(sharedSource, sandbox, { filename: "Features/Text-Overlay-Shared.js" });
  vm.runInContext(controlSource, sandbox, { filename: "Features/Controls/Text-Overlay.js" });
  assert.ok(control, "Text Overlay control must register");
  const cleanup = control.mount(context, workspace);
  // A real Puppet answers the initial overlay and watermark state requests.
  if (responseHandler) {
    const overlayRequest = sent.find(item => item.command === "textOverlay.get");
    if (overlayRequest) {
      responseHandler({ from: "2", requestId: overlayRequest.requestId, status: "ok", result: overlayResult({ enabled: false, text: "" }) });
    }
    const watermarkRequest = sent.find(item => item.command === "textOverlay.watermark.get");
    if (watermarkRequest) {
      responseHandler({ from: "2", requestId: watermarkRequest.requestId, status: "ok", result: watermarkResult({ enabled: false, text: "" }) });
    }
  }
  sent.length = 0;
  const find = predicate => collect(workspace).find(predicate);
  const buttons = (label, scope = workspace) =>
    collect(scope).filter(node => node.tagName === "BUTTON" && (label === undefined || node.textContent === label));
  const button = (label, scope = workspace) => {
    const found = buttons(label, scope);
    assert.ok(found.length > 0, "button not found: " + label);
    return found[0];
  };
  const savedList = () => find(node => node.className === "lto-saved-list");
  const rows = () => savedList().children;
  function row(name) {
    const found = rows().find(item => item.children[0]?.textContent === name);
    assert.ok(found, "saved row not found: " + name);
    return found;
  }
  return {
    window, workspace, document, sent, statuses, library, context, cells: { controlSettings },
    find, buttons, button, savedList, rows, row,
    byLabel: label => find(node => node.getAttribute("aria-label") === label),
    previewText: () => find(node => node.className === "lto-preview-text"),
    watermarkPreview: () => find(node => node.className === "lto-watermark-preview"),
    watermarkPreviewLayer: () => find(node => node.className === "lto-watermark-preview-layer"),
    textInput: () => find(node => node.tagName === "TEXTAREA"),
    nameInput: () => find(node => node.tagName === "INPUT" && node.getAttribute("aria-label") === "Saved overlay name"),
    status: () => find(node => node.className === "lto-status"),
    response(requestId, result) {
      assert.ok(responseHandler, "response handler must be registered");
      responseHandler({ from: selected ? selected.id : "2", requestId, status: "ok", result });
    },
    replyError(requestId, message, status = "error") {
      responseHandler({ from: selected ? selected.id : "2", requestId, status, error: { message } });
    },
    select(next) { selected = next; if (selectionHandler) selectionHandler(next); },
    emitStatus(next) { if (statusHandler) statusHandler(next); },
    fireResize() { for (const handler of [...(windowListeners.resize || [])]) handler({}); },
    unmount() { cleanup(); }
  };
}

function overlayResult(overrides = {}) {
  return {
    enabled: true, text: "Hello", color: "#ffffff", font: "system", fontSize: 4,
    position: "center", offsetX: 0, offsetY: 0, ...overrides
  };
}

function watermarkResult(overrides = {}) {
  return {
    enabled: true, text: "PUPPET CLIENT TEST", color: "#ffffff", fontSize: 4, opacity: 12,
    angle: -30, spacingX: 35, spacingY: 18, weight: "bold", effect: "none", offsetX: 0, offsetY: 0,
    ...overrides
  };
}

test("storage keeps a per-account control library across reloads and rejects invalid values", () => {
  const first = loadStorage("1");
  const store = first.create();
  store.setControlLibrary("text-overlay", { version: 1, items: [{ id: "ov-1", name: "One", config: overlayResult() }] });
  assert.deepEqual(store.getControlLibrary("text-overlay").items[0].name, "One");
  assert.throws(() => store.setControlLibrary("text-overlay", { big: "x".repeat(13000) }), /too large|small plain object/i);
  assert.throws(() => store.setControlLibrary("bad key!", {}), /valid feature key/i);
  assert.equal(store.getControlLibrary("missing"), null);

  // Reload from the same server-persisted settings.
  const reloaded = loadStorage("1", plain(first.player.ExtensionSettings.PuppetClient));
  assert.deepEqual(reloaded.create().getControlLibrary("text-overlay").items[0].config.text, "Hello");
});

test("saved overlays can be created, edited, applied and deleted without duplicates or clearing the remote screen", () => {
  const env = createControlHarness();
  assert.ok(env.savedList().children.some(node => node.textContent.includes("No saved overlays")));
  assert.equal(env.button("Save new").disabled, true, "empty text cannot be saved");

  // Create the first overlay.
  env.textInput().value = "First message";
  env.textInput().dispatch("input");
  env.nameInput().value = "Greeting";
  env.button("Save new").click();
  assert.equal(env.library.value.items.length, 1);
  assert.equal(env.library.value.items[0].name, "Greeting");
  assert.equal(env.library.value.items[0].config.text, "First message");
  assert.equal(env.library.value.items[0].config.enabled, false, "saved templates are not active overlays");
  assert.equal(env.row("Greeting").children[0].textContent, "Greeting");

  // Start a new one; saving does not overwrite the first.
  env.button("New").click();
  env.textInput().value = "Second message";
  env.textInput().dispatch("input");
  env.nameInput().value = "Reminder";
  env.button("Save new").click();
  assert.equal(env.library.value.items.length, 2);
  assert.deepEqual(env.library.value.items.map(item => item.name), ["Greeting", "Reminder"]);
  assert.equal(env.find(node => node.className === "lto-edit-hint").textContent, "Editing saved overlay: Reminder");

  // Editing an existing overlay updates it in place.
  env.button("Edit", env.row("Greeting")).click();
  assert.equal(env.nameInput().value, "Greeting");
  assert.equal(env.textInput().value, "First message");
  assert.equal(env.button("Update").disabled, false);
  env.textInput().value = "First message edited";
  env.textInput().dispatch("input");
  env.button("Update").click();
  assert.equal(env.library.value.items.length, 2, "edit must not create a duplicate");
  assert.equal(env.library.value.items[0].config.text, "First message edited");
  assert.equal(env.library.value.items[1].config.text, "Second message");

  // Applying a saved overlay uses the confirmed command path with enabled=true.
  env.button("Apply", env.row("Reminder")).click();
  assert.equal(env.sent.length, 1);
  assert.equal(env.sent[0].command, "textOverlay.set");
  assert.equal(env.sent[0].participantId, "2");
  assert.equal(env.sent[0].payload.enabled, true);
  assert.equal(env.sent[0].payload.text, "Second message");
  env.response(env.sent[0].requestId, overlayResult({ text: "Second message" }));
  assert.ok(env.status().textContent.includes("Puppet confirmed"));
  assert.equal(env.library.value.items.length, 2, "applying does not change saved entries");
  assert.equal(env.library.value.items[0].config.text, "First message edited", "editing state is kept after applying another overlay");

  // Deleting requires a small confirmation and removes only that entry.
  const clearCountBefore = env.sent.filter(item => item.command === "textOverlay.clear").length;
  env.button("Delete", env.row("Reminder")).click();
  assert.equal(env.library.value.items.length, 2, "first click arms the confirmation only");
  assert.equal(env.button("Confirm delete", env.row("Reminder")).textContent, "Confirm delete");
  env.button("Confirm delete", env.row("Reminder")).click();
  assert.deepEqual(env.library.value.items.map(item => item.name), ["Greeting"]);
  assert.equal(env.sent.filter(item => item.command === "textOverlay.clear").length, clearCountBefore, "deleting a template never clears the remote overlay");
  assert.equal(env.rows().length, 1);
  env.unmount();
});

test("saved overlays persist across remount and invalid text or limits are handled", () => {
  const library = {};
  const first = createControlHarness({ library });
  first.textInput().value = "Saved for later";
  first.textInput().dispatch("input");
  first.nameInput().value = "Later";
  first.button("Save new").click();
  assert.equal(library.value.items.length, 1);
  first.unmount();

  // Reopen: saved entry is loaded from account storage.
  const second = createControlHarness({ library });
  assert.equal(second.rows().length, 1);
  assert.equal(second.row("Later").children[0].textContent, "Later");
  assert.equal(second.library.value.items[0].config.text, "Saved for later");

  // Empty text cannot be saved in a fresh editor.
  assert.equal(second.button("Save new").disabled, true);
  // Too-long text is rejected by validation and leaves the list unchanged.
  second.textInput().value = "x".repeat(300);
  second.textInput().dispatch("input");
  second.nameInput().value = "Too long";
  second.button("Save new").click();
  assert.equal(second.library.value.items.length, 1);
  assert.ok(second.status().textContent.includes("Write some text"));

  // Unicode text within the limit is saved and applied unchanged.
  second.textInput().value = "こんにちは 🎭 façade";
  second.textInput().dispatch("input");
  second.nameInput().value = "Unicode";
  second.button("Save new").click();
  assert.equal(second.library.value.items.length, 2);
  second.button("Apply", second.row("Unicode")).click();
  assert.equal(second.sent[0].payload.text, "こんにちは 🎭 façade");
  second.response(second.sent[0].requestId, overlayResult({ text: "こんにちは 🎭 façade" }));
  second.sent.length = 0;

  // Twenty saved overlays are allowed; the next one is refused.
  for (let index = 0; index < 25; index += 1) {
    second.button("New").click();
    second.textInput().value = "Entry " + index;
    second.textInput().dispatch("input");
    second.nameInput().value = "Entry " + index;
    second.button("Save new").click();
  }
  assert.equal(second.library.value.items.length, 20);
  assert.equal(second.savedList().children.length, 20);
  assert.ok(second.status().textContent.includes("up to 20"));
  second.unmount();
});

test("applying a saved overlay is refused when the Puppet tether is no longer verified", () => {
  const library = { value: { version: 1, items: [{ id: "ov-1", name: "One", config: overlayResult({ enabled: false, text: "Keep" }) }] } };
  const env = createControlHarness({ library });
  env.select({ id: "2", label: "Alice", bonded: false });
  const apply = env.button("Apply", env.row("One"));
  assert.equal(apply.disabled, true, "Apply is disabled for an unverified tether");
  env.button("Delete", env.row("One")).click();
  env.button("Confirm delete", env.row("One")).click();
  assert.equal(env.sent.length, 0, "no command is sent for an unverified tether");
  env.unmount();
});

function createExecutorHarness(options = {}) {
  const document = {
    createElement(tag) { return new FakeElement(tag); },
    documentElement: new FakeElement("html")
  };
  const featureState = new Map(Object.entries(options.stored || {}));
  const accountStore = {
    getFeatureState(id) { return featureState.has(id) ? plain(featureState.get(id)) : null; },
    setFeatureState(id, value) { featureState.set(id, plain(value)); return true; }
  };
  const commands = new Map();
  const listeners = {};
  let presenceProvider = null;
  const puppet = {
    registerCommand(name, handler) {
      commands.set(name, handler);
      return () => commands.delete(name);
    },
    registerPresenceProvider(provider) {
      presenceProvider = provider;
      return () => { presenceProvider = null; };
    }
  };
  let moduleDefinition = null;
  const timers = new Map();
  let timerId = 0;
  function fakeSetTimeout(fn, delay) {
    const id = ++timerId;
    timers.set(id, { fn, at: delayMs + Math.max(0, Number(delay) || 0) });
    return id;
  }
  function fakeClearTimeout(id) { timers.delete(id); }
  let delayMs = 0;
  function advance(ms) {
    delayMs += ms;
    for (const [id, timer] of [...timers.entries()].sort((a, b) => a[1].at - b[1].at)) {
      if (timer.at <= delayMs) {
        timers.delete(id);
        timer.fn();
      }
    }
  }
  const window = {
    console,
    document,
    innerHeight: 900,
    innerWidth: 1600,
    PuppetClientLayers: { TEXT_OVERLAY: 1234 },
    PuppetClientAccountStore: accountStore,
    PuppetClientPuppetFeatures: {
      registerModule(definition) { moduleDefinition = definition; return () => { moduleDefinition = null; }; }
    },
    addEventListener(type, handler) { (listeners[type] ||= []).push(handler); },
    removeEventListener(type, handler) {
      if (listeners[type]) listeners[type] = listeners[type].filter(item => item !== handler);
    },
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout
  };
  const sandbox = vm.createContext({ window, document, console, setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout, Date, Math });
  vm.runInContext(sharedSource, sandbox, { filename: "Features/Text-Overlay-Shared.js" });
  vm.runInContext(executorSource, sandbox, { filename: "Features/Executors/Text-Overlay.js" });
  assert.ok(moduleDefinition && moduleDefinition.id === "text-overlay", "executor must register its module");
  const cleanup = moduleDefinition.register(puppet);
  const layer = () => document.documentElement.children.find(node => node.id === "pc-text-overlay") || null;
  const textNode = () => {
    const host = layer();
    return host ? host.children.find(node => node.id === "pc-text-overlay-text") || null : null;
  };
  const watermarkLayer = () => document.documentElement.children.find(node => node.id === "pc-watermark-overlay") || null;
  return {
    window, document, featureState, commands, puppet, cleanup, layer, textNode, watermarkLayer, listeners,
    presence: () => (presenceProvider ? presenceProvider() : null),
    set: payload => commands.get("textOverlay.set")(payload),
    get: () => commands.get("textOverlay.get")(),
    clear: () => commands.get("textOverlay.clear")(),
    setWatermark: payload => commands.get("textOverlay.watermark.set")(payload),
    getWatermark: () => commands.get("textOverlay.watermark.get")(),
    clearWatermark: () => commands.get("textOverlay.watermark.clear")(),
    advance,
    fireResize() { for (const handler of [...(listeners.resize || [])]) handler({}); },
    mountAgain() {
      const next = moduleDefinition.register(puppet);
      return next;
    }
  };
}

const CORE_PAYLOAD = {
  enabled: true, text: "Hello", color: "#ffffff", font: "system",
  fontSize: 4, position: "center", offsetX: 0, offsetY: 0
};

test("executor accepts legacy payloads with safe advanced defaults and renders text safely", () => {
  const env = createExecutorHarness();
  const result = env.set(CORE_PAYLOAD);
  assert.equal(result.enabled, true);
  assert.equal(result.opacity, 100);
  assert.equal(result.weight, "semibold");
  assert.equal(result.align, "auto");
  assert.equal(result.lineHeight, 1.2);
  assert.equal(result.letterSpacing, 0);
  assert.equal(result.maxWidth, 90);
  assert.equal(result.effect, "none");
  assert.equal(result.bg, 0);

  const host = env.layer();
  const node = env.textNode();
  assert.ok(host && node, "overlay layer and text node must be created");
  assert.equal(host.style.position, "fixed");
  assert.equal(host.style.pointerEvents, "none");
  assert.equal(host.style.zIndex, "1234");
  assert.equal(node.textContent, "Hello");
  assert.equal(node.style.opacity, "1");
  assert.equal(node.style.fontWeight, "600");
  assert.equal(node.style.fontSize, "36px");
  assert.equal(node.style.maxWidth, "90%");
  assert.equal(node.style.textAlign, "center");
  assert.equal(node.style.textShadow, "none");
  assert.equal(node.style.backgroundColor, "transparent");

  // Markup-like text is shown literally, never parsed as HTML.
  env.set({ ...CORE_PAYLOAD, text: "<img src=x onerror=alert(1)>" });
  assert.equal(env.textNode().textContent, "<img src=x onerror=alert(1)>");
  assert.equal(env.textNode().innerHTML, undefined);
  env.cleanup();
});

test("executor validates incoming settings and applies safe defaults for invalid advanced values", () => {
  const env = createExecutorHarness();
  env.set({
    ...CORE_PAYLOAD,
    text: "Styled",
    opacity: 35, weight: "bold", align: "right", lineHeight: 1.6,
    letterSpacing: 3, maxWidth: 60, effect: "outline", bg: 40
  });
  let node = env.textNode();
  assert.equal(node.style.opacity, "0.35");
  assert.equal(node.style.fontWeight, "800");
  assert.equal(node.style.textAlign, "right");
  assert.equal(node.style.lineHeight, "1.6");
  assert.equal(node.style.letterSpacing, "3px");
  assert.equal(node.style.maxWidth, "60%");
  assert.ok(node.style.textShadow.includes("#000"), "outline effect is rendered as a safe shadow string");
  assert.equal(node.style.backgroundColor, "rgba(0,0,0,0.4)");
  assert.notEqual(node.style.padding, "0");

  // Out-of-range or unknown advanced fields become defaults, never CSS/JS injection.
  env.set({
    ...CORE_PAYLOAD,
    opacity: 999, weight: "url(javascript:alert(1))", align: "justify",
    lineHeight: -4, letterSpacing: 999, maxWidth: 1, effect: "<script>", bg: -20
  });
  node = env.textNode();
  assert.equal(node.style.opacity, "1");
  assert.equal(node.style.fontWeight, "600");
  assert.equal(node.style.textAlign, "center");
  assert.equal(node.style.lineHeight, "1.2");
  assert.equal(node.style.letterSpacing, "0px");
  assert.equal(node.style.maxWidth, "90%");
  assert.equal(node.style.textShadow, "none");
  assert.equal(node.style.backgroundColor, "transparent");

  // Invalid core settings are rejected and leave the last valid state in place.
  for (const bad of [
    null,
    { ...CORE_PAYLOAD, enabled: "yes" },
    { ...CORE_PAYLOAD, text: "" },
    { ...CORE_PAYLOAD, text: "x".repeat(281) },
    { ...CORE_PAYLOAD, color: "red" },
    { ...CORE_PAYLOAD, font: "evil" },
    { ...CORE_PAYLOAD, fontSize: 99 },
    { ...CORE_PAYLOAD, position: "everywhere" },
    { ...CORE_PAYLOAD, offsetX: 50 },
    { ...CORE_PAYLOAD, offsetY: 1.5 }
  ]) {
    assert.throws(() => env.set(bad), /Text Overlay|Text |colour|font|Select|offset|size/i);
  }
  assert.equal(env.get().text, "Hello");
  env.cleanup();
});

test("executor persists advanced state, restores it on remount, and cleans up layers and commands", () => {
  const env = createExecutorHarness();
  env.set({ ...CORE_PAYLOAD, text: "Persist", opacity: 55, weight: "normal", effect: "shadow", bg: 25 });
  const stored = env.featureState.get("text-overlay");
  assert.equal(stored.opacity, 55);
  assert.equal(stored.weight, "normal");
  assert.equal(stored.effect, "shadow");
  assert.equal(stored.bg, 25);
  assert.equal(stored.revision, 1);
  assert.equal(env.presence().textOverlay.opacity, 55);
  env.cleanup();
  assert.equal(env.layer(), null, "cleanup removes the overlay layer");
  assert.equal(env.commands.has("textOverlay.set"), false, "cleanup unregisters commands");
  assert.equal(env.presence(), null);

  // Remount with previously saved state: the overlay restores immediately.
  const restored = createExecutorHarness({ stored: { "text-overlay": stored } });
  assert.equal(restored.textNode().textContent, "Persist");
  assert.equal(restored.textNode().style.opacity, "0.55");
  assert.equal(restored.get().revision, 1);
  restored.clear();
  assert.equal(restored.layer(), null, "clear hides and removes the overlay");
  assert.equal(restored.featureState.get("text-overlay").enabled, false);
  restored.cleanup();
});


test("control advanced settings update live preview, saved overlays and the outgoing command", () => {
  const env = createControlHarness();
  env.textInput().value = "Styled";
  env.textInput().dispatch("input");

  const opacity = env.byLabel("Text opacity");
  const weight = env.byLabel("Font weight");
  const align = env.byLabel("Text alignment");
  const lineHeight = env.byLabel("Line spacing");
  const letterSpacing = env.byLabel("Letter spacing");
  const maxWidth = env.byLabel("Maximum text width");
  const effect = env.byLabel("Text outline or shadow");
  const bg = env.byLabel("Background darkness");
  for (const input of [opacity, weight, align, lineHeight, letterSpacing, maxWidth, effect, bg]) assert.ok(input);

  opacity.value = "35";
  opacity.dispatch("input");
  weight.value = "bold";
  weight.dispatch("change");
  align.value = "right";
  align.dispatch("change");
  lineHeight.value = "1.6";
  lineHeight.dispatch("input");
  letterSpacing.value = "2";
  letterSpacing.dispatch("input");
  maxWidth.value = "60";
  maxWidth.dispatch("input");
  effect.value = "outline";
  effect.dispatch("change");
  bg.value = "40";
  bg.dispatch("input");
  // Flush the single pending animation-frame preview update.
  for (const frame of env.window.__frames.splice(0)) frame();

  const preview = env.previewText();
  assert.equal(preview.style.opacity, "0.35");
  assert.equal(preview.style.fontWeight, "800");
  assert.equal(preview.style.textAlign, "right");
  assert.equal(preview.style.lineHeight, "1.6");
  assert.equal(preview.style.maxWidth, "60%");
  assert.ok(preview.style.textShadow.includes("#000"));
  assert.equal(preview.style.backgroundColor, "rgba(0,0,0,0.4)");

  // Save and verify the settings are stored in the reusable overlay.
  env.nameInput().value = "Styled";
  env.button("Save new").click();
  const savedConfig = env.library.value.items[0].config;
  assert.equal(savedConfig.opacity, 35);
  assert.equal(savedConfig.weight, "bold");
  assert.equal(savedConfig.align, "right");
  assert.equal(savedConfig.lineHeight, 1.6);
  assert.equal(savedConfig.letterSpacing, 2);
  assert.equal(savedConfig.maxWidth, 60);
  assert.equal(savedConfig.effect, "outline");
  assert.equal(savedConfig.bg, 40);

  // Apply sends every advanced field to the Puppet.
  env.button("Apply", env.row("Styled")).click();
  assert.equal(env.sent.length, 1);
  assert.equal(env.sent[0].command, "textOverlay.set");
  assert.equal(env.sent[0].payload.enabled, true);
  assert.equal(env.sent[0].payload.opacity, 35);
  assert.equal(env.sent[0].payload.effect, "outline");
  assert.equal(env.sent[0].payload.bg, 40);
  env.unmount();
});

test("legacy saved overlay and legacy Puppet response load with default advanced values", () => {
  const library = {
    value: {
      version: 1,
      items: [{
        id: "ov-legacy", name: "Old",
        config: { enabled: false, text: "Old message", color: "#00ff00", font: "mono", fontSize: 3, position: "top-left", offsetX: 1, offsetY: -1 }
      }]
    }
  };
  const env = createControlHarness({ library });
  env.button("Edit", env.row("Old")).click();
  assert.equal(env.byLabel("Text opacity").value, "100");
  assert.equal(env.byLabel("Font weight").value, "semibold");
  assert.equal(env.byLabel("Text outline or shadow").value, "none");
  env.button("Update").click();
  const updated = env.library.value.items[0].config;
  assert.equal(updated.opacity, 100);
  assert.equal(updated.maxWidth, 90);
  assert.equal(updated.text, "Old message");

  // An older Puppet response without advanced fields still confirms successfully.
  env.button("Apply", env.row("Old")).click();
  env.response(env.sent[0].requestId, {
    enabled: true, text: "Old message", color: "#00ff00", font: "mono", fontSize: 3,
    position: "top-left", offsetX: 1, offsetY: -1
  });
  assert.ok(env.status().textContent.includes("Puppet confirmed"));
  assert.equal(env.byLabel("Text opacity").value, "100");
  env.unmount();
});

const WATERMARK_PAYLOAD = {
  enabled: true, text: "PUPPET CLIENT TEST", color: "#ffffff", fontSize: 4,
  opacity: 12, angle: -30, spacingX: 35, spacingY: 18
};

test("executor renders a lightweight repeating watermark layer and validates its settings", () => {
  const env = createExecutorHarness();
  const result = env.setWatermark(WATERMARK_PAYLOAD);
  assert.equal(result.enabled, true);
  assert.equal(result.weight, "bold");
  assert.equal(result.effect, "none");
  assert.equal(result.offsetX, 0);
  assert.equal(result.offsetY, 0);

  const layer = env.watermarkLayer();
  assert.ok(layer, "watermark layer must exist");
  assert.equal(layer.style.position, "fixed");
  assert.equal(layer.style.pointerEvents, "none");
  assert.equal(layer.style.userSelect, "none");
  assert.equal(layer.style.overflow, "hidden");
  assert.equal(layer.style.width, "200vmax");
  assert.equal(layer.style.height, "200vmax");
  assert.equal(layer.style.opacity, "0.12");
  assert.equal(layer.style.transform, "translate(-50%,-50%) rotate(-30deg)");
  assert.equal(layer.style.backgroundRepeat, "repeat");
  assert.equal(layer.style.backgroundSize, "560px 162px", "tile size follows viewport and spacing percentages");
  assert.ok(layer.style.backgroundImage.startsWith('url("data:image/svg+xml,'), "one SVG tile background");
  const decoded = decodeURIComponent(layer.style.backgroundImage);
  assert.ok(decoded.includes("PUPPET CLIENT TEST"));
  assert.ok(decoded.includes('fill="#ffffff"'));
  assert.ok(decoded.includes('font-weight="800"'));
  assert.equal(layer.children.length, 0, "no per-word DOM elements are created");

  // Horizontal angle, other spacing and effects are respected.
  env.setWatermark({ ...WATERMARK_PAYLOAD, angle: 0, spacingX: 50, spacingY: 25, effect: "outline", weight: "normal", color: "#ff00aa" });
  assert.equal(layer.style.transform, "translate(-50%,-50%) rotate(0deg)");
  assert.equal(layer.style.backgroundSize, "800px 225px");
  assert.ok(layer.style.backgroundImage.startsWith('url("data:image/svg+xml,'));
  const outlined = decodeURIComponent(layer.style.backgroundImage);
  assert.ok(outlined.includes("stroke="), "outline effect is drawn inside the safe SVG");
  assert.ok(outlined.includes('font-weight="400"'));
  assert.ok(outlined.includes('fill="#ff00aa"'));

  // Text that looks like markup is escaped inside the SVG, never executed.
  env.setWatermark({ ...WATERMARK_PAYLOAD, text: "<script>alert('x')</script> & \"q\"" });
  const encoded = env.watermarkLayer().style.backgroundImage;
  assert.equal(encoded.includes("<script"), false);
  const escaped = decodeURIComponent(encoded);
  assert.ok(escaped.includes("&lt;script&gt;") && escaped.includes("&amp;"));
  assert.equal(env.document.documentElement.children.length >= 1, true);

  // Invalid advanced values fall back to defaults.
  env.setWatermark({ ...WATERMARK_PAYLOAD, weight: "evil", effect: "<b>", offsetX: 999, offsetY: -999 });
  const sanitised = decodeURIComponent(env.watermarkLayer().style.backgroundImage);
  assert.ok(sanitised.includes('font-weight="800"'));
  assert.ok(sanitised.includes("stroke=") === false, "unknown effect falls back to none");

  // Invalid core settings are rejected and keep the previous state.
  for (const bad of [
    null,
    { ...WATERMARK_PAYLOAD, enabled: "yes" },
    { ...WATERMARK_PAYLOAD, text: "" },
    { ...WATERMARK_PAYLOAD, text: "x".repeat(121) },
    { ...WATERMARK_PAYLOAD, color: "white" },
    { ...WATERMARK_PAYLOAD, fontSize: 0 },
    { ...WATERMARK_PAYLOAD, fontSize: 16 },
    { ...WATERMARK_PAYLOAD, opacity: 0 },
    { ...WATERMARK_PAYLOAD, opacity: 101 },
    { ...WATERMARK_PAYLOAD, angle: 91 },
    { ...WATERMARK_PAYLOAD, spacingX: 5 },
    { ...WATERMARK_PAYLOAD, spacingY: 70 }
  ]) {
    assert.throws(() => env.setWatermark(bad), /Watermark|watermark/i);
  }
  assert.equal(env.getWatermark().text, "PUPPET CLIENT TEST");
  assert.equal(env.getWatermark().weight, "bold", "invalid weight falls back to the default");
  env.cleanup();
  assert.equal(env.watermarkLayer(), null, "cleanup removes the watermark layer");
  assert.equal(env.commands.size, 0, "all overlay and watermark commands are unregistered");
});

test("watermark persists, follows window resizes, works beside the ordinary overlay and restores on remount", () => {
  const env = createExecutorHarness();
  env.set(CORE_PAYLOAD);
  assert.ok(env.layer(), "ordinary overlay is rendered");
  env.setWatermark(WATERMARK_PAYLOAD);
  assert.ok(env.watermarkLayer(), "both overlays coexist");
  assert.equal(env.featureState.get("text-overlay-watermark").text, "PUPPET CLIENT TEST");
  assert.equal(env.featureState.get("text-overlay-watermark").revision, 1);
  assert.equal(env.presence().watermark.angle, -30);
  assert.equal(env.presence().textOverlay.text, "Hello");

  // Clearing the ordinary overlay does not affect the watermark.
  env.clear();
  assert.equal(env.layer(), null);
  assert.ok(env.watermarkLayer(), "watermark stays active when the normal overlay is cleared");

  // The watermark follows viewport changes with one debounced style update.
  env.window.innerWidth = 1000;
  env.window.innerHeight = 500;
  env.fireResize();
  assert.equal(env.watermarkLayer().style.backgroundSize, "560px 162px", "resize is debounced until the timer fires");
  env.advance(150);
  assert.equal(env.watermarkLayer().style.backgroundSize, "350px 90px", "tile recalculates for the new viewport");
  const listenersAfterMount = env.listeners.resize.length;
  assert.equal(listenersAfterMount, 1, "one resize listener is registered");

  // Setting a single value updates the existing layer instead of recreating it.
  const layerBefore = env.watermarkLayer();
  env.setWatermark({ ...WATERMARK_PAYLOAD, opacity: 40 });
  assert.equal(env.watermarkLayer(), layerBefore, "same DOM layer is reused");
  assert.equal(env.watermarkLayer().style.opacity, "0.4");
  assert.equal(env.listeners.resize.length, 1, "listeners are not duplicated");

  // Watermark clear hides only the watermark.
  env.set(CORE_PAYLOAD);
  env.clearWatermark();
  assert.equal(env.watermarkLayer(), null);
  assert.ok(env.layer(), "ordinary overlay is untouched by watermark clear");
  assert.equal(env.listeners.resize.length, 0, "resize listener is removed when the watermark is inactive");
  env.cleanup();

  // Remount restores an enabled watermark from saved account state.
  const stored = {
    "text-overlay-watermark": {
      ...watermarkResult({ enabled: true, text: "Restored", opacity: 20 }), revision: 4
    }
  };
  const restored = createExecutorHarness({ stored });
  assert.ok(restored.watermarkLayer());
  assert.equal(restored.watermarkLayer().style.opacity, "0.2");
  assert.equal(restored.getWatermark().text, "Restored");
  assert.equal(restored.getWatermark().revision, 4);
  assert.equal(restored.listeners.resize.length, 1);
  restored.cleanup();
  assert.equal(restored.listeners.resize.length, 0);
});

test("control configures, previews, activates and deactivates the watermark independently", () => {
  const env = createControlHarness();
  assert.equal(env.byLabel("Watermark opacity").value, "12");
  assert.equal(env.byLabel("Watermark angle").value, "-30");
  assert.equal(env.watermarkPreview().hidden, true);

  // Empty text cannot activate.
  env.button("Activate on Puppet").click();
  assert.equal(env.sent.length, 0);
  assert.ok(env.status().textContent.includes("Enter watermark text first"));

  const text = env.byLabel("Watermark text");
  text.value = "PUPPET CLIENT TEST";
  text.dispatch("input");
  const opacity = env.byLabel("Watermark opacity");
  opacity.value = "25";
  opacity.dispatch("input");
  const angle = env.byLabel("Watermark angle");
  angle.value = "0";
  angle.dispatch("input");
  const spacing = env.byLabel("Watermark horizontal spacing");
  spacing.value = "50";
  spacing.dispatch("input");
  const weight = env.byLabel("Watermark font weight");
  weight.value = "normal";
  weight.dispatch("change");

  // Local preview shows the repeating pattern without sending anything.
  env.button("Preview").click();
  assert.equal(env.watermarkPreview().hidden, false);
  assert.ok(env.buttons("Hide preview").length === 1);
  const previewLayer = env.watermarkPreviewLayer();
  assert.ok(previewLayer.style.backgroundImage.startsWith('url("data:image/svg+xml,'));
  assert.equal(previewLayer.style.opacity, "0.25");
  assert.ok(previewLayer.style.transform.includes("rotate(0deg)"));
  assert.equal(env.sent.length, 0, "previewing is local");

  // Activate sends only the watermark command through the verified tether.
  env.button("Activate on Puppet").click();
  assert.equal(env.sent.length, 1);
  assert.equal(env.sent[0].command, "textOverlay.watermark.set");
  assert.equal(env.sent[0].participantId, "2");
  assert.equal(env.sent[0].payload.enabled, true);
  assert.equal(env.sent[0].payload.text, "PUPPET CLIENT TEST");
  assert.equal(env.sent[0].payload.opacity, 25);
  assert.equal(env.sent[0].payload.angle, 0);
  assert.equal(env.sent[0].payload.spacingX, 50);
  assert.equal(env.sent[0].payload.weight, "normal");
  assert.equal(env.sent.some(item => item.command === "textOverlay.set" || item.command === "textOverlay.clear"), false,
    "watermark activation never overwrites the ordinary Text Overlay");
  env.response(env.sent[0].requestId, watermarkResult({
    enabled: true, text: "PUPPET CLIENT TEST", opacity: 25, angle: 0, spacingX: 50, weight: "normal"
  }));
  assert.ok(env.status().textContent.includes("watermark turned on"));
  assert.equal(env.buttons("Deactivate on Puppet").length, 1);
  const wmCard = env.find(node => node.tagName === "SECTION" && String(node.className).includes("lto-watermark"));
  const wmState = () => collect(wmCard).find(node => node.className === "lto-confirmed");
  assert.ok(wmState().textContent.includes("watermark ON"));

  // Deactivate keeps the configured settings on the controller and turns the Puppet watermark off.
  env.button("Deactivate on Puppet").click();
  assert.equal(env.sent.length, 2);
  assert.equal(env.sent[1].command, "textOverlay.watermark.set");
  assert.equal(env.sent[1].payload.enabled, false);
  env.response(env.sent[1].requestId, watermarkResult({ enabled: false, text: "PUPPET CLIENT TEST", opacity: 25, angle: 0, spacingX: 50 }));
  assert.ok(env.status().textContent.includes("watermark turned off"));
  assert.equal(env.buttons("Activate on Puppet").length, 1);
  assert.ok(wmState().textContent.includes("watermark OFF"));
  assert.equal(env.byLabel("Watermark text").value, "PUPPET CLIENT TEST");

  // Restore defaults resets local fields without sending a command.
  env.button("Restore defaults").click();
  assert.equal(env.byLabel("Watermark text").value, "");
  assert.equal(env.byLabel("Watermark opacity").value, "12");
  assert.equal(env.byLabel("Watermark angle").value, "-30");
  assert.equal(env.sent.length, 2);
  env.unmount();
});

test("control reports a Puppet without watermark support and refuses activation for an unverified tether", () => {
  const env = createControlHarness();
  const text = env.byLabel("Watermark text");
  text.value = "TEST";
  text.dispatch("input");
  env.button("Activate on Puppet").click();
  assert.equal(env.sent.length, 1);
  env.replyError(env.sent[0].requestId, "No handler is registered for 'textOverlay.watermark.set'.", "unsupported");
  assert.ok(env.status().textContent.includes("does not support the screen watermark"));
  const wmCard = env.find(node => node.tagName === "SECTION" && String(node.className).includes("lto-watermark"));
  const wmState = collect(wmCard).find(node => node.className === "lto-confirmed");
  assert.ok(wmState.textContent.includes("does not support the screen watermark"));
  assert.equal(env.buttons("Activate on Puppet").length, 1, "state stays off after an unsupported reply");

  // An unverified tether cannot send a watermark command.
  env.select({ id: "2", label: "Alice", bonded: false });
  const toggle = env.button("Activate on Puppet");
  assert.equal(toggle.disabled, true);
  env.button("Restore defaults").click();
  assert.equal(env.sent.length, 1);
  env.unmount();
});

test("saved overlay rows are reused when status or pending state changes", () => {
  const library = { value: { version: 1, items: [{ id: "ov-1", name: "One", config: overlayResult({ enabled: false, text: "One" }) }] } };
  const env = createControlHarness({ library });
  const rowBefore = env.row("One");
  const applyBefore = env.button("Apply", rowBefore);

  // A participant status update disables/enables actions in place, not by rebuilding rows.
  env.emitStatus({ id: "2", label: "Alice", bonded: true });
  assert.equal(env.row("One"), rowBefore);

  env.button("Apply", rowBefore).click();
  assert.equal(env.row("One"), rowBefore, "pending state does not rebuild the saved list");
  assert.equal(applyBefore.disabled, true);
  env.response(env.sent[0].requestId, overlayResult({ text: "One" }));
  assert.equal(env.row("One"), rowBefore, "confirmation does not rebuild the saved list");
  assert.equal(applyBefore.disabled, false);
  env.unmount();
});

function activeRows(env) {
  const list = env.find(node => node.className === "lto-active-list");
  return list.children.filter(node => node.className === "lto-active-row");
}

function activePreviewItems(env) {
  const preview = env.find(node => node.className === "lto-active-preview");
  return preview.children;
}

function rowButton(env, row, label) {
  return collect(row).find(node => node.tagName === "BUTTON" && node.textContent === label);
}

function watermarkLabel(env, label) {
  const input = env.byLabel(label);
  assert.ok(input && input.parent, "watermark control not found: " + label);
  return input.parent.children[0].children[1];
}

function selectByOption(env, optionValue) {
  return env.find(node => node.tagName === "SELECT" &&
    (node.children || []).some(child => child.value === optionValue));
}

test("executor renders multiple independent overlays with stable IDs, multi-line text, updates, removal and reload", () => {
  const env = createExecutorHarness();
  const one = { id: "msg-one", ...CORE_PAYLOAD, text: "First", position: "top-left", color: "#ff0000" };
  const two = {
    id: "msg-two", ...CORE_PAYLOAD, text: "Second line one\nSecond line two", position: "bottom-right",
    color: "#00ff00", fontSize: 6, opacity: 70, weight: "bold", effect: "outline"
  };
  const result = env.set({ overlays: [one, two] });
  assert.equal(result.enabled, true);
  assert.equal(result.text, "First", "legacy top-level fields mirror the first instance");
  assert.equal(result.overlays.length, 2);
  const layer = env.layer();
  assert.ok(layer);
  assert.equal(layer.children.length, 2);
  const firstNode = layer.children.find(node => node.id === "pc-text-overlay-text-msg-one");
  const secondNode = layer.children.find(node => node.id === "pc-text-overlay-text-msg-two");
  assert.ok(firstNode && secondNode, "each instance gets its own stable DOM node");
  assert.equal(firstNode.textContent, "First");
  assert.equal(secondNode.textContent, "Second line one\nSecond line two", "multiple lines inside one overlay are preserved");
  assert.equal(firstNode.style.color, "#ff0000");
  assert.equal(secondNode.style.opacity, "0.7");
  assert.equal(secondNode.style.fontSize, "54px");
  assert.equal(secondNode.style.whiteSpace, "pre-wrap");
  assert.ok(secondNode.style.textShadow.includes("#000"));

  // Updating one message reuses both nodes and never rebuilds the other.
  env.set({ overlays: [one, { ...two, text: "Changed", color: "#0000ff" }] });
  assert.equal(env.layer(), layer);
  assert.equal(env.layer().children.length, 2);
  assert.equal(env.layer().children.find(node => node.id === "pc-text-overlay-text-msg-one"), firstNode);
  assert.equal(env.layer().children.find(node => node.id === "pc-text-overlay-text-msg-two"), secondNode);
  assert.equal(firstNode.textContent, "First");
  assert.equal(secondNode.textContent, "Changed");
  assert.equal(secondNode.style.color, "#0000ff");

  // Removing one message removes only that node.
  env.set({ overlays: [{ ...two, text: "Changed", color: "#0000ff" }] });
  assert.equal(env.layer().children.length, 1);
  assert.equal(env.layer().children.find(node => node.id === "pc-text-overlay-text-msg-one"), undefined);
  assert.equal(env.layer().children.find(node => node.id === "pc-text-overlay-text-msg-two"), secondNode);

  // Invalid collections fail closed.
  assert.throws(() => env.set({ overlays: [one, { ...two, id: "msg-one" }] }), /unique|Text Overlay|ID/i);
  assert.throws(() => env.set({ overlays: [{ ...one, id: "bad id!" }] }), /ID|Text Overlay/i);
  assert.throws(() => env.set({
    overlays: Array.from({ length: 21 }, (_, index) => ({ ...one, id: "m" + index, text: "T" + index }))
  }), /20|up to/i);

  // Reload persists every instance; applying the same collection again does not duplicate DOM.
  env.set({ overlays: [one, { ...two, text: "Changed", color: "#0000ff" }] });
  const stored = plain(env.featureState.get("text-overlay"));
  assert.equal(stored.overlays.length, 2);
  env.cleanup();
  const restored = createExecutorHarness({ stored: { "text-overlay": stored } });
  assert.equal(restored.layer().children.length, 2);
  assert.ok(restored.layer().children.find(node => node.id === "pc-text-overlay-text-msg-one"));
  assert.ok(restored.layer().children.find(node => node.id === "pc-text-overlay-text-msg-two"));
  assert.equal(restored.get().overlays.length, 2);
  restored.set({ overlays: [one, { ...two, text: "Changed", color: "#0000ff" }] });
  assert.equal(restored.layer().children.length, 2, "reconnect must not duplicate overlay nodes");
  restored.cleanup();
});

test("control adds, edits and removes independent active messages with combined preview and overlap warning", () => {
  const env = createControlHarness();
  env.textInput().value = "First message";
  env.textInput().dispatch("input");
  env.button("Add message").click();
  assert.equal(env.sent.length, 1);
  assert.equal(env.sent[0].command, "textOverlay.set");
  let payload = env.sent[0].payload;
  assert.equal(payload.enabled, true);
  assert.equal(payload.overlays.length, 1);
  const firstId = payload.overlays[0].id;
  assert.equal(payload.overlays[0].text, "First message");
  env.response(env.sent[0].requestId, payload);
  assert.equal(activeRows(env).length, 1);
  assert.equal(activePreviewItems(env).length, 1);
  assert.equal(env.find(node => node.className === "lto-overlap-warning").hidden, true);

  // A second message is added beside the first and auto-placed to avoid accidental overlap.
  env.textInput().value = "Second message";
  env.textInput().dispatch("input");
  env.button("Add message").click();
  assert.equal(env.sent.length, 2);
  payload = env.sent[1].payload;
  assert.equal(payload.overlays.length, 2);
  assert.equal(payload.overlays[0].text, "First message");
  assert.equal(payload.overlays[1].text, "Second message");
  const secondId = payload.overlays[1].id;
  assert.notEqual(secondId, firstId);
  assert.notEqual(payload.overlays[1].position, payload.overlays[0].position,
    "default same-position add is moved to a free anchor instead of overlapping");
  env.response(env.sent[1].requestId, payload);
  assert.equal(activeRows(env).length, 2);
  assert.equal(activePreviewItems(env).length, 2);
  const warning = env.find(node => node.className === "lto-overlap-warning");
  assert.equal(warning.hidden, true);

  // Edit only the second message; the combined preview updates while typing.
  const secondRow = activeRows(env).find(row => row.getAttribute("data-overlay-id") === secondId);
  rowButton(env, secondRow, "Edit").click();
  assert.equal(env.textInput().value, "Second message");
  env.textInput().value = "Second edited";
  env.textInput().dispatch("input");
  assert.equal(activePreviewItems(env).find(item => item.getAttribute("data-overlay-id") === secondId).textContent,
    "Second edited");
  const opacity = env.byLabel("Text opacity");
  opacity.value = "40";
  opacity.dispatch("input");
  // Deliberately place it on the same anchor as the first: overlap is allowed
  // only after the user changes the placement explicitly.
  const positionSelect = selectByOption(env, "top-left");
  positionSelect.value = payload.overlays[0].position;
  positionSelect.dispatch("change");
  env.button("Update message").click();
  assert.equal(env.sent.length, 3);
  payload = env.sent[2].payload;
  assert.equal(payload.overlays.length, 2);
  assert.equal(payload.overlays[0].text, "First message");
  assert.equal(payload.overlays[1].text, "Second edited");
  assert.equal(payload.overlays[1].opacity, 40);
  env.response(env.sent[2].requestId, payload);
  assert.equal(activeRows(env).length, 2);
  assert.equal(warning.hidden, false);
  assert.ok(warning.textContent.includes("overlap"));

  // Removing the first message leaves the edited second message intact.
  const firstRow = activeRows(env).find(row => row.getAttribute("data-overlay-id") === firstId);
  rowButton(env, firstRow, "Remove").click();
  assert.equal(env.sent.length, 4);
  payload = env.sent[3].payload;
  assert.equal(payload.overlays.length, 1);
  assert.equal(payload.overlays[0].id, secondId);
  assert.equal(payload.overlays[0].text, "Second edited");
  env.response(env.sent[3].requestId, payload);
  assert.equal(activeRows(env).length, 1);
  assert.equal(activeRows(env)[0].getAttribute("data-overlay-id"), secondId);
  assert.equal(activePreviewItems(env).length, 1);
  assert.equal(warning.hidden, true);
  env.unmount();
});

test("control watermark sliders update labels and shared preview live, resize, send latest values and reset", () => {
  const env = createControlHarness();
  assert.equal(env.byLabel("Watermark opacity").value, "12");
  assert.equal(watermarkLabel(env, "Watermark opacity").textContent, "12%");
  env.button("Preview").click();
  assert.equal(env.watermarkPreview().hidden, false);
  const previewLayer = env.watermarkPreviewLayer();
  assert.equal(previewLayer.style.backgroundSize, "112px 40px");
  assert.equal(previewLayer.style.opacity, "0.12");

  const text = env.byLabel("Watermark text");
  text.value = "LIVE TEXT";
  text.dispatch("input");
  assert.ok(decodeURIComponent(previewLayer.style.backgroundImage).includes("LIVE TEXT"));
  const opacity = env.byLabel("Watermark opacity");
  opacity.value = "40";
  opacity.dispatch("input");
  assert.equal(watermarkLabel(env, "Watermark opacity").textContent, "40%", "value label updates while dragging");
  assert.equal(previewLayer.style.opacity, "0.4");

  const size = env.byLabel("Watermark text size");
  size.value = "7.5";
  size.dispatch("input");
  assert.equal(watermarkLabel(env, "Watermark text size").textContent, "7.5%");
  assert.ok(decodeURIComponent(previewLayer.style.backgroundImage).includes('font-size="13.5"'));

  const angle = env.byLabel("Watermark angle");
  angle.value = "-15";
  angle.dispatch("input");
  assert.equal(watermarkLabel(env, "Watermark angle").textContent, "-15°");
  assert.ok(previewLayer.style.transform.includes("rotate(-15deg)"));

  const spacingX = env.byLabel("Watermark horizontal spacing");
  spacingX.value = "50";
  spacingX.dispatch("input");
  assert.equal(watermarkLabel(env, "Watermark horizontal spacing").textContent, "50%");
  assert.equal(previewLayer.style.backgroundSize, "160px 40px", "horizontal spacing changes only tile width");
  const spacingY = env.byLabel("Watermark vertical spacing");
  spacingY.value = "25";
  spacingY.dispatch("input");
  assert.equal(watermarkLabel(env, "Watermark vertical spacing").textContent, "25%");
  assert.equal(previewLayer.style.backgroundSize, "160px 45px", "vertical spacing changes only tile height");

  const colour = env.find(node => node.getAttribute("aria-label") === "Watermark colour");
  colour.value = "#ff00aa";
  colour.dispatch("input");
  assert.ok(decodeURIComponent(previewLayer.style.backgroundImage).includes('fill="#ff00aa"'));
  const weight = env.byLabel("Watermark font weight");
  weight.value = "normal";
  weight.dispatch("change");
  assert.ok(decodeURIComponent(previewLayer.style.backgroundImage).includes('font-weight="400"'));
  const effect = env.byLabel("Watermark outline or shadow");
  effect.value = "outline";
  effect.dispatch("change");
  assert.ok(decodeURIComponent(previewLayer.style.backgroundImage).includes("stroke="));
  const offsetX = env.byLabel("Watermark horizontal position");
  offsetX.value = "10";
  offsetX.dispatch("input");
  const offsetY = env.byLabel("Watermark vertical position");
  offsetY.value = "-10";
  offsetY.dispatch("input");
  assert.equal(watermarkLabel(env, "Watermark horizontal position").textContent, "10%");
  assert.equal(watermarkLabel(env, "Watermark vertical position").textContent, "-10%");
  assert.equal(previewLayer.style.backgroundPosition, "32px -18px");
  assert.equal(env.sent.length, 0, "preview and slider changes never send commands");

  // Resizing the game window updates the preview with the same scaled maths.
  const previewBox = env.watermarkPreview();
  previewBox.clientWidth = 420;
  previewBox.clientHeight = 236;
  env.fireResize();
  for (const frame of env.window.__frames.splice(0)) frame();
  assert.equal(previewLayer.style.backgroundSize, "210px 59px", "preview recalculates for its real size");

  // Rapid slider movement then Apply sends the final values, never an earlier one.
  opacity.value = "55";
  opacity.dispatch("input");
  opacity.value = "33";
  opacity.dispatch("input");
  env.button("Activate on Puppet").click();
  assert.equal(env.sent.length, 1);
  const payload = env.sent[0].payload;
  assert.equal(payload.enabled, true);
  assert.equal(payload.text, "LIVE TEXT");
  assert.equal(payload.color, "#ff00aa");
  assert.equal(payload.fontSize, 7.5);
  assert.equal(payload.opacity, 33);
  assert.equal(payload.angle, -15);
  assert.equal(payload.spacingX, 50);
  assert.equal(payload.spacingY, 25);
  assert.equal(payload.weight, "normal");
  assert.equal(payload.effect, "outline");
  assert.equal(payload.offsetX, 10);
  assert.equal(payload.offsetY, -10);
  env.response(env.sent[0].requestId, { ...payload });

  // Reset restores defaults locally without sending another command.
  env.button("Restore defaults").click();
  assert.equal(env.byLabel("Watermark text").value, "");
  assert.equal(env.byLabel("Watermark opacity").value, "12");
  assert.equal(watermarkLabel(env, "Watermark opacity").textContent, "12%");
  assert.equal(watermarkLabel(env, "Watermark angle").textContent, "-30°");
  assert.ok(previewLayer.style.transform.includes("rotate(-30deg)"));
  assert.equal(env.sent.length, 1);
  env.unmount();
});

async function createOverlayRevisionEnv() {
  const ownId = "1";
  const puppeteerId = "2";
  const player = { MemberNumber: 1, ExtensionSettings: {} };
  const window = {
    console,
    Player: player,
    localStorage: { getItem: () => null },
    ServerPlayerExtensionSettingsSync() {},
    innerWidth: 1600,
    innerHeight: 900,
    document: { createElement: tag => new FakeElement(tag), documentElement: new FakeElement("html") },
    addEventListener() {},
    removeEventListener() {},
    setTimeout,
    clearTimeout,
    PuppetClientLayers: { TEXT_OVERLAY: 1234, WATERMARK: 1200 },
    PuppetClientAccountStore: null
  };
  let moduleDefinition = null;
  window.PuppetClientPuppetFeatures = {
    registerModule(definition) { moduleDefinition = definition; return () => { moduleDefinition = null; }; }
  };
  const context = vm.createContext({ window, document: window.document, console, Date, Math, setTimeout, clearTimeout });
  for (const file of [
    "Core/Control-State.js", "Core/Storage.js", "Core/Puppet-Core.js",
    "Features/Text-Overlay-Shared.js", "Features/Executors/Text-Overlay.js"
  ]) {
    vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), context, { filename: file });
  }
  const store = window.PuppetClientStorage.create(ownId);
  window.PuppetClientAccountStore = store;
  const rel = store.getRelationshipRecord();
  rel.parent = { memberNumber: puppeteerId, bondId: "bond:r1" };
  store.saveRelationshipRecord(rel);
  assert.ok(moduleDefinition && moduleDefinition.id === "text-overlay");
  const sent = [];
  const puppet = window.PuppetClientPuppetCore.create({
    id: ownId,
    authorizePuppeteer: id => String(id) === puppeteerId
  });
  const cleanup = moduleDefinition.register(puppet);
  let handler = null;
  puppet.attachTransport({
    subscribe(fn) { handler = fn; return () => { if (handler === fn) handler = null; }; },
    send(packet) { sent.push(plain(packet)); return true; }
  });
  const layer = () => window.document.documentElement.children.find(node => node.id === "pc-text-overlay") || null;
  return {
    window, store, puppet, cleanup, layer, sent,
    async send(fields) {
      assert.ok(handler);
      handler({
        protocol: "PUPPET/1", version: 1, kind: "command",
        from: puppeteerId, to: ownId, feature: "textOverlay", sentAt: Date.now(), ...fields
      });
      for (let i = 0; i < 8; i += 1) await new Promise(resolve => setImmediate(resolve));
      return sent[sent.length - 1];
    }
  };
}

test("stale overlay commands cannot restore a removed message through the control revision gate", async () => {
  const env = await createOverlayRevisionEnv();
  const one = { id: "msg-one", ...CORE_PAYLOAD, text: "First" };
  const two = { id: "msg-two", ...CORE_PAYLOAD, text: "Second", position: "top-left" };
  const first = await env.send({
    requestId: "req-1", command: "textOverlay.set", controlRevision: 1, operationId: "op-1",
    payload: { overlays: [one, two] }
  });
  assert.equal(first.status, "ok", JSON.stringify(first.error));
  assert.equal(env.layer().children.length, 2);
  const removed = await env.send({
    requestId: "req-2", command: "textOverlay.set", controlRevision: 2, operationId: "op-2",
    payload: { overlays: [two] }
  });
  assert.equal(removed.status, "ok");
  assert.equal(env.layer().children.length, 1);
  assert.ok(env.layer().children.find(node => node.id === "pc-text-overlay-text-msg-two"));

  const stale = await env.send({
    requestId: "req-stale", command: "textOverlay.set", controlRevision: 1, operationId: "op-stale",
    payload: { overlays: [one, two] }
  });
  assert.equal(stale.status, "error");
  assert.equal(stale.error.code, "STALE_CONTROL_REVISION");
  assert.equal(env.layer().children.length, 1, "stale command must not restore the removed message");
  assert.equal(env.layer().children.find(node => node.id === "pc-text-overlay-text-msg-one"), undefined);
  assert.equal(env.store.getImposedControl("2", "text-overlay").revision, 2);
  env.cleanup();
  env.puppet.stop();
});

test("control watermark keeps user edits when an unrelated remote sync reply arrives", () => {
  const env = createControlHarness();
  env.select({ id: "5", label: "Bob", bonded: true });
  const overlayRequest = env.sent.find(item => item.command === "textOverlay.get");
  assert.ok(overlayRequest);
  env.response(overlayRequest.requestId, overlayResult({ enabled: false, text: "" }));
  const watermarkRequest = env.sent.find(item => item.command === "textOverlay.watermark.get");
  assert.ok(watermarkRequest, "watermark state request is sent after overlay sync");
  const opacity = env.byLabel("Watermark opacity");
  opacity.value = "65";
  opacity.dispatch("input");
  env.response(watermarkRequest.requestId, watermarkResult({ enabled: false, opacity: 12 }));
  assert.equal(env.byLabel("Watermark opacity").value, "65", "sync reply must not overwrite edits made meanwhile");
  assert.equal(watermarkLabel(env, "Watermark opacity").textContent, "65%");
  env.unmount();
});
