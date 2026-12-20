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

function createSessionHarness(options = {}) {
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
  for (const record of options.records) records.set(String(record.memberNumber), plain(record));
  const journal = [];
  const acknowledged = new Set();
  const store = {
    memberNumber: "1",
    getAllRecords: () => [...records.values()].map(plain),
    getRelationshipRecord: () => plain(records.get("1")),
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
      return options.beepDelivered === true;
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
  let roomCharacters = [];
  let roomReads = 0;
  const window = {
    console,
    Player: { MemberNumber: 1 },
    PuppetBondEngine: Bond,
    PuppetClientStorage: {},
    PuppetClientTransport: {},
    PuppetClientPuppeteer: {},
    document,
    addEventListener(type, fn) { addListener(windowListeners, type, fn); },
    removeEventListener(type, fn) { removeListener(windowListeners, type, fn); }
  };
  Object.defineProperty(window, "ChatRoomCharacter", {
    enumerable: true,
    configurable: true,
    get() { roomReads += 1; return roomCharacters; },
    set(value) { roomCharacters = value; }
  });
  if (typeof options.roomHook === "function") window.ChatRoomCharacterUpdate = options.roomHook;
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
    memberNumber: "1",
    store,
    transport,
    now: () => clock.now,
    setTimeout: setTimeoutFn,
    clearTimeout: clearTimeoutFn
  });

  return {
    session, window, store, sent, clock, advance,
    handler: () => handler,
    journal: () => journal,
    records,
    roomReads: () => roomReads,
    emitWindow: type => emitListeners(windowListeners, type),
    emitDocument: type => emitListeners(documentListeners, type)
  };
}

test("Puppeteer Safemode requests are confirmed by the receiving Puppet and rejected without permission", () => {
  // Puppet side: account 1 is the Puppet of account 2, and has enabled the permission.
  let world = Bond.createWorld(["1", "2"]);
  world = makeBond(world, "2", "1", "safemode-in", 0);
  world = must(Bond.setAllowPuppeteerSafemode(world, "1", true, 1_000_000));
  const puppetOwn = Bond.snapshot(world, "1");
  const puppetPeer = Bond.snapshot(world, "2");
  const puppetEnv = createSessionHarness({
    records: [puppetOwn, puppetPeer],
    start: 1_000_000,
    beepDelivered: true
  });
  const beforeIn = puppetEnv.sent.length;
  puppetEnv.handler()({
    sender: "2",
    packet: {
      protocol: "PUPPET/1", version: Bond.VERSION, kind: "safemode-set",
      puppet: "1", requestId: "sm-in-1", enabled: true
    }
  });
  assert.equal(puppetEnv.session.getLocalRecord().safemode.enabled, true,
    "receiving Puppet changes its own Safemode state");
  const replies = puppetEnv.sent.slice(beforeIn);
  const result = replies.find(item => item.packet.kind === "safemode-result" && item.packet.requestId === "sm-in-1");
  assert.ok(result, "receiver confirms the operation to the controller");
  assert.equal(result.target, "2");
  assert.equal(result.packet.ok, true);
  assert.equal(result.packet.safemode.enabled, true);
  assert.ok(replies.some(item => item.packet.kind === "bond-sync" && item.target === "2"),
    "updated Puppet record is sent to the controller");
  // A forged sender is rejected and receives an accurate error result.
  const beforeForged = puppetEnv.sent.length;
  puppetEnv.handler()({
    sender: "3",
    packet: {
      protocol: "PUPPET/1", version: Bond.VERSION, kind: "safemode-set",
      puppet: "1", requestId: "sm-forged", enabled: false
    }
  });
  const forgedResult = puppetEnv.sent.slice(beforeForged)
    .find(item => item.packet.kind === "safemode-result" && item.packet.requestId === "sm-forged");
  assert.ok(forgedResult);
  assert.equal(forgedResult.packet.ok, false);
  assert.equal(forgedResult.packet.code, "ACCOUNT_MISSING");
  assert.equal(puppetEnv.session.getLocalRecord().safemode.enabled, true, "forged OFF is rejected");
  puppetEnv.session.stop();

  // Controller side: account 1 is the Puppeteer of account 2 with permission ON.
  let ctrlWorld = Bond.createWorld(["1", "2"]);
  ctrlWorld = makeBond(ctrlWorld, "1", "2", "safemode-out", 0);
  ctrlWorld = must(Bond.setAllowPuppeteerSafemode(ctrlWorld, "2", true, 1_000_000));
  const ctrlEnv = createSessionHarness({
    records: [Bond.snapshot(ctrlWorld, "1"), Bond.snapshot(ctrlWorld, "2")],
    start: 1_000_000,
    beepDelivered: true
  });
  const sentBefore = ctrlEnv.sent.length;
  const pending = ctrlEnv.session.handleAction({
    type: "puppet-safemode", puppetMemberNumber: 2, enabled: true
  });
  assert.equal(pending.ok, true, pending.message);
  assert.equal(pending.pending, true);
  const request = ctrlEnv.sent.slice(sentBefore)
    .find(item => item.packet.kind === "safemode-set" && item.target === "2");
  assert.ok(request, "controller sends a safemode-set request");
  assert.equal(request.packet.enabled, true);
  assert.equal(request.packet.requestId, pending.requestId);
  // Success is not claimed before the receiver confirms.
  assert.ok(ctrlEnv.session.getUiSnapshot().safemode.enabled === false);
  assert.equal(ctrlEnv.session.getUiSnapshot().notice.title, "Safemode request sent");
  ctrlEnv.handler()({
    sender: "2",
    packet: {
      protocol: "PUPPET/1", version: Bond.VERSION, kind: "safemode-result",
      requestId: pending.requestId, ok: true,
      safemode: { enabled: true, protected: true, overridden: false, mode: null, expiresAt: null, remainingMs: null }
    }
  });
  assert.equal(ctrlEnv.session.getUiSnapshot().notice.title, "Safemode confirmed");
  assert.ok(ctrlEnv.session.getUiSnapshot().notice.message.includes("on"));
  // Stale/unknown result ids and wrong senders do not change the notice.
  ctrlEnv.handler()({
    sender: "3",
    packet: {
      protocol: "PUPPET/1", version: Bond.VERSION, kind: "safemode-result",
      requestId: pending.requestId, ok: false, message: "forged"
    }
  });
  assert.equal(ctrlEnv.session.getUiSnapshot().notice.title, "Safemode confirmed");
  ctrlEnv.session.stop();

  // Without permission the controller rejects locally without sending a request.
  let deniedWorld = Bond.createWorld(["1", "2"]);
  deniedWorld = makeBond(deniedWorld, "1", "2", "safemode-denied", 0);
  const deniedEnv = createSessionHarness({
    records: [Bond.snapshot(deniedWorld, "1"), Bond.snapshot(deniedWorld, "2")],
    start: 1_000_000,
    beepDelivered: true
  });
  const deniedCount = deniedEnv.sent.length;
  const denied = deniedEnv.session.handleAction({
    type: "puppet-safemode", puppetMemberNumber: 2, enabled: true
  });
  assert.equal(denied.ok, false);
  assert.match(denied.message, /has not allowed/);
  assert.equal(deniedEnv.sent.slice(deniedCount).some(item => item.packet.kind === "safemode-set"), false);
  deniedEnv.session.stop();
});

test("Safemode permission lock survives reload and reconnection and delayed requests are rejected after revocation", () => {
  let world = Bond.createWorld(["1", "2"]);
  world = makeBond(world, "2", "1", "lock-reload", 0);
  world = must(Bond.setAllowPuppeteerSafemode(world, "1", true, 900_000));
  world = must(Bond.setDomBlock(world, "2", "1", true, 900_001));
  const first = createSessionHarness({
    records: [Bond.snapshot(world, "1"), Bond.snapshot(world, "2")],
    start: 1_000_000,
    beepDelivered: true
  });
  assert.equal(first.session.getUiSnapshot().allowPuppeteerSafemode, true);
  assert.equal(first.session.getUiSnapshot().safemodePermissionLocked, true);
  const lockedDisable = first.session.handleAction({
    type: "allowSafemodePermission", enabled: false
  });
  assert.equal(lockedDisable.ok, false);
  assert.match(lockedDisable.message, /Locked while your Safeword/);
  first.session.stop();

  // A fresh session (reload/reconnect) rebuilds the lock from saved records.
  const second = createSessionHarness({
    records: [...first.records.values()],
    start: 1_010_000,
    beepDelivered: true
  });
  assert.equal(second.session.getUiSnapshot().allowPuppeteerSafemode, true);
  assert.equal(second.session.getUiSnapshot().safemodePermissionLocked, true);
  assert.equal(second.session.handleAction({
    type: "allowSafemodePermission", enabled: false
  }).ok, false, "reconnection does not unlock the permission");

  // The DOM unblocks: unlock without clearing the saved ON permission.
  second.handler()({
    sender: "2",
    packet: {
      protocol: "PUPPET/1", version: Bond.VERSION,
      kind: "dom-unblock", puppet: "1"
    }
  });
  assert.equal(second.session.getUiSnapshot().domBlocked, false);
  assert.equal(second.session.getUiSnapshot().allowPuppeteerSafemode, true);
  assert.equal(second.session.getUiSnapshot().safemodePermissionLocked, false);

  // Revoke, then deliver a delayed request based on the old permission state.
  const revoked = second.session.handleAction({
    type: "allowSafemodePermission", enabled: false
  });
  assert.equal(revoked.ok, true, revoked.message);
  assert.equal(second.session.getLocalRecord().allowPuppeteerSafemode, false);
  const before = second.sent.length;
  second.handler()({
    sender: "2",
    packet: {
      protocol: "PUPPET/1", version: Bond.VERSION, kind: "safemode-set",
      puppet: "1", requestId: "delayed-1", enabled: true
    }
  });
  assert.equal(second.session.getLocalRecord().safemode.enabled, false,
    "delayed request cannot change Safemode after revocation");
  const delayedResult = second.sent.slice(before)
    .find(item => item.packet.kind === "safemode-result" && item.packet.requestId === "delayed-1");
  assert.ok(delayedResult);
  assert.equal(delayedResult.packet.ok, false);
  assert.equal(delayedResult.packet.code, "PERMISSION_DENIED");
  second.session.stop();
});

test("known peers reconcile automatically when they enter the room, avoid duplicate handshakes, and release needs no Puppet acceptance", () => {
  let world = Bond.createWorld(["1", "2"]);
  world = makeBond(world, "1", "2", "auto-room", 0);
  const own = Bond.snapshot(world, "1");
  const peer = Bond.snapshot(world, "2");

  const env = createSessionHarness({ records: [own, peer], start: 1_000_000 });
  assert.equal(env.sent.filter(item => item.channel === "room" && item.packet.kind === "record-request").length, 0,
    "no room handshake starts before the peer is present");

  // The known peer enters the room. Automatic room scan starts reconciliation.
  env.window.ChatRoomCharacter = [{ MemberNumber: 2, Name: "Alice", Nickname: "Alice" }];
  env.advance(2000);
  const roomRequests = env.sent.filter(item =>
    item.channel === "room" && item.packet.kind === "record-request" && item.target === "2"
  );
  assert.equal(roomRequests.length, 1, "room presence triggers automatic reconciliation");
  assert.equal(roomRequests[0].packet.record.memberNumber, "1");

  // Repeated room scans while a response is pending do not send duplicate handshakes.
  env.advance(4000);
  assert.equal(env.sent.filter(item =>
    item.channel === "room" && item.packet.kind === "record-request" && item.target === "2"
  ).length, 1, "handshake is not duplicated while waiting for the response");

  // Authenticated peer record response verifies the saved tether.
  assert.equal(env.session.getVerifiedPeers().includes("2"), false);
  env.handler()({
    sender: "2",
    packet: {
      protocol: "PUPPET/1",
      version: Bond.VERSION,
      kind: "record-response",
      record: peer
    }
  });
  assert.equal(env.session.getVerifiedPeers().includes("2"), true);
  assert.equal(env.session.isVerifiedPuppet("2"), true);

  // Normal Release is completed by the Puppeteer alone after the same-button
  // three-second confirmation: no pending acceptance.
  const before = env.sent.length;
  const tooEarly = env.session.handleAction({ type: "release", puppetMemberNumber: 2, initiatedAt: env.clock.now });
  assert.equal(tooEarly.ok, false, "release cannot happen on the first click");
  const released = env.session.handleAction({
    type: "release", puppetMemberNumber: 2, initiatedAt: env.clock.now - 3000
  });
  assert.equal(released.ok, true, released.message);
  const record = env.session.getLocalRecord();
  assert.equal(record.children.length, 0, "Puppet is released immediately");
  assert.equal(record.pendingTransaction, null, "no release request waits for the Puppet");
  assert.equal(env.sent.slice(before).some(item => item.packet.kind === "release" && item.target === "2"), true);
  assert.ok(env.journal().some(entry => entry.kind === "release" && entry.peer === "2"),
    "release is stored in the durable journal");

  env.session.stop();
});

test("optional game room hook forwards calls, debounces duplicate events, reconciles promptly, and restores on stop", () => {
  let world = Bond.createWorld(["1", "2"]);
  world = makeBond(world, "1", "2", "hook-room", 0);
  const own = Bond.snapshot(world, "1");
  const peer = Bond.snapshot(world, "2");
  let originalCalls = 0;
  const original = function (value) { originalCalls += 1; return value * 2; };
  const env = createSessionHarness({ records: [own, peer], start: 1_000_000, roomHook: original });
  const wrapped = env.window.ChatRoomCharacterUpdate;
  assert.equal(typeof wrapped, "function");
  assert.notEqual(wrapped, original, "session wraps the optional game room hook");
  env.window.ChatRoomCharacter = [{ MemberNumber: 2, Name: "Alice", Nickname: "Alice" }];
  const before = env.sent.length;
  assert.equal(wrapped(4), 8, "hook forwards arguments and return value");
  assert.equal(originalCalls, 1);
  // Bursts of duplicate game notifications share one debounced scan.
  wrapped(1); wrapped(2); wrapped(3);
  assert.equal(originalCalls, 4);
  env.advance(29);
  assert.equal(env.sent.slice(before).filter(item => item.packet.kind === "record-request" && item.target === "2").length, 0);
  env.advance(1);
  const requests = env.sent.slice(before).filter(item => item.packet.kind === "record-request" && item.target === "2");
  assert.equal(requests.length, 1, "one prompt handshake starts after the debounced game event");
  env.handler()({
    sender: "2",
    packet: { protocol: "PUPPET/1", version: Bond.VERSION, kind: "record-response", record: peer }
  });
  assert.equal(env.session.getVerifiedPeers().includes("2"), true);
  const sentBeforeStop = env.sent.length;
  env.session.stop();
  assert.equal(env.window.ChatRoomCharacterUpdate, original, "stop restores the original game hook");
  env.window.ChatRoomCharacter = [{ MemberNumber: 2, Name: "Alice", Nickname: "Alice" }];
  wrapped(5);
  env.advance(10000);
  assert.equal(env.sent.length, sentBeforeStop, "stopped sessions never scan or send after cleanup");
});

test("hidden tab throttles room polling to a bounded fallback", () => {
  const world = Bond.createWorld(["1", "2"]);
  const own = Bond.snapshot(world, "1");
  const env = createSessionHarness({ records: [own], start: 1_000_000, hidden: true });
  const readsAfterStartup = env.roomReads();
  env.advance(14999);
  assert.equal(env.roomReads(), readsAfterStartup, "hidden tab skips normal 2-second room scans");
  env.advance(1);
  assert.ok(env.roomReads() > readsAfterStartup, "hidden tab keeps a bounded 15-second fallback scan");
  env.session.stop();
});

test("visible return reconciles room presence immediately without waiting for a timer", () => {
  let world = Bond.createWorld(["1", "2"]);
  world = makeBond(world, "1", "2", "hidden-room", 0);
  const own = Bond.snapshot(world, "1");
  const peer = Bond.snapshot(world, "2");
  const env = createSessionHarness({ records: [own, peer], start: 1_000_000, hidden: true });
  // A peer arrives while hidden; returning to the tab must verify immediately.
  env.window.ChatRoomCharacter = [{ MemberNumber: 2, Name: "Alice", Nickname: "Alice" }];
  env.window.document.hidden = false;
  const before = env.sent.length;
  env.emitDocument("visibilitychange");
  const requests = env.sent.slice(before).filter(item => item.packet.kind === "record-request" && item.target === "2");
  assert.ok(requests.length >= 1, "visible return scans and reconciles without waiting for a timer");
  env.session.stop();
});
