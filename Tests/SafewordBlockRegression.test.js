"use strict";

// Agent 2 — Safeword & Emergency Path Audit regression coverage.
// These tests pin the safety invariant: the consensual Safeword block may
// disable the Tethering Safeword button, but the underlying emergency release
// path must remain intact in the engine and session, must never require
// Puppeteer approval, and must clear all block/permission/pending state.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Bond = require("../Core/Bond-Engine.js");

const root = path.resolve(__dirname, "..");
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

function safewordBlockedState(world, puppeteer, puppet, now, operationId = "safeword-block-op") {
  let state = must(Bond.setSafewordBlockPermission(world, puppet, true, now));
  const record = state.accounts[puppet];
  state = must(Bond.setSafewordBlock(
    state,
    puppeteer,
    puppet,
    true,
    now + 1,
    operationId,
    record.safewordBlockPermissionRevision,
    record.safewordBlockRevision,
    record.parent.bondId
  ));
  return state;
}

function createSessionHarness(options = {}) {
  const ownId = String(options.ownId || "1");
  const clock = { now: options.start || 1_000_000 };
  let timerId = 0;
  const timers = new Map();
  function setTimeoutFn(fn, delay) {
    const id = ++timerId;
    timers.set(id, { at: clock.now + Math.max(0, Number(delay) || 0), fn });
    return id;
  }
  function clearTimeoutFn(id) {
    timers.delete(id);
  }
  function advance(ms) {
    const target = clock.now + ms;
    let guard = 0;
    while (guard < 5000) {
      guard += 1;
      const due = [...timers.entries()]
        .filter(([, timer]) => timer.at <= target)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      const [id, timer] = due;
      timers.delete(id);
      clock.now = timer.at;
      timer.fn();
    }
    clock.now = target;
  }

  const records = new Map();
  for (const record of options.records || []) {
    records.set(String(record.memberNumber), plain(record));
  }
  const journal = [];
  const acknowledged = new Set();
  const store = {
    memberNumber: ownId,
    getAllRecords: () => [...records.values()].map(plain),
    getRelationshipRecord: () => plain(records.get(ownId)),
    getPeerRecord: id => plain(records.get(String(id)) || null),
    saveWorldRecords(own, peers) {
      records.set(String(own.memberNumber), plain(own));
      for (const peer of peers) records.set(String(peer.memberNumber), plain(peer));
      return true;
    },
    appendJournal(entry) {
      if (!journal.some(item => item.id === entry.id) && !acknowledged.has(entry.id)) {
        journal.push(plain(entry));
      }
      return true;
    },
    ackJournal(ids) {
      const remove = new Set((Array.isArray(ids) ? ids : [ids]).map(String));
      let removed = false;
      for (let i = journal.length - 1; i >= 0; i -= 1) {
        if (remove.has(journal[i].id)) {
          acknowledged.add(journal[i].id);
          journal.splice(i, 1);
          removed = true;
        }
      }
      return removed;
    },
    getJournal: () => plain(journal),
    getJournalHealth: () => ({ count: journal.length, softLimit: 80, healthy: journal.length <= 80 }),
    clearControlsForPeer: () => ({ imposed: [], requested: [] })
  };

  let handler = null;
  const sent = [];
  const transport = {
    subscribe(fn) {
      handler = fn;
      return () => { if (handler === fn) handler = null; };
    },
    sendRoom(packet, target) {
      sent.push({ channel: "room", target: String(target), packet: plain(packet) });
      return true;
    },
    sendBeep(packet, target) {
      sent.push({ channel: "beep", target: String(target), packet: plain(packet) });
      return true;
    },
    close() {}
  };

  const windowListeners = new Map();
  const documentListeners = new Map();
  function addListener(map, type, fn) {
    const list = map.get(type) || [];
    list.push(fn);
    map.set(type, list);
  }
  function removeListener(map, type, fn) {
    const list = map.get(type);
    if (list) map.set(type, list.filter(item => item !== fn));
  }
  function emitListeners(map, type) {
    for (const fn of [...(map.get(type) || [])]) fn({ type });
  }
  const document = {
    hidden: options.hidden === true,
    addEventListener(type, fn) { addListener(documentListeners, type, fn); },
    removeEventListener(type, fn) { removeListener(documentListeners, type, fn); }
  };

  const controlCalls = [];
  const puppeteer = options.puppeteer || {
    setControlsRestricted(value) {
      controlCalls.push(value === true);
      return true;
    }
  };
  if (!options.puppeteer) puppeteer.controlCalls = controlCalls;

  const roomCharacters = [];
  const window = {
    console,
    Player: { MemberNumber: Number(ownId) },
    PuppetBondEngine: Bond,
    PuppetClientStorage: {},
    PuppetClientTransport: {},
    PuppetClientPuppeteer: puppeteer,
    document,
    addEventListener(type, fn) { addListener(windowListeners, type, fn); },
    removeEventListener(type, fn) { removeListener(windowListeners, type, fn); }
  };
  Object.defineProperty(window, "ChatRoomCharacter", {
    enumerable: true,
    configurable: true,
    get() { return roomCharacters; },
    set(value) { roomCharacters.length = 0; if (Array.isArray(value)) roomCharacters.push(...value); }
  });
  const context = vm.createContext({
    window,
    console,
    setTimeout: setTimeoutFn,
    clearTimeout: clearTimeoutFn,
    Date: { now: () => clock.now },
    Math
  });
  vm.runInContext(sessionSource, context, { filename: "Core/Session.js" });

  const session = window.PuppetClientSession.create({
    memberNumber: ownId,
    store,
    transport,
    now: () => clock.now,
    setTimeout: setTimeoutFn,
    clearTimeout: clearTimeoutFn
  });

  function deliver(sender, packet) {
    if (typeof handler !== "function") return;
    const body = {
      protocol: "PUPPET/1",
      version: Bond.VERSION,
      ...packet
    };
    if (body.to == null) body.to = ownId;
    handler({ sender: String(sender), packet: plain(body) });
  }

  function verifyPeer(sender, record) {
    session.reconcile();
    deliver(sender, { kind: "record-response", record: plain(record) });
  }

  return {
    session, window, store, sent, clock, advance, deliver, verifyPeer,
    handler: () => handler,
    journal: () => journal,
    records,
    controlCalls,
    puppeteer,
    emitWindow: type => emitListeners(windowListeners, type),
    emitDocument: type => emitListeners(documentListeners, type)
  };
}

test("emergencyRelease works under an active Safeword block and clears block, permission and unrelated state safely", () => {
  let world = makeBond(Bond.createWorld(["1", "2", "3"]), "1", "2", "sf-block-base", 0);
  world = makeBond(world, "1", "3", "sf-block-unrelated", 100_000);
  world = safewordBlockedState(world, "1", "2", 200_000, "sf-block-audit-op");

  assert.equal(Bond.isSafewordButtonBlocked(world, "2"), true,
    "the consensual block is active before Safeword");
  assert.equal(world.accounts["2"].allowSafewordBlock, true,
    "permission stays ON while the block is active");
  assert.equal(world.accounts["2"].safewordBlock.active, true);
  assert.equal(world.accounts["2"].safewordBlock.by, "1");

  // While blocked, the Puppet cannot revoke the permission through normal engine use.
  const locked = Bond.setSafewordBlockPermission(world, "2", false, 200_001);
  assert.equal(locked.ok, false, "permission toggle is locked while Safeword is blocked");
  assert.equal(locked.code, "SAFEWORD_BLOCK_ACTIVE");
  assert.equal(world.accounts["2"].allowSafewordBlock, true);
  assert.equal(world.accounts["2"].safewordBlock.active, true);

  // The underlying emergency release must still execute immediately.
  const emergency = Bond.emergencyRelease(world, "2", 200_002);
  assert.equal(emergency.ok, true, emergency.code + ": " + emergency.message);
  assert.equal(emergency.emergency, true);
  assert.equal(emergency.state.accounts["2"].parent, null,
    "Safeword releases the Puppet regardless of the active block");
  assert.equal(Bond.activeBond(emergency.state, "1", "2"), false);
  assert.equal(Bond.activeBond(emergency.state, "1", "3"), true,
    "Safeword preserves unrelated tethers");
  assert.equal(emergency.state.accounts["2"].safewordBlock, null,
    "Safeword clears the active Safeword block");
  assert.equal(emergency.state.accounts["2"].allowSafewordBlock, false,
    "Safeword clears the tether permission");
  assert.ok(emergency.state.accounts["2"].safewordBlockPermissionRevision >= 1,
    "bond removal advances the permission revision so old grants cannot revive");
  assert.ok(emergency.state.accounts["2"].safewordBlockRevision >= 1,
    "bond removal advances the block revision so old commands cannot revive");
  assert.equal(emergency.state.accounts["2"].lastSafewordBlockOperationId, null);
  assert.equal(Bond.isSafewordButtonBlocked(emergency.state, "2"), false);

  // Delayed activation from the old tether cannot restore the block.
  const oldRecord = world.accounts["2"];
  const delayed = Bond.receive(emergency.state, { sender: "1" }, {
    version: Bond.VERSION,
    kind: "safeword-block",
    puppet: "2",
    enabled: true,
    operationId: "sf-delayed-after-release",
    permissionRevision: oldRecord.safewordBlockPermissionRevision,
    baseRevision: oldRecord.safewordBlockRevision,
    bondId: oldRecord.parent.bondId
  }, 200_003);
  assert.equal(delayed.ok, false, "old block command is rejected after Safeword");
  assert.equal(delayed.state.accounts["2"].safewordBlock, null);
});

test("local Safeword block cleanup releases the block but keeps permission for the same tether", () => {
  let world = makeBond(Bond.createWorld(["1", "2"]), "1", "2", "sf-local-clear", 0);
  world = safewordBlockedState(world, "1", "2", 10_000, "sf-local-op");
  const revisionBefore = world.accounts["2"].safewordBlockRevision;

  const cleared = Bond.releaseSafewordBlockLocal(world, "2", 10_001);
  assert.equal(cleared.ok, true, cleared.code + ": " + cleared.message);
  assert.equal(cleared.released, true);
  assert.equal(cleared.state.accounts["2"].safewordBlock, null);
  assert.equal(cleared.state.accounts["2"].allowSafewordBlock, true,
    "local reconnect-style cleanup keeps the permission for the same tether");
  assert.equal(cleared.state.accounts["2"].safewordBlockPermissionRevision, 1);
  assert.equal(cleared.state.accounts["2"].safewordBlockRevision, revisionBefore + 1);
  assert.equal(Bond.isSafewordButtonBlocked(cleared.state, "2"), false);
});

test("Session Safeword action still releases immediately under an active block and clears pending state", () => {
  let world = makeBond(Bond.createWorld(["1", "2", "3"]), "1", "2", "sf-session-block", 0);
  // Permission is persisted; startup releases any persisted active block, so
  // establish the active block through the live authenticated request path.
  world = must(Bond.setSafewordBlockPermission(world, "2", true, 10_000));
  const env = createSessionHarness({
    ownId: "2",
    records: [Bond.snapshot(world, "1"), Bond.snapshot(world, "2"), Bond.snapshot(world, "3")],
    start: 1_000_000
  });
  try {
    env.verifyPeer("1", Bond.snapshot(world, "1"));
    const beforeBlock = env.session.getLocalRecord();
    env.deliver("1", {
      kind: "safeword-block", puppet: "2", enabled: true,
      operationId: "sf-session-op",
      permissionRevision: beforeBlock.safewordBlockPermissionRevision,
      baseRevision: beforeBlock.safewordBlockRevision,
      bondId: beforeBlock.parent.bondId
    });
    assert.equal(env.session.getLocalRecord().safewordBlock?.active, true);
    assert.equal(env.session.getUiSnapshot().safewordBlockActive, true);
    assert.equal(env.session.getUiSnapshot().safewordBlockPermission, true);

    // Forged packet from a third party and from the Puppeteer are both ignored.
    env.deliver("3", { kind: "safeword", messageId: "sf-forged-stranger" });
    env.deliver("1", { kind: "safeword", messageId: "sf-forged-puppeteer" });
    assert.equal(env.session.getLocalRecord().parent.memberNumber, "1",
      "forged Safeword packets never release the tether or clear the block");
    assert.equal(env.session.getLocalRecord().safewordBlock?.active, true);
    assert.equal(env.journal().some(entry => entry.kind === "safeword"), false);

    // The Puppet's own Safeword action is not gated by the consensual block.
    const sentBefore = env.sent.length;
    const result = env.session.handleAction({ type: "safeword" });
    assert.equal(result && result.ok, true, result && (result.message || result.code));
    const local = env.session.getLocalRecord();
    assert.equal(local.parent, null, "Safeword releases the tether immediately");
    assert.equal(local.safewordBlock, null, "active block cleared locally");
    assert.equal(local.allowSafewordBlock, false, "tether permission cleared");
    assert.equal(local.lastSafewordBlockOperationId, null);
    const snapshot = env.session.getUiSnapshot();
    assert.equal(snapshot.safewordBlockActive, false);
    assert.equal(snapshot.safewordBlockPermission, false);
    assert.notEqual(snapshot.safewordBlockState, "block-active");
    assert.notEqual(snapshot.safewordBlockState, "block-pending");
    assert.ok(env.sent.slice(sentBefore).some(item => item.target === "1" &&
      item.packet.kind === "safeword"), "Puppeteer is notified with the Safeword packet");
    assert.ok(env.journal().some(entry => entry.kind === "safeword" && String(entry.peer) === "1"),
      "Safeword remains journaled");
  } finally {
    env.session.stop();
  }
});

test("Session Safeword still releases locally when storage and journal writes fail under an active block", () => {
  let world = makeBond(Bond.createWorld(["1", "2"]), "1", "2", "sf-session-failure", 0);
  world = must(Bond.setSafewordBlockPermission(world, "2", true, 10_000));
  const env = createSessionHarness({
    ownId: "2",
    records: [Bond.snapshot(world, "1"), Bond.snapshot(world, "2")],
    start: 1_000_000
  });
  try {
    env.verifyPeer("1", Bond.snapshot(world, "1"));
    const beforeBlock = env.session.getLocalRecord();
    env.deliver("1", {
      kind: "safeword-block", puppet: "2", enabled: true,
      operationId: "sf-session-failure-op",
      permissionRevision: beforeBlock.safewordBlockPermissionRevision,
      baseRevision: beforeBlock.safewordBlockRevision,
      bondId: beforeBlock.parent.bondId
    });
    assert.equal(env.session.getLocalRecord().safewordBlock?.active, true);
    env.store.saveWorldRecords = () => { throw new Error("simulated storage failure"); };
    env.store.appendJournal = () => { throw new Error("simulated journal failure"); };
    const sentBefore = env.sent.length;
    const result = env.session.handleAction({ type: "safeword" });
    assert.equal(result && result.ok, true, result && (result.message || result.code));
    const local = env.session.getLocalRecord();
    assert.equal(local.parent, null, "tether is released in memory despite persistence failure");
    assert.equal(local.safewordBlock, null, "block is cleared in memory despite persistence failure");
    assert.equal(local.allowSafewordBlock, false);
    assert.equal(env.session.getUiSnapshot().safewordBlockActive, false);
    assert.ok(env.sent.slice(sentBefore).some(item => item.target === "1" &&
      item.packet.kind === "safeword"), "direct notification is attempted when journaling fails");
  } finally {
    env.session.stop();
  }
});

test("reload/reconnect clears an active Safeword block locally, keeps permission, and rejects stale activation", () => {
  let world = makeBond(Bond.createWorld(["1", "2"]), "1", "2", "sf-reload", 0);
  world = safewordBlockedState(world, "1", "2", 10_000, "sf-reload-active");
  const oldPuppetRecord = plain(world.accounts["2"]);
  const oldPuppeteerRecord = plain(world.accounts["1"]);
  const delayedPacket = {
    kind: "safeword-block",
    puppet: "2",
    enabled: true,
    operationId: "sf-reload-delayed",
    permissionRevision: oldPuppetRecord.safewordBlockPermissionRevision,
    baseRevision: oldPuppetRecord.safewordBlockRevision,
    bondId: oldPuppetRecord.parent.bondId
  };

  // Reload Puppet with the previously persisted active block.
  const env = createSessionHarness({
    ownId: "2",
    records: [oldPuppeteerRecord, oldPuppetRecord],
    start: 2_000_000
  });
  try {
    const local = env.session.getLocalRecord();
    assert.equal(local.safewordBlock, null,
      "reload never silently restores an active Safeword block");
    assert.equal(local.allowSafewordBlock, true,
      "permission persists for the same authenticated tether");
    assert.equal(local.safewordBlockRevision, oldPuppetRecord.safewordBlockRevision + 1);
    assert.equal(env.session.getUiSnapshot().safewordBlockActive, false);
    assert.equal(env.session.getUiSnapshot().safewordBlockState, "disconnected",
      "state waits for authenticated peer verification after reload");

    env.verifyPeer("1", Bond.snapshot(world, "1"));
    assert.equal(env.session.getUiSnapshot().safewordBlockState, "permission-enabled");
    const acksBefore = env.sent.filter(item =>
      String(item.target) === "1" && item.packet.kind === "safeword-block-ack" &&
      item.packet.accepted === true).length;
    env.deliver("1", delayedPacket);
    assert.equal(env.session.getUiSnapshot().safewordBlockActive, false,
      "a delayed pre-reload activation cannot re-enable the block");
    assert.equal(env.session.getLocalRecord().safewordBlock, null);
    assert.equal(env.sent.filter(item =>
      String(item.target) === "1" && item.packet.kind === "safeword-block-ack" &&
      item.packet.accepted === true).length, acksBefore,
      "stale activation is not positively acknowledged");
  } finally {
    env.session.stop();
  }
});
