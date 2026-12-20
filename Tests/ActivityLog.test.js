"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Bond = require("../Core/Bond-Engine.js");

const root = path.resolve(__dirname, "..");
const activitySource = fs.readFileSync(path.join(root, "Core/Activity-Log.js"), "utf8");
const storageSource = fs.readFileSync(path.join(root, "Core/Storage.js"), "utf8");
const sessionSource = fs.readFileSync(path.join(root, "Core/Session.js"), "utf8");

function plain(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function must(result) {
  assert.equal(result.ok, true, result.code + ": " + result.message);
  return result.state;
}

function makeBond(world, puppeteer, puppet, id, start = 0) {
  let state = must(Bond.requestBond(world, puppeteer, puppet, start, id));
  state = must(Bond.acceptRequest(state, puppet, id, start + Bond.ACCEPT_DELAY_MS));
  const ready = start + Bond.ACCEPT_DELAY_MS + Bond.CONFIRM_DELAY_MS;
  state = must(Bond.confirmTransaction(state, puppet, id, ready));
  state = must(Bond.prepareTransaction(state, puppeteer, id, ready + 1));
  state = must(Bond.prepareTransaction(state, puppet, id, ready + 1));
  state = must(Bond.finalizeTransaction(state, puppeteer, id, ready + 2));
  state = must(Bond.finalizeTransaction(state, puppet, id, ready + 2));
  return state;
}

function loadActivityLog() {
  const window = { console };
  const context = vm.createContext({ window, console });
  vm.runInContext(activitySource, context, { filename: "Core/Activity-Log.js" });
  return window.PuppetClientActivityLog;
}

test("shared activity schema validates events, rejects unrelated participants and formats readable descriptions", () => {
  const Log = loadActivityLog();
  const base = {
    id: "pc-1-tether-abc",
    ts: 1000,
    type: "tether-established",
    puppeteer: "1",
    puppet: "2",
    actor: "1",
    subject: "2",
    outcome: "ok",
    detail: ""
  };
  const valid = Log.validate({ ...base, category: "tether" });
  assert.ok(valid);
  assert.equal(valid.category, "tether");
  assert.equal(Log.validate({ ...base, type: "not-a-real-event" }), null);
  assert.equal(Log.validate({ ...base, category: "control" }), null, "category must match the type");
  assert.equal(Log.validate({ ...base, actor: "3" }), null, "a third participant cannot be the initiator");
  assert.equal(Log.validate({ ...base, subject: "3" }), null, "a third participant cannot be affected");
  assert.equal(Log.validate({ ...base, category: "tether", puppeteer: "2", puppet: "2" }), null,
    "a tether event needs two different accounts");
  assert.equal(Log.validate({ ...base, category: "tether", outcome: "maybe" }), null);
  assert.equal(Log.validate({ ...base, category: "tether", id: "bad id!" }), null);
  assert.equal(Log.validate({ ...base, category: "tether", ts: -1 }), null);
  assert.equal(Log.validate({ ...base, type: "safemode-enabled", category: "safemode" }), null,
    "removed Safemode events are rejected from new logs");
  assert.equal(Log.validate({ ...base, type: "permission-granted", category: "permission" }), null,
    "removed permission events are rejected from new logs");
  assert.equal(Log.matchesPair(valid, "1", "2"), true);
  assert.equal(Log.matchesPair(valid, "2", "1"), false, "puppeteer and puppet direction matters");

  const names = { "1": "Alice", "2": "Bob" };
  assert.equal(
    Log.describe(valid, id => names[id]),
    "Tether established between Alice and Bob"
  );
  assert.equal(
    Log.describe({
      ...base, category: "control", type: "control-action", detail: "Luck"
    }, id => names[id]),
    "Alice used Luck on Bob"
  );
  assert.equal(
    Log.describe({ ...base, category: "safeword-used", type: "safeword-used", actor: "2", subject: "1" }, id => names[id]),
    "Bob used Safeword and released the tether"
  );
  assert.equal(Log.describe({ ...base, type: "future-unknown" }), "Activity recorded");
  assert.equal(Log.controlLabel("textOverlay.watermark.set"), "Screen Watermark");
  assert.equal(Log.controlLabel("textOverlay.set"), "Text Overlay");
  assert.equal(Log.controlLabel("luck.set"), "Luck");
  assert.equal(Log.controlLabel("unknown.command"), "Control");
});

function loadStore(memberNumber, initial) {
  const player = { MemberNumber: memberNumber, ExtensionSettings: {} };
  if (initial !== undefined) player.ExtensionSettings.PuppetClient = plain(initial);
  let syncCalls = 0;
  const window = {
    console,
    Player: player,
    localStorage: { getItem: () => null },
    ServerPlayerExtensionSettingsSync() { syncCalls += 1; }
  };
  const context = vm.createContext({ window, console });
  vm.runInContext(activitySource, context, { filename: "Core/Activity-Log.js" });
  vm.runInContext(storageSource, context, { filename: "Core/Storage.js" });
  return {
    window,
    player,
    create: () => window.PuppetClientStorage.create(memberNumber),
    syncCalls: () => syncCalls
  };
}

test("activity logs persist, deduplicate by event id, isolate tethers and apply bounded retention", () => {
  const env = loadStore("1");
  const store = env.create();
  const Log = env.window.PuppetClientActivityLog;
  const entry = (id, puppet = "2", ts = 1000, type = "tether-established") => Log.build({
    id, ts, type, puppeteer: "1", puppet,
    actor: "1", subject: puppet, outcome: "ok"
  });
  const first = entry("ev-1");
  store.appendActivityLog(first);
  store.appendActivityLog(first);
  assert.equal(store.getActivityLog().length, 1, "duplicate ids are idempotent");
  assert.throws(() => store.appendActivityLog({ ...first, id: "bad id!" }), /invalid shape/);
  assert.throws(() => store.appendActivityLog({ ...first, id: "ev-bad", actor: "9" }), /invalid shape/);

  // Per-tether retention: 100 events for 1->2 keep the newest 80.
  for (let i = 0; i < 100; i += 1) {
    store.appendActivityLog(entry("pair-2-" + String(i).padStart(3, "0"), "2", 2000 + i));
  }
  const pair2 = store.getActivityLog().filter(item => item.puppet === "2");
  assert.equal(pair2.length, 80);
  assert.equal(pair2.some(item => item.id === "pair-2-000"), false, "the oldest event is pruned first");
  assert.equal(pair2.some(item => item.id === "pair-2-099"), true, "recent events are retained");

  // Global retention: many tethers are capped at 240 total.
  for (let peer = 3; peer <= 9; peer += 1) {
    for (let i = 0; i < 40; i += 1) {
      store.appendActivityLog(entry("pair-" + peer + "-" + String(i).padStart(3, "0"), String(peer), 3000 + peer * 100 + i));
    }
  }
  const capped = store.getActivityLog();
  assert.equal(capped.length, 240, "global retention cap is enforced");
  assert.equal(capped.some(item => item.puppet === "2"), false, "old tethers are pruned before recent ones");
  assert.equal(capped.some(item => item.puppet === "9" && item.id === "pair-9-039"), true);

  // Reload keeps the same bounded history and remains valid.
  const reloaded = loadStore("1", env.player.ExtensionSettings.PuppetClient).create();
  assert.deepEqual(plain(reloaded.getActivityLog().map(item => item.id)),
    plain(capped.map(item => item.id)));
  assert.equal(env.syncCalls() > 0, true);
});

test("shared logs sync between DOM and SUB, reject forged or unrelated events and never change relationship state", () => {
  assert.ok(loadActivityLog());
  let world = Bond.createWorld(["1", "2", "3"]);
  world = makeBond(world, "1", "2", "tether-log", 0);
  const record1 = Bond.snapshot(world, "1");
  const record2 = Bond.snapshot(world, "2");
  const record3 = Bond.snapshot(world, "3");

  function createSessionHarness(ownRecord, peerRecords, start = 1_000_000) {
    const clock = { now: start };
    let timerId = 0;
    const timers = new Map();
    function setTimeoutFn(fn, delay) {
      const id = ++timerId;
      timers.set(id, { at: clock.now + Math.max(0, Number(delay) || 0), fn });
      return id;
    }
    function clearTimeoutFn(id) { timers.delete(id); }
    const records = new Map();
    for (const record of [ownRecord, ...peerRecords]) records.set(String(record.memberNumber), plain(record));
    const journal = [];
    const activity = [];
    const store = {
      memberNumber: String(ownRecord.memberNumber),
      getAllRecords: () => [...records.values()].map(plain),
      getRelationshipRecord: () => plain(records.get(store.memberNumber)),
      getPeerRecord: id => plain(records.get(String(id)) || null),
      saveWorldRecords(own, peers) {
        records.set(String(own.memberNumber), plain(own));
        for (const peer of peers) records.set(String(peer.memberNumber), plain(peer));
        return true;
      },
      appendJournal(entry) {
        if (!journal.some(item => item.id === entry.id)) journal.push(plain(entry));
        return true;
      },
      ackJournal() { return true; },
      getJournal: () => plain(journal),
      getJournalHealth: () => ({ count: journal.length, softLimit: 80, healthy: true }),
      getActivityLog: () => plain(activity),
      appendActivityLog(entry) {
        if (!activity.some(item => item.id === entry.id)) activity.push(plain(entry));
        return true;
      }
    };
    let handler = null;
    const sent = [];
    const transport = {
      subscribe(fn) {
        handler = fn;
        return () => { if (handler === fn) handler = null; };
      },
      sendRoom(packet, target) {
        sent.push({
          channel: "room", target: String(target),
          packet: plain({ ...packet, protocol: "PUPPET/1", version: 1 })
        });
        return true;
      },
      sendBeep(packet, target) {
        sent.push({
          channel: "beep", target: String(target),
          packet: plain({ ...packet, protocol: "PUPPET/1", version: 1 })
        });
        return true;
      },
      close() {}
    };
    const window = {
      console,
      Player: { MemberNumber: Number(ownRecord.memberNumber) },
      ChatRoomCharacter: [],
      PuppetClientActivityLog: loadActivityLog(),
      PuppetBondEngine: Bond,
      PuppetClientStorage: {},
      PuppetClientTransport: {},
      PuppetClientPuppeteer: {}
    };
    const context = vm.createContext({
      window, console, setTimeout: setTimeoutFn, clearTimeout: clearTimeoutFn,
      Date: { now: () => clock.now }, Math
    });
    vm.runInContext(sessionSource, context, { filename: "Core/Session.js" });
    const session = window.PuppetClientSession.create({
      memberNumber: String(ownRecord.memberNumber),
      store, transport,
      now: () => clock.now,
      setTimeout: setTimeoutFn, clearTimeout: clearTimeoutFn
    });
    return {
      session, window, store, sent, clock,
      handler: () => handler,
      deliverFrom(other, packet) {
        if (typeof handler === "function") handler({ sender: String(other), packet });
      }
    };
  }

  const dom = createSessionHarness(record1, [record2, record3]);
  const sub = createSessionHarness(record2, [record1]);

  // DOM seals the tether: both sides receive the same shared entry.
  const granted = dom.session.handleAction({ type: "seal", puppetMemberNumber: 2 });
  assert.equal(granted.ok, true, granted.message);
  const permissionEntry = dom.session.getActivityLog().find(item => item.type === "tether-restricted");
  assert.ok(permissionEntry, "the Puppeteer records the restriction change");
  assert.equal(permissionEntry.puppeteer, "1");
  assert.equal(permissionEntry.puppet, "2");
  const logPacket = dom.sent.find(item => item.packet.kind === "log-event" &&
    item.packet.entry.id === permissionEntry.id);
  assert.ok(logPacket, "the log event is sent through the existing PUPPET/1 transport");
  sub.deliverFrom("1", logPacket.packet);
  assert.equal(sub.session.getActivityLog().some(item => item.id === permissionEntry.id), true,
    "SUB sees the shared participant entry");
  const countBefore = dom.session.getActivityLog().length;
  sub.deliverFrom("1", logPacket.packet);
  assert.equal(sub.session.getActivityLog().filter(item => item.id === permissionEntry.id).length, 1,
    "duplicate event ids are ignored on replay");
  assert.equal(
    dom.window.PuppetClientActivityLog.describe(permissionEntry, id => ({ "1": "Alice", "2": "Bob", "3": "Cara" }[id])),
    "Alice restricted Puppeteer access for Bob"
  );

  // Forged, malformed and unrelated events are rejected without changing state.
  const beforeRecord = plain(dom.session.getLocalRecord());
  const beforeCount = dom.session.getActivityLog().length;
  dom.deliverFrom("3", {
    protocol: "PUPPET/1", version: Bond.VERSION, kind: "log-event",
    entry: { ...permissionEntry, id: "forged-1" }
  });
  dom.deliverFrom("2", {
    protocol: "PUPPET/1", version: Bond.VERSION, kind: "log-event",
    entry: { ...permissionEntry, id: "forged-2", actor: "3" }
  });
  dom.deliverFrom("2", {
    protocol: "PUPPET/1", version: Bond.VERSION, kind: "log-event",
    entry: { ...permissionEntry, id: "forged-3", puppeteer: "3", puppet: "2", actor: "3", subject: "2" }
  });
  dom.deliverFrom("2", {
    protocol: "PUPPET/1", version: Bond.VERSION, kind: "log-event",
    entry: { ...permissionEntry, id: "bad id!" }
  });
  assert.equal(dom.session.getActivityLog().length, beforeCount, "no forged entry is stored");
  assert.deepEqual(plain(dom.session.getLocalRecord()), beforeRecord,
    "incoming log events never change permissions or tether state");

  // DOM release creates one shared release entry on both sides with the same id.
  const releaseResult = dom.session.handleAction({
    type: "release", puppetMemberNumber: 2, initiatedAt: dom.clock.now - 3000
  });
  assert.equal(releaseResult.ok, true, releaseResult.message);
  const domRelease = dom.session.getActivityLog().find(item => item.type === "tether-released");
  assert.ok(domRelease);
  const domAttack = dom.session.getActivityLog().find(item => item.type === "tether-released");
  assert.equal(domAttack.id, domRelease.id);
  for (const item of dom.sent.slice()) {
    if (item.target === "2") sub.deliverFrom("1", item.packet);
  }
  const subRelease = sub.session.getActivityLog().find(item => item.type === "tether-released");
  assert.ok(subRelease, "SUB also records the release");
  assert.equal(subRelease.id, domRelease.id, "both sides share the same event id");
  assert.equal(sub.session.getActivityLog().filter(item => item.type === "tether-released").length, 1,
    "mirrored log packets do not duplicate the event");

  // Persisted logs survive a reload and old events are not duplicated on reconnect.
  const reloaded = createSessionHarness(plain(dom.store.getRelationshipRecord()), [], 1_100_000);
  for (const entry of dom.session.getActivityLog()) reloaded.store.appendActivityLog(entry);
  const reloadedSession = createSessionHarness(plain(reloaded.store.getRelationshipRecord()), [], 1_200_000);
  for (const entry of reloaded.store.getActivityLog()) reloadedSession.store.appendActivityLog(entry);
  assert.equal(reloadedSession.session.getActivityLog().length, dom.session.getActivityLog().length);
  dom.deliverFrom("2", logPacket.packet);
  assert.equal(dom.session.getActivityLog().length, beforeCount + 1);
  assert.equal(dom.session.getActivityLog().filter(item => item.id === permissionEntry.id).length, 1,
    "mirrored seal event is not duplicated");

  dom.session.stop();
  sub.session.stop();
  reloadedSession.session.stop();
});

test("control actions are logged only for the current verified Puppeteer and stay readable", () => {
  let world = Bond.createWorld(["1", "2", "3"]);
  world = makeBond(world, "1", "2", "tether-control-log", 0);
  const own = Bond.snapshot(world, "2");
  const peer = Bond.snapshot(world, "1");
  const clock = { now: 1_000_000 };
  let handler = null;
  const sent = [];
  const activity = [];
  const records = new Map([["1", plain(peer)], ["2", plain(own)]]);
  const store = {
    memberNumber: "2",
    getAllRecords: () => [...records.values()].map(plain),
    getRelationshipRecord: () => plain(records.get("2")),
    getPeerRecord: id => plain(records.get(String(id)) || null),
    saveWorldRecords(nextOwn, peers) {
      records.set("2", plain(nextOwn));
      for (const item of peers) records.set(String(item.memberNumber), plain(item));
      return true;
    },
    appendJournal() { return true; },
    ackJournal() { return true; },
    getJournal: () => [],
    getJournalHealth: () => ({ count: 0, softLimit: 80, healthy: true }),
    getActivityLog: () => plain(activity),
    appendActivityLog(entry) {
      if (!activity.some(item => item.id === entry.id)) activity.push(plain(entry));
      return true;
    }
  };
  const transport = {
    subscribe(fn) { handler = fn; return () => { if (handler === fn) handler = null; }; },
    sendRoom(packet, target) { sent.push({ channel: "room", target: String(target), packet: plain({ ...packet, protocol: "PUPPET/1", version: 1 }) }); return true; },
    sendBeep(packet, target) { sent.push({ channel: "beep", target: String(target), packet: plain({ ...packet, protocol: "PUPPET/1", version: 1 }) }); return true; },
    close() {}
  };
  const window = {
    console,
    Player: { MemberNumber: 2 },
    ChatRoomCharacter: [],
    PuppetClientActivityLog: loadActivityLog(),
    PuppetBondEngine: Bond,
    PuppetClientStorage: {},
    PuppetClientTransport: {},
    PuppetClientPuppeteer: {}
  };
  const context = vm.createContext({
    window, console,
    setTimeout(fn, ms) { return setTimeout(fn, Math.min(ms, 5)); },
    clearTimeout,
    Date: { now: () => clock.now },
    Math
  });
  vm.runInContext(sessionSource, context, { filename: "Core/Session.js" });
  const session = window.PuppetClientSession.create({
    memberNumber: "2", store, transport,
    now: () => clock.now,
    setTimeout: fn => setTimeout(fn, 5),
    clearTimeout
  });

  // Not yet verified: logging a control action is refused.
  assert.equal(session.recordControlActivity({ actorId: "1", action: "luck.set", requestId: "req-0" }), false);

  // Verify the saved tether with an authenticated record response.
  session.reconcile();
  try {
  handler({
    sender: "1",
    packet: { protocol: "PUPPET/1", version: Bond.VERSION, kind: "record-response", record: peer }
  });
  assert.equal(session.isVerifiedPuppeteer("1"), true);

  assert.equal(session.recordControlActivity({ actorId: "3", action: "luck.set", requestId: "req-9" }), false,
    "an unrelated account cannot add a control log entry");
  const logged = session.recordControlActivity({ actorId: "1", action: "luck.set", requestId: "req-1", ok: true });
  assert.equal(logged, true);
  const entry = session.getActivityLog().find(item => item.type === "control-action");
  assert.ok(entry);
  assert.equal(entry.detail, "Luck");
  assert.equal(entry.puppeteer, "1");
  assert.equal(entry.puppet, "2");
  assert.equal(entry.actor, "1");
  assert.equal(entry.subject, "2");
  assert.equal(
    window.PuppetClientActivityLog.describe(entry, id => (id === "1" ? "Alice" : "Bob")),
    "Alice used Luck on Bob"
  );
  assert.ok(sent.some(item => item.packet.kind === "log-event" && item.packet.entry.id === entry.id),
    "control activity is shared with the Puppeteer");
  assert.equal(session.getLocalRecord().children.length, 0,
    "logging a control action does not alter the Puppet record");
  assert.equal("allowPuppeteerSafemode" in session.getLocalRecord(), false,
    "logging a control action does not restore removed permission fields");
  } finally {
    session.stop();
  }
});
