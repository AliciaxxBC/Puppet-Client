"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const Engine = require("../Core/Bond-Engine.js");

const source = fs.readFileSync(require.resolve("../Core/Session.js"), "utf8");

function copy(value) {
  return JSON.parse(JSON.stringify(value));
}

class FakeStore {
  constructor(memberNumber) {
    this.memberNumber = String(memberNumber);
    const world = Engine.createWorld([this.memberNumber]);
    this.own = Engine.snapshot(world, this.memberNumber);
    this.peers = {};
  }
  getRelationshipRecord() { return copy(this.own); }
  getAllRecords() { return [copy(this.own), ...Object.values(this.peers).map(copy)]; }
  getPeerRecord(id) { return copy(this.peers[String(id)] || null); }
  saveWorldRecords(ownRecord, peerRecords) {
    assert.equal(String(ownRecord.memberNumber), this.memberNumber);
    this.own = copy(ownRecord);
    this.peers = Object.fromEntries(peerRecords.map(record => [
      String(record.memberNumber), copy(record)
    ]));
    return true;
  }
}

class FakeBus {
  constructor() {
    this.subscribers = new Map();
    this.timers = new Map();
  }
  transport(memberNumber) {
    const id = String(memberNumber);
    return {
      subscribe: handler => {
        this.subscribers.set(id, handler);
        return () => this.subscribers.delete(id);
      },
      sendRoom: (packet, target) => this.deliver(id, target, packet, "room"),
      sendBeep: (packet, target) => this.deliver(id, target, packet, "beep"),
      close: () => this.subscribers.delete(id)
    };
  }
  deliver(sender, target, packet, channel) {
    const handler = this.subscribers.get(String(target));
    if (handler) {
      // The body deliberately lies. The separate sender envelope is authoritative.
      handler({
        sender: String(sender),
        channel,
        packet: { ...copy(packet), protocol: "PUPPET/1", from: "999999" }
      });
    }
    return true;
  }
  interval(memberNumber, callback) {
    this.timers.set(String(memberNumber), callback);
    return String(memberNumber);
  }
  tick(memberNumber) {
    this.timers.get(String(memberNumber))?.();
  }
}

function createClient(memberNumber, roomMembers, bus, clock, existingStore = null) {
  const store = existingStore || new FakeStore(memberNumber);
  const events = [];
  const dialogs = {
    showIncomingRequest: data => events.push({ type: "incoming-request", data }),
    showIncomingSwapRequest: data => events.push({ type: "incoming-swap", data }),
    showConfirm: data => events.push({ type: "confirm", data }),
    showWaiting: data => events.push({ type: "waiting", data }),
    showMessage: (...args) => events.push({
      type: "message", data: { title: args[0], message: args[1], isError: args[2] }
    })
  };
  const ctx = {
    console,
    Player: { MemberNumber: Number(memberNumber), Name: "Player " + memberNumber },
    ChatRoomCharacter: roomMembers.map(id => ({
      MemberNumber: Number(id), Name: "Player " + id, Nickname: "Player " + id
    })),
    PuppetBondEngine: Engine,
    PuppetClientStorage: {},
    PuppetClientTransport: {},
    setInterval: () => 1,
    clearInterval: () => {},
    Date, Math, JSON, Object, Array, Number, String, Set, Map, Promise,
    TypeError, Error, RangeError
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(source, ctx, { filename: "Session.js" });
  const session = ctx.PuppetClientSession.create({
    memberNumber,
    store,
    transport: bus.transport(memberNumber),
    dialogs,
    now: () => clock.value,
    setInterval: callback => bus.interval(memberNumber, callback),
    clearInterval: () => bus.timers.delete(String(memberNumber))
  });
  return { id: String(memberNumber), store, session, events, ctx };
}

test("three clients complete a two-sided bond; packet-body sender is never trusted", () => {
  const clock = { value: 100000 };
  const bus = new FakeBus();
  const a = createClient(101, [101, 202, 303], bus, clock);
  const b = createClient(202, [101, 202, 303], bus, clock);
  const c = createClient(303, [101, 202, 303], bus, clock);
  const bondSnapshots = [];
  const unsubscribeBondSnapshots = a.session.subscribeChanges(snapshot => bondSnapshots.push(snapshot));

  const request = a.session.handleAction({
    type: "request", targetMemberNumber: 202, targetName: "Player 202"
  });
  assert.equal(request.ok, true);
  assert.equal(b.events.some(event => event.type === "incoming-request"), true);
  const txId = a.store.getRelationshipRecord().pendingTransactionId;
  assert.ok(txId);
  assert.equal(b.store.getRelationshipRecord().pendingTransactionId, txId);

  const duplicate = a.session.handleAction({
    type: "request", targetMemberNumber: 202, targetName: "Player 202"
  });
  assert.equal(duplicate.ok, false);
  assert.equal(b.events.filter(event => event.type === "incoming-request").length, 1);

  const accepted = b.session.handleAction({ type: "accept", transactionId: txId });
  assert.equal(accepted.ok, true);
  assert.equal(a.events.some(event => event.type === "confirm"), true);
  assert.equal(b.events.some(event => event.type === "confirm"), true);

  clock.value += Engine.CONFIRM_DELAY_MS + 1;
  assert.equal(a.session.handleAction({ type: "confirm", transactionId: txId }).ok, true);
  assert.equal(b.session.handleAction({ type: "confirm", transactionId: txId }).ok, true);

  const aw = a.session.getWorld();
  const bw = b.session.getWorld();
  assert.equal(Engine.activeBond(aw, "101", "202"), true);
  assert.equal(Engine.activeBond(bw, "101", "202"), true);
  assert.equal(a.session.isVerifiedPuppet("202"), true);
  assert.equal(b.session.isVerifiedPuppeteer("101"), true);
  assert.equal(bondSnapshots.some(snapshot =>
    snapshot.record?.children?.some(child => String(child.memberNumber) === "202") &&
    snapshot.verifiedPeers.includes("202")
  ), true, "Session subscribers receive the mutually reconciled Puppet list");
  assert.equal(aw.accounts["999999"], undefined);
  assert.equal(bw.accounts["999999"], undefined);

  const loop = b.session.handleAction({
    type: "request", targetMemberNumber: 101, targetName: "Player 101"
  });
  assert.equal(loop.ok, false);
  assert.match(loop.message, /cycle|ancestor|relationship/i);

  const declinedRequest = b.session.handleAction({
    type: "request", targetMemberNumber: 303, targetName: "Player 303"
  });
  assert.equal(declinedRequest.ok, true);
  assert.equal(c.events.some(event => event.type === "incoming-request"), true);
  const declineTx = b.store.getRelationshipRecord().pendingTransactionId;
  assert.ok(declineTx);
  assert.equal(c.session.handleAction({ type: "decline", transactionId: declineTx }).ok, true);
  assert.equal(b.store.getRelationshipRecord().pendingTransactionId, null);
  assert.equal(Engine.activeBond(b.session.getWorld(), "101", "202"), true);

  clock.value += Engine.REQUEST_COOLDOWN_MS + 1;
  assert.equal(c.session.handleAction({ type: "block", memberNumber: 202 }).ok, true);
  const blocked = b.session.handleAction({
    type: "request", targetMemberNumber: 303, targetName: "Player 303"
  });
  assert.equal(blocked.ok, true);
  assert.equal(b.store.getRelationshipRecord().pendingTransactionId, null);
  assert.equal(b.events.some(event => event.type === "message" &&
    /rejected/i.test(String(event.data?.message || ""))), true);

  const unanswered = a.session.handleAction({
    type: "request", targetMemberNumber: 303, targetName: "Player 303"
  });
  assert.equal(unanswered.ok, true);
  assert.ok(a.store.getRelationshipRecord().pendingTransactionId);
  assert.ok(c.store.getRelationshipRecord().pendingTransactionId);
  clock.value += Engine.REQUEST_TTL_MS + 1;
  bus.tick(101);
  bus.tick(303);
  assert.equal(a.store.getRelationshipRecord().pendingTransactionId, null);
  assert.equal(c.store.getRelationshipRecord().pendingTransactionId, null);

  unsubscribeBondSnapshots();
  a.session.stop();
  b.session.stop();
  c.session.stop();
});


test("three-client handshake also completes when the recipient confirms first", () => {
  const clock = { value: 200000 };
  const bus = new FakeBus();
  const a = createClient(111, [111, 222, 333], bus, clock);
  const b = createClient(222, [111, 222, 333], bus, clock);
  const c = createClient(333, [111, 222, 333], bus, clock);

  assert.equal(a.session.handleAction({
    type: "request", targetMemberNumber: 222, targetName: "Player 222"
  }).ok, true);
  const txId = a.store.getRelationshipRecord().pendingTransactionId;
  assert.ok(txId);
  assert.equal(b.session.handleAction({ type: "accept", transactionId: txId }).ok, true);

  clock.value += Engine.CONFIRM_DELAY_MS + 1;
  assert.equal(b.session.handleAction({ type: "confirm", transactionId: txId }).ok, true);
  assert.equal(Engine.activeBond(b.session.getWorld(), "111", "222"), false);
  assert.equal(a.session.handleAction({ type: "confirm", transactionId: txId }).ok, true);

  assert.equal(Engine.activeBond(a.session.getWorld(), "111", "222"), true);
  assert.equal(Engine.activeBond(b.session.getWorld(), "111", "222"), true);
  assert.equal(a.session.isVerifiedPuppet("222"), true);
  assert.equal(b.session.isVerifiedPuppeteer("111"), true);

  a.session.stop();
  b.session.stop();
  c.session.stop();
});

test("offline during confirmation expires and rolls back both account snapshots on reconnect", () => {
  const clock = { value: 300000 };
  const bus = new FakeBus();
  const a = createClient(401, [401, 402], bus, clock);
  const b = createClient(402, [401, 402], bus, clock);

  assert.equal(a.session.handleAction({
    type: "request", targetMemberNumber: 402, targetName: "Player 402"
  }).ok, true);
  const txId = a.store.getRelationshipRecord().pendingTransactionId;
  assert.ok(txId);
  assert.equal(b.session.handleAction({ type: "accept", transactionId: txId }).ok, true);

  clock.value += Engine.CONFIRM_DELAY_MS + 1;
  assert.equal(a.session.handleAction({ type: "confirm", transactionId: txId }).ok, true);
  assert.ok(a.store.getRelationshipRecord().pendingTransactionId);
  assert.ok(b.store.getRelationshipRecord().pendingTransactionId);

  b.session.stop();
  clock.value += Engine.REQUEST_TTL_MS + 1;
  bus.tick(401);
  assert.equal(a.store.getRelationshipRecord().pendingTransactionId, null);
  assert.equal(Engine.activeBond(a.session.getWorld(), "401", "402"), false);

  const reconnectedB = createClient(402, [401, 402], bus, clock, b.store);
  assert.equal(reconnectedB.store.getRelationshipRecord().pendingTransactionId, null);
  assert.equal(Engine.activeBond(reconnectedB.session.getWorld(), "401", "402"), false);

  a.session.stop();
  reconnectedB.session.stop();
});


function completeBond(puppeteer, puppet, clock, puppetId) {
  assert.equal(puppeteer.session.handleAction({
    type: "request",
    targetMemberNumber: puppetId,
    targetName: "Puppet " + puppetId
  }).ok, true);
  const transactionId = puppeteer.store.getRelationshipRecord().pendingTransactionId;
  assert.ok(transactionId);
  assert.equal(puppet.session.handleAction({
    type: "accept",
    transactionId
  }).ok, true);
  clock.value += Engine.CONFIRM_DELAY_MS + 1;
  assert.equal(puppet.session.handleAction({
    type: "confirm",
    transactionId
  }).ok, true);
  assert.equal(puppeteer.session.handleAction({
    type: "confirm",
    transactionId
  }).ok, true);
  return transactionId;
}

test("reload and reconnect re-verify matching records and reject a one-sided update", () => {
  const clock = { value: 700000 };
  const bus = new FakeBus();
  const a = createClient(701, [701, 702, 703], bus, clock);
  const b = createClient(702, [701, 702, 703], bus, clock);
  const c = createClient(703, [701, 702, 703], bus, clock);
  completeBond(a, b, clock, 702);

  assert.equal(a.session.isVerifiedPuppet("702"), true);
  assert.equal(b.session.isVerifiedPuppeteer("701"), true);
  assert.ok(a.store.getPeerRecord("702"));
  assert.ok(b.store.getPeerRecord("701"));

  a.session.stop();
  b.session.stop();
  c.session.stop();

  // Cached account records never restore authority by themselves.
  const aReloaded = createClient(701, [701, 702, 703], bus, clock, a.store);
  assert.equal(aReloaded.session.isVerifiedPuppet("702"), false);

  const bReloaded = createClient(702, [701, 702, 703], bus, clock, b.store);
  assert.equal(bReloaded.session.isVerifiedPuppeteer("701"), true);
  aReloaded.session.reconcile();
  assert.equal(aReloaded.session.isVerifiedPuppet("702"), true);
  assert.equal(bReloaded.session.isVerifiedPuppeteer("701"), true);

  // The Puppet's account now records that the parent edge is gone. Its
  // reconnect sends that newer record; the still-running Puppeteer must revoke.
  bReloaded.session.stop();
  b.store.own.parent = null;
  b.store.own.revision += 1;
  const bAfterMismatch = createClient(702, [701, 702, 703], bus, clock, b.store);
  assert.equal(bAfterMismatch.session.isVerifiedPuppeteer("701"), false);
  assert.equal(aReloaded.session.isVerifiedPuppet("702"), false);
  assert.equal(Engine.activeBond(aReloaded.session.getWorld(), "701", "702"), false);
  assert.equal(Engine.activeBond(bAfterMismatch.session.getWorld(), "701", "702"), false);

  aReloaded.session.stop();
  bAfterMismatch.session.stop();
});

test("periodic record revalidation rejects stale and same-revision conflicting snapshots", () => {
  const clock = { value: 800000 };
  const bus = new FakeBus();
  const a = createClient(801, [801, 802], bus, clock);
  const b = createClient(802, [801, 802], bus, clock);
  completeBond(a, b, clock, 802);

  const known = a.store.getPeerRecord("802");
  assert.ok(known && known.revision > 0);
  const original = JSON.stringify(known);

  // Unsolicited record responses are ignored.
  const unsolicited = JSON.parse(original);
  unsolicited.revision += 10;
  a.session.handleMessage({
    sender: "802",
    channel: "beep",
    packet: { protocol: "PUPPET/1", version: 1, kind: "record-response", record: unsolicited }
  });
  assert.equal(JSON.stringify(a.store.getPeerRecord("802")), original);

  b.session.stop();
  a.session.reconcile();
  const stale = JSON.parse(original);
  stale.revision -= 1;
  a.session.handleMessage({
    sender: "802",
    channel: "beep",
    packet: { protocol: "PUPPET/1", version: 1, kind: "record-response", record: stale }
  });
  const conflicting = JSON.parse(original);
  conflicting.settings.revisionConflict = true;
  a.session.handleMessage({
    sender: "802",
    channel: "beep",
    packet: { protocol: "PUPPET/1", version: 1, kind: "record-response", record: conflicting }
  });
  assert.equal(JSON.stringify(a.store.getPeerRecord("802")), original);
  assert.equal(a.session.isVerifiedPuppet("802"), true, "last confirmed bond remains pending a revalidation response");

  clock.value += 16000;
  bus.tick(801);
  assert.equal(a.session.isVerifiedPuppet("802"), false, "expired revalidation fails closed");
  assert.equal(Engine.activeBond(a.session.getWorld(), "801", "802"), true,
    "stale packets must not rewrite the locally stored bond graph");

  a.session.stop();
});

test("seal, blocks and request cooldown survive Session reload", () => {
  const clock = { value: 900000 };
  const bus = new FakeBus();
  const a = createClient(901, [901, 902, 903], bus, clock);
  const b = createClient(902, [901, 902, 903], bus, clock);
  const c = createClient(903, [901, 902, 903], bus, clock);
  completeBond(a, b, clock, 902);

  assert.equal(a.session.handleAction({ type: "seal", memberNumber: "902" }).ok, true);
  assert.equal(b.session.isSealed(), true);
  assert.equal(a.session.handleAction({ type: "block", memberNumber: "903" }).ok, true);
  const before = JSON.parse(JSON.stringify(b.store.getRelationshipRecord()));
  const ownA = a.store.getRelationshipRecord();
  const cooldown = ownA.cooldowns["902"];
  assert.ok(cooldown > clock.value);
  assert.ok(ownA.blockedMembers.includes("903"));

  b.session.stop();
  const reloadedB = createClient(902, [901, 902, 903], bus, clock, b.store);
  const after = reloadedB.store.getRelationshipRecord();
  assert.equal(reloadedB.session.isSealed(), true);
  assert.deepEqual(after.seal, before.seal);
  assert.deepEqual(after.blockedMembers, before.blockedMembers);
  assert.deepEqual(after.cooldowns, before.cooldowns);
  assert.equal(after.cooldowns["901"] !== undefined, true);

  a.session.stop();
  reloadedB.session.stop();
  c.session.stop();
});


test("getVerifiedRecord hides persisted bonds until both accounts reconcile", () => {
  const clock = { value: 1000000 };
  const bus = new FakeBus();
  const a = createClient(1001, [1001, 1002], bus, clock);
  const b = createClient(1002, [1001, 1002], bus, clock);
  completeBond(a, b, clock, 1002);

  assert.deepEqual(
    a.session.getVerifiedRecord().children.map(child => String(child.memberNumber)),
    ["1002"]
  );
  assert.equal(b.session.getVerifiedRecord().parent.memberNumber, "1001");

  a.session.stop();
  b.session.stop();
  const reloadedA = createClient(1001, [1001, 1002], bus, clock, a.store);
  assert.equal(reloadedA.session.getLocalRecord().children.length, 1);
  assert.equal(reloadedA.session.getVerifiedRecord().children.length, 0,
    "the cached local edge must not be shown before remote confirmation");

  const reloadedB = createClient(1002, [1001, 1002], bus, clock, b.store);
  reloadedA.session.reconcile();
  assert.deepEqual(
    reloadedA.session.getVerifiedRecord().children.map(child => String(child.memberNumber)),
    ["1002"]
  );
  assert.equal(reloadedB.session.getVerifiedRecord().parent.memberNumber, "1001");

  reloadedA.session.stop();
  reloadedB.session.stop();
});
