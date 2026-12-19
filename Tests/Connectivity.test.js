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
  function clearTimeoutFn(id) { timers.delete(id); }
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
  for (const record of options.records) records.set(String(record.memberNumber), plain(record));
  const journal = [];
  const acknowledged = new Set();
  const controlClears = [];
  const imposed = {};
  const store = {
    imposed,
    getImposedControls(peer) {
      return peer === undefined ? plain(imposed) : plain(imposed[String(peer)] || {});
    },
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
    clearControlsForPeer(peer) {
      const key = String(peer);
      controlClears.push(key);
      const removed = Object.values(imposed[key] || {});
      delete imposed[key];
      return { imposed: plain(removed), requested: [] };
    },
    getJournal: () => plain(journal),
    getJournalHealth: () => ({ count: journal.length, softLimit: 80, healthy: journal.length <= 80 })
  };

  let handler = null;
  const sent = [];
  const transportState = {
    roomAvailable: options.roomAvailable !== false,
    beepDelivered: options.beepDelivered === true
  };
  const transport = {
    subscribe(fn) {
      handler = fn;
      return () => { if (handler === fn) handler = null; };
    },
    sendRoom(packet, target) {
      sent.push({ channel: "room", target: String(target), packet: plain(packet) });
      return transportState.roomAvailable;
    },
    sendBeep(packet, target) {
      sent.push({ channel: "beep", target: String(target), packet: plain(packet) });
      return transportState.beepDelivered;
    },
    close() {}
  };

  const listeners = new Map();
  const window = {
    console,
    Player: { MemberNumber: Number(ownId) },
    ChatRoomCharacter: [],
    PuppetBondEngine: Bond,
    PuppetClientStorage: {},
    PuppetClientTransport: {},
    PuppetClientPuppeteer: {},
    navigator: { onLine: true },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (listeners.has(type)) listeners.get(type).delete(fn);
    },
    document: {
      hidden: false,
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        if (listeners.has(type)) listeners.get(type).delete(fn);
      }
    }
  };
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

  return {
    session, window, store, sent, clock, advance, transportState,
    handler: () => handler,
    emit(type) {
      for (const fn of [...(listeners.get(type) || [])]) fn({ type });
    },
    journal: () => journal,
    controlClears,
    records
  };
}

test("ending one tether clears only its controls, queued control commands and runtime enforcement", () => {
  let world = Bond.createWorld(["1", "2", "3"]);
  world = makeBond(world, "1", "2", "conn-clear-controls", 0);
  world = makeBond(world, "1", "3", "conn-clear-controls-3", 100_000);
  const env = createSessionHarness({
    ownId: "1",
    records: [Bond.snapshot(world, "1"), Bond.snapshot(world, "2"), Bond.snapshot(world, "3")],
    beepDelivered: true
  });
  env.store.appendJournal({
    id: "ctrl-ev-2", kind: "control-set", peer: "2", createdAt: env.clock.now,
    payload: { kind: "command", command: "sedate.set", to: "2" }
  });
  env.store.appendJournal({
    id: "ctrl-ev-3", kind: "control-set", peer: "3", createdAt: env.clock.now,
    payload: { kind: "command", command: "luck.set", to: "3" }
  });
  const resets = [];
  const resetsSawImposed = [];
  const cancels = [];
  env.store.imposed["2"] = { sedate: { controlId: "sedate", enabled: true } };
  env.store.imposed["3"] = { luck: { controlId: "luck", enabled: true } };
  env.window.PuppetClientPuppet = {
    resetPuppetControls(peer) {
      const key = String(peer);
      resets.push(key);
      resetsSawImposed.push(Object.keys(env.store.getImposedControls(key)));
      return Promise.resolve(true);
    }
  };
  env.window.PuppetClientPuppeteer = {
    cancelPendingForPeer(peer) { cancels.push(String(peer)); }
  };
  const released = env.session.handleAction({
    type: "release", puppetMemberNumber: 2,
    initiatedAt: env.clock.now - 3000
  });
  assert.equal(released.ok, true, released.message);
  assert.deepEqual(plain(env.controlClears), ["2"], "only the ended relation is cleared");
  assert.deepEqual(resets, ["2"], "the Sub runtime resets only the ended controller's controls");
  assert.deepEqual(resetsSawImposed, [["sedate"]],
    "runtime reset still sees the imposed records before they are cleared from storage");
  assert.deepEqual(plain(env.store.getImposedControls("3")), { luck: { controlId: "luck", enabled: true } },
    "another Puppet's imposed records remain stored");
  assert.deepEqual(cancels, ["2"], "the Puppeteer cancels only the ended Puppet's pending requests");
  const journal = env.journal();
  assert.equal(journal.some(entry => entry.id === "ctrl-ev-2"), false,
    "queued controls for the ended tether are removed");
  assert.equal(journal.some(entry => entry.id === "ctrl-ev-3"), true,
    "queued controls for another Puppet remain");
  assert.ok(journal.some(entry => entry.kind === "release" && entry.peer === "2"));
  env.session.stop();
});

test("duplicate journaled events are acknowledged again and forged acks are rejected", () => {
  let world = Bond.createWorld(["1", "2", "3"]);
  world = makeBond(world, "2", "1", "conn-dup", 0);
  const env = createSessionHarness({
    ownId: "1",
    records: [Bond.snapshot(world, "1"), Bond.snapshot(world, "2")],
    beepDelivered: true
  });
  const releasePacket = {
    protocol: "PUPPET/1", version: Bond.VERSION,
    kind: "release", puppet: "1", eventId: "ev-release-1", messageId: "j-ev-release-1"
  };
  env.handler()({ sender: "2", packet: plain(releasePacket) });
  assert.equal(env.session.getLocalRecord().parent, null, "release is applied");
  let acks = env.sent.filter(item => item.packet.kind === "event-ack" &&
    item.packet.eventId === "ev-release-1" && item.target === "2");
  assert.ok(acks.length >= 1, "first release is acknowledged");
  env.sent.length = 0;

  // Route fallback duplicate delivery (same logical message id) re-acks even
  // though the engine no longer has an active bond to release.
  env.handler()({ sender: "2", packet: plain(releasePacket) });
  acks = env.sent.filter(item => item.packet.kind === "event-ack" &&
    item.packet.eventId === "ev-release-1" && item.target === "2");
  assert.equal(acks.length, 1, "duplicate release still confirms receipt");

  // Journal event acknowledgement must come from the addressed peer only.
  env.store.appendJournal({
    id: "ev-journal-1", kind: "release", peer: "2",
    createdAt: env.clock.now, payload: { kind: "release", puppet: "2" }
  });
  env.handler()({
    sender: "3",
    packet: { protocol: "PUPPET/1", version: Bond.VERSION, kind: "event-ack", eventId: "ev-journal-1", messageId: "forged-1" }
  });
  assert.equal(env.journal().some(entry => entry.id === "ev-journal-1"), true,
    "a forged acknowledgement is ignored");
  env.handler()({
    sender: "2",
    packet: { protocol: "PUPPET/1", version: Bond.VERSION, kind: "event-ack", eventId: "ev-journal-1", messageId: "ack-1" }
  });
  assert.equal(env.journal().some(entry => entry.id === "ev-journal-1"), false,
    "the addressed peer acknowledges the journal entry");
  env.session.stop();
});

test("routing prefers the room in-room, falls back to beep, and keeps journal message identity across routes", () => {
  let world = Bond.createWorld(["1", "2"]);
  world = makeBond(world, "1", "2", "conn-route", 0);
  const env = createSessionHarness({
    ownId: "1",
    records: [Bond.snapshot(world, "1"), Bond.snapshot(world, "2")],
    roomAvailable: true,
    beepDelivered: true
  });
  env.window.ChatRoomCharacter = [{ MemberNumber: 2, Name: "Alice" }];
  const released = env.session.handleAction({
    type: "release", puppetMemberNumber: 2, initiatedAt: env.clock.now - 3000
  });
  assert.equal(released.ok, true, released.message);
  const release = env.sent.find(item => item.packet.kind === "release" && item.target === "2");
  assert.ok(release);
  assert.equal(release.channel, "room", "same-room delivery uses hidden room messaging");
  assert.equal(release.packet.to, "2");
  assert.equal(release.packet.messageId, "j-" + release.packet.eventId);
  const journalId = release.packet.eventId;

  // Simulate the room route being unavailable during the next retry: the same
  // logical event is retried through the account beep with the same id.
  env.transportState.roomAvailable = false;
  env.sent.length = 0;
  env.advance(120000);
  const retries = env.sent.filter(item => item.packet.kind === "release" &&
    item.packet.eventId === journalId);
  const retry = retries.find(item => item.channel === "beep");
  assert.ok(retry, "room route failure falls back to account beep");
  assert.ok(retries.some(item => item.channel === "room"), "the room route was attempted first");
  assert.equal(retry.packet.messageId, "j-" + journalId);
  env.session.stop();
});

test("temporary transport loss keeps the relationship and verification, then recovers on room reappearance", () => {
  let world = Bond.createWorld(["1", "2"]);
  world = makeBond(world, "1", "2", "conn-sticky", 0);
  const own = Bond.snapshot(world, "1");
  const peer = Bond.snapshot(world, "2");
  const env = createSessionHarness({
    ownId: "1",
    records: [own, peer],
    beepDelivered: true
  });
  // Verify the peer.
  env.handler()({
    sender: "2",
    packet: { protocol: "PUPPET/1", version: Bond.VERSION, kind: "record-response", record: peer }
  });
  assert.equal(env.session.isVerifiedPuppet("2"), true);
  assert.equal(env.session.getPeerConnections()["2"].state, "connected");

  // Peer stops answering revalidation. Time passes past request timeout.
  env.advance(60000);
  env.advance(16000);
  assert.equal(env.session.getPeerConnections()["2"].state, "unavailable");
  assert.equal(env.session.isVerifiedPuppet("2"), true,
    "temporary transport failure does not revoke the tether");
  assert.equal(env.session.getVerifiedPeers().includes("2"), true);
  assert.ok((env.session.getLocalRecord().children || []).some(c => String(c.memberNumber) === "2"),
    "relationship record is preserved");
  assert.equal(env.session.getUiSnapshot().peerConnections["2"].state, "unavailable");

  // The peer reappears in the room: reconciliation resumes immediately.
  env.window.ChatRoomCharacter = [{ MemberNumber: 2, Name: "Alice" }];
  env.sent.length = 0;
  env.advance(2000);
  const requests = env.sent.filter(item => item.packet.kind === "record-request" && item.target === "2");
  assert.ok(requests.length >= 1, "room appearance triggers reconciliation");
  assert.equal(requests[0].channel, "room");
  assert.equal(env.session.getPeerConnections()["2"].state, "reconnecting");
  env.handler()({
    sender: "2",
    packet: { protocol: "PUPPET/1", version: Bond.VERSION, kind: "record-response", record: peer }
  });
  assert.equal(env.session.getPeerConnections()["2"].state, "connected");
  assert.equal(env.session.isVerifiedPuppet("2"), true);
  env.session.stop();
});

test("online recovery resets backoff and resumes pending journal delivery without duplicate handshakes", () => {
  let world = Bond.createWorld(["1", "2"]);
  world = makeBond(world, "1", "2", "conn-online", 0);
  const env = createSessionHarness({
    ownId: "1",
    records: [Bond.snapshot(world, "1"), Bond.snapshot(world, "2")],
    beepDelivered: true
  });
  // Deferred release message stays in the journal until acknowledged.
  env.store.appendJournal({
    id: "ev-online-1", kind: "release", peer: "2",
    createdAt: env.clock.now, payload: { kind: "release", puppet: "2" }
  });
  env.window.navigator.onLine = false;
  env.emit("offline");
  assert.equal(env.session.getTransportStatus().online, false);
  env.sent.length = 0;
  env.window.navigator.onLine = true;
  env.emit("online");
  assert.equal(env.session.getTransportStatus().online, true);
  const release = env.sent.find(item => item.packet.kind === "release" &&
    item.packet.eventId === "ev-online-1");
  assert.ok(release, "journal delivery resumes on reconnect");
  assert.equal(release.packet.messageId, "j-ev-online-1");
  env.session.stop();
});

test("same-revision conflicting peer records converge deterministically instead of blocking forever", () => {
  let world = Bond.createWorld(["1", "2"]);
  world = makeBond(world, "1", "2", "conn-conflict", 0);
  const own = Bond.snapshot(world, "1");
  const peer = Bond.snapshot(world, "2");
  // Peer record with same revision but a higher setting value wins on both
  // sides because the tiebreak is deterministic canonical content.
  const peerAlt = plain(peer);
  peerAlt.settings = { z: 1 };
  const conflict = peerAlt.settings.z > (peer.settings.z || 0) ? peerAlt : plain(peer);
  const env = createSessionHarness({
    ownId: "1",
    records: [own, peer],
    beepDelivered: true
  });
  env.handler()({
    sender: "2",
    packet: { protocol: "PUPPET/1", version: Bond.VERSION, kind: "record-response", record: plain(conflict), messageId: "conflict-1" }
  });
  // Either the incoming record is applied or our authoritative snapshot is
  // sent back, but the peer is marked reachable and does not stay pending.
  assert.equal(env.session.getPeerConnections()["2"].state, "connected");
  if (!env.session.getVerifiedPeers().includes("2")) {
    assert.ok(env.sent.some(item => item.packet.kind === "bond-sync" && item.target === "2"),
      "a conflicting peer record returns our snapshot for convergence");
    env.handler()({
      sender: "2",
      packet: { protocol: "PUPPET/1", version: Bond.VERSION, kind: "bond-sync", record: plain(peer), messageId: "conflict-2" }
    });
  }
  assert.equal(env.session.getVerifiedPeers().includes("2"), true);
  env.session.stop();
});

function loadStorage(memberNumber, initial) {
  const player = { MemberNumber: memberNumber, ExtensionSettings: {} };
  if (initial !== undefined) player.ExtensionSettings.PuppetClient = initial;
  let syncCalls = 0;
  const window = {
    console,
    Player: player,
    localStorage: { getItem: () => null },
    ServerPlayerExtensionSettingsSync() { syncCalls += 1; }
  };
  const context = vm.createContext({ window, console });
  vm.runInContext(storageSource, context, { filename: "Core/Storage.js" });
  return {
    window, player,
    create: () => window.PuppetClientStorage.create(memberNumber),
    syncCalls: () => syncCalls
  };
}

test("identical relationship saves do not write ExtensionSettings and the journal has a hard bound", () => {
  const env = loadStorage("1");
  const store = env.create();
  const before = env.syncCalls();
  const record = store.getRelationshipRecord();
  store.saveRelationshipRecord(record);
  store.saveWorldRecords(record, []);
  assert.equal(env.syncCalls(), before, "unchanged snapshots cause no server sync");
  record.settings = { changed: true };
  store.saveRelationshipRecord(record);
  assert.equal(env.syncCalls(), before + 1, "real changes still persist");

  for (let i = 0; i < 400; i += 1) {
    store.appendJournal({
      id: "bound-" + i, kind: "release", peer: "2",
      createdAt: i, payload: { kind: "release", puppet: "2" }
    });
  }
  assert.equal(store.getJournal().length, 400);
  assert.throws(() => store.appendJournal({
    id: "bound-overflow", kind: "release", peer: "2",
    createdAt: 500, payload: { kind: "release", puppet: "2" }
  }), /journal is full/);
  assert.equal(store.getJournal().length, 400, "no existing event is dropped on overflow");
});
