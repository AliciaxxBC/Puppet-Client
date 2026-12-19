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
  // A real Puppet answers the initial textOverlay.get state request.
  if (sent.length && sent[0].command === "textOverlay.get" && responseHandler) {
    responseHandler({ from: "2", requestId: sent[0].requestId, status: "ok", result: overlayResult({ enabled: false, text: "" }) });
    sent.length = 0;
  }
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
    textInput: () => find(node => node.tagName === "TEXTAREA"),
    nameInput: () => find(node => node.tagName === "INPUT" && node.getAttribute("aria-label") === "Saved overlay name"),
    status: () => find(node => node.className === "lto-status"),
    response(requestId, result) {
      assert.ok(responseHandler, "response handler must be registered");
      responseHandler({ from: selected ? selected.id : "2", requestId, status: "ok", result });
    },
    replyError(requestId, message) {
      responseHandler({ from: selected ? selected.id : "2", requestId, status: "error", error: { message } });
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
    setTimeout,
    clearTimeout
  };
  const sandbox = vm.createContext({ window, document, console, setTimeout, clearTimeout, Date, Math });
  vm.runInContext(sharedSource, sandbox, { filename: "Features/Text-Overlay-Shared.js" });
  vm.runInContext(executorSource, sandbox, { filename: "Features/Executors/Text-Overlay.js" });
  assert.ok(moduleDefinition && moduleDefinition.id === "text-overlay", "executor must register its module");
  const cleanup = moduleDefinition.register(puppet);
  const layer = () => document.documentElement.children.find(node => node.id === "pc-text-overlay") || null;
  const textNode = () => {
    const host = layer();
    return host ? host.children.find(node => node.id === "pc-text-overlay-text") || null : null;
  };
  return {
    window, document, featureState, commands, puppet, cleanup, layer, textNode,
    presence: () => (presenceProvider ? presenceProvider() : null),
    set: payload => commands.get("textOverlay.set")(payload),
    get: () => commands.get("textOverlay.get")(),
    clear: () => commands.get("textOverlay.clear")(),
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
