"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const coreSource = fs.readFileSync(path.join(root, "Core/Puppeteer-Core.js"), "utf8");
const brandingSource = fs.readFileSync(path.join(root, "Core/Branding.js"), "utf8");
const logoSource = fs.readFileSync(path.join(root, "Core/Logo.js"), "utf8");
const controlPanelSource = fs.readFileSync(path.join(root, "UI/Control-Panel.js"), "utf8");

function plain(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function createHarness(options = {}) {
  function matchesSelector(node, selector) {
    if (selector === "button[data-feature]") {
      return node.tagName === "BUTTON" && node.dataset && node.dataset.feature !== undefined;
    }
    if (selector.startsWith("[aria-label=")) {
      const expected = selector.slice("[aria-label='".length, -2);
      return node.attributes && node.attributes["aria-label"] === expected;
    }
    const attributeMatch = selector.match(/^([a-z0-9]+)\[([a-z0-9-]+)\]$/i);
    if (attributeMatch) {
      return node.tagName === attributeMatch[1].toUpperCase() && node.getAttribute(attributeMatch[2]) !== undefined;
    }
    if (selector.startsWith("[data-")) {
      const key = selector.slice(1, -1).replace(/^data-/, "");
      return !!node.dataset && node.dataset[key] !== undefined;
    }
    if (selector.startsWith("#")) return node.id === selector.slice(1);
    if (selector.startsWith(".")) return String(node.className || "").split(" ").includes(selector.slice(1));
    return node.tagName === selector.toUpperCase();
  }
  function walk(node, output = []) {
    output.push(node);
    for (const child of node.children || []) walk(child, output);
    return output;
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
      this.dataset = {};
      this.style = {};
      this.tabIndex = 0;
      this.offsetWidth = 0;
      this.offsetHeight = 0;
      const self = this;
      this.classList = {
        toggle(name, value) {
          const set = new Set(String(self.className || "").split(" ").filter(Boolean));
          if (value === undefined ? !set.has(name) : value) set.add(name);
          else set.delete(name);
          self.className = [...set].join(" ");
        }
      };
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
    click() { if (!this.disabled) this.dispatch("click"); }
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
    querySelectorAll(selector) {
      return walk(this).filter(node => node !== this && matchesSelector(node, selector));
    }
    querySelector(selector) {
      return walk(this).find(node => node !== this && matchesSelector(node, selector)) || null;
    }
    get firstChild() { return this.children[0] || null; }
    get lastChild() { return this.children[this.children.length - 1] || null; }
    closest() { return null; }
    focus() {}
    setPointerCapture() {}
    getBoundingClientRect() { return { left: 0, top: 0 }; }
  }

  const head = new FakeElement("head");
  const body = new FakeElement("body");
  const document = {
    head, body, documentElement: head,
    createElement(tag) { return new FakeElement(tag); },
    getElementById(id) { return walk(body).concat(walk(head)).find(node => node.id === id) || null; }
  };
  const window = {
    console,
    document,
    localStorage: { getItem: () => null, setItem() {} },
    Player: { MemberNumber: "1" },
    innerWidth: 1200,
    innerHeight: 800,
    setTimeout,
    clearTimeout,
    Date,
    Math
  };
  window.PuppetClientPuppeteer = { placeholder: true };
  const context = vm.createContext({
    window, document, console, setTimeout, clearTimeout, Date, Math,
    innerWidth: 1200, innerHeight: 800
  });
  vm.runInContext(logoSource, context, { filename: "Core/Logo.js" });
  if (!options.deferBranding) vm.runInContext(brandingSource, context, { filename: "Core/Branding.js" });
  vm.runInContext(coreSource, context, { filename: "Core/Puppeteer-Core.js" });
  return { window, document, body, context };
}

test("panel header and restore bubble use the supplied Puppet Client logo PNG instead of placeholder P marks", () => {
  const env = createHarness();
  env.window.PuppetClientPuppeteerCore.create({ id: "1" });
  const png = fs.readFileSync(path.join(root, "puppetlogo.png"));
  const expected = "data:image/png;base64," + png.toString("base64");
  assert.equal(env.window.PuppetClientBranding.asset, "puppetlogo.png");
  assert.equal(env.window.PuppetClientBranding.dataUri, expected,
    "embedded branding must be the exact supplied PNG bytes");
  const logos = env.body.querySelectorAll("img");
  assert.ok(logos.length >= 2, "header mark and restore bubble both show the logo");
  assert.ok(logos.every(img => img.src === expected), "all logo images use the local embedded asset");
  const mark = env.body.querySelector(".pc-brand-mark");
  assert.ok(mark && mark.children.some(child => child.tagName === "IMG"), "header mark contains the logo image");
  assert.equal(mark.textContent, "", "placeholder P text is removed");
  const bubble = env.body.querySelector("#pc-bubble");
  assert.ok(bubble && bubble.children.some(child => child.tagName === "IMG"), "restore bubble contains the logo image");
  assert.equal(bubble.textContent, "", "restore bubble has no placeholder P text");
});

test("first minimised render before opening the panel shows the real logo with no placeholder P flash", () => {
  const env = createHarness({ deferBranding: true });
  env.window.PuppetClientPuppeteerCore.create({ id: "1" });
  assert.ok(env.window.PuppetClientLogo && env.window.PuppetClientLogo.dataUri,
    "eager logo asset is available before the deferred UI bundle");
  assert.match(env.window.PuppetClientLogo.dataUri, /^data:image\/png;base64,/, "eager logo is a PNG data URI");
  const allImages = () => env.body.querySelectorAll("img").filter(img => img.getAttribute("data-pc-brand-logo") === "");
  const before = allImages();
  assert.ok(before.length >= 2, "header mark and minimised bubble contain logo images");
  assert.ok(before.every(img => !img.hidden), "logo images are visible on the first render");
  assert.ok(before.every(img => img.src === env.window.PuppetClientLogo.dataUri), "logo images use the eager real logo");
  const fallbacks = env.body.querySelectorAll(".pc-brand-fallback");
  assert.ok(fallbacks.length >= 2 && fallbacks.every(node => node.hidden), "placeholder P is hidden on successful startup");
  const bubble = env.body.querySelector("#pc-bubble");
  assert.ok(bubble && bubble.children.some(child => child.tagName === "IMG" && !child.hidden), "minimised bubble renders the real logo immediately");
  // When the deferred full Branding arrives it upgrades the same images without a placeholder flash.
  vm.runInContext(brandingSource, env.context, { filename: "Core/Branding.js" });
  const expected = "data:image/png;base64," + fs.readFileSync(path.join(root, "puppetlogo.png")).toString("base64");
  const after = allImages();
  assert.ok(after.every(img => !img.hidden && img.src === expected), "lazy Branding upgrades the existing logo images");
  assert.ok(fallbacks.every(node => node.hidden), "fallback P stays hidden after Branding upgrade");
});

test("logo image load failure reveals a fallback without breaking startup", () => {
  const env = createHarness({ deferBranding: true });
  env.window.PuppetClientPuppeteerCore.create({ id: "1" });
  const images = env.body.querySelectorAll("img").filter(img => img.getAttribute("data-pc-brand-logo") === "");
  assert.ok(images.length >= 2);
  for (const img of images) img.dispatch("error");
  const fallbacks = env.body.querySelectorAll(".pc-brand-fallback");
  assert.ok(fallbacks.length >= 2);
  assert.ok(images.every(img => img.hidden), "broken logo images are hidden on error");
  assert.ok(fallbacks.some(node => !node.hidden), "a fallback is shown only when the asset fails to load");
  const bubble = env.body.querySelector("#pc-bubble");
  assert.ok(bubble, "startup still renders the minimised control after asset failure");
});

test("Dom Client block immediately hides Dom navigation/views and blocks stale commands", () => {
  const env = createHarness();
  const core = env.window.PuppetClientPuppeteerCore.create({ id: "1" });
  let tetherMounts = 0;
  core.registerFeature({ id: "tethering", title: "Tethering", mount() { tetherMounts += 1; } });
  core.registerFeature({ id: "control", title: "Control", mount() {} });
  assert.equal(tetherMounts, 1);

  const all = () => env.body.querySelectorAll("button[data-feature]");
  const byTitle = title => env.body.querySelectorAll("button").find(node => node.textContent === title);
  const dashboard = env.body.querySelector("[aria-label='Dashboard']");
  const tetheringWorkspace = env.body.querySelector("#pc-workspace-tethering");
  const controlWorkspace = env.body.querySelector("#pc-workspace-control");
  assert.ok(dashboard && tetheringWorkspace && controlWorkspace);

  // Initially Dom navigation is available.
  assert.equal(byTitle("Dashboard").hidden, false);
  assert.equal(byTitle("Control").hidden, false);
  assert.equal(byTitle("Tethering").hidden, false);

  // Block takes effect immediately without reload.
  core.setDomBlocked(true);
  assert.equal(byTitle("Dashboard").hidden, true, "Dashboard nav entry is removed");
  assert.equal(byTitle("Control").hidden, true, "Control nav entry is removed");
  assert.equal(byTitle("Tethering").hidden, false, "Puppet-side Tethering stays visible");
  assert.equal(dashboard.hidden, true, "Dashboard view is removed");
  assert.equal(controlWorkspace.hidden, true, "Control view is removed");
  assert.equal(tetheringWorkspace.hidden, false, "Tethering workspace is shown");
  assert.equal(all().filter(button => !button.hidden).length, 1);

  // Stale navigation reference cannot reopen a Dom-only view.
  byTitle("Control").click();
  assert.equal(controlWorkspace.hidden, true);
  assert.equal(tetheringWorkspace.hidden, false);
  byTitle("Dashboard").click();
  assert.equal(dashboard.hidden, true);
  assert.equal(tetheringWorkspace.hidden, false);

  // A feature registered while blocked is also hidden if it is Dom-only.
  core.registerFeature({ id: "other", title: "Other", mount() {} });
  assert.equal(byTitle("Other").hidden, true);

  // Direct Dom commands fail closed.
  assert.throws(() => core.sendCommand("move", {}, "2"), /blocked your Dom Client|Dom Client/i);

  // Unblock restores navigation and views immediately, with no reload.
  core.setDomBlocked(false);
  assert.equal(byTitle("Dashboard").hidden, false);
  assert.equal(byTitle("Control").hidden, false);
  assert.equal(byTitle("Other").hidden, false);
  byTitle("Dashboard").click();
  assert.equal(dashboard.hidden, false);
  byTitle("Control").click();
  assert.equal(controlWorkspace.hidden, false);
  assert.equal(tetheringWorkspace.hidden, true);
  core.stop();
});

test("most recently controlled eligible participant is remembered and restored automatically", () => {
  const env = createHarness();
  let last = "2";
  env.window.PuppetClientAccountStore = {
    memberNumber: "1",
    getLastControlledPeer: () => last,
    setLastControlledPeer: value => { last = String(value); return true; }
  };
  const core = env.window.PuppetClientPuppeteerCore.create({ id: "1" });
  core.setAuthorization(id => id === "2" || id === "3");
  core.syncBondedParticipants([
    { memberNumber: 2, name: "Alice" },
    { memberNumber: 3, name: "Bob" }
  ]);
  assert.equal(core.getSelectedParticipant()?.id, "2", "saved target restores after reload without manual reselection");

  assert.equal(core.selectParticipant("3"), true);
  assert.equal(last, "3", "new selection is remembered");
  core.stop();

  // Reload: the saved target is restored once the relationship is verified again.
  const reloaded = env.window.PuppetClientPuppeteerCore.create({ id: "1" });
  reloaded.setAuthorization(id => id === "2" || id === "3");
  reloaded.syncBondedParticipants([
    { memberNumber: 2, name: "Alice" },
    { memberNumber: 3, name: "Bob" }
  ]);
  assert.equal(reloaded.getSelectedParticipant()?.id, "3");

  // Release or lost authorization prevents reconnect and never switches to a
  // different player silently.
  reloaded.setAuthorization(id => id === "2");
  reloaded.syncBondedParticipants([{ memberNumber: 2, name: "Alice" }]);
  assert.equal(reloaded.getSelectedParticipant(), null);
  reloaded.setDomBlocked(true);
  assert.equal(reloaded.getSelectedParticipant(), null);
  reloaded.setDomBlocked(false);
  assert.equal(reloaded.getSelectedParticipant(), null, "no fallback to a different eligible player");
  reloaded.stop();
});

test("selectParticipantAndOpen selects the exact eligible Puppet and opens Control atomically", () => {
  const env = createHarness();
  let last = null;
  env.window.PuppetClientAccountStore = {
    memberNumber: "1",
    getLastControlledPeer: () => last,
    setLastControlledPeer: value => { last = String(value); return true; }
  };
  const core = env.window.PuppetClientPuppeteerCore.create({ id: "1" });
  core.registerFeature({ id: "tethering", title: "Tethering", mount() {} });
  core.registerFeature({ id: "control", title: "Control", mount() {} });
  core.setAuthorization(id => id === "2" || id === "3");
  core.syncBondedParticipants([
    { memberNumber: 2, name: "Alice" },
    { memberNumber: 3, name: "Bob" }
  ]);
  const controlWorkspace = env.body.querySelector("#pc-workspace-control");
  const tetherWorkspace = env.body.querySelector("#pc-workspace-tethering");
  const selectionEvents = [];
  core.onSelectionChange(participant => selectionEvents.push(participant ? participant.id : null));

  // From Tethering, one call selects the Puppet and opens Control.
  core.selectParticipant("2");
  assert.equal(core.selectParticipantAndOpen("3", "control"), true);
  assert.equal(core.getSelectedParticipant()?.id, "3");
  assert.equal(core.getActiveFeature(), "control");
  assert.equal(controlWorkspace.hidden, false, "Control opens immediately");
  assert.equal(tetherWorkspace.hidden, true);
  assert.deepEqual(selectionEvents, ["2", "3"], "selection changes only when the Control request is valid");
  assert.equal(last, "3", "the chosen Puppet is remembered");

  // Already selected, opening again is valid and does not change the target.
  assert.equal(core.selectParticipantAndOpen("3"), true);
  assert.equal(core.getSelectedParticipant()?.id, "3");

  // Missing workspace or ineligible player does not switch selection.
  assert.equal(core.selectParticipantAndOpen("3", "missing"), false);
  assert.equal(core.getSelectedParticipant()?.id, "3");
  assert.equal(core.selectParticipantAndOpen("99"), false);

  // Revoked/unauthorised connection cannot be opened.
  core.setAuthorization(id => id === "2");
  assert.equal(core.selectParticipantAndOpen("3"), false);

  // Dom Client blocked refuses navigation and selection.
  core.setAuthorization(id => id === "2" || id === "3");
  core.setDomBlocked(true);
  assert.equal(core.selectParticipantAndOpen("3"), false);
  assert.equal(core.getActiveFeature(), "tethering");
  core.setDomBlocked(false);

  // Disconnected Puppet cannot be selected.
  core.syncBondedParticipants([{ memberNumber: 2, name: "Alice" }]);
  assert.equal(core.selectParticipantAndOpen("3"), false);
  assert.notEqual(core.getSelectedParticipant()?.id, "3");
  core.stop();
});

test("control workspaces read and write their own saved library and migrate the 0.11 control-key library", () => {
  const env = createHarness();
  const core = env.window.PuppetClientPuppeteerCore.create({ id: "1" });
  env.window.PuppetClientPuppeteer = core;
  const libraries = {
    control: { version: 1, items: [{ id: "legacy-1", name: "Legacy overlay", config: { enabled: false, text: "Legacy", color: "#ffffff", font: "system", fontSize: 4, position: "center", offsetX: 0, offsetY: 0 } }] }
  };
  const writes = [];
  env.window.PuppetClientAccountStore = {
    memberNumber: "1",
    getControlLibrary: key => libraries[key] || null,
    setControlLibrary: (key, value) => { writes.push([key, value]); libraries[key] = value; }
  };
  vm.runInContext(controlPanelSource, env.context, { filename: "UI/Control-Panel.js" });
  const controls = env.window.PuppetClientControlPanel;
  assert.ok(controls, "Control panel must register");
  let seenLegacy = null;
  let seenOwn = null;
  controls.registerControl({
    id: "text-overlay",
    title: "Text Overlay",
    description: "Saved messages",
    mount(context) {
      seenLegacy = context.getLibrary();
      context.setLibrary({ version: 1, items: [{ id: "ov-new", name: "New", config: { enabled: false, text: "New" } }] });
      seenOwn = context.getLibrary();
      return () => {};
    }
  });
  const button = () => env.body.querySelectorAll("button").find(node => node.dataset && node.dataset.control === "text-overlay");
  assert.ok(button(), "control card must exist");
  button().click();
  assert.equal(seenLegacy?.items?.[0]?.name, "Legacy overlay", "old control-key library is still readable");
  assert.equal(libraries["text-overlay"]?.items?.[0]?.id, "ov-new", "new writes go to the control's own library key");
  assert.equal(seenOwn?.items?.[0]?.id, "ov-new", "the control reads the library it just wrote");
  assert.ok(writes.some(([key]) => key === "text-overlay"), "writes target text-overlay, not control");
  controls.stop();
  core.stop();
});

test("Control fixed top section is compact while the feature grid remains the primary scroll area", () => {
  const env = createHarness();
  const core = env.window.PuppetClientPuppeteerCore.create({ id: "1" });
  env.window.PuppetClientPuppeteer = core;
  env.window.PuppetClientAccountStore = {
    memberNumber: "1",
    getControlLibrary: () => null,
    setControlLibrary: () => true
  };
  vm.runInContext(controlPanelSource, env.context, { filename: "UI/Control-Panel.js" });
  const controls = env.window.PuppetClientControlPanel;
  controls.registerControl({ id: "demo", title: "Demo", description: "Compact header test", mount() { return () => {}; } });
  core.setAuthorization(id => id === "2");
  core.syncBondedParticipants([{ memberNumber: 2, name: "Alice" }]);
  core.selectParticipantAndOpen("2", "control");

  const index = env.body.querySelector(".pc-control-index");
  assert.ok(index, "Control index view exists");
  assert.equal(index.children.length, 4, "fixed top has head, target and search followed by one scroll container");
  const [head, target, search, scroll] = index.children;
  assert.ok(String(head.className).split(" ").includes("pc-control-head"), "compact single-line head");
  assert.equal(head.querySelector(".pc-kicker"), null, "duplicate Control kicker is removed from the compact head");
  assert.ok(target.className.includes("pc-control-target-panel"), "compact target panel remains above the scroller");
  assert.ok(search.className.includes("pc-control-search"), "search stays in the fixed top section");
  assert.ok(scroll.className.includes("pc-control-scroll"), "feature content keeps its own scroll container");
  assert.ok(scroll.querySelector(".pc-control-grid"), "control cards live inside the scrollable area");
  assert.equal(index.children.some(node => node.className.includes("pc-control-scroll") && node !== scroll), false,
    "no extra nested scroll container is introduced");

  // Compact dimensional CSS compared with the old oversized fixed stack.
  assert.match(controlPanelSource, /\.pc-control-head\{display:flex;align-items:baseline;gap:8px;[^}]*margin:0 0 6px\}/,
    "head is a compact single row");
  assert.match(controlPanelSource, /\.pc-control-heading\{font-size:15px/,
    "Control heading is reduced from 20px");
  assert.match(controlPanelSource, /\.pc-control-target-panel\{padding:8px 10px!important;margin:0 0 6px!important/,
    "target panel uses compact padding and margin");
  assert.match(controlPanelSource, /\.pc-control-target-name\{font-size:13px/,
    "target name is reduced from 21px");
  assert.match(controlPanelSource, /\.pc-control-search\{[^}]*margin:0 0 6px/,
    "search margin is reduced from 10px");
  assert.match(controlPanelSource, /\.pc-control-scroll\{flex:1 1 auto;min-height:0;overflow-y:auto/,
    "feature content remains the primary scrollable area");
  assert.match(controlPanelSource, /@media\(max-width:560px\)\{\.pc-control-head\{margin-bottom:5px\}/,
    "compact layout has a narrow-viewport rule");
  controls.stop();
  core.stop();
});

test("opening Control activates the deferred UI bundle once and shows a loading state", async () => {
  const env = createHarness();
  const core = env.window.PuppetClientPuppeteerCore.create({ id: "1" });
  env.window.PuppetClientPuppeteer = core;
  let calls = 0;
  let operations = 0;
  let shared = null;
  env.window.PuppetClientRuntime = {
    loadOptionalBundles() {
      calls += 1;
      if (!shared) {
        operations += 1;
        shared = {};
        shared.promise = new Promise((resolve, reject) => { shared.resolve = resolve; shared.reject = reject; });
      }
      return shared.promise;
    }
  };
  vm.runInContext(controlPanelSource, env.context, { filename: "UI/Control-Panel.js" });
  const controls = env.window.PuppetClientControlPanel;
  core.setAuthorization(id => id === "2");
  core.syncBondedParticipants([{ memberNumber: 2, name: "Alice" }]);
  assert.equal(core.selectParticipantAndOpen("2", "control"), true);
  assert.equal(operations, 1, "opening Control requests the deferred bundle once");
  assert.ok(calls >= 1);
  const callsBeforeReopen = calls;
  assert.equal(core.selectParticipantAndOpen("2", "control"), true);
  assert.equal(operations, 1, "reopening while loading shares the same operation");
  assert.equal(calls, callsBeforeReopen, "Control panel does not issue another request while loading");
  const workspace = env.body.querySelector("#pc-workspace-control");
  const workspaceTexts = [];
  const scan = node => { workspaceTexts.push(node.textContent || ""); for (const child of node.children || []) scan(child); };
  scan(workspace);
  assert.ok(workspaceTexts.some(text => text.includes("Loading controls")), "loading state is visible while pending");
  shared.resolve({ loaded: true });
  await new Promise(resolve => setImmediate(resolve));
  controls.registerControl({ id: "demo", title: "Demo", description: "Deferred control", mount() { return () => {}; } });
  const card = env.body.querySelectorAll("button").find(node => node.dataset && node.dataset.control === "demo");
  assert.ok(card, "deferred control appears after loading finishes");
  controls.stop();
  core.stop();
});
