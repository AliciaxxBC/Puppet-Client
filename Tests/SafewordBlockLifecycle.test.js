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

function safewordBlockActiveState(world, puppet, now) {
  let state = must(Bond.setSafewordBlockPermission(world, puppet, true, now));
  const record = state.accounts[puppet];
  state = must(Bond.setSafewordBlock(
    state, record.parent.memberNumber, puppet, true, now + 1,
    "op-sb-" + now, record.safewordBlockPermissionRevision, 0,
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
  if (options.bond) world = options.bond(world);
  else world = makeBond(world, options.puppeteer || "1", options.puppet || "2",
    options.txId || "bond-12", options.start || 0);
  if (options.mutate) world = options.mutate(world);
  const records = Object.values(world.accounts).map(record => Bond.snapshot(world, record.memberNumber));
  const env1 = createEnv("1", records, { start: 1_000_000 });
  const env2 = createEnv("2", records, { start: 1_000_000 });
  env1.exchange(env2);
  return { world, env1, env2, records };
}

test("Session Safeword-block handshake: OFF -> pending -> enabled -> block pending/active -> releasing -> enabled -> disabled", () => {
  const { env1, env2 } = createPair({ txId: "sb-session-states" });
  try {
    const dom = env1;
    const sub = env2;
    assert.equal(sub.session.getUiSnapshot().safewordBlockState, "permission-disabled");
    assert.equal(sub.session.getUiSnapshot().safewordBlockPermission, false);
    assert.equal(sub.session.getUiSnapshot().safewordBlockActive, false);
    assert.equal(dom.session.getUiSnapshot().safewordBlockPeers["2"].allowed, false);
    assert.equal(dom.session.getUiSnapshot().safewordBlockPeers["2"].state, "permission-disabled");

    // Without explicit Puppet permission the Puppeteer cannot block Safeword.
    const early = dom.session.handleAction({
      type: "blockPuppetSafeword", puppetMemberNumber: 2, enabled: true
    });
    assert.equal(early && early.ok, false);
    assert.equal(dom.session.getUiSnapshot().safewordBlockPeers["2"].pending, false);

    // Puppeteer cannot grant its own Puppet's permission.
    const selfGrant = dom.session.handleAction({ type: "safewordBlockPermission", enabled: true });
    assert.equal(selfGrant && selfGrant.ok, false);

    // Puppet enables permission: pending until Puppeteer validates/acks.
    const beforeGrant = sub.sent.length;
    const grant = sub.session.handleAction({ type: "safewordBlockPermission", enabled: true });
    assert.equal(grant.ok, true, String(grant.message || ""));
    assert.equal(grant.pending, true);
    let snapshot = sub.session.getUiSnapshot();
    assert.equal(snapshot.safewordBlockPermission, true);
    assert.equal(snapshot.safewordBlockState, "permission-pending");
    const permissionPackets = sub.packets("safeword-block-permission", beforeGrant);
    assert.ok(permissionPackets.length >= 1);

    // Forged permission notification from a third account is ignored.
    const forgedSender = dom.sent.length;
    dom.deliver("3", permissionPackets[0].packet);
    assert.equal(dom.sent.slice(forgedSender)
      .some(item => item.packet.kind === "safeword-block-permission-ack"), false);

    // A notification whose claimed permission contradicts the record is rejected.
    const tampered = plain(permissionPackets[0].packet);
    tampered.messageId = "tampered-sb-permission-1";
    tampered.enabled = false;
    if (tampered.record) tampered.record.allowSafewordBlock = true;
    dom.deliver("2", tampered);
    assert.equal(dom.sent.slice(forgedSender)
      .some(item => item.packet.kind === "safeword-block-permission-ack"), false);

    // Genuine handshake confirms permission on both sides.
    dom.exchange(sub);
    assert.ok(dom.sent.some(item => item.target === "2" &&
      item.packet.kind === "safeword-block-permission-ack"));
    assert.equal(sub.session.getUiSnapshot().safewordBlockState, "permission-enabled");
    assert.equal(dom.session.getUiSnapshot().safewordBlockPeers["2"].allowed, true);
    assert.equal(dom.session.getUiSnapshot().safewordBlockPeers["2"].state, "permission-enabled");

    // Puppeteer requests block activation: pending, no success claimed before ack.
    const beforeActivation = dom.sent.length;
    const activate = dom.session.handleAction({
      type: "blockPuppetSafeword", puppetMemberNumber: 2, enabled: true
    });
    assert.equal(activate.ok, true, String(activate.message || ""));
    assert.equal(activate.pending, true);
    assert.equal(dom.session.getUiSnapshot().safewordBlockPeers["2"].pending, true);
    assert.equal(dom.session.getUiSnapshot().safewordBlockPeers["2"].state, "block-pending");
    assert.equal(sub.session.getUiSnapshot().safewordBlockActive, false);
    assert.equal(sub.session.getUiSnapshot().safewordBlockState, "permission-enabled");

    // Puppet applies/persists/verifies, then acknowledges.
    dom.pump(dom, sub);
    assert.equal(sub.session.getUiSnapshot().safewordBlockActive, true);
    assert.equal(sub.session.getUiSnapshot().safewordBlockState, "block-active");
    assert.equal(sub.session.getUiSnapshot().safewordBlock.by, "1");
    const ackPackets = sub.packets("safeword-block-ack");
    assert.ok(ackPackets.length >= 1);
    assert.equal(ackPackets[ackPackets.length - 1].packet.accepted, true);
    assert.equal(ackPackets[ackPackets.length - 1].packet.enabled, true);

    // Puppet cannot revoke permission while the block is active.
    const locked = sub.session.handleAction({ type: "safewordBlockPermission", enabled: false });
    assert.equal(locked && locked.ok, false);
    assert.equal(sub.session.getUiSnapshot().safewordBlockPermission, true);
    assert.equal(sub.session.getUiSnapshot().safewordBlockActive, true);

    // Ack reaches Puppeteer: confirmed active state on both clients.
    sub.pump(sub, dom);
    snapshot = dom.session.getUiSnapshot();
    assert.equal(snapshot.safewordBlockPeers["2"].pending, false);
    assert.equal(snapshot.safewordBlockPeers["2"].state, "block-active");
    assert.equal(snapshot.safewordBlockPeers["2"].active, true);
    assert.equal(snapshot.safewordBlockPeers["2"].error, null);

    // Puppeteer releases: releasing until Puppet confirms.
    const release = dom.session.handleAction({
      type: "blockPuppetSafeword", puppetMemberNumber: 2, enabled: false
    });
    assert.equal(release.ok, true, String(release.message || ""));
    assert.equal(release.pending, true);
    assert.equal(dom.session.getUiSnapshot().safewordBlockPeers["2"].state, "block-releasing");
    assert.equal(sub.session.getUiSnapshot().safewordBlockActive, true);
    dom.pump(dom, sub);
    assert.equal(sub.session.getUiSnapshot().safewordBlockActive, false);
    assert.equal(sub.session.getUiSnapshot().safewordBlockState, "permission-enabled");
    sub.pump(sub, dom);
    snapshot = dom.session.getUiSnapshot();
    assert.equal(snapshot.safewordBlockPeers["2"].pending, false);
    assert.equal(snapshot.safewordBlockPeers["2"].state, "permission-enabled");
    assert.equal(snapshot.safewordBlockPeers["2"].active, false);

    // Permission toggle becomes interactive again and can be revoked.
    const revoke = sub.session.handleAction({ type: "safewordBlockPermission", enabled: false });
    assert.equal(revoke.ok, true, String(revoke.message || ""));
    sub.exchange(dom);
    assert.equal(sub.session.getUiSnapshot().safewordBlockState, "permission-disabled");
    assert.equal(dom.session.getUiSnapshot().safewordBlockPeers["2"].allowed, false);
    assert.equal(dom.session.getUiSnapshot().safewordBlockPeers["2"].state, "permission-disabled");

    const denied = dom.session.handleAction({
      type: "blockPuppetSafeword", puppetMemberNumber: 2, enabled: true
    });
    assert.equal(denied && denied.ok, false);
    assert.equal(sub.session.getUiSnapshot().safewordBlockActive, false);
  } finally {
    env1.stop();
    env2.stop();
  }
});

test("Session rejects stale or malformed Safeword-block requests and reports failure without activating", () => {
  const { env1, env2 } = createPair({ txId: "sb-session-reject" });
  try {
    env2.session.handleAction({ type: "safewordBlockPermission", enabled: true });
    env2.exchange(env1);
    env1.session.handleAction({
      type: "blockPuppetSafeword", puppetMemberNumber: 2, enabled: true
    });
    const packets = env1.packets("safeword-block");
    assert.ok(packets.length >= 1);
    const stale = plain(packets[packets.length - 1].packet);
    stale.messageId = "stale-sb-request-1";
    stale.baseRevision = 99;
    stale.permissionRevision = 999;
    env2.deliver("1", stale);
    assert.equal(env2.session.getUiSnapshot().safewordBlockActive, false);
    const acks = env2.packets("safeword-block-ack");
    assert.ok(acks.length >= 1);
    assert.equal(acks[acks.length - 1].packet.accepted, false);

    // Malformed peer records are rejected cleanly without throwing or replacing state.
    const malformedPeer = plain(env1.session.getLocalRecord());
    malformedPeer.revision += 1;
    malformedPeer.safewordBlock = { active: true };
    env2.deliver("1", { kind: "bond-sync", messageId: "malformed-sb-peer-record", record: malformedPeer });
    const malformedOpPeer = plain(env1.session.getLocalRecord());
    malformedOpPeer.revision += 1;
    malformedOpPeer.lastSafewordBlockOperationId = "bad op id";
    env2.deliver("1", { kind: "bond-sync", messageId: "malformed-sb-peer-op", record: malformedOpPeer });
    assert.equal(env2.session.getUiSnapshot().safewordBlockActive, false);
    assert.equal(env2.session.getLocalRecord().parent.memberNumber, "1",
      "malformed peer records are rejected without replacing the verified record");

    // Malformed request never activates.
    env2.deliver("1", {
      kind: "safeword-block", puppet: "2", enabled: "yes",
      operationId: "bad op id", permissionRevision: 1, baseRevision: 0, bondId: "x"
    });
    assert.equal(env2.session.getUiSnapshot().safewordBlockActive, false);

    // Deliver rejection ack to Puppeteer: pending clears into failed state.
    env2.pump(env2, env1);
    const snapshot = env1.session.getUiSnapshot();
    assert.equal(snapshot.safewordBlockPeers["2"].pending, false);
    assert.equal(snapshot.safewordBlockPeers["2"].state, "block-failed");
    assert.ok(typeof snapshot.safewordBlockPeers["2"].error === "string" &&
      snapshot.safewordBlockPeers["2"].error.length > 0);
  } finally {
    env1.stop();
    env2.stop();
  }
});

test("Session pending Safeword permission and block time out without getting permanently stuck", () => {
  const first = createPair({ txId: "sb-timeout-permission" });
  try {
    first.env2.session.handleAction({ type: "safewordBlockPermission", enabled: true });
    assert.equal(first.env2.session.getUiSnapshot().safewordBlockState, "permission-pending");
    first.env1.session.reconcile();
    first.env2.advance(35_000);
    let snapshot = first.env2.session.getUiSnapshot();
    assert.notEqual(snapshot.safewordBlockState, "permission-pending");
    assert.equal(snapshot.safewordBlockPermission, true);
    const revoke = first.env2.session.handleAction({ type: "safewordBlockPermission", enabled: false });
    assert.equal(revoke.ok, true, String(revoke.message || ""));
  } finally {
    first.env1.stop();
    first.env2.stop();
  }

  const second = createPair({ txId: "sb-timeout-block" });
  try {
    second.env2.session.handleAction({ type: "safewordBlockPermission", enabled: true });
    second.env2.exchange(second.env1);
    second.env1.session.handleAction({
      type: "blockPuppetSafeword", puppetMemberNumber: 2, enabled: true
    });
    assert.equal(second.env1.session.getUiSnapshot().safewordBlockPeers["2"].pending, true);
    second.env1.advance(35_000);
    const snapshot = second.env1.session.getUiSnapshot();
    assert.equal(snapshot.safewordBlockPeers["2"].pending, false);
    assert.equal(snapshot.safewordBlockPeers["2"].state, "block-failed");
    assert.ok(snapshot.safewordBlockPeers["2"].error);
    const retry = second.env1.session.handleAction({
      type: "blockPuppetSafeword", puppetMemberNumber: 2, enabled: true
    });
    assert.equal(retry.ok, true, String(retry.message || ""));
  } finally {
    second.env1.stop();
    second.env2.stop();
  }
});

test("Session duplicate, stale and misdirected acknowledgements are ignored", () => {
  const { env1, env2 } = createPair({ txId: "sb-ack-stale" });
  try {
    env2.session.handleAction({ type: "safewordBlockPermission", enabled: true });
    env2.exchange(env1);
    env1.session.handleAction({
      type: "blockPuppetSafeword", puppetMemberNumber: 2, enabled: true
    });
    env1.pump(env1, env2);
    assert.equal(env2.session.getUiSnapshot().safewordBlockActive, true);
    const ackPackets = env2.packets("safeword-block-ack").filter(item => item.packet.accepted === true);
    assert.ok(ackPackets.length >= 1);
    const firstAck = plain(ackPackets[ackPackets.length - 1].packet);

    const stalePermissionAck = plain(firstAck);
    stalePermissionAck.messageId = "stale-sb-permission-ack-1";
    stalePermissionAck.permissionRevision = Number(stalePermissionAck.permissionRevision) + 99;
    env1.deliver("2", stalePermissionAck);
    assert.equal(env1.session.getUiSnapshot().safewordBlockPeers["2"].pending, true,
      "ack with a stale permission revision is ignored");

    const staleAck = plain(firstAck);
    staleAck.messageId = "stale-sb-ack-1";
    staleAck.bondId = "bond:old-session";
    env1.deliver("2", staleAck);
    assert.equal(env1.session.getUiSnapshot().safewordBlockPeers["2"].pending, true);

    const wrongSenderAck = plain(firstAck);
    wrongSenderAck.messageId = "wrong-sender-sb-ack-1";
    env1.deliver("3", wrongSenderAck);
    assert.equal(env1.session.getUiSnapshot().safewordBlockPeers["2"].pending, true);

    env1.deliver("2", firstAck);
    assert.equal(env1.session.getUiSnapshot().safewordBlockPeers["2"].pending, false);
    assert.equal(env1.session.getUiSnapshot().safewordBlockPeers["2"].state, "block-active");

    env1.deliver("2", firstAck);
    assert.equal(env1.session.getUiSnapshot().safewordBlockPeers["2"].state, "block-active");

    // Misdirected request naming another Puppet is ignored without ack.
    const before = env2.packets("safeword-block-ack").length;
    env2.deliver("1", {
      kind: "safeword-block", puppet: "3", enabled: true,
      operationId: "mis-target-sb-op", permissionRevision: 1, baseRevision: 0,
      bondId: firstAck.bondId
    });
    assert.equal(env2.session.getUiSnapshot().safewordBlockActive, true);
    assert.equal(env2.packets("safeword-block-ack").length, before);
  } finally {
    env1.stop();
    env2.stop();
  }
});

test("Session reconnect releases active Safeword block, keeps permission, and rejects obsolete commands", () => {
  let world = makeBond(Bond.createWorld(["1", "2"]), "1", "2", "sb-reload-base", 0);
  world = safewordBlockActiveState(world, "2", 10_000);
  assert.equal(Bond.isSafewordButtonBlocked(world, "2"), true);
  const snap1 = Bond.snapshot(world, "1");
  const snap2 = Bond.snapshot(world, "2");

  const restarted = createEnv("2", [snap2, snap1], { start: 2_000_000 });
  let fresh = null;
  try {
    const record = restarted.session.getLocalRecord();
    assert.equal(record.safewordBlock, null,
      "reload never silently restores a previous active Safeword block");
    assert.equal(record.allowSafewordBlock, true,
      "permission persists for the same tether");
    assert.equal(restarted.session.getUiSnapshot().safewordBlockActive, false);

    const liveRecords = [...restarted.records.values()].map(plain);
    fresh = createEnv("1", liveRecords, { start: 2_000_001 });
    restarted.exchange(fresh);
    assert.equal(restarted.session.isVerifiedPuppeteer("1"), true);
    assert.equal(fresh.session.isVerifiedPuppet("2"), true);
    assert.equal(restarted.session.getUiSnapshot().safewordBlockState, "permission-enabled");

    const oldRecord = snap2;
    const delayed = Bond.receive(
      Bond.hydrateWorld([record, fresh.session.getLocalRecord()]).state,
      { sender: "1" },
      {
        version: Bond.VERSION, kind: "safeword-block", puppet: "2",
        enabled: true, operationId: "old-session-sb-op",
        permissionRevision: oldRecord.safewordBlockPermissionRevision,
        baseRevision: oldRecord.safewordBlockRevision,
        bondId: oldRecord.parent.bondId
      },
      2_000_002
    );
    assert.equal(delayed.ok, false, "old-session activation after reload is rejected");
    assert.equal(restarted.session.getUiSnapshot().safewordBlockActive, false);

    const request = fresh.session.handleAction({
      type: "blockPuppetSafeword", puppetMemberNumber: 2, enabled: true
    });
    assert.equal(request.ok, true, String(request.message || ""));
    fresh.pump(fresh, restarted);
    assert.equal(restarted.session.getUiSnapshot().safewordBlockActive, true);
  } finally {
    restarted.stop();
    if (fresh) fresh.stop();
  }
});

test("Session Safeword remains usable while blocked, clears block/permission, and blocks stale reactivation", () => {
  const activePair = createPair({ txId: "sb-safeword-active" });
  try {
    activePair.env2.session.handleAction({ type: "safewordBlockPermission", enabled: true });
    activePair.env2.exchange(activePair.env1);
    activePair.env1.session.handleAction({
      type: "blockPuppetSafeword", puppetMemberNumber: 2, enabled: true
    });
    activePair.env1.exchange(activePair.env2);
    assert.equal(activePair.env2.session.getUiSnapshot().safewordBlockActive, true);
    assert.equal(activePair.env1.session.getUiSnapshot().safewordBlockPeers["2"].active, true);

    const staleRequest = plain(activePair.env1.packets("safeword-block").slice(-1)[0].packet);
    staleRequest.messageId = "replayed-sb-after-safeword";

    const before = activePair.env2.sent.length;
    const safe = activePair.env2.session.handleAction({ type: "safeword" });
    assert.equal(safe.ok, true, String(safe.message || ""));
    const record = activePair.env2.session.getLocalRecord();
    assert.equal(record.parent, null, "Safeword releases the tether immediately");
    assert.equal(record.safewordBlock, null, "Safeword clears the Safeword block");
    assert.equal(record.allowSafewordBlock, false, "Safeword clears the tether permission");
    assert.equal(activePair.env2.session.getUiSnapshot().safewordBlockActive, false);
    assert.equal(activePair.env2.session.getUiSnapshot().safewordBlockState, "disconnected");
    assert.ok(activePair.env2.sent.slice(before).some(item =>
      item.target === "1" && item.packet.kind === "safeword"));

    activePair.env2.deliver("1", staleRequest);
    assert.equal(activePair.env2.session.getUiSnapshot().safewordBlockActive, false);
    assert.equal(activePair.env2.session.getLocalRecord().safewordBlock, null);

    activePair.env2.exchange(activePair.env1);
    const ended = activePair.env1.session.getUiSnapshot().safewordBlockPeers["2"];
    assert.equal(Boolean(ended && ended.pending), false);
    assert.equal(Boolean(ended && ended.active), false);
    assert.equal(activePair.env1.session.getLocalRecord().children.length, 0);
  } finally {
    activePair.env1.stop();
    activePair.env2.stop();
  }
});

test("Session release, untethering and Transfer Control clear Safeword block and old permission", () => {
  const releasePair = createPair({ txId: "sb-release" });
  try {
    releasePair.env2.session.handleAction({ type: "safewordBlockPermission", enabled: true });
    releasePair.env2.exchange(releasePair.env1);
    releasePair.env1.session.handleAction({
      type: "blockPuppetSafeword", puppetMemberNumber: 2, enabled: true
    });
    releasePair.env1.exchange(releasePair.env2);
    assert.equal(releasePair.env2.session.getUiSnapshot().safewordBlockActive, true);

    const staleRequest = plain(releasePair.env1.packets("safeword-block").slice(-1)[0].packet);
    staleRequest.messageId = "replayed-sb-after-release";
    const released = releasePair.env1.session.handleAction({
      type: "release", puppetMemberNumber: 2,
      initiatedAt: releasePair.env1.clock.now - Bond.RELEASE_CONFIRM_DELAY_MS
    });
    assert.equal(released.ok, true, String(released.message || ""));
    assert.equal(releasePair.env1.session.getLocalRecord().children.length, 0);
    releasePair.env1.exchange(releasePair.env2);
    assert.equal(releasePair.env2.session.getLocalRecord().parent, null);
    assert.equal(releasePair.env2.session.getLocalRecord().safewordBlock, null);
    assert.equal(releasePair.env2.session.getLocalRecord().allowSafewordBlock, false);
    releasePair.env2.deliver("1", staleRequest);
    assert.equal(releasePair.env2.session.getUiSnapshot().safewordBlockActive, false);
  } finally {
    releasePair.env1.stop();
    releasePair.env2.stop();
  }

  let world = makeBond(Bond.createWorld(["1", "2"]), "1", "2", "sb-transfer-base", 0);
  world = safewordBlockActiveState(world, "2", 10_000);
  const swapped = swapBond(world, "1", "2", "sb-transfer-swap", 100_000);
  assert.equal(Bond.activeBond(swapped, "2", "1"), true);
  assert.equal(Bond.activeBond(swapped, "1", "2"), false);
  assert.equal(swapped.accounts["1"].allowSafewordBlock, false,
    "new Puppet must grant fresh Safeword-block permission");
  assert.equal(swapped.accounts["1"].safewordBlock, null);
  assert.equal(swapped.accounts["2"].safewordBlock, null);

  const oldRecord = world.accounts["2"];
  const delayed = Bond.receive(swapped, { sender: "1" }, {
    version: Bond.VERSION, kind: "safeword-block", puppet: "2",
    enabled: true, operationId: "sb-old-after-transfer",
    permissionRevision: oldRecord.safewordBlockPermissionRevision,
    baseRevision: oldRecord.safewordBlockRevision,
    bondId: oldRecord.parent.bondId
  }, 100_001);
  assert.equal(delayed.ok, false, "old Puppeteer/session cannot reapply after transfer");
  assert.equal(delayed.state.accounts["2"].safewordBlock, null);

  const transferPair = createPair({ txId: "sb-live-transfer" });
  try {
    transferPair.env2.session.handleAction({ type: "safewordBlockPermission", enabled: true });
    transferPair.env2.exchange(transferPair.env1);
    transferPair.env1.session.handleAction({
      type: "blockPuppetSafeword", puppetMemberNumber: 2, enabled: true
    });
    transferPair.env1.exchange(transferPair.env2);
    assert.equal(transferPair.env2.session.getUiSnapshot().safewordBlockActive, true);
    const transfer = transferPair.env1.session.handleAction({
      type: "transfer", puppetMemberNumber: 2,
      initiatedAt: transferPair.env1.clock.now - Bond.TRANSFER_CONFIRM_DELAY_MS
    });
    assert.equal(transfer.ok, true, String(transfer.message || transfer.code || ""));
    transferPair.env1.exchange(transferPair.env2);
    const tx = Object.values(transferPair.env2.session.getWorld().transactions).find(item =>
      item.kind === "swap" && item.phase !== "cancelled" && item.phase !== "completed");
    assert.ok(tx);
    const accepted = transferPair.env2.session.handleAction({ type: "accept", transactionId: tx.id });
    assert.equal(accepted.ok, true, String(accepted.message || accepted.code || ""));
    for (let round = 0; round < 8 && !transferPair.env1.session.getLocalRecord().parent; round += 1) {
      transferPair.env2.exchange(transferPair.env1);
    }
    assert.equal(transferPair.env1.session.getLocalRecord().parent?.memberNumber, "2");
    assert.equal(transferPair.env1.session.getLocalRecord().allowSafewordBlock, false);
    assert.equal(transferPair.env1.session.getLocalRecord().safewordBlock, null);
    assert.equal(transferPair.env2.session.getLocalRecord().safewordBlock, null);
    const freshRequest = transferPair.env2.session.handleAction({
      type: "blockPuppetSafeword", puppetMemberNumber: 1, enabled: true
    });
    assert.equal(freshRequest && freshRequest.ok, false,
      "new Puppeteer must obtain fresh explicit Safeword-block permission");
  } finally {
    transferPair.env1.stop();
    transferPair.env2.stop();
  }
});

test("Session Dom Client block and offline loss preserve or release Safeword block correctly", () => {
  const domPair = createPair({ txId: "sb-dom-preserve" });
  try {
    domPair.env2.session.handleAction({ type: "safewordBlockPermission", enabled: true });
    domPair.env2.exchange(domPair.env1);
    domPair.env1.session.handleAction({
      type: "blockPuppetSafeword", puppetMemberNumber: 2, enabled: true
    });
    domPair.env1.exchange(domPair.env2);
    assert.equal(domPair.env2.session.getUiSnapshot().safewordBlockActive, true);
    const blocked = domPair.env1.session.handleAction({
      type: "dom-block", puppetMemberNumber: 2
    });
    assert.equal(blocked.ok, true, String(blocked.message || blocked.code || ""));
    domPair.env1.exchange(domPair.env2);
    assert.equal(domPair.env2.session.getUiSnapshot().domBlocked, true);
    assert.equal(domPair.env2.session.getUiSnapshot().safewordBlockActive, true,
      "Dom Client block never releases the active Safeword block");
    assert.equal(domPair.env2.session.getLocalRecord().allowSafewordBlock, true);
    assert.equal(domPair.env2.session.getLocalRecord().safewordBlock.active, true);
  } finally {
    domPair.env1.stop();
    domPair.env2.stop();
  }

  const offlinePair = createPair({ txId: "sb-offline-release" });
  try {
    offlinePair.env2.session.handleAction({ type: "safewordBlockPermission", enabled: true });
    offlinePair.env2.exchange(offlinePair.env1);
    offlinePair.env1.session.handleAction({
      type: "blockPuppetSafeword", puppetMemberNumber: 2, enabled: true
    });
    offlinePair.env1.exchange(offlinePair.env2);
    assert.equal(offlinePair.env2.session.getUiSnapshot().safewordBlockActive, true);
    offlinePair.env2.emitWindow("offline");
    assert.equal(offlinePair.env2.session.getLocalRecord().safewordBlock, null,
      "offline transition releases the active block locally");
    assert.equal(offlinePair.env2.session.getLocalRecord().allowSafewordBlock, true,
      "offline cleanup keeps permission for the same tether");
    assert.equal(offlinePair.env2.session.getLocalRecord().parent.memberNumber, "1",
      "offline cleanup keeps the relationship");
    assert.equal(offlinePair.env2.session.getUiSnapshot().safewordBlockActive, false);
  } finally {
    offlinePair.env1.stop();
    offlinePair.env2.stop();
  }
});

test("Safeword-block validators reject malformed acknowledgements and permission revisions", () => {
  const world = safewordBlockActiveState(
    makeBond(Bond.createWorld(["1", "2"]), "1", "2", "sb-validator-base", 0),
    "2", 10_000
  );
  const record = world.accounts["2"];
  const base = {
    version: Bond.VERSION,
    kind: "safeword-block-ack",
    operationId: record.safewordBlock.operationId,
    enabled: true,
    accepted: true,
    bondId: record.parent.bondId,
    blockRevision: record.safewordBlockRevision,
    safewordBlockRevision: record.safewordBlockRevision,
    permissionRevision: record.safewordBlockPermissionRevision
  };
  assert.equal(Bond.validateSafewordBlockAck(world, "2", "1", base).ok, true);
  assert.equal(Bond.validateSafewordBlockAck(world, "2", "1", {
    ...base, permissionRevision: base.permissionRevision + 1
  }).code, "STALE_PERMISSION_REVISION");
  assert.equal(Bond.validateSafewordBlockAck(world, "2", "1", {
    ...base, permissionRevision: undefined
  }).code, "INVALID_ARGUMENT");
  assert.equal(Bond.validateSafewordBlockAck(world, "2", "1", {
    ...base, bondId: "bond:wrong-session"
  }).code, "STALE_SESSION");
  const permissionBase = {
    version: Bond.VERSION,
    kind: "safeword-block-permission",
    operationId: "sbp-validator-1",
    enabled: true,
    permissionRevision: record.safewordBlockPermissionRevision,
    bondId: record.parent.bondId
  };
  assert.equal(Bond.validateSafewordBlockPermissionNotification(world, "2", "1", permissionBase).ok, true);
  assert.equal(Bond.validateSafewordBlockPermissionNotification(world, "2", "1", {
    ...permissionBase, enabled: false
  }).code, "STALE_PERMISSION_STATE");
  assert.equal(Bond.validateSafewordBlockPermissionAck(world, "1", "2", {
    ...permissionBase, operationId: "bad op id"
  }).code, "INVALID_ARGUMENT");
});

test("Session Safeword-block persistence failure fails closed and reconnect cleanup survives save failure", () => {
  const { env1, env2 } = createPair({ txId: "sb-persistence" });
  try {
    env2.session.handleAction({ type: "safewordBlockPermission", enabled: true });
    env2.exchange(env1);
    const request = env1.session.handleAction({
      type: "blockPuppetSafeword", puppetMemberNumber: 2, enabled: true
    });
    assert.equal(request.ok, true, String(request.message || ""));
    env2.store.saveWorldRecords = () => { throw new Error("simulated storage failure"); };
    const ackStart = env2.packets("safeword-block-ack").length;
    env1.pump(env1, env2);
    const acks = env2.packets("safeword-block-ack", 0).slice(ackStart);
    assert.ok(acks.some(item => item.packet.accepted === false &&
      item.packet.code === "PERSISTENCE_FAILED"));
    assert.equal(env2.session.getUiSnapshot().safewordBlockActive, false);
    assert.equal(env2.session.getLocalRecord().safewordBlock, null);
    assert.equal(env1.session.getUiSnapshot().safewordBlockPeers["2"].pending, true);
    env1.pump(env2, env1);
    assert.equal(env1.session.getUiSnapshot().safewordBlockPeers["2"].state, "block-failed");
  } finally {
    env1.stop();
    env2.stop();
  }

  const reconnectPair = createPair({ txId: "sb-reconnect-save" });
  try {
    reconnectPair.env2.session.handleAction({ type: "safewordBlockPermission", enabled: true });
    reconnectPair.env2.exchange(reconnectPair.env1);
    reconnectPair.env1.session.handleAction({
      type: "blockPuppetSafeword", puppetMemberNumber: 2, enabled: true
    });
    reconnectPair.env1.exchange(reconnectPair.env2);
    assert.equal(reconnectPair.env2.session.getUiSnapshot().safewordBlockActive, true);
    reconnectPair.env2.store.saveWorldRecords = () => { throw new Error("simulated storage failure"); };
    reconnectPair.env2.emitWindow("online");
    assert.equal(reconnectPair.env2.session.getLocalRecord().safewordBlock, null,
      "reconnect releases the block in memory despite save failure");
    assert.equal(reconnectPair.env2.session.getLocalRecord().allowSafewordBlock, true);
    assert.equal(reconnectPair.env2.session.getUiSnapshot().safewordBlockActive, false);
  } finally {
    reconnectPair.env1.stop();
    reconnectPair.env2.stop();
  }

  const permissionPair = createPair({ txId: "sb-permission-save" });
  try {
    const originalSave = permissionPair.env2.store.saveWorldRecords;
    permissionPair.env2.store.saveWorldRecords = () => { throw new Error("simulated storage failure"); };
    const sentBefore = permissionPair.env2.sent.length;
    const failedGrant = permissionPair.env2.session.handleAction({
      type: "safewordBlockPermission", enabled: true
    });
    assert.equal(failedGrant && failedGrant.ok, false);
    assert.match(failedGrant.message, /could not be saved/i);
    assert.equal(permissionPair.env2.session.getLocalRecord().allowSafewordBlock, false);
    assert.equal(permissionPair.env2.session.getUiSnapshot().safewordBlockPermission, false);
    assert.notEqual(permissionPair.env2.session.getUiSnapshot().safewordBlockState, "permission-pending");
    assert.equal(permissionPair.env2.packets("safeword-block-permission", sentBefore).length, 0,
      "no permission packet is sent when persisting the permission fails");
    permissionPair.env2.store.saveWorldRecords = originalSave;
    const grant = permissionPair.env2.session.handleAction({
      type: "safewordBlockPermission", enabled: true
    });
    assert.equal(grant.ok, true, String(grant.message || ""));
    permissionPair.env2.exchange(permissionPair.env1);
    assert.equal(permissionPair.env2.session.getUiSnapshot().safewordBlockState, "permission-enabled");

    // Failed revoke also leaves permission ON with no phantom pending operation.
    permissionPair.env2.store.saveWorldRecords = () => { throw new Error("simulated storage failure"); };
    const failedRevoke = permissionPair.env2.session.handleAction({
      type: "safewordBlockPermission", enabled: false
    });
    assert.equal(failedRevoke && failedRevoke.ok, false);
    assert.equal(permissionPair.env2.session.getLocalRecord().allowSafewordBlock, true);
    assert.equal(permissionPair.env2.session.getUiSnapshot().safewordBlockState, "permission-enabled");
  } finally {
    permissionPair.env1.stop();
    permissionPair.env2.stop();
  }

  const releasePair = createPair({ txId: "sb-release-save" });
  try {
    releasePair.env2.session.handleAction({ type: "safewordBlockPermission", enabled: true });
    releasePair.env2.exchange(releasePair.env1);
    releasePair.env1.session.handleAction({
      type: "blockPuppetSafeword", puppetMemberNumber: 2, enabled: true
    });
    releasePair.env1.exchange(releasePair.env2);
    assert.equal(releasePair.env2.session.getUiSnapshot().safewordBlockActive, true);
    const originalSave = releasePair.env2.store.saveWorldRecords;
    releasePair.env2.store.saveWorldRecords = () => { throw new Error("simulated storage failure"); };
    const request = releasePair.env1.session.handleAction({
      type: "blockPuppetSafeword", puppetMemberNumber: 2, enabled: false
    });
    assert.equal(request.ok, true, String(request.message || ""));
    const ackStart = releasePair.env2.packets("safeword-block-ack").length;
    releasePair.env1.pump(releasePair.env1, releasePair.env2);
    const acks = releasePair.env2.packets("safeword-block-ack", ackStart);
    assert.ok(acks.some(item => item.packet.accepted === false &&
      item.packet.code === "PERSISTENCE_FAILED"),
      "failed release persistence is acknowledged as rejected");
    assert.equal(releasePair.env2.session.getUiSnapshot().safewordBlockActive, true,
      "active block stays enforced when release cannot be persisted");
    assert.equal(releasePair.env2.session.getLocalRecord().safewordBlock.active, true);
    releasePair.env1.pump(releasePair.env2, releasePair.env1);
    let snapshot = releasePair.env1.session.getUiSnapshot().safewordBlockPeers["2"];
    assert.equal(snapshot.pending, false);
    assert.equal(snapshot.active, true, "Puppeteer keeps confirmed active state after failed release");
    assert.ok(snapshot.error, "failure is reported without falsely releasing the block");

    // Once storage works again, release succeeds and unlocks both clients.
    releasePair.env2.store.saveWorldRecords = originalSave;
    const retry = releasePair.env1.session.handleAction({
      type: "blockPuppetSafeword", puppetMemberNumber: 2, enabled: false
    });
    assert.equal(retry.ok, true, String(retry.message || ""));
    releasePair.env1.exchange(releasePair.env2);
    assert.equal(releasePair.env2.session.getUiSnapshot().safewordBlockActive, false);
    assert.equal(releasePair.env1.session.getUiSnapshot().safewordBlockPeers["2"].active, false);
  } finally {
    releasePair.env1.stop();
    releasePair.env2.stop();
  }
});
