"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const storageSource = fs.readFileSync(path.join(root, "Core/Storage.js"), "utf8");
const controlSource = fs.readFileSync(path.join(root, "Features/Controls/Text-Overlay.js"), "utf8");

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
