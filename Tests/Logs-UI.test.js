"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const activitySource = fs.readFileSync(path.join(root, "Core/Activity-Log.js"), "utf8");
const logsSource = fs.readFileSync(path.join(root, "UI/Logs-Panel.js"), "utf8");

function plain(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function collect(node, output = []) {
  output.push(node);
  for (const child of node.children || []) collect(child, output);
  return output;
}

function createHarness(options = {}) {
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
      this.dateTime = "";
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
    focus() {}
  }

  const head = new FakeElement("head");
  const body = new FakeElement("body");
  const document = {
    head, body, documentElement: head,
    createElement(tag) { return new FakeElement(tag); }
  };
  const workspace = new FakeElement("section");

  let feature = null;
  let selectionHandler = null;
  let statusHandler = null;
  const window = {
    console,
    document,
    Player: { MemberNumber: 1, Name: "Me", Nickname: "Me" },
    ChatRoomCharacter: [
      { MemberNumber: 2, Name: "Alice", Nickname: "Alice" },
      { MemberNumber: 3, Name: "Bob", Nickname: "Bob" }
    ],
    PuppetClientPuppeteer: {
      registerFeature(definition) {
        feature = definition;
        return () => { feature = null; };
      },
      onSelectionChange(handler) {
        selectionHandler = handler;
        return () => { if (selectionHandler === handler) selectionHandler = null; };
      },
      onParticipantStatus(handler) {
        statusHandler = handler;
        return () => { if (statusHandler === handler) statusHandler = null; };
      },
      getSelectedParticipant() {
        return options.selectedParticipant || null;
      }
    }
  };

  const context = vm.createContext({ window, document, console, Date, Math });
  vm.runInContext(activitySource, context, { filename: "Core/Activity-Log.js" });
  vm.runInContext(logsSource, context, { filename: "UI/Logs-Panel.js" });

  function mount(session) {
    window.PuppetBondSession = session || null;
    const api = {
      setStatus() {},
      getSelectedParticipant: () => window.PuppetClientPuppeteer.getSelectedParticipant(),
      getParticipants: () => []
    };
    const unmount = feature.mount(api, workspace);
    return { unmount, api };
  }

  function allTexts(scope = workspace) {
    return collect(scope).map(node => node.textContent).filter(Boolean);
  }
  function select(scope = workspace) {
    return collect(scope).find(node => node.tagName === "SELECT") || null;
  }

  return {
    window, document, body, workspace, mount, allTexts, select,
    Log: window.PuppetClientActivityLog,
    get feature() { return feature; },
    emitSelection() { if (selectionHandler) selectionHandler(); },
    emitStatus() { if (statusHandler) statusHandler(); },
    hasSelectionListener: () => !!selectionHandler,
    hasStatusListener: () => !!statusHandler
  };
}

function createFakeSession(options = {}) {
  let snapshot = plain(options.snapshot || {
    record: { parent: null, children: [] },
    verifiedPeers: [],
    syncingPeers: [],
    names: {},
    domBlocked: false,
    requestsAllowed: true
  });
  let activity = plain(options.activity || []);
  const listeners = new Set();
  const api = {
    memberNumber: options.memberNumber || "1",
    subscribeChanges(handler) {
      listeners.add(handler);
      return () => listeners.delete(handler);
    },
    emit(nextSnapshot, nextActivity) {
      if (nextSnapshot) snapshot = plain(nextSnapshot);
      if (nextActivity) activity = plain(nextActivity);
      for (const handler of [...listeners]) handler(api.getUiSnapshot());
    },
    getUiSnapshot() { return plain(snapshot); },
    getActivityLog() {
      if (options.logError) throw new Error("storage read failed");
      return plain(activity);
    }
  };
  return { api, listeners };
}

function entry(Log, fields) {
  return Log.build({
    ts: 1_700_000_000_000,
    outcome: "ok",
    detail: "",
    ...fields
  });
}

test("Logs sidebar section registers and lets the DOM switch between isolated Puppet histories", () => {
  const env = createHarness();
  assert.ok(env.feature, "Logs feature must register");
  assert.equal(env.feature.id, "logs");
  assert.equal(env.feature.title, "Logs");
  const Log = env.Log;
  const activity = [
    entry(Log, {
      id: "e-alice-dom-block", ts: 1_700_000_100_000, type: "dom-client-blocked",
      puppeteer: "1", puppet: "2", actor: "1", subject: "2"
    }),
    entry(Log, {
      id: "e-alice-control", ts: 1_700_000_200_000, type: "control-action",
      puppeteer: "1", puppet: "2", actor: "1", subject: "2", detail: "Luck"
    }),
    entry(Log, {
      id: "e-bob-restriction", ts: 1_700_000_300_000, type: "tether-restricted",
      puppeteer: "1", puppet: "3", actor: "3", subject: "1"
    }),
    entry(Log, {
      id: "e-cara-old", ts: 1_700_000_400_000, type: "tether-established",
      puppeteer: "1", puppet: "4", actor: "1", subject: "4"
    })
  ];
  const session = createFakeSession({
    snapshot: {
      record: {
        parent: null,
        children: [
          { memberNumber: "2", name: "Alice" },
          { memberNumber: "3", name: "Bob" }
        ]
      },
      verifiedPeers: ["2"],
      syncingPeers: [],
      names: { "1": "Me", "2": "Alice", "3": "Bob", "4": "Cara" }
    },
    activity
  });
  const mounted = env.mount(session.api);
  const texts = env.allTexts();
  assert.ok(texts.includes("Logs"));
  assert.ok(texts.some(text => text.includes("Shared tether activity")));
  assert.ok(texts.some(text => text.includes("observational")));
  assert.ok(texts.includes("Select participant"), "DOM with multiple Puppets gets a participant selector");

  const picker = env.select();
  assert.ok(picker, "participant selector exists");
  const optionTexts = collect(picker).filter(n => n.tagName === "OPTION").map(n => n.textContent);
  assert.equal(optionTexts.length, 3, "two current Puppets plus one historical participant");
  assert.ok(optionTexts.some(text => text.includes("Alice") && text.includes("Connected")));
  assert.ok(optionTexts.some(text => text.includes("Bob") && text.includes("Offline")));
  assert.ok(optionTexts.some(text => text.includes("Cara") && text.includes("Former tether")));
  assert.equal(picker.value, "puppet:2", "the connected Puppet is selected first");

  // Default DOM view shows only Alice's pair history with readable metadata.
  let current = env.allTexts();
  assert.ok(current.some(text => text.includes("Me blocked the Dom Client for Alice")));
  assert.ok(current.some(text => text.includes("Me used Luck on Alice")));
  assert.equal(current.some(text => text.includes("restricted") && text.includes("Bob")), false,
    "another Puppet's history is not mixed in");
  assert.equal(current.some(text => text.includes("Tether established between")), false,
    "historical Puppet history is not shown for the selected Puppet");
  assert.ok(current.some(text => text.includes("Initiator: Me (1)")));
  assert.ok(current.some(text => text.includes("Affected: Alice (2)")));
  assert.ok(current.some(text => text.includes("Outcome: Completed")));
  assert.ok(current.some(text => text.includes("Tether: Me (1) ↔ Alice (2)")));
  const timeNodes = collect(env.workspace).filter(node => node.tagName === "TIME");
  assert.equal(timeNodes.length, 2);
  assert.ok(timeNodes.every(node => node.dateTime && node.textContent));

  // Switch to Bob: only Bob's history is shown and the selection is obvious.
  picker.value = "puppet:3";
  picker.dispatch("change");
  const bobPicker = env.select();
  assert.equal(bobPicker.value, "puppet:3");
  current = env.allTexts();
  assert.ok(current.some(text => text.includes("Bob restricted Puppeteer access for Me")));
  assert.equal(current.some(text => text.includes("Me used Luck on Alice")), false,
    "switching participants replaces the history instead of appending");
  assert.ok(current.some(text => text.includes("offline")), "offline participant state is explained");

  // Historical tether remains isolated and is labelled read-only.
  bobPicker.value = "puppet:4";
  bobPicker.dispatch("change");
  current = env.allTexts();
  assert.ok(current.some(text => text.includes("Tether established between Me and Cara")));
  assert.ok(current.some(text => text.includes("This tether has ended")));
  assert.equal(current.some(text => text.includes("Bob restricted")), false);
  assert.equal(current.some(text => text.includes("Me blocked the Dom Client for Alice")), false);
  assert.equal(current.some(text => text.includes("Alice (2)")), false,
    "Alice's log metadata is not shown for Cara's history");

  mounted.unmount();
  assert.equal(session.listeners.size, 0, "change subscription is removed on cleanup");
  assert.equal(env.workspace.children.length, 0, "Logs panel content is removed on cleanup");
  assert.equal(env.hasSelectionListener(), false);
  assert.equal(env.hasStatusListener(), false);
});

test("SUB sees only their own tether logs and cannot browse another participant's history", () => {
  const env = createHarness();
  const Log = env.Log;
  const activity = [
    entry(Log, {
      id: "e-own-safeword", ts: 1_700_000_100_000, type: "safeword-used",
      puppeteer: "1", puppet: "2", actor: "2", subject: "1"
    }),
    entry(Log, {
      id: "e-own-domblock", ts: 1_700_000_200_000, type: "dom-client-blocked",
      puppeteer: "1", puppet: "2", actor: "1", subject: "2"
    }),
    entry(Log, {
      id: "e-other-puppet", ts: 1_700_000_300_000, type: "tether-established",
      puppeteer: "1", puppet: "3", actor: "1", subject: "3"
    })
  ];
  const session = createFakeSession({
    memberNumber: "2",
    snapshot: {
      record: { parent: { memberNumber: "1", name: "Dom" }, children: [] },
      verifiedPeers: ["1"],
      syncingPeers: [],
      names: { "1": "Dom", "2": "Me", "3": "Other" }
    },
    activity
  });
  const mounted = env.mount(session.api);
  const texts = env.allTexts();
  assert.equal(env.select(), null, "SUB has no participant browser");
  assert.ok(texts.some(text => text.includes("Your Puppeteer")));
  assert.ok(texts.some(text => text.includes("Dom (1)")));
  assert.ok(texts.some(text => text.includes("Me used Safeword and released the tether")));
  assert.ok(texts.some(text => text.includes("Dom blocked the Dom Client for Me")));
  assert.equal(texts.some(text => text.includes("Other")), false,
    "another Puppet's tether is excluded");
  assert.equal(texts.some(text => text.includes("Tether established")), false);
  assert.ok(collect(env.workspace).every(node =>
    node.textContent !== "Dom blocked the Dom Client for Other"));
  mounted.unmount();
});

test("Logs shows waiting, offline, empty and error states and updates live without sending actions", () => {
  const env = createHarness();
  const Log = env.Log;
  const waiting = env.mount(null);
  assert.ok(env.allTexts().some(text => text.includes("Waiting for account connection")));
  waiting.unmount();

  const emptySession = createFakeSession({
    snapshot: {
      record: { parent: null, children: [{ memberNumber: "2", name: "Alice" }] },
      verifiedPeers: [],
      syncingPeers: [],
      names: { "2": "Alice" }
    },
    activity: []
  });
  const mounted = env.mount(emptySession.api);
  let texts = env.allTexts();
  assert.ok(texts.some(text => text.includes("offline")));
  assert.ok(texts.some(text => text.includes("No activity for this participant yet")));
  assert.equal(env.select(), null, "single participant gets a summary line instead of a selector");

  const next = entry(Log, {
    id: "e-live", ts: 1_700_000_500_000, type: "tether-released",
    puppeteer: "1", puppet: "2", actor: "1", subject: "2"
  });
  emptySession.api.emit({
    record: { parent: null, children: [{ memberNumber: "2", name: "Alice" }] },
    verifiedPeers: ["2"],
    syncingPeers: [],
    names: { "1": "Me", "2": "Alice" }
  }, [next]);
  texts = env.allTexts();
  assert.ok(texts.some(text => text.includes("Me released the tether with Alice")),
    "new shared events appear while the Logs tab is open");
  assert.ok(texts.includes("Connected"));
  mounted.unmount();

  const errorEnv = createHarness();
  const errorSession = createFakeSession({
    snapshot: {
      record: { parent: null, children: [{ memberNumber: "2", name: "Alice" }] },
      verifiedPeers: ["2"],
      syncingPeers: [],
      names: { "2": "Alice" }
    },
    logError: true
  });
  const errorMount = errorEnv.mount(errorSession.api);
  assert.ok(errorEnv.allTexts().some(text => text.includes("Logs could not be read")));
  errorMount.unmount();
});
