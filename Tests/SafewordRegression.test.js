"use strict";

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

function grantPermission(world, puppet, now = 10_000) {
  return must(Bond.setControlRestrictionPermission(world, puppet, true, now));
}

function activateRestriction(world, puppeteer, puppet, now, operationId) {
  const record = world.accounts[puppet];
  const bondId = record.parent.bondId;
  return must(Bond.setControlRestriction(
    world,
    puppeteer,
    puppet,
    true,
    now,
    operationId,
    record.restrictionPermissionRevision,
    record.restrictionRevision,
    bondId
  ));
}

function restrictionPacket(world, puppeteer, puppet, enabled, operationId) {
  const record = world.accounts[puppet];
  return {
    kind: "control-restriction",
    puppet,
    enabled,
    operationId,
    permissionRevision: record.restrictionPermissionRevision,
    baseRevision: record.restrictionRevision,
    bondId: record.parent ? record.parent.bondId : null
  };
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
    while (true) {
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

test("Safeword is immediate with permission OFF, permission ON and active restriction", () => {
  // Permission OFF, with a Dom Client block and an unrelated Puppet.
  let base = makeBond(Bond.createWorld(["1", "2", "3"]), "1", "2", "sf-perm-off", 0);
  base = makeBond(base, "1", "3", "sf-unrelated", 100_000);
  base = must(Bond.setDomBlock(base, "1", "2", true, 200_000));
  const offResult = Bond.emergencyRelease(base, "2", 300_000);
  assert.equal(offResult.ok, true, offResult.code + ": " + offResult.message);
  assert.equal(offResult.state.accounts["2"].parent, null);
  assert.equal(Bond.activeBond(offResult.state, "1", "2"), false);
  assert.equal(Bond.activeBond(offResult.state, "1", "3"), true, "unrelated tether is kept");
  assert.equal(offResult.state.accounts["2"].domBlocked, null, "Dom block is cleared");
  assert.equal(offResult.state.accounts["2"].controlRestriction, null);
  assert.equal(offResult.state.accounts["2"].allowControlRestriction, false);

  // Permission ON but no active restriction.
  let allowed = makeBond(Bond.createWorld(["1", "2"]), "1", "2", "sf-perm-on", 0);
  allowed = grantPermission(allowed, "2", 10_000);
  assert.equal(allowed.accounts["2"].allowControlRestriction, true);
  const onResult = Bond.emergencyRelease(allowed, "2", 20_000);
  assert.equal(onResult.ok, true, onResult.code + ": " + onResult.message);
  assert.equal(onResult.state.accounts["2"].parent, null);
  assert.equal(onResult.state.accounts["2"].allowControlRestriction, false);
  assert.equal(onResult.state.accounts["2"].controlRestriction, null);

  // Permission ON and restrictions actively enforced.
  let active = makeBond(Bond.createWorld(["1", "2"]), "1", "2", "sf-active", 0);
  active = grantPermission(active, "2", 10_000);
  active = activateRestriction(active, "1", "2", 10_001, "sf-active-op");
  assert.equal(Bond.isControlRestricted(active, "2"), true);
  const activeResult = Bond.emergencyRelease(active, "2", 10_002);
  assert.equal(activeResult.ok, true, activeResult.code + ": " + activeResult.message);
  assert.equal(activeResult.state.accounts["2"].parent, null);
  assert.equal(activeResult.state.accounts["2"].controlRestriction, null);
  assert.equal(activeResult.state.accounts["2"].allowControlRestriction, false);
  assert.equal(Bond.isControlRestricted(activeResult.state, "2"), false);
});

test("Safeword cancels a pending control transfer and clears active restrictions", () => {
  let world = makeBond(Bond.createWorld(["1", "2"]), "1", "2", "sf-transfer-base", 0);
  world = grantPermission(world, "2", 10_000);
  world = activateRestriction(world, "1", "2", 10_001, "sf-transfer-op");
  world = must(Bond.requestSwap(world, "1", "2", 100_000, "sf-transfer-tx", 97_000));
  assert.equal(world.transactions["sf-transfer-tx"].phase, "requested");
  assert.equal(Bond.isControlRestricted(world, "2"), true);

  const result = Bond.emergencyRelease(world, "2", 100_001);
  assert.equal(result.ok, true, result.code + ": " + result.message);
  assert.equal(result.state.accounts["2"].parent, null);
  assert.equal(result.state.accounts["1"].children.length, 0);
  assert.equal(Bond.activeBond(result.state, "1", "2"), false);
  assert.equal(result.state.transactions["sf-transfer-tx"].phase, "cancelled");
  assert.equal(result.state.transactions["sf-transfer-tx"].cancelReason, "SAFEWORD");
  assert.equal(result.state.accounts["2"].controlRestriction, null);
  assert.equal(result.state.accounts["2"].allowControlRestriction, false);
  assert.equal(Bond.prepareTransaction(result.state, "1", "sf-transfer-tx", 100_002).ok, false,
    "a cancelled transfer cannot continue after Safeword");
});

test("a delayed restriction request after Safeword cannot reactivate restrictions", () => {
  let world = makeBond(Bond.createWorld(["1", "2"]), "1", "2", "sf-stale-base", 0);
  world = grantPermission(world, "2", 10_000);
  world = activateRestriction(world, "1", "2", 10_001, "sf-stale-op");
  const oldRecord = world.accounts["2"];
  const oldPacket = restrictionPacket(world, "1", "2", true, "sf-late-op");
  const oldPermissionRevision = oldRecord.restrictionPermissionRevision;
  const oldBaseRevision = oldRecord.restrictionRevision;
  const oldBondId = oldRecord.parent.bondId;

  const afterSafeword = must(Bond.emergencyRelease(world, "2", 20_000));

  const delayedEngine = Bond.setControlRestriction(
    afterSafeword,
    "1",
    "2",
    true,
    20_001,
    "sf-late-op",
    oldPermissionRevision,
    oldBaseRevision,
    oldBondId
  );
  assert.equal(delayedEngine.ok, false, "old restriction command is rejected after Safeword");
  assert.equal(afterSafeword.accounts["2"].controlRestriction, null,
    "rejected delayed command leaves no restriction state");

  const delayedPacket = Bond.receive(afterSafeword, { sender: "1" }, {
    version: Bond.VERSION,
    kind: "control-restriction",
    ...oldPacket
  }, 20_002);
  assert.equal(delayedPacket.ok, false, "old packet is rejected after Safeword");
  assert.equal(delayedPacket.state.accounts["2"].controlRestriction, null);

  // A newly established tether starts with permission OFF and a new bond ID.
  let fresh = makeBond(afterSafeword, "1", "2", "sf-rebond", 30_000);
  assert.equal(fresh.accounts["2"].allowControlRestriction, false,
    "fresh tether requires a new explicit grant");
  assert.equal(fresh.accounts["2"].controlRestriction, null);
  const oldBondAttempt = Bond.setControlRestriction(
    fresh,
    "1",
    "2",
    true,
    40_000,
    "sf-late-op",
    oldPermissionRevision,
    fresh.accounts["2"].restrictionRevision,
    oldBondId
  );
  assert.equal(oldBondAttempt.ok, false, "old tether session cannot activate after re-tether");
  assert.equal(oldBondAttempt.state.accounts["2"].controlRestriction, null);

  fresh = grantPermission(fresh, "2", 40_001);
  fresh = activateRestriction(fresh, "1", "2", 40_002, "sf-new-op");
  assert.equal(Bond.isControlRestricted(fresh, "2"), true);
});

test("Session Safeword with permission OFF releases immediately and notifies the Puppeteer", () => {
  let world = makeBond(Bond.createWorld(["1", "2", "3"]), "1", "2", "sf-session-off", 0);
  const env = createSessionHarness({
    ownId: "2",
    records: [Bond.snapshot(world, "1"), Bond.snapshot(world, "2"), Bond.snapshot(world, "3")],
    start: 1_000_000
  });
  try {
    assert.equal(env.session.getLocalRecord().parent.memberNumber, "1");
    const before = env.sent.length;
    const result = env.session.handleAction({ type: "safeword" });
    assert.equal(result.ok, true, String(result.message || result.code || ""));
    const local = env.session.getLocalRecord();
    assert.equal(local.parent, null);
    assert.equal(local.controlRestriction, null);
    assert.equal(local.allowControlRestriction, false);
    assert.equal(env.puppeteer.controlCalls.at(-1), false, "ordinary controls are restored");
    const fresh = env.sent.slice(before);
    assert.ok(fresh.some(item => item.target === "1" && item.packet.kind === "safeword"),
      "Puppeteer is notified with the existing safeword packet");
    assert.ok(env.journal().some(entry => entry.kind === "safeword" && String(entry.peer) === "1"),
      "Safeword is durable in the journal");
    const snapshot = env.session.getUiSnapshot();
    assert.equal(snapshot.restrictionPermission, false);
    assert.equal(snapshot.restrictionActive, false);
    assert.notEqual(snapshot.restrictionState, "permission-pending");
  } finally {
    env.session.stop();
  }
});

test("Session Safeword while restrictions are active clears local enforcement and rejects stale commands", () => {
  let world = makeBond(Bond.createWorld(["1", "2"]), "1", "2", "sf-session-active", 0);
  world = grantPermission(world, "2", 10_000);
  const env = createSessionHarness({
    ownId: "2",
    records: [Bond.snapshot(world, "1"), Bond.snapshot(world, "2")],
    start: 1_000_000
  });
  try {
    env.verifyPeer("1", Bond.snapshot(world, "1"));
    const packet = restrictionPacket(world, "1", "2", true, "sf-session-op");
    env.deliver("1", packet);
    const activeLocal = env.session.getLocalRecord();
    assert.equal(activeLocal.controlRestriction && activeLocal.controlRestriction.active, true,
      "restriction is applied after the authenticated Puppeteer request");
    assert.equal(env.puppeteer.controlCalls.at(-1), true,
      "Puppet runtime enforcement is applied");
    const ack = env.sent.filter(item =>
      String(item.target) === "1" && item.packet.kind === "control-restriction-ack"
    ).at(-1);
    assert.ok(ack, "Puppet acknowledges the applied restriction");
    assert.equal(ack.packet.accepted, true);
    assert.equal(ack.packet.operationId, "sf-session-op");

    const before = env.sent.length;
    const result = env.session.handleAction({ type: "safeword" });
    assert.equal(result.ok, true, String(result.message || result.code || ""));
    const local = env.session.getLocalRecord();
    assert.equal(local.parent, null);
    assert.equal(local.controlRestriction, null);
    assert.equal(local.allowControlRestriction, false);
    assert.equal(env.puppeteer.controlCalls.at(-1), false,
      "ordinary controls are restored immediately");
    const fresh = env.sent.slice(before);
    assert.ok(fresh.some(item => String(item.target) === "1" && item.packet.kind === "safeword"),
      "Puppeteer receives the Safeword notification");
    assert.ok(env.journal().some(entry => entry.kind === "safeword" && String(entry.peer) === "1"));

    const callsBeforeStale = env.puppeteer.controlCalls.length;
    env.deliver("1", { ...packet, operationId: "sf-stale-after", messageId: "stale-1" });
    env.advance(60_000);
    const afterStale = env.session.getLocalRecord();
    assert.equal(afterStale.parent, null);
    assert.equal(afterStale.controlRestriction, null);
    assert.equal(env.puppeteer.controlCalls.slice(callsBeforeStale).includes(true), false,
      "a delayed restriction command cannot re-apply enforcement after Safeword");
  } finally {
    env.session.stop();
  }
});

test("Session Safeword while permission is pending clears the pending handshake", () => {
  let world = makeBond(Bond.createWorld(["1", "2"]), "1", "2", "sf-session-pending", 0);
  const env = createSessionHarness({
    ownId: "2",
    records: [Bond.snapshot(world, "1"), Bond.snapshot(world, "2")],
    start: 1_000_000
  });
  try {
    const granted = env.session.handleAction({ type: "restrictionPermission", enabled: true });
    assert.equal(granted.ok, true, String(granted.message || granted.code || ""));
    assert.equal(env.session.getLocalRecord().allowControlRestriction, true);
    const permissionPacket = env.sent.filter(item =>
      String(item.target) === "1" && item.packet.kind === "control-permission"
    ).at(-1);
    assert.ok(permissionPacket, "Puppet sends the explicit permission notification");

    const result = env.session.handleAction({ type: "safeword" });
    assert.equal(result.ok, true, String(result.message || result.code || ""));
    const local = env.session.getLocalRecord();
    assert.equal(local.parent, null);
    assert.equal(local.allowControlRestriction, false);
    assert.equal(local.controlRestriction, null);
    assert.equal(env.puppeteer.controlCalls.at(-1), false);
    assert.ok(env.sent.slice().some(item => String(item.target) === "1" && item.packet.kind === "safeword"));

    // A late permission acknowledgement cannot revive the old tether or permission.
    env.deliver("1", {
      kind: "control-permission-ack",
      puppet: "2",
      enabled: true,
      permissionRevision: permissionPacket.packet.permissionRevision,
      bondId: permissionPacket.packet.bondId,
      operationId: permissionPacket.packet.operationId,
      messageId: "late-perm-ack"
    });
    env.advance(60_000);
    assert.equal(env.session.getLocalRecord().parent, null);
    assert.equal(env.session.getLocalRecord().allowControlRestriction, false);
    assert.notEqual(env.session.getUiSnapshot().restrictionState, "permission-pending");
  } finally {
    env.session.stop();
  }
});

test("Safeword clears a pending or releasing restriction request on the Puppeteer", () => {
  // Pending activation on the Puppeteer side.
  let world = makeBond(Bond.createWorld(["1", "2"]), "1", "2", "sf-puppeteer-pending", 0);
  world = grantPermission(world, "2", 10_000);
  const env = createSessionHarness({
    ownId: "1",
    records: [Bond.snapshot(world, "1"), Bond.snapshot(world, "2")],
    start: 1_000_000
  });
  try {
    env.verifyPeer("2", Bond.snapshot(world, "2"));
    assert.equal(env.session.isVerifiedPuppet("2"), true);
    const pending = env.session.handleAction({
      type: "restrictPuppetControls", puppetMemberNumber: 2, enabled: true
    });
    assert.equal(pending.ok, true, String(pending.message || pending.code || ""));
    const request = env.sent.filter(item =>
      String(item.target) === "2" && item.packet.kind === "control-restriction"
    ).at(-1);
    assert.ok(request, "Puppeteer sends a confirmed restriction request");
    assert.equal(request.packet.enabled, true);

    // Puppet uses Safeword before the request is confirmed.
    env.deliver("2", { kind: "safeword", eventId: "sf-puppet-event-1", messageId: "sf-1" });
    assert.equal(env.session.getLocalRecord().children.length, 0, "Safeword releases the tether");
    assert.equal(Bond.activeBond(env.session.getWorld(), "1", "2"), false);

    // A delayed positive acknowledgement from the old tether cannot activate anything.
    env.deliver("2", {
      kind: "control-restriction-ack",
      puppet: "2",
      operationId: request.packet.operationId,
      enabled: true,
      accepted: true,
      bondId: request.packet.bondId,
      restrictionRevision: request.packet.baseRevision + 1,
      permissionRevision: request.packet.permissionRevision,
      record: Bond.snapshot(world, "2"),
      messageId: "late-ack-1"
    });
    env.advance(60_000);
    const local = env.session.getLocalRecord();
    assert.equal(local.children.length, 0, "delayed ack cannot restore the tether");
    const peerState = env.session.getUiSnapshot().restrictionPeers?.["2"];
    assert.notEqual(peerState && peerState.state, "restriction-active");
    assert.notEqual(peerState && peerState.pending, true);
  } finally {
    env.session.stop();
  }

  // Pending release ("releasing") on the Puppeteer side.
  let activeWorld = makeBond(Bond.createWorld(["1", "2"]), "1", "2", "sf-puppeteer-releasing", 0);
  activeWorld = grantPermission(activeWorld, "2", 10_000);
  activeWorld = activateRestriction(activeWorld, "1", "2", 10_001, "sf-active-op");
  const releaseEnv = createSessionHarness({
    ownId: "1",
    records: [Bond.snapshot(activeWorld, "1"), Bond.snapshot(activeWorld, "2")],
    start: 1_000_000
  });
  try {
    releaseEnv.verifyPeer("2", Bond.snapshot(activeWorld, "2"));
    const releasing = releaseEnv.session.handleAction({
      type: "restrictPuppetControls", puppetMemberNumber: 2, enabled: false
    });
    assert.equal(releasing.ok, true, String(releasing.message || releasing.code || ""));
    const request = releaseEnv.sent.filter(item =>
      String(item.target) === "2" && item.packet.kind === "control-restriction"
    ).at(-1);
    assert.ok(request);
    assert.equal(request.packet.enabled, false);

    releaseEnv.deliver("2", { kind: "safeword", eventId: "sf-puppet-event-2", messageId: "sf-2" });
    assert.equal(releaseEnv.session.getLocalRecord().children.length, 0);
    releaseEnv.deliver("2", {
      kind: "control-restriction-ack",
      puppet: "2",
      operationId: request.packet.operationId,
      enabled: false,
      accepted: true,
      bondId: request.packet.bondId,
      restrictionRevision: request.packet.baseRevision + 1,
      permissionRevision: request.packet.permissionRevision,
      record: Bond.snapshot(activeWorld, "2"),
      messageId: "late-ack-2"
    });
    releaseEnv.advance(60_000);
    assert.equal(releaseEnv.session.getLocalRecord().children.length, 0);
    assert.notEqual(releaseEnv.session.getUiSnapshot().restrictionPeers?.["2"]?.pending, true);
  } finally {
    releaseEnv.session.stop();
  }
});

test("Session Safeword works while offline or reconnecting and restrictions do not silently return", () => {
  let world = makeBond(Bond.createWorld(["1", "2"]), "1", "2", "sf-session-offline", 0);
  world = grantPermission(world, "2", 10_000);
  const env = createSessionHarness({
    ownId: "2",
    records: [Bond.snapshot(world, "1"), Bond.snapshot(world, "2")],
    start: 1_000_000
  });
  try {
    env.verifyPeer("1", Bond.snapshot(world, "1"));
    const packet = restrictionPacket(world, "1", "2", true, "sf-offline-op");
    env.deliver("1", packet);
    assert.equal(env.session.getLocalRecord().controlRestriction?.active, true);
    assert.equal(env.puppeteer.controlCalls.at(-1), true);
    const revisionBeforeOffline = env.session.getLocalRecord().restrictionRevision;

    env.emitWindow("offline");
    assert.equal(env.session.getLocalRecord().controlRestriction, null,
      "disconnecting releases active restrictions locally");
    assert.equal(env.puppeteer.controlCalls.at(-1), false,
      "ordinary controls are restored on disconnect");

    env.emitWindow("online");
    // A delayed activation with the old revision cannot silently restore the restriction.
    env.deliver("1", {
      ...packet,
      operationId: "sf-reconnect-stale",
      baseRevision: revisionBeforeOffline - 1,
      messageId: "reconnect-stale-1"
    });
    env.advance(60_000);
    assert.equal(env.session.getLocalRecord().controlRestriction, null,
      "reconnect does not silently reactivate restrictions");

    const result = env.session.handleAction({ type: "safeword" });
    assert.equal(result.ok, true, String(result.message || result.code || ""));
    assert.equal(env.session.getLocalRecord().parent, null);
    assert.equal(env.session.getLocalRecord().allowControlRestriction, false);
    assert.equal(env.puppeteer.controlCalls.at(-1), false);
    assert.ok(env.sent.some(item => String(item.target) === "1" && item.packet.kind === "safeword"));
  } finally {
    env.session.stop();
  }
});

test("forged Safeword packets are rejected and do not release the tether", () => {
  let world = makeBond(Bond.createWorld(["1", "2", "3"]), "1", "2", "sf-forged", 0);
  world = grantPermission(world, "2", 10_000);
  world = activateRestriction(world, "1", "2", 10_001, "sf-forged-op");

  const engineFromStranger = Bond.receive(world, { sender: "3" }, {
    version: Bond.VERSION, kind: "safeword"
  }, 20_000);
  assert.equal(engineFromStranger.ok, false, "a stranger cannot use Safeword for another account");
  assert.equal(Bond.activeBond(engineFromStranger.state, "1", "2"), true);
  assert.equal(Bond.isControlRestricted(engineFromStranger.state, "2"), true);

  const engineFromPuppeteer = Bond.receive(world, { sender: "1" }, {
    version: Bond.VERSION, kind: "safeword"
  }, 20_001);
  assert.equal(engineFromPuppeteer.ok, false, "a Puppeteer cannot fire another player's Safeword");
  assert.equal(Bond.activeBond(engineFromPuppeteer.state, "1", "2"), true);

  // Session-level: activate restriction after startup, then send forged packets.
  let sessionWorld = makeBond(Bond.createWorld(["1", "2", "3"]), "1", "2", "sf-forged-session", 0);
  sessionWorld = grantPermission(sessionWorld, "2", 10_000);
  const env = createSessionHarness({
    ownId: "2",
    records: [Bond.snapshot(sessionWorld, "1"), Bond.snapshot(sessionWorld, "2"), Bond.snapshot(sessionWorld, "3")],
    start: 1_000_000
  });
  try {
    env.verifyPeer("1", Bond.snapshot(sessionWorld, "1"));
    env.deliver("1", restrictionPacket(sessionWorld, "1", "2", true, "sf-forged-session-op"));
    assert.equal(env.session.getLocalRecord().controlRestriction?.active, true);
    assert.equal(env.puppeteer.controlCalls.at(-1), true);

    env.deliver("3", { kind: "safeword", messageId: "forged-3" });
    env.deliver("1", { kind: "safeword", messageId: "forged-1" });
    const stillBonded = env.session.getLocalRecord();
    assert.equal(stillBonded.parent.memberNumber, "1");
    assert.equal(stillBonded.controlRestriction?.active, true);
    assert.equal(env.puppeteer.controlCalls.at(-1), true);
    assert.equal(env.journal().some(entry => entry.kind === "safeword"), false,
      "forged packets do not create a Safeword journal event");

    const own = env.session.handleAction({ type: "safeword" });
    assert.equal(own.ok, true, String(own.message || own.code || ""));
    assert.equal(env.session.getLocalRecord().parent, null);
  } finally {
    env.session.stop();
  }
});

test("Safeword cleanup is local-first and independent of storage and journal write failures", () => {
  let world = makeBond(Bond.createWorld(["1", "2"]), "1", "2", "sf-storage-failure", 0);
  world = grantPermission(world, "2", 10_000);
  const env = createSessionHarness({
    ownId: "2",
    records: [Bond.snapshot(world, "1"), Bond.snapshot(world, "2")],
    start: 1_000_000
  });
  try {
    env.verifyPeer("1", Bond.snapshot(world, "1"));
    env.deliver("1", restrictionPacket(world, "1", "2", true, "sf-storage-op"));
    assert.equal(env.session.getLocalRecord().controlRestriction?.active, true);
    assert.equal(env.puppeteer.controlCalls.at(-1), true);

    env.store.saveWorldRecords = () => { throw new Error("simulated storage failure"); };
    env.store.appendJournal = () => { throw new Error("simulated journal failure"); };
    const sentBefore = env.sent.length;
    const result = env.session.handleAction({ type: "safeword" });
    assert.equal(result.ok, true, String(result.message || result.code || ""));
    assert.equal(result.message, undefined, "safeword is handled without waiting for storage or approval");
    const record = env.session.getLocalRecord();
    assert.equal(record.parent, null, "tether is released in memory despite persistence failure");
    assert.equal(record.controlRestriction, null, "restriction is cleared in memory");
    assert.equal(record.allowControlRestriction, false);
    assert.equal(env.session.getUiSnapshot().restrictionState, "disconnected");
    assert.equal(env.puppeteer.controlCalls.at(-1), false,
      "ordinary controls are restored immediately without waiting for storage");
    assert.ok(env.sent.slice(sentBefore).some(item =>
      String(item.target) === "1" && item.packet.kind === "safeword"),
      "Puppeteer notification is attempted directly when journaling fails");
  } finally {
    env.session.stop();
  }
});

test("incoming Safeword clears Puppet restrictions and tether even when persistence fails", () => {
  let world = makeBond(Bond.createWorld(["1", "2"]), "1", "2", "sf-incoming-storage", 0);
  world = grantPermission(world, "2", 10_000);
  world = activateRestriction(world, "1", "2", 10_001, "sf-incoming-storage-op");
  const env = createSessionHarness({
    ownId: "1",
    records: [Bond.snapshot(world, "1"), Bond.snapshot(world, "2")],
    start: 1_000_000
  });
  try {
    env.verifyPeer("2", Bond.snapshot(world, "2"));
    assert.equal(env.session.getUiSnapshot().restrictionPeers["2"].active, true);
    env.store.saveWorldRecords = () => { throw new Error("simulated storage failure"); };
    env.deliver("2", { kind: "safeword", eventId: "sf-incoming-event-1", messageId: "sf-incoming-1" });
    assert.equal(env.session.getLocalRecord().children.length, 0,
      "incoming Safeword releases the tether in memory even if saving fails");
    const peer = env.session.getUiSnapshot().restrictionPeers["2"];
    assert.equal(peer.active, false, "incoming Safeword clears the peer restriction state");
    assert.equal(peer.pending, false);
    assert.equal(env.session.getUiSnapshot().restrictionPeers["2"].state, "disconnected");
  } finally {
    env.session.stop();
  }
});
