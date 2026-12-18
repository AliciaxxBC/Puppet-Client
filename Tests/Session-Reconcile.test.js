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

  const window = {
    console,
    Player: { MemberNumber: 1 },
    ChatRoomCharacter: [],
    PuppetBondEngine: Bond,
    PuppetClientStorage: {},
    PuppetClientTransport: {},
    PuppetClientPuppeteer: {}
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
    records
  };
}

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
