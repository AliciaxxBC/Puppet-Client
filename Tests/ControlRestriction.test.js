"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Bond = require("../Core/Bond-Engine.js");

const root = path.resolve(__dirname, "..");
const sessionSource = fs.readFileSync(path.join(root, "Core/Session.js"), "utf8");
const storageSource = fs.readFileSync(path.join(root, "Core/Storage.js"), "utf8");
const activitySource = fs.readFileSync(path.join(root, "Core/Activity-Log.js"), "utf8");

function plain(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function must(result) {
  assert.equal(result.ok, true, result.code + ": " + result.message);
  return result.state;
}

function mustFail(result, code) {
  assert.equal(result.ok, false, "Expected failure " + code);
  if (code) assert.equal(result.code, code);
  return result;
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

function swapBond(world, puppeteer, puppet, id, now) {
  let state = must(Bond.requestSwap(world, puppeteer, puppet, now, id,
    now - Bond.TRANSFER_CONFIRM_DELAY_MS));
  state = must(Bond.acceptRequest(state, puppet, id, now));
  state = must(Bond.prepareTransaction(state, puppeteer, id, now + 1));
  state = must(Bond.prepareTransaction(state, puppet, id, now + 1));
  state = must(Bond.finalizeTransaction(state, puppeteer, id, now + 2));
  state = must(Bond.finalizeTransaction(state, puppet, id, now + 2));
  return state;
}

function restrictionStateFor(world, puppet, now) {
  let state = must(Bond.setControlRestrictionPermission(world, puppet, true, now));
  const record = state.accounts[puppet];
  state = must(Bond.setControlRestriction(
    state, record.parent.memberNumber, puppet, true, now + 1,
    "op-activate-" + now, record.restrictionPermissionRevision, 0,
    record.parent.bondId
  ));
  return state;
}

function createEnv(memberNumber, records, options = {}) {
  const id = String(memberNumber);
  const clock = { now: options.start || 1_000_000 };
  let timerId = 0;
  const timers = new Map();
  function setTimeoutFn(fn, delay) {
    const timer = ++timerId;
    timers.set(timer, { at: clock.now + Math.max(0, Number(delay) || 0), fn });
    return timer;
  }
  function clearTimeoutFn(timer) { timers.delete(timer); }
  function advance(ms) {
    const target = clock.now + ms;
    let guard = 0;
    while (guard < 5000) {
      guard += 1;
      const due = [...timers.entries()]
        .filter(([, timer]) => timer.at <= target)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      const [timer, entry] = due;
      timers.delete(timer);
      clock.now = entry.at;
      entry.fn();
    }
    clock.now = target;
  }

  const stored = new Map();
  for (const record of records) stored.set(String(record.memberNumber), plain(record));
  const journal = [];
  const store = {
    memberNumber: id,
    getAllRecords: () => [...stored.values()].map(plain),
    getRelationshipRecord: () => plain(stored.get(id)),
    getPeerRecord: peer => plain(stored.get(String(peer)) || null),
    saveWorldRecords(own, peers) {
      stored.set(String(own.memberNumber), plain(own));
      for (const peer of peers) stored.set(String(peer.memberNumber), plain(peer));
      return true;
    },
    appendJournal(entry) {
      if (!journal.some(item => item.id === entry.id)) journal.push(plain(entry));
      return true;
    },
    ackJournal(ids) {
      const remove = new Set((Array.isArray(ids) ? ids : [ids]).map(String));
      let changed = false;
      for (let i = journal.length - 1; i >= 0; i -= 1) {
        if (remove.has(journal[i].id)) { journal.splice(i, 1); changed = true; }
      }
      return changed;
    },
    getJournal: () => plain(journal),
    getJournalHealth: () => ({ count: journal.length, softLimit: 80, healthy: journal.length <= 80 })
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
  const document = {
    hidden: false,
    addEventListener(type, fn) { addListener(documentListeners, type, fn); },
    removeEventListener(type, fn) { removeListener(documentListeners, type, fn); }
  };
  const controlCalls = [];
  const window = {
    console,
    Player: { MemberNumber: Number(id) },
    PuppetBondEngine: Bond,
    PuppetClientStorage: {},
    PuppetClientTransport: {},
    PuppetClientPuppeteer: {
      setControlsRestricted(value) {
        controlCalls.push(value === true);
        return true;
      }
    },
    document,
    ChatRoomCharacter: [],
    addEventListener(type, fn) { addListener(windowListeners, type, fn); },
    removeEventListener(type, fn) { removeListener(windowListeners, type, fn); }
  };
  const context = vm.createContext({
    window, console, setTimeout: setTimeoutFn, clearTimeout: clearTimeoutFn,
    Date: { now: () => clock.now }, Math
  });
  vm.runInContext(sessionSource, context, { filename: "Core/Session.js" });
  const session = window.PuppetClientSession.create({
    memberNumber: id, store, transport,
    now: () => clock.now, setTimeout: setTimeoutFn, clearTimeout: clearTimeoutFn
  });

  const pumped = new Set();
  function pump(from, to, options = {}) {
    const excluded = new Set(options.exclude || []);
    const only = options.only ? new Set(options.only) : null;
    let count = 0;
    for (let i = 0; i < from.sent.length; i += 1) {
      const entry = from.sent[i];
      if (entry.target !== to.memberNumber) continue;
      const kind = entry.packet.kind;
      if (excluded.has(kind)) continue;
      if (only && !only.has(kind)) continue;
      const key = to.memberNumber + ":" + i;
      if (from.pumped.has(key)) continue;
      from.pumped.add(key);
      const receiver = to.handler();
      if (typeof receiver !== "function") continue;
      receiver({
        sender: from.memberNumber,
        packet: { protocol: "PUPPET/1", version: Bond.VERSION, ...plain(entry.packet) }
      });
      count += 1;
    }
    return count;
  }
  function exchange(other, options = {}) {
    let total = 0;
    for (let round = 0; round < 12; round += 1) {
      let progress = 0;
      progress += pump(env, other, options);
      progress += pump(other, env, options);
      total += progress;
      if (!progress) break;
    }
    return total;
  }
  const env = {
    memberNumber: id, session, window, store, sent, clock, advance,
    handler: () => handler, pumped, pump, exchange, records: stored,
    emitWindow(type) {
      for (const fn of [...(windowListeners.get(type) || [])]) fn({ type });
    },
    emitDocument(type) {
      for (const fn of [...(documentListeners.get(type) || [])]) fn({ type });
    },
    controlCalls,
    controlsRestricted: () => controlCalls.length ? controlCalls[controlCalls.length - 1] : false,
    deliver(sender, packet) {
      const receiver = handler;
      if (typeof receiver === "function") {
        receiver({
          sender: String(sender),
          packet: { protocol: "PUPPET/1", version: Bond.VERSION, ...plain(packet) }
        });
      }
    },
    packets(kind, since = 0) {
      return sent.slice(since).filter(item => item.packet.kind === kind);
    },
    stop() { session.stop(); }
  };
  return env;
}

function createPair(options = {}) {
  let world = Bond.createWorld(["1", "2", "3"]);
  if (options.bond) {
    world = options.bond(world);
  } else {
    const start = options.start || 0;
    const txId = options.txId || "bond-12";
    world = makeBond(world, options.puppeteer || "1", options.puppet || "2", txId, start);
  }
  if (options.mutate) world = options.mutate(world);
  const records = Object.values(world.accounts).map(record => Bond.snapshot(world, record.memberNumber));
  const env1 = createEnv("1", records, { start: 1_000_000 });
  const env2 = createEnv("2", records, { start: 1_000_000 });
  env1.exchange(env2);
  return { world, env1, env2, records };
}

test("Engine permission state starts OFF, is Puppet-only, and rejects restriction without permission", () => {
  let world = makeBond(Bond.createWorld(["1", "2", "3"]), "1", "2", "perm-basic", 0);
  const puppet = world.accounts["2"];
  assert.equal(puppet.allowControlRestriction, false, "permission starts OFF");
  assert.equal(puppet.restrictionPermissionRevision, 0);
  assert.equal(puppet.controlRestriction, null);
  assert.equal(puppet.restrictionRevision, 0);
  assert.equal(puppet.lastRestrictionOperationId, null);

  const denied = Bond.setControlRestriction(world, "1", "2", true, 100_000,
    "op-no-perm", puppet.restrictionPermissionRevision, 0, puppet.parent.bondId);
  mustFail(denied, "PERMISSION_REQUIRED");
  assert.equal(denied.state.accounts["2"].controlRestriction, null);
  assert.equal(Bond.isControlRestricted(world, "2"), false);

  // The Puppeteer can never grant the Puppet's permission.
  mustFail(Bond.setControlRestrictionPermission(world, "1", true, 100_001), "NOT_BONDED");
  assert.equal(world.accounts["1"].allowControlRestriction, false);

  // An untethered account cannot enable permission.
  mustFail(Bond.setControlRestrictionPermission(world, "3", true, 100_002), "NOT_BONDED");

  const granted = Bond.setControlRestrictionPermission(world, "2", true, 100_003);
  assert.equal(granted.ok, true, granted.code + ": " + granted.message);
  assert.equal(granted.state.accounts["2"].allowControlRestriction, true);
  assert.equal(granted.state.accounts["2"].restrictionPermissionRevision, 1);

  // A third account is never an authorised Puppeteer.
  mustFail(Bond.setControlRestriction(granted.state, "3", "2", true, 100_004,
    "op-third", 1, 0, granted.state.accounts["2"].parent.bondId), "NOT_BONDED");
  // A wrong Puppet target is rejected.
  mustFail(Bond.setControlRestriction(granted.state, "1", "3", true, 100_005,
    "op-wrong-target", 1, 0, granted.state.accounts["2"].parent.bondId), "NOT_BONDED");
});

test("Engine activation, duplicate operation idempotence, stale revisions and release", () => {
  let world = makeBond(Bond.createWorld(["1", "2"]), "1", "2", "revision-guard", 0);
  world = must(Bond.setControlRestrictionPermission(world, "2", true, 10));
  const puppet = world.accounts["2"];
  const bondId = puppet.parent.bondId;
  const permissionRevision = puppet.restrictionPermissionRevision;
  const baseRevision = puppet.restrictionRevision;

  // Stale permission revision cannot activate.
  mustFail(Bond.setControlRestriction(world, "1", "2", true, 11,
    "op-stale-perm", permissionRevision - 1, baseRevision, bondId), "STALE_PERMISSION_REVISION");
  // Stale base revision cannot activate.
  mustFail(Bond.setControlRestriction(world, "1", "2", true, 12,
    "op-stale-base", permissionRevision, baseRevision + 1, bondId), "STALE_RESTRICTION_REVISION");
  // Old session bond id is rejected.
  mustFail(Bond.setControlRestriction(world, "1", "2", true, 13,
    "op-old-bond", permissionRevision, baseRevision, "bond:older-session"), "STALE_SESSION");

  const activated = Bond.setControlRestriction(world, "1", "2", true, 14,
    "op-active-1", permissionRevision, baseRevision, bondId);
  assert.equal(activated.ok, true, activated.code + ": " + activated.message);
  const activeState = activated.state;
  const activeRecord = activeState.accounts["2"];
  assert.equal(activeRecord.controlRestriction.active, true);
  assert.equal(activeRecord.controlRestriction.by, "1");
  assert.equal(activeRecord.controlRestriction.bondId, bondId);
  assert.equal(activeRecord.controlRestriction.operationId, "op-active-1");
  assert.equal(activeRecord.lastRestrictionOperationId, "op-active-1");
  assert.equal(activeRecord.restrictionRevision, baseRevision + 1);
  assert.equal(Bond.isControlRestricted(activeState, "2"), true);

  // Duplicate operation is idempotent and never double-applies.
  const duplicate = Bond.setControlRestriction(activeState, "1", "2", true, 15,
    "op-active-1", permissionRevision, baseRevision, bondId);
  assert.equal(duplicate.ok, true, duplicate.code + ": " + duplicate.message);
  assert.equal(duplicate.state.accounts["2"].restrictionRevision, activeRecord.restrictionRevision);
  // Reusing the same operation id for the opposite transition is rejected.
  mustFail(Bond.setControlRestriction(activeState, "1", "2", false, 16,
    "op-active-1", permissionRevision, activeRecord.restrictionRevision, bondId), "DUPLICATE_OPERATION");
  // Activating again with a new operation while already active is rejected.
  mustFail(Bond.setControlRestriction(activeState, "1", "2", true, 17,
    "op-active-2", permissionRevision, activeRecord.restrictionRevision, bondId), "ALREADY_RESTRICTED");

  // Disabling permission while restrictions are active is rejected.
  const disable = Bond.setControlRestrictionPermission(activeState, "2", false, 18);
  mustFail(disable, "RESTRICTION_ACTIVE");
  assert.equal(activeState.accounts["2"].allowControlRestriction, true);

  // Release requires the current restriction revision.
  mustFail(Bond.setControlRestriction(activeState, "1", "2", false, 19,
    "op-release-stale", permissionRevision, baseRevision, bondId), "STALE_RESTRICTION_REVISION");
  const released = Bond.setControlRestriction(activeState, "1", "2", false, 20,
    "op-release-1", permissionRevision, activeRecord.restrictionRevision, bondId);
  assert.equal(released.ok, true, released.code + ": " + released.message);
  assert.equal(released.state.accounts["2"].controlRestriction, null);
  assert.equal(released.state.accounts["2"].restrictionRevision, activeRecord.restrictionRevision + 1);
  assert.equal(Bond.isControlRestricted(released.state, "2"), false);

  // Delayed activation using the pre-release revision cannot recreate it.
  mustFail(Bond.setControlRestriction(released.state, "1", "2", true, 21,
    "op-delayed", permissionRevision, activeRecord.restrictionRevision, bondId),
    "STALE_RESTRICTION_REVISION");
  // Permission can be revoked after release.
  const revoked = Bond.setControlRestrictionPermission(released.state, "2", false, 22);
  assert.equal(revoked.ok, true, revoked.code + ": " + revoked.message);
  assert.equal(revoked.state.accounts["2"].allowControlRestriction, false);
});

test("Engine Safeword always clears restriction and permission, rejects forged packets and preserves unrelated tethers", () => {
  let world = makeBond(Bond.createWorld(["1", "2", "3"]), "1", "2", "safe-main", 0);
  world = makeBond(world, "1", "3", "safe-other", 100_000);
  world = restrictionStateFor(world, "2", 200_000);
  assert.equal(Bond.isControlRestricted(world, "2"), true);

  // Packet body sender cannot override the server envelope.
  const forged = Bond.receive(world, { sender: "3" }, {
    version: Bond.VERSION, kind: "control-restriction", puppet: "2",
    enabled: true, operationId: "forged-op", permissionRevision: 1,
    baseRevision: 0, bondId: world.accounts["2"].parent.bondId,
    sender: "1", from: "1"
  }, 200_010);
  mustFail(forged, "NOT_BONDED");
  assert.equal(forged.state.accounts["2"].controlRestriction.active, true);

  // Safeword works immediately regardless of active restriction and never needs approval.
  const safe = Bond.emergencyRelease(world, "2", 200_020);
  assert.equal(safe.ok, true, safe.code + ": " + safe.message);
  assert.equal(safe.emergency, true);
  assert.equal(safe.state.accounts["2"].parent, null);
  assert.equal(safe.state.accounts["2"].controlRestriction, null);
  assert.equal(safe.state.accounts["2"].allowControlRestriction, false);
  assert.equal(Bond.activeBond(safe.state, "1", "2"), false);
  assert.equal(Bond.activeBond(safe.state, "1", "3"), true, "unrelated tether is preserved");

  // Delayed activation from the old tether cannot reactivate restrictions.
  const delayed = Bond.receive(safe.state, { sender: "1" }, {
    version: Bond.VERSION, kind: "control-restriction", puppet: "2",
    enabled: true, operationId: "op-after-safeword",
    permissionRevision: world.accounts["2"].restrictionPermissionRevision,
    baseRevision: world.accounts["2"].restrictionRevision,
    bondId: world.accounts["2"].parent.bondId
  }, 200_030);
  assert.equal(delayed.ok, false);
  assert.equal(delayed.state.accounts["2"].controlRestriction, null);

  // Local cleanup also works while permission is ON and never touches permission.
  let local = makeBond(Bond.createWorld(["1", "2"]), "1", "2", "local-clear", 0);
  local = must(Bond.setControlRestrictionPermission(local, "2", true, 10));
  const cleared = Bond.releaseControlRestrictionLocal(local, "2", 20);
  assert.equal(cleared.ok, true);
  assert.equal(cleared.state.accounts["2"].allowControlRestriction, true);
  assert.equal(cleared.state.accounts["2"].controlRestriction, null);
});

test("Engine control transfer invalidates old permission and pending restriction commands", () => {
  let world = makeBond(Bond.createWorld(["1", "2"]), "1", "2", "transfer-base", 0);
  world = must(Bond.setControlRestrictionPermission(world, "2", true, 10));
  const oldPuppet = world.accounts["2"];
  const oldBondId = oldPuppet.parent.bondId;
  const oldPermissionRevision = oldPuppet.restrictionPermissionRevision;
  // A restriction request is issued but not yet applied before the transfer.
  const pendingOperation = "op-pending-transfer";

  const swapped = swapBond(world, "1", "2", "transfer-swap", 100_000);
  assert.equal(Bond.activeBond(swapped, "2", "1"), true);
  assert.equal(Bond.activeBond(swapped, "1", "2"), false);
  assert.equal(swapped.accounts["1"].allowControlRestriction, false,
    "new Puppet must grant fresh permission");
  assert.equal(swapped.accounts["1"].controlRestriction, null);
  assert.equal(swapped.accounts["2"].controlRestriction, null);

  // Delayed activation from the old Puppeteer/session is rejected.
  const delayed = Bond.receive(swapped, { sender: "1" }, {
    version: Bond.VERSION, kind: "control-restriction", puppet: "2",
    enabled: true, operationId: pendingOperation,
    permissionRevision: oldPermissionRevision, baseRevision: 0, bondId: oldBondId
  }, 100_001);
  assert.equal(delayed.ok, false);
  assert.equal(delayed.state.accounts["2"].controlRestriction, null);

  // New Puppeteer cannot restrict without new permission.
  mustFail(Bond.setControlRestriction(swapped, "2", "1", true, 100_002,
    "op-new-no-perm", 0, 0, swapped.accounts["1"].parent.bondId), "PERMISSION_REQUIRED");
  // New Puppet grants permission and the new Puppeteer can activate.
  let next = must(Bond.setControlRestrictionPermission(swapped, "1", true, 100_003));
  const newPuppet = next.accounts["1"];
  next = must(Bond.setControlRestriction(next, "2", "1", true, 100_004,
    "op-new-ok", newPuppet.restrictionPermissionRevision, newPuppet.restrictionRevision,
    newPuppet.parent.bondId));
  assert.equal(next.accounts["1"].controlRestriction.by, "2");
});

test("Session handshake: permission OFF -> pending -> enabled, restriction pending -> active -> releasing -> enabled -> disabled", () => {
  const { env1, env2 } = createPair({ txId: "session-states" });
  const dom = env1;     // member 1 = Puppeteer
  const sub = env2;     // member 2 = Puppet
  assert.equal(sub.session.isVerifiedPuppeteer("1"), true, "pair verified at startup");
  assert.equal(dom.session.isVerifiedPuppet("2"), true);

  assert.equal(sub.session.getUiSnapshot().restrictionState, "permission-disabled");
  assert.equal(sub.session.getUiSnapshot().restrictionPermission, false);
  assert.equal(sub.session.getUiSnapshot().restrictionActive, false);
  assert.equal(dom.session.getUiSnapshot().restrictionPeers["2"].allowed, false);
  assert.equal(dom.session.getUiSnapshot().restrictionPeers["2"].state, "permission-disabled");

  // Without permission the Puppeteer action is rejected.
  const early = dom.session.handleAction({
    type: "restrictPuppetControls", puppetMemberNumber: 2, enabled: true
  });
  assert.equal(early && early.ok, false, "Puppeteer cannot restrict without permission");
  assert.equal(dom.session.getUiSnapshot().restrictionPeers["2"].pending, false);

  // The Puppeteer cannot grant its own Puppet's permission.
  const selfGrant = dom.session.handleAction({ type: "restrictionPermission", enabled: true });
  assert.equal(selfGrant && selfGrant.ok, false, "only a Puppet can grant permission");

  // Puppet enables permission; state is pending until Puppeteer confirms.
  const beforeGrant = sub.sent.length;
  const grant = sub.session.handleAction({ type: "restrictionPermission", enabled: true });
  assert.equal(grant.ok, true, grant.message);
  assert.equal(grant.pending, true);
  let snapshot = sub.session.getUiSnapshot();
  assert.equal(snapshot.restrictionPermission, true);
  assert.equal(snapshot.restrictionState, "permission-pending");
  assert.equal(snapshot.pendingPermission !== undefined ? snapshot.pendingPermission : undefined, undefined);

  // Forged third-party permission notification is ignored and produces no ack.
  const permissionPackets = sub.sent.slice(beforeGrant).filter(item =>
    item.target === "1" && item.packet.kind === "control-permission");
  assert.ok(permissionPackets.length >= 1, "Puppet sends a permission notification");
  const forgedSender = dom.sent.length;
  dom.deliver("3", permissionPackets[0].packet);
  assert.equal(dom.sent.slice(forgedSender).some(item => item.packet.kind === "control-permission-ack"), false);

  // A notification whose claimed state contradicts the authoritative record is rejected.
  const tampered = plain(permissionPackets[0].packet);
  tampered.messageId = "tampered-permission-1";
  tampered.enabled = false;
  if (tampered.record) tampered.record.allowControlRestriction = true;
  dom.deliver("2", tampered);
  assert.equal(dom.sent.slice(forgedSender).some(item => item.packet.kind === "control-permission-ack"), false);

  // Genuine handshake: Puppeteer validates and acknowledges; Puppet becomes enabled.
  dom.pump(sub, dom);
  sub.exchange(dom);
  assert.ok(dom.sent.some(item => item.target === "2" && item.packet.kind === "control-permission-ack"),
    "Puppeteer acknowledges the permission");
  snapshot = sub.session.getUiSnapshot();
  assert.equal(snapshot.restrictionState, "permission-enabled");
  assert.equal(snapshot.restrictionPermission, true);
  assert.equal(dom.session.getUiSnapshot().restrictionPeers["2"].allowed, true);
  assert.equal(dom.session.getUiSnapshot().restrictionPeers["2"].state, "permission-enabled");

  // Puppeteer requests restriction activation: pending, never immediately successful.
  const beforeActivation = dom.sent.length;
  const activate = dom.session.handleAction({
    type: "restrictPuppetControls", puppetMemberNumber: 2, enabled: true
  });
  assert.equal(activate.ok, true, activate.message);
  assert.equal(activate.pending, true);
  snapshot = dom.session.getUiSnapshot();
  assert.equal(snapshot.restrictionPeers["2"].pending, true);
  assert.equal(snapshot.restrictionPeers["2"].state, "restriction-pending");
  assert.equal(sub.session.getUiSnapshot().restrictionActive, false,
    "nothing is claimed active before the Puppet applies and confirms");
  assert.equal(sub.session.getUiSnapshot().restrictionState, "permission-enabled");

  // Puppet applies the request and acknowledges; it locks its permission toggle.
  dom.pump(dom, sub);
  assert.equal(sub.session.getUiSnapshot().restrictionActive, true);
  assert.equal(sub.session.getUiSnapshot().restrictionState, "restriction-active");
  assert.equal(sub.session.getUiSnapshot().restriction.by, "1");
  assert.equal(sub.controlsRestricted(), true, "Puppet restores restricted runtime state");
  const ackPackets = sub.sent.filter(item => item.target === "1" && item.packet.kind === "control-restriction-ack");
  assert.ok(ackPackets.length >= 1);
  const lastAck = ackPackets[ackPackets.length - 1].packet;
  assert.equal(lastAck.accepted, true);
  assert.equal(lastAck.enabled, true);

  // Puppet cannot revoke permission while restrictions are active.
  const locked = sub.session.handleAction({ type: "restrictionPermission", enabled: false });
  assert.equal(locked && locked.ok, false, "permission toggle is locked while restriction is active");
  assert.equal(sub.session.getUiSnapshot().restrictionPermission, true);

  // Deliver ack/record; Puppeteer sees the same confirmed active state.
  sub.pump(sub, dom);
  snapshot = dom.session.getUiSnapshot();
  assert.equal(snapshot.restrictionPeers["2"].pending, false);
  assert.equal(snapshot.restrictionPeers["2"].state, "restriction-active");
  assert.equal(snapshot.restrictionPeers["2"].active, true);
  assert.equal(snapshot.restrictionPeers["2"].error, null);

  // Puppeteer releases: releasing state until Puppet confirms.
  const release = dom.session.handleAction({
    type: "restrictPuppetControls", puppetMemberNumber: 2, enabled: false
  });
  assert.equal(release.ok, true, release.message);
  assert.equal(release.pending, true);
  snapshot = dom.session.getUiSnapshot();
  assert.equal(snapshot.restrictionPeers["2"].pending, true);
  assert.equal(snapshot.restrictionPeers["2"].state, "restriction-releasing");
  assert.equal(sub.session.getUiSnapshot().restrictionActive, true,
    "still active until Puppet applies the release");

  dom.pump(dom, sub);
  assert.equal(sub.session.getUiSnapshot().restrictionActive, false);
  assert.equal(sub.session.getUiSnapshot().restrictionState, "permission-enabled");
  assert.equal(sub.controlsRestricted(), false, "ordinary controls are restored");
  const releaseAcks = sub.sent.filter(item => item.target === "1" &&
    item.packet.kind === "control-restriction-ack" && item.packet.enabled === false);
  assert.ok(releaseAcks.length >= 1 && releaseAcks[releaseAcks.length - 1].packet.accepted === true);
  sub.pump(sub, dom);
  snapshot = dom.session.getUiSnapshot();
  assert.equal(snapshot.restrictionPeers["2"].pending, false);
  assert.equal(snapshot.restrictionPeers["2"].state, "permission-enabled");
  assert.equal(snapshot.restrictionPeers["2"].active, false);

  // Once released, Puppet can revoke permission; Puppeteer toggle becomes unavailable.
  const revoke = sub.session.handleAction({ type: "restrictionPermission", enabled: false });
  assert.equal(revoke.ok, true, revoke.message);
  assert.equal(sub.session.getUiSnapshot().restrictionPermission, false);
  sub.exchange(dom);
  snapshot = dom.session.getUiSnapshot();
  assert.equal(snapshot.restrictionPeers["2"].allowed, false);
  assert.equal(snapshot.restrictionPeers["2"].state, "permission-disabled");
  assert.equal(sub.session.getUiSnapshot().restrictionState, "permission-disabled");

  // After revocation a stale/forged activation request is rejected without changing state.
  const rejected = dom.session.handleAction({
    type: "restrictPuppetControls", puppetMemberNumber: 2, enabled: true
  });
  assert.equal(rejected && rejected.ok, false, "revoked permission cannot be bypassed");
  assert.equal(sub.session.getUiSnapshot().restrictionActive, false);
});

test("Session rejected restriction request reports failure and never activates", () => {
  const { env1, env2 } = createPair({ txId: "session-reject" });
  env2.session.handleAction({ type: "restrictionPermission", enabled: true });
  env2.exchange(env1);
  assert.equal(env2.session.getUiSnapshot().restrictionState, "permission-enabled");

  // Capture a valid request, then force a stale permission revision on delivery.
  const before = env1.sent.length;
  const request = env1.session.handleAction({
    type: "restrictPuppetControls", puppetMemberNumber: 2, enabled: true
  });
  assert.equal(request.ok, true);
  const packets = env1.sent.slice(before).filter(item =>
    item.target === "2" && item.packet.kind === "control-restriction");
  assert.equal(packets.length, 1);
  const stale = plain(packets[0].packet);
  stale.baseRevision = 0;
  stale.permissionRevision = (stale.permissionRevision || 0) - 1;
  if (stale.permissionRevision < 0) stale.permissionRevision = 999;
  env2.deliver("1", stale);
  assert.equal(env2.session.getUiSnapshot().restrictionActive, false,
    "stale request never activates restriction");
  const acks = env2.sent.filter(item => item.target === "1" &&
    item.packet.kind === "control-restriction-ack");
  assert.ok(acks.length >= 1);
  assert.equal(acks[acks.length - 1].packet.accepted, false);

  // Malformed request is rejected as well.
  env2.deliver("1", {
    kind: "control-restriction", puppet: "2", enabled: "yes",
    operationId: "bad op id", permissionRevision: 1, baseRevision: 0, bondId: "x"
  });
  assert.equal(env2.session.getUiSnapshot().restrictionActive, false);

  // Deliver the real rejection ack to the Puppeteer: pending clears into failed state.
  env2.pump(env2, env1);
  const snapshot = env1.session.getUiSnapshot();
  assert.equal(snapshot.restrictionPeers["2"].pending, false);
  assert.equal(snapshot.restrictionPeers["2"].state, "restriction-failed");
  assert.ok(typeof snapshot.restrictionPeers["2"].error === "string" &&
    snapshot.restrictionPeers["2"].error.length > 0);
  env1.stop();
  env2.stop();
});

test("Session pending permission and pending restriction time out without getting permanently stuck", () => {
  // Pending permission timeout: enabling is saved but no longer stuck pending; Puppet can revoke.
  const first = createPair({ txId: "timeout-permission" });
  first.env2.session.handleAction({ type: "restrictionPermission", enabled: true });
  assert.equal(first.env2.session.getUiSnapshot().restrictionState, "permission-pending");
  first.env1.session.reconcile();
  first.env2.advance(35_000);
  let snapshot = first.env2.session.getUiSnapshot();
  assert.notEqual(snapshot.restrictionState, "permission-pending",
    "permission pending cannot remain stuck forever");
  assert.equal(snapshot.restrictionPermission, true);
  const revoke = first.env2.session.handleAction({ type: "restrictionPermission", enabled: false });
  assert.equal(revoke.ok, true, revoke.message);
  first.env1.stop();
  first.env2.stop();

  // Pending restriction timeout: Puppeteer is not stuck pending; failure is shown.
  const second = createPair({ txId: "timeout-restriction" });
  second.env2.session.handleAction({ type: "restrictionPermission", enabled: true });
  second.env2.exchange(second.env1);
  assert.equal(second.env2.session.getUiSnapshot().restrictionState, "permission-enabled");
  const request = second.env1.session.handleAction({
    type: "restrictPuppetControls", puppetMemberNumber: 2, enabled: true
  });
  assert.equal(request.ok, true);
  assert.equal(second.env1.session.getUiSnapshot().restrictionPeers["2"].pending, true);
  // Do not deliver the request; let the confirmation timeout expire.
  second.env1.advance(35_000);
  snapshot = second.env1.session.getUiSnapshot();
  assert.equal(snapshot.restrictionPeers["2"].pending, false, "pending request expires");
  assert.equal(snapshot.restrictionPeers["2"].state, "restriction-failed");
  assert.ok(snapshot.restrictionPeers["2"].error);
  // Retrying is allowed (no permanent stuck state).
  const retry = second.env1.session.handleAction({
    type: "restrictPuppetControls", puppetMemberNumber: 2, enabled: true
  });
  assert.equal(retry.ok, true, retry.message);
  second.env1.stop();
  second.env2.stop();
});

test("Session duplicate and stale acknowledgements are ignored and do not confirm a wrong revision", () => {
  const { env1, env2 } = createPair({ txId: "ack-stale" });
  env2.session.handleAction({ type: "restrictionPermission", enabled: true });
  env2.exchange(env1);
  env1.session.handleAction({ type: "restrictPuppetControls", puppetMemberNumber: 2, enabled: true });
  const requestPackets = env1.sent.filter(item => item.target === "2" &&
    item.packet.kind === "control-restriction");
  assert.ok(requestPackets.length >= 1);
  // Reset sender cursor by pumping only the request to the Puppet.
  env1.pump(env1, env2);
  assert.equal(env2.session.getUiSnapshot().restrictionActive, true);
  const ackPackets = env2.sent.filter(item => item.target === "1" &&
    item.packet.kind === "control-restriction-ack" && item.packet.accepted === true);
  assert.ok(ackPackets.length >= 1);
  const firstAck = plain(ackPackets[ackPackets.length - 1].packet);

  // Deliver a stale ack with the wrong bond id to the Puppeteer: pending remains.
  const staleAck = plain(firstAck);
  staleAck.messageId = "tampered-stale-ack-1";
  staleAck.bondId = "bond:old-session";
  env1.deliver("2", staleAck);
  assert.equal(env1.session.getUiSnapshot().restrictionPeers["2"].pending, true,
    "wrong-session ack cannot confirm pending request");

  // Deliver a tampered accepted ack from the wrong sender: ignored.
  const wrongSenderAck = plain(firstAck);
  wrongSenderAck.messageId = "tampered-wrong-sender-ack-1";
  env1.deliver("3", wrongSenderAck);
  assert.equal(env1.session.getUiSnapshot().restrictionPeers["2"].pending, true);

  // Genuine ack confirms.
  env1.deliver("2", firstAck);
  assert.equal(env1.session.getUiSnapshot().restrictionPeers["2"].pending, false);
  assert.equal(env1.session.getUiSnapshot().restrictionPeers["2"].state, "restriction-active");

  // Duplicate ack is harmless and does not corrupt confirmed state.
  env1.deliver("2", firstAck);
  assert.equal(env1.session.getUiSnapshot().restrictionPeers["2"].state, "restriction-active");
  env1.stop();
  env2.stop();
});

test("Safeword is immediate in every restriction state, clears restrictions, and blocks stale reactivation", () => {
  // Safeword with permission OFF works.
  let offEnv = createPair({ txId: "safeword-off" });
  assert.equal(offEnv.env2.session.getUiSnapshot().restrictionPermission, false);
  let result = offEnv.env2.session.handleAction({ type: "safeword" });
  assert.equal(result.ok, true, result.message);
  assert.equal(offEnv.env2.session.getLocalRecord().parent, null);
  assert.equal(offEnv.env2.session.getUiSnapshot().restrictionState, "disconnected");
  const offPeer = offEnv.env1.session.getUiSnapshot().restrictionPeers["2"];
  assert.equal(Boolean(offPeer && offPeer.pending), false);
  offEnv.env1.stop();
  offEnv.env2.stop();

  // Safeword with permission ON and active restriction.
  const activePair = createPair({ txId: "safeword-active" });
  activePair.env2.session.handleAction({ type: "restrictionPermission", enabled: true });
  activePair.env2.exchange(activePair.env1);
  activePair.env1.session.handleAction({
    type: "restrictPuppetControls", puppetMemberNumber: 2, enabled: true
  });
  const staleRequest = plain(activePair.env1.sent
    .filter(item => item.target === "2" && item.packet.kind === "control-restriction")
    .slice(-1)[0].packet);
  staleRequest.messageId = "replayed-after-safeword";
  activePair.env1.pump(activePair.env1, activePair.env2);
  activePair.env2.pump(activePair.env2, activePair.env1);
  assert.equal(activePair.env2.session.getUiSnapshot().restrictionState, "restriction-active");
  assert.equal(activePair.env2.controlsRestricted(), true);

  const journalBefore = activePair.env2.session.getJournal().length;
  const sentBefore = activePair.env2.sent.length;
  const safe = activePair.env2.session.handleAction({ type: "safeword" });
  assert.equal(safe.ok, true, safe.message);
  const record = activePair.env2.session.getLocalRecord();
  assert.equal(record.parent, null, "Safeword releases the tether immediately");
  assert.equal(record.controlRestriction, null, "Safeword clears restriction state");
  assert.equal(record.allowControlRestriction, false, "Safeword clears the tether permission");
  const snapshot = activePair.env2.session.getUiSnapshot();
  assert.equal(snapshot.restrictionActive, false);
  assert.equal(snapshot.restrictionState, "disconnected");
  assert.equal(activePair.env2.controlsRestricted(), false, "ordinary controls restored");
  assert.ok(activePair.env2.sent.slice(sentBefore).some(item =>
    item.target === "1" && item.packet.kind === "safeword"), "Puppeteer is notified");
  assert.ok(activePair.env2.session.getJournal().length >= journalBefore,
    "Safeword remains journaled as before");
  assert.equal(activePair.env2.session.getUiSnapshot().restrictionError, null);

  // Delayed activation from before Safeword cannot reactivate restrictions.
  activePair.env2.deliver("1", staleRequest);
  assert.equal(activePair.env2.session.getUiSnapshot().restrictionActive, false);
  assert.equal(activePair.env2.session.getLocalRecord().controlRestriction, null);

  // Deliver Safeword to Puppeteer: pending/restriction state is cleared for that peer.
  activePair.env2.exchange(activePair.env1);
  const domSnapshot = activePair.env1.session.getUiSnapshot();
  const endedPeer = domSnapshot.restrictionPeers["2"];
  assert.equal(Boolean(endedPeer && endedPeer.pending), false);
  assert.equal(Boolean(endedPeer && endedPeer.active), false);
  assert.equal(domSnapshot.record.children.length, 0);
  activePair.env1.stop();
  activePair.env2.stop();

  // Safeword while restriction request is pending (never delivered).
  const pendingPair = createPair({ txId: "safeword-pending" });
  pendingPair.env2.session.handleAction({ type: "restrictionPermission", enabled: true });
  pendingPair.env2.exchange(pendingPair.env1);
  pendingPair.env1.session.handleAction({
    type: "restrictPuppetControls", puppetMemberNumber: 2, enabled: true
  });
  assert.equal(pendingPair.env1.session.getUiSnapshot().restrictionPeers["2"].pending, true);
  assert.equal(pendingPair.env2.session.getUiSnapshot().restrictionActive, false);
  const pendingSafe = pendingPair.env2.session.handleAction({ type: "safeword" });
  assert.equal(pendingSafe.ok, true, pendingSafe.message);
  assert.equal(pendingPair.env2.session.getLocalRecord().parent, null);
  pendingPair.env2.exchange(pendingPair.env1);
  const pendingEnded = pendingPair.env1.session.getUiSnapshot().restrictionPeers["2"];
  assert.equal(Boolean(pendingEnded && pendingEnded.pending), false);
  pendingPair.env1.stop();
  pendingPair.env2.stop();

  // Safeword while a release is being awaited.
  const releasingPair = createPair({ txId: "safeword-releasing" });
  releasingPair.env2.session.handleAction({ type: "restrictionPermission", enabled: true });
  releasingPair.env2.exchange(releasingPair.env1);
  releasingPair.env1.session.handleAction({
    type: "restrictPuppetControls", puppetMemberNumber: 2, enabled: true
  });
  releasingPair.env1.pump(releasingPair.env1, releasingPair.env2);
  releasingPair.env2.pump(releasingPair.env2, releasingPair.env1);
  releasingPair.env1.session.handleAction({
    type: "restrictPuppetControls", puppetMemberNumber: 2, enabled: false
  });
  assert.equal(releasingPair.env1.session.getUiSnapshot().restrictionPeers["2"].state,
    "restriction-releasing");
  const releasingSafe = releasingPair.env2.session.handleAction({ type: "safeword" });
  assert.equal(releasingSafe.ok, true, releasingSafe.message);
  assert.equal(releasingPair.env2.session.getUiSnapshot().restrictionActive, false);
  releasingPair.env1.stop();
  releasingPair.env2.stop();
});

test("Session reconnect/reload releases active restriction while keeping permission, and rejects obsolete pending operations", () => {
  let world = makeBond(Bond.createWorld(["1", "2"]), "1", "2", "reload-base", 0);
  world = restrictionStateFor(world, "2", 10_000);
  assert.equal(Bond.isControlRestricted(world, "2"), true);
  const snap1 = Bond.snapshot(world, "1");
  const snap2 = Bond.snapshot(world, "2");

  // Reload Puppet while an active restriction was persisted from the previous session.
  const restarted = createEnv("2", [snap2, snap1], { start: 2_000_000 });
  const record = restarted.session.getLocalRecord();
  assert.equal(record.controlRestriction, null,
    "reload never silently restores a previous active restriction");
  assert.equal(record.allowControlRestriction, true,
    "permission persists for the same tether");
  assert.equal(restarted.session.getUiSnapshot().restrictionActive, false);
  // Fresh Puppeteer session reconnects against the Puppet's cleaned saved state.
  const liveRecords = [...restarted.records.values()].map(plain);
  const fresh = createEnv("1", liveRecords, { start: 2_000_001 });
  restarted.exchange(fresh);
  assert.equal(restarted.session.isVerifiedPuppeteer("1"), true);
  assert.equal(fresh.session.isVerifiedPuppet("2"), true);
  assert.equal(restarted.session.getUiSnapshot().restrictionState, "permission-enabled");

  // The previous session's delayed activation (old baseRevision) is rejected.
  const oldRecord = snap2;
  const delayed = Bond.receive(Bond.hydrateWorld([record, fresh.session.getLocalRecord()]).state,
    { sender: "1" }, {
      version: Bond.VERSION, kind: "control-restriction", puppet: "2",
      enabled: true, operationId: "old-session-op",
      permissionRevision: oldRecord.restrictionPermissionRevision,
      baseRevision: oldRecord.restrictionRevision,
      bondId: oldRecord.parent.bondId
    }, 2_000_002);
  assert.equal(delayed.ok, false, "old-session activation after reload is rejected");
  assert.equal(delayed.code, "STALE_RESTRICTION_REVISION");
  assert.equal(restarted.session.getUiSnapshot().restrictionActive, false);

  // A fresh request through the live session still works after reconnect.
  const request = fresh.session.handleAction({
    type: "restrictPuppetControls", puppetMemberNumber: 2, enabled: true
  });
  assert.equal(request.ok, true, request.message);
  fresh.pump(fresh, restarted);
  assert.equal(restarted.session.getUiSnapshot().restrictionActive, true);
  fresh.stop();
  restarted.stop();
});

test("Session stale pending restriction is invalidated by offline/reconnect", () => {
  const { env1, env2, world } = createPair({ txId: "offline-pending" });
  env2.session.handleAction({ type: "restrictionPermission", enabled: true });
  env2.exchange(env1);
  env1.session.handleAction({
    type: "restrictPuppetControls", puppetMemberNumber: 2, enabled: true
  });
  assert.equal(env1.session.getUiSnapshot().restrictionPeers["2"].pending, true);
  // Simulate transport loss then recovery through the registered game listeners.
  env1.emitWindow("offline");
  let snapshotAfter = env1.session.getUiSnapshot();
  assert.equal(Boolean(snapshotAfter.restrictionPeers["2"] &&
    snapshotAfter.restrictionPeers["2"].pending), false,
    "pending operation is not kept across offline cleanup");
  assert.equal(snapshotAfter.transportOnline, false);
  env1.emitWindow("online");
  assert.equal(env1.session.getUiSnapshot().transportOnline, true);
  // The tether still exists; a delayed request cannot activate after permission is gone.
  env2.session.handleAction({ type: "restrictionPermission", enabled: false });
  env2.exchange(env1);
  env2.deliver("1", {
    kind: "control-restriction", puppet: "2", enabled: true,
    operationId: "late-offline-op", permissionRevision: 1, baseRevision: 0,
    bondId: world.accounts["2"].parent.bondId
  });
  assert.equal(env2.session.getUiSnapshot().restrictionActive, false);
  env1.stop();
  env2.stop();
});

test("Storage stores and validates restriction fields additively without weakening legacy cleanup", () => {
  function loadStorage(memberNumber, initial) {
    const player = { MemberNumber: memberNumber, ExtensionSettings: {} };
    if (initial !== undefined) player.ExtensionSettings.PuppetClient = plain(initial);
    let syncCalls = 0;
    const window = {
      console, Player: player, localStorage: { getItem: () => null },
      ServerPlayerExtensionSettingsSync() { syncCalls += 1; }
    };
    const context = vm.createContext({ window, console });
    vm.runInContext(storageSource, context, { filename: "Core/Storage.js" });
    return { window, player, create: () => window.PuppetClientStorage.create(memberNumber), syncCalls: () => syncCalls };
  }
  const freshEnv = loadStorage("1");
  const fresh = freshEnv.create().getRelationshipRecord();
  assert.equal(fresh.allowControlRestriction, false);
  assert.equal(fresh.restrictionPermissionRevision, 0);
  assert.equal(fresh.controlRestriction, null);
  assert.equal(fresh.restrictionRevision, 0);
  assert.equal(fresh.lastRestrictionOperationId, null);
  assert.equal(fresh.allowSafewordBlock, false, "Safeword block permission defaults OFF");
  assert.equal(fresh.safewordBlockPermissionRevision, 0);
  assert.equal(fresh.safewordBlock, null);
  assert.equal(fresh.safewordBlockRevision, 0);
  assert.equal(fresh.lastSafewordBlockOperationId, null);

  // A valid active restriction persists across reload.
  let world = restrictionStateFor(makeBond(Bond.createWorld(["1", "2"]), "1", "2", "store-bond", 0), "2", 5_000);
  const own = Bond.snapshot(world, "2");
  const peer = Bond.snapshot(world, "1");
  const env = loadStorage("2");
  const store = env.create();
  store.saveWorldRecords(own, [peer]);
  const reloaded = loadStorage("2", plain(env.player.ExtensionSettings.PuppetClient)).create();
  const saved = reloaded.getRelationshipRecord();
  assert.equal(saved.allowControlRestriction, true);
  assert.equal(saved.controlRestriction.active, true);
  assert.equal(saved.controlRestriction.by, "1");
  assert.ok(saved.restrictionRevision >= 1);
  assert.ok(saved.restrictionPermissionRevision >= 1);

  // Legacy Safemode fields are still stripped while restriction fields survive.
  const legacy = plain(env.player.ExtensionSettings.PuppetClient);
  legacy.relationship.allowPuppeteerSafemode = true;
  legacy.relationship.allowForcedSpeech = true;
  legacy.relationship.safemode = { enabled: true };
  legacy.peers["1"].allowPuppeteerSafemode = true;
  const cleaned = loadStorage("2", legacy).create();
  const cleanedOwn = cleaned.getRelationshipRecord();
  for (const field of ["allowPuppeteerSafemode", "allowForcedSpeech", "safemode"]) {
    assert.equal(field in cleanedOwn, false, field + " is still stripped");
  }
  assert.equal(cleanedOwn.allowControlRestriction, true, "new restriction fields are preserved");
  assert.equal(cleanedOwn.controlRestriction.active, true);

  // Invalid new field shapes are rejected untouched.
  const invalid = plain(env.player.ExtensionSettings.PuppetClient);
  invalid.relationship.allowControlRestriction = "yes";
  const invalidEnv = loadStorage("2", invalid);
  assert.throws(() => invalidEnv.create(), /invalid or from an unsupported version/);
  const badRestriction = plain(env.player.ExtensionSettings.PuppetClient);
  badRestriction.relationship.controlRestriction = { active: true, by: "not-an-id" };
  assert.throws(() => loadStorage("2", badRestriction).create(), /invalid or from an unsupported version/);
});

test("Activity log accepts the new restriction permission types and still rejects removed permission events", () => {
  const window = { console };
  const context = vm.createContext({ window, console });
  vm.runInContext(activitySource, context, { filename: "Core/Activity-Log.js" });
  const Log = window.PuppetClientActivityLog;
  const base = {
    ts: 1000, puppeteer: "1", puppet: "2", actor: "1", subject: "2",
    outcome: "ok", detail: ""
  };
  for (const type of [
    "control-restriction-permission", "control-restriction-enabled",
    "control-restriction-released", "control-restriction-denied"
  ]) {
    const entry = Log.validate({
      ...base, id: "ev-" + type, type, category: "permission",
      actor: type === "control-restriction-permission" ? "2" : "1",
      subject: type === "control-restriction-permission" ? "1" : "2"
    });
    assert.ok(entry, type + " is an accepted activity type");
    assert.equal(entry.category, "permission");
  }
  assert.equal(Log.validate({
    ...base, id: "ev-old", type: "permission-granted", category: "permission"
  }), null, "removed legacy permission event stays rejected");
  assert.equal(Log.validate({
    ...base, id: "ev-old-2", type: "permission-revoked", category: "permission"
  }), null);
});

test("Session rejects misdirected restriction requests without mutation or acknowledgement", () => {
  const { env1, env2, world } = createPair({ txId: "misdirected-target" });
  try {
    env2.session.handleAction({ type: "restrictionPermission", enabled: true });
    env2.exchange(env1);
    const record = world.accounts["2"];
    const acksBefore = env2.sent.filter(item =>
      String(item.target) === "1" && item.packet.kind === "control-restriction-ack").length;
    env2.deliver("1", {
      kind: "control-restriction", puppet: "3", enabled: true,
      operationId: "mis-target-op",
      permissionRevision: record.restrictionPermissionRevision,
      baseRevision: record.restrictionRevision,
      bondId: record.parent.bondId
    });
    assert.equal(env2.session.getUiSnapshot().restrictionActive, false,
      "a packet naming another Puppet is ignored");
    assert.equal(env2.session.getLocalRecord().controlRestriction, null);
    assert.equal(env2.controlsRestricted(), false);
    const acksAfter = env2.sent.filter(item =>
      String(item.target) === "1" && item.packet.kind === "control-restriction-ack").length;
    assert.equal(acksAfter, acksBefore, "no acknowledgement is sent for a misdirected target");
  } finally {
    env1.stop();
    env2.stop();
  }
});

test("Puppet rejects activation without acknowledgement when persistence fails", () => {
  const { env1, env2 } = createPair({ txId: "persistence-ack-failure" });
  try {
    env2.session.handleAction({ type: "restrictionPermission", enabled: true });
    env2.exchange(env1);
    const request = env1.session.handleAction({
      type: "restrictPuppetControls", puppetMemberNumber: 2, enabled: true
    });
    assert.equal(request.ok, true, String(request.message || ""));
    env2.store.saveWorldRecords = () => { throw new Error("simulated storage failure"); };
    const acksBefore = env2.sent.filter(item =>
      item.packet.kind === "control-restriction-ack").length;
    env1.pump(env1, env2);
    const acks = env2.sent.filter(item =>
      item.packet.kind === "control-restriction-ack").slice(acksBefore);
    assert.ok(acks.some(item => item.packet.accepted === false &&
      item.packet.code === "PERSISTENCE_FAILED"), "Puppet rejects with PERSISTENCE_FAILED");
    assert.equal(env2.session.getUiSnapshot().restrictionActive, false,
      "restriction is not active in memory after persistence failure");
    assert.equal(env2.session.getLocalRecord().controlRestriction, null);
    assert.equal(env2.controlsRestricted(), false, "controls stay unrestricted on failure");
    assert.equal(env1.session.getUiSnapshot().restrictionPeers["2"].pending, true,
      "Puppeteer keeps pending state until it receives the rejection");
    env1.pump(env2, env1);
    const peer = env1.session.getUiSnapshot().restrictionPeers["2"];
    assert.equal(peer.pending, false);
    assert.equal(peer.state, "restriction-failed");
  } finally {
    env1.stop();
    env2.stop();
  }
});

test("Permission changes are rejected while a transfer transaction is pending", () => {
  const now = 1_000_000;
  let world = makeBond(Bond.createWorld(["1", "2"]), "1", "2", "perm-transfer-lock", 0);
  world = must(Bond.requestSwap(world, "1", "2", now, "perm-swap-1",
    now - Bond.TRANSFER_CONFIRM_DELAY_MS));
  mustFail(Bond.setControlRestrictionPermission(world, "2", true, now + 1), "TRANSACTION_BUSY");

  let allowed = makeBond(Bond.createWorld(["1", "2"]), "1", "2", "perm-transfer-lock-2", 0);
  allowed = must(Bond.setControlRestrictionPermission(allowed, "2", true, 10));
  allowed = must(Bond.requestSwap(allowed, "1", "2", now, "perm-swap-2",
    now - Bond.TRANSFER_CONFIRM_DELAY_MS));
  mustFail(Bond.setControlRestrictionPermission(allowed, "2", false, now + 1), "TRANSACTION_BUSY");
});

test("Two-session handshake, restriction release and Puppeteer Transfer Control complete without revision desync", () => {
  const { env1, env2 } = createPair({ txId: "handshake-then-transfer" });
  try {
    env2.session.handleAction({ type: "restrictionPermission", enabled: true });
    env2.exchange(env1);
    assert.equal(env1.session.getUiSnapshot().restrictionPeers["2"].allowed, true);
    assert.equal(env2.session.getWorld().accounts["1"].revision,
      env1.session.getLocalRecord().revision,
      "permission grant does not inflate the Puppet's copy of the Puppeteer record");

    env1.session.handleAction({
      type: "restrictPuppetControls", puppetMemberNumber: 2, enabled: true
    });
    env1.exchange(env2);
    assert.equal(env2.session.getUiSnapshot().restrictionActive, true);
    assert.equal(env2.session.getWorld().accounts["1"].revision,
      env1.session.getLocalRecord().revision,
      "restriction activation does not desynchronise peer revisions");

    env1.session.handleAction({
      type: "restrictPuppetControls", puppetMemberNumber: 2, enabled: false
    });
    env1.exchange(env2);
    assert.equal(env2.session.getUiSnapshot().restrictionActive, false);
    assert.equal(env2.session.getWorld().accounts["1"].revision,
      env1.session.getLocalRecord().revision,
      "restriction release does not desynchronise peer revisions");

    const transfer = env1.session.handleAction({
      type: "transfer", puppetMemberNumber: 2,
      initiatedAt: env1.clock.now - Bond.TRANSFER_CONFIRM_DELAY_MS
    });
    assert.equal(transfer.ok, true, String(transfer.message || transfer.code || ""));
    env1.exchange(env2);
    const tx = Object.values(env2.session.getWorld().transactions).find(item =>
      item.kind === "swap" && item.phase !== "cancelled" && item.phase !== "completed");
    assert.ok(tx, "Puppet receives Transfer Control after permission/restriction use");
    const accepted = env2.session.handleAction({ type: "accept", transactionId: tx.id });
    assert.equal(accepted.ok, true, String(accepted.message || accepted.code || ""));
    for (let round = 0; round < 8 && !env1.session.getLocalRecord().parent; round += 1) {
      env2.exchange(env1);
    }
    assert.equal(env1.session.getLocalRecord().parent?.memberNumber, "2",
      "Transfer Control completes after the handshake");
    assert.ok(env2.session.getLocalRecord().children.some(child =>
      String(child.memberNumber) === "1"));
    assert.equal(env1.session.getLocalRecord().allowControlRestriction, false,
      "transfer clears the old Puppet permission");
    assert.equal(env1.session.getLocalRecord().controlRestriction, null);
    assert.equal(env2.session.getLocalRecord().controlRestriction, null);
    const freshRequest = env2.session.handleAction({
      type: "restrictPuppetControls", puppetMemberNumber: 1, enabled: true
    });
    assert.equal(freshRequest.ok, false,
      "new Puppeteer must obtain fresh explicit permission");
  } finally {
    env1.stop();
    env2.stop();
  }
});

test("Release persistence failure keeps runtime and authoritative restriction state consistent", () => {
  const { env1, env2 } = createPair({ txId: "release-save-failure" });
  try {
    env2.session.handleAction({ type: "restrictionPermission", enabled: true });
    env2.exchange(env1);
    env1.session.handleAction({
      type: "restrictPuppetControls", puppetMemberNumber: 2, enabled: true
    });
    env1.exchange(env2);
    assert.equal(env2.session.getUiSnapshot().restrictionActive, true);
    assert.equal(env2.controlsRestricted(), true);
    env2.store.saveWorldRecords = () => { throw new Error("simulated storage failure"); };
    const acksBefore = env2.sent.filter(item =>
      item.packet.kind === "control-restriction-ack").length;
    env1.session.handleAction({
      type: "restrictPuppetControls", puppetMemberNumber: 2, enabled: false
    });
    env1.pump(env1, env2);
    const acks = env2.sent.filter(item =>
      item.packet.kind === "control-restriction-ack").slice(acksBefore);
    assert.ok(acks.some(item => item.packet.accepted === false &&
      item.packet.code === "PERSISTENCE_FAILED"), "release failure is rejected");
    assert.equal(env2.session.getLocalRecord().controlRestriction?.active, true,
      "active record remains authoritative after failed release save");
    assert.equal(env2.session.getUiSnapshot().restrictionActive, true);
    assert.equal(env2.controlsRestricted(), true,
      "runtime controls still match the authoritative active record");
  } finally {
    env1.stop();
    env2.stop();
  }
});

test("Reconnect cleanup restores ordinary controls even if persistence fails", () => {
  const { env1, env2 } = createPair({ txId: "reconnect-save-failure" });
  try {
    env2.session.handleAction({ type: "restrictionPermission", enabled: true });
    env2.exchange(env1);
    env1.session.handleAction({
      type: "restrictPuppetControls", puppetMemberNumber: 2, enabled: true
    });
    env1.exchange(env2);
    assert.equal(env2.controlsRestricted(), true);
    env2.store.saveWorldRecords = () => { throw new Error("simulated storage failure"); };
    env2.emitWindow("online");
    assert.equal(env2.session.getLocalRecord().controlRestriction, null,
      "reconnect releases the restriction in memory despite save failure");
    assert.equal(env2.session.getUiSnapshot().restrictionActive, false);
    assert.equal(env2.controlsRestricted(), false,
      "ordinary controls are restored despite save failure");
  } finally {
    env1.stop();
    env2.stop();
  }
});
