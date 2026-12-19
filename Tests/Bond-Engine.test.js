"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Bond = require("../Core/Bond-Engine.js");

function must(result) {
  assert.equal(result.ok, true, result.code + ": " + result.message);
  return result.state;
}

function mustFail(result, code) {
  assert.equal(result.ok, false, "Expected failure " + code);
  assert.equal(result.code, code);
  return result.state;
}

function createAccounts(...ids) {
  return Bond.createWorld(ids);
}


class FakeClient {
  constructor(memberNumber, network) {
    this.id = String(memberNumber);
    this.network = network;
    this.online = true;
  }

  sendTo(targetId, packet, now) {
    return this.network.send(this, this.network.clients.get(String(targetId)), packet, now);
  }

  peer(transactionId) {
    const tx = this.network.world.transactions[transactionId];
    if (!tx || (this.id !== tx.requester && this.id !== tx.target)) {
      throw new Error("Client does not belong to this transaction.");
    }
    return this.id === tx.requester ? tx.target : tx.requester;
  }

  request(targetId, transactionId, now) {
    return this.sendTo(targetId, {
      kind: "request",
      target: String(targetId),
      transactionId
    }, now);
  }

  requestSwap(puppetId, transactionId, now) {
    return this.sendTo(puppetId, {
      kind: "swap",
      puppet: String(puppetId),
      transactionId
    }, now);
  }

  accept(transactionId, now) {
    return this.sendTo(this.peer(transactionId), { kind: "accept", transactionId }, now);
  }

  decline(transactionId, now) {
    return this.sendTo(this.peer(transactionId), { kind: "decline", transactionId }, now);
  }

  confirm(transactionId, now) {
    return this.sendTo(this.peer(transactionId), { kind: "confirm", transactionId }, now);
  }

  prepare(transactionId, now) {
    return this.sendTo(this.peer(transactionId), { kind: "prepare", transactionId }, now);
  }

  finalize(transactionId, now) {
    return this.sendTo(this.peer(transactionId), { kind: "finalize", transactionId }, now);
  }

  cancel(transactionId, now, reason) {
    return this.sendTo(this.peer(transactionId), { kind: "cancel", transactionId, reason }, now);
  }
}

class FakeNetwork {
  constructor(...memberNumbers) {
    this.world = createAccounts(...memberNumbers);
    this.clients = new Map(memberNumbers.map(id => [String(id), new FakeClient(id, this)]));
  }

  send(sender, recipient, packet, now) {
    if (!sender || !sender.online || !recipient || !recipient.online) {
      return { ok: false, code: "OFFLINE", state: this.world };
    }
    // The test transport writes the authenticated connection identity into the
    // envelope. Packet body sender/from/role fields are never consulted.
    const result = Bond.receive(
      this.world,
      { sender: sender.id },
      { version: Bond.VERSION, ...packet },
      now
    );
    this.world = result.state || this.world;
    return result;
  }

  tick(now) {
    const result = Bond.expireTransactions(this.world, now);
    this.world = result.state;
    return result;
  }
}

function makeBond(world, puppeteer, puppet, transactionId, startedAt = 0) {
  let state = must(Bond.requestBond(world, puppeteer, puppet, startedAt, transactionId));
  state = must(Bond.acceptRequest(state, puppet, transactionId, startedAt + Bond.ACCEPT_DELAY_MS));
  const readyAt = startedAt + Bond.ACCEPT_DELAY_MS + Bond.CONFIRM_DELAY_MS;
  state = must(Bond.confirmTransaction(state, puppet, transactionId, readyAt));
  state = must(Bond.prepareTransaction(state, puppeteer, transactionId, readyAt + 1));
  state = must(Bond.prepareTransaction(state, puppet, transactionId, readyAt + 1));
  state = must(Bond.finalizeTransaction(state, puppeteer, transactionId, readyAt + 2));
  state = must(Bond.finalizeTransaction(state, puppet, transactionId, readyAt + 2));
  assert.equal(Bond.activeBond(state, puppeteer, puppet), true);
  return state;
}

function startBondHandshake(world, puppeteer, puppet, transactionId, now = 0) {
  let state = must(Bond.requestBond(world, puppeteer, puppet, now, transactionId));
  state = must(Bond.acceptRequest(state, puppet, transactionId, now + Bond.ACCEPT_DELAY_MS));
  return { state, readyAt: now + Bond.ACCEPT_DELAY_MS + Bond.CONFIRM_DELAY_MS };
}

function finishHandshake(world, puppeteer, puppet, transactionId, readyAt) {
  let state = must(Bond.confirmTransaction(world, puppeteer, transactionId, readyAt));
  state = must(Bond.confirmTransaction(state, puppet, transactionId, readyAt));
  state = must(Bond.prepareTransaction(state, puppeteer, transactionId, readyAt + 1));
  state = must(Bond.prepareTransaction(state, puppet, transactionId, readyAt + 1));
  state = must(Bond.finalizeTransaction(state, puppeteer, transactionId, readyAt + 2));
  state = must(Bond.finalizeTransaction(state, puppet, transactionId, readyAt + 2));
  return state;
}

function swapBond(world, puppeteer, puppet, transactionId, now) {
  let state = must(Bond.requestSwap(world, puppeteer, puppet, now, transactionId, now - Bond.TRANSFER_CONFIRM_DELAY_MS));
  state = must(Bond.acceptRequest(state, puppet, transactionId, now));
  state = must(Bond.prepareTransaction(state, puppeteer, transactionId, now + 1));
  state = must(Bond.prepareTransaction(state, puppet, transactionId, now + 1));
  state = must(Bond.finalizeTransaction(state, puppeteer, transactionId, now + 2));
  state = must(Bond.finalizeTransaction(state, puppet, transactionId, now + 2));
  return state;
}

test("normal bond needs immediate target Yes, target three-second confirmation and both finalizations", () => {
  const world = createAccounts("1", "2");
  const { state, readyAt } = startBondHandshake(world, "1", "2", "normal");
  mustFail(Bond.confirmTransaction(state, "2", "normal", readyAt - 1), "CONFIRM_NOT_READY");
  mustFail(Bond.confirmTransaction(state, "1", "normal", readyAt), "FORBIDDEN");
  let next = must(Bond.confirmTransaction(state, "2", "normal", readyAt));
  assert.equal(next.transactions.normal.phase, "confirmed");
  assert.equal(Bond.activeBond(next, "1", "2"), false);
  next = must(Bond.prepareTransaction(next, "1", "normal", readyAt + 1));
  assert.equal(next.transactions.normal.phase, "preparing");
  next = must(Bond.prepareTransaction(next, "2", "normal", readyAt + 1));
  assert.equal(next.transactions.normal.phase, "prepared");
  next = must(Bond.finalizeTransaction(next, "1", "normal", readyAt + 2));
  assert.equal(next.transactions.normal.phase, "finalizing");
  assert.equal(Bond.activeBond(next, "1", "2"), false);
  next = must(Bond.finalizeTransaction(next, "2", "normal", readyAt + 2));
  assert.equal(next.transactions.normal.phase, "completed");
  assert.equal(Bond.activeBond(next, "1", "2"), true);
  assert.deepEqual(next.accounts["2"].parent, { memberNumber: "1", bondId: "bond:normal" });
  assert.equal(Bond.isPuppeteer(next, "1"), true);
  assert.equal(Bond.isPuppet(next, "2"), true);
});

test("decline cancels the request, unlocks both accounts and applies a cooldown", () => {
  let state = createAccounts("1", "2");
  state = must(Bond.requestBond(state, "1", "2", 100, "declined"));
  state = must(Bond.declineRequest(state, "2", "declined", 110));
  assert.equal(state.transactions.declined.phase, "cancelled");
  assert.equal(state.accounts["1"].pendingTransactionId, null);
  assert.equal(state.accounts["2"].pendingTransactionId, null);
  assert.equal(Bond.activeBond(state, "1", "2"), false);
  mustFail(Bond.requestBond(state, "1", "2", 111, "repeat"), "COOLDOWN");
});

test("unanswered requests expire after sixty seconds", () => {
  let state = createAccounts("1", "2");
  state = must(Bond.requestBond(state, "1", "2", 0, "timeout"));
  const result = must(Bond.expireTransactions(state, Bond.REQUEST_TTL_MS));
  state = result;
  assert.equal(state.transactions.timeout.phase, "cancelled");
  assert.equal(state.transactions.timeout.cancelReason, "EXPIRED");
  assert.equal(state.accounts["1"].pendingTransactionId, null);
  assert.equal(state.accounts["2"].pendingTransactionId, null);
  assert.equal(Bond.activeBond(state, "1", "2"), false);
});

test("only the requested player can accept or decline", () => {
  const state = must(Bond.requestBond(createAccounts("1", "2"), "1", "2", 0, "target-only"));
  mustFail(Bond.acceptRequest(state, "1", "target-only", 1), "FORBIDDEN");
  mustFail(Bond.declineRequest(state, "1", "target-only", 1), "FORBIDDEN");
});

test("one account lock blocks repeat and simultaneous competing requests", () => {
  let state = must(Bond.requestBond(createAccounts("1", "2", "3"), "1", "2", 0, "A-B"));
  mustFail(Bond.requestBond(state, "1", "2", 1, "A-B-repeat"), "TRANSACTION_BUSY");
  mustFail(Bond.requestBond(state, "2", "3", 1, "B-C"), "TRANSACTION_BUSY");
  mustFail(Bond.requestBond(state, "3", "1", 1, "C-A"), "TRANSACTION_BUSY");
  assert.equal(Bond.activeBond(state, "1", "2"), false);
  assert.equal(Bond.activeBond(state, "2", "3"), false);
  assert.equal(Bond.activeBond(state, "3", "1"), false);
});

test("one Puppeteer may add multiple Puppets sequentially", () => {
  let state = makeBond(createAccounts("1", "2", "3"), "1", "2", "first", 0);
  state = makeBond(state, "1", "3", "second", 20_000);
  assert.deepEqual(Bond.activeChildren(state, "1"), ["2", "3"]);
});

test("a Puppet may also become a Puppeteer", () => {
  let state = makeBond(createAccounts("1", "2", "3"), "1", "2", "parent", 0);
  state = makeBond(state, "2", "3", "child", 20_000);
  assert.equal(Bond.activeBond(state, "1", "2"), true);
  assert.equal(Bond.activeBond(state, "2", "3"), true);
  assert.equal(Bond.isPuppet(state, "2"), true);
  assert.equal(Bond.isPuppeteer(state, "2"), true);
});

test("direct reverse bond is refused", () => {
  const state = makeBond(createAccounts("1", "2"), "1", "2", "one-way", 0);
  const failed = Bond.requestBond(state, "2", "1", 20_000, "reverse");
  mustFail(failed, "CYCLE");
  assert.equal(Bond.activeBond(failed.state, "1", "2"), true);
  assert.equal(Bond.activeBond(failed.state, "2", "1"), false);
});

test("indirect A-to-B-to-C-to-A loop is refused", () => {
  let state = createAccounts("1", "2", "3");
  state = makeBond(state, "1", "2", "AB", 0);
  state = makeBond(state, "2", "3", "BC", 20_000);
  const failed = Bond.requestBond(state, "3", "1", 40_000, "CA");
  mustFail(failed, "CYCLE");
  assert.equal(Bond.graphError(state), null);
  assert.equal(Bond.activeBond(failed.state, "1", "2"), true);
  assert.equal(Bond.activeBond(failed.state, "2", "3"), true);
});

test("a Puppet cannot accept a second Puppeteer", () => {
  let state = makeBond(createAccounts("1", "2", "3"), "1", "2", "first", 0);
  mustFail(Bond.requestBond(state, "3", "2", 20_000, "second-parent"), "ALREADY_HAS_PUPPETEER");
});

test("only the existing Puppeteer can release; a Puppet has no leave operation", () => {
  let state = makeBond(createAccounts("1", "2"), "1", "2", "release", 0);
  mustFail(Bond.releaseBond(state, "2", "2", 20_000, 17_000), "NOT_BONDED");
  state = must(Bond.releaseBond(state, "1", "2", 20_000, 17_000));
  assert.equal(Bond.activeBond(state, "1", "2"), false);
  assert.equal(state.accounts["2"].parent, null);
  assert.equal(state.accounts["1"].children.length, 0);
});

test("seal is refused when the Puppet has Puppets of their own", () => {
  let state = makeBond(createAccounts("1", "2", "3"), "1", "2", "AB", 0);
  state = makeBond(state, "2", "3", "BC", 20_000);
  mustFail(Bond.sealPuppet(state, "1", "2", 40_000), "PUPPET_HAS_PUPPETS");
});

test("seal blocks Puppeteer features and is removed when the bond is released", () => {
  let state = makeBond(createAccounts("1", "2", "3"), "1", "2", "AB", 0);
  state = must(Bond.sealPuppet(state, "1", "2", 20_000));
  assert.equal(state.accounts["2"].seal.puppeteer, "1");
  assert.equal(state.accounts["1"].sealedPuppets[0].memberNumber, "2");
  mustFail(Bond.requestBond(state, "2", "3", 40_000, "sealed-request"), "SEALED");
  mustFail(Bond.authorizeCommand(state, "2", "3"), "SEALED");
  state = must(Bond.releaseBond(state, "1", "2", 30_000, 27_000));
  assert.equal(state.accounts["2"].seal, null);
  assert.equal(state.accounts["1"].sealedPuppets.length, 0);
});

test("target block list rejects requests and cancels an already pending request", () => {
  let state = must(Bond.requestBond(createAccounts("1", "2"), "1", "2", 0, "pending"));
  state = must(Bond.blockPlayer(state, "2", "1", 10));
  assert.equal(state.transactions.pending.phase, "cancelled");
  mustFail(Bond.requestBond(state, "1", "2", 20_000, "blocked"), "BLOCKED");
});

test("forged sender and role in packet body are ignored in favour of server envelope sender", () => {
  let state = makeBond(createAccounts("1", "2"), "1", "2", "forgery", 0);
  const result = Bond.receive(state,
    { sender: "2" },
    { version: Bond.VERSION, kind: "release", puppet: "2", sender: "1", role: "puppeteer", from: "1" },
    20_000
  );
  mustFail(result, "NOT_BONDED");
  assert.equal(Bond.activeBond(result.state, "1", "2"), true);
});

test("versioned receive rejects unsupported message versions", () => {
  const state = createAccounts("1", "2");
  const result = Bond.receive(state, { sender: "1" }, {
    version: Bond.VERSION + 1,
    kind: "request",
    target: "2",
    transactionId: "wrong-version"
  }, 0);
  mustFail(result, "BAD_VERSION");
  assert.equal(result.state.transactions["wrong-version"], undefined);
});

test("transaction identifiers are bounded and reject unsafe characters", () => {
  const state = createAccounts("1", "2");
  mustFail(Bond.requestBond(state, "1", "2", 0, "bad id"), "INVALID_ARGUMENT");
  mustFail(Bond.requestBond(state, "1", "2", 0, "x".repeat(129)), "INVALID_ARGUMENT");
});

test("cancelled or offline transfer keeps the original bond and drops the reverse proposal", () => {
  let state = makeBond(createAccounts("1", "2"), "1", "2", "original", 0);
  state = must(Bond.requestSwap(state, "1", "2", 20_000, "swap-cancel", 17_000));
  state = must(Bond.acceptRequest(state, "2", "swap-cancel", 20_001));
  state = must(Bond.prepareTransaction(state, "1", "swap-cancel", 20_002));
  state = must(Bond.prepareTransaction(state, "2", "swap-cancel", 20_002));
  state = must(Bond.finalizeTransaction(state, "1", "swap-cancel", 20_003));
  state = must(Bond.cancelTransaction(state, "2", "swap-cancel", 20_004, "OFFLINE"));
  assert.equal(state.transactions["swap-cancel"].phase, "cancelled");
  assert.equal(Bond.activeBond(state, "1", "2"), true);
  assert.equal(Bond.activeBond(state, "2", "1"), false);
});

test("Transfer Control requires a three-second initiation confirmation and immediate receiver Accept", () => {
  let state = makeBond(createAccounts("1", "2"), "1", "2", "swap-base", 0);
  mustFail(Bond.requestSwap(state, "1", "2", 20_000, "transfer-early", 20_000), "TRANSFER_NOT_READY");
  mustFail(Bond.requestSwap(state, "1", "2", 19_999, "transfer-early", 17_001), "TRANSFER_NOT_READY");
  state = must(Bond.requestSwap(state, "1", "2", 20_000, "transfer-ok", 17_000));
  let tx = state.transactions["transfer-ok"];
  assert.equal(tx.phase, "requested");
  assert.deepEqual(tx.acceptedBy, ["1"]);
  assert.deepEqual(tx.confirmedBy, ["1"]);
  mustFail(Bond.acceptRequest(state, "1", "transfer-ok", 20_001), "FORBIDDEN");
  state = must(Bond.acceptRequest(state, "2", "transfer-ok", 20_001));
  tx = state.transactions["transfer-ok"];
  assert.equal(tx.phase, "confirmed", "receiver Accept is the only receiver step");
  assert.deepEqual(tx.confirmedBy, ["1", "2"]);
  assert.equal(Bond.activeBond(state, "1", "2"), true, "original bond stays until the atomic commit");
  assert.equal(Bond.activeBond(state, "2", "1"), false);

  // Declining preserves the original controller.
  let declinedBase = makeBond(createAccounts("1", "2"), "1", "2", "swap-decline-base", 0);
  declinedBase = must(Bond.requestSwap(declinedBase, "1", "2", 20_000, "transfer-decline", 17_000));
  declinedBase = must(Bond.declineRequest(declinedBase, "2", "transfer-decline", 20_001));
  assert.equal(declinedBase.transactions["transfer-decline"].phase, "cancelled");
  assert.equal(Bond.activeBond(declinedBase, "1", "2"), true);
  assert.equal(Bond.activeBond(declinedBase, "2", "1"), false);
});

test("successful swap validates the projected graph and atomically reverses the bond", () => {
  let state = makeBond(createAccounts("1", "2", "3"), "1", "2", "original", 0);
  state = makeBond(state, "2", "3", "B-controls-C", 20_000);
  state = swapBond(state, "1", "2", "swap-success", 40_000);
  assert.equal(Bond.activeBond(state, "1", "2"), false);
  assert.equal(Bond.activeBond(state, "2", "1"), true);
  assert.equal(Bond.activeBond(state, "2", "3"), true);
  assert.equal(state.accounts["1"].parent.memberNumber, "2");
  assert.equal(Bond.graphError(state), null);
});

test("swap is refused if the current Puppeteer already has another Puppeteer", () => {
  let state = makeBond(createAccounts("1", "2", "3"), "1", "2", "A-controls-B", 0);
  state = makeBond(state, "3", "1", "X-controls-A", 20_000);
  mustFail(Bond.requestSwap(state, "1", "2", 40_000, "bad-swap", 37_000), "TARGET_HAS_PUPPETEER");
  assert.equal(Bond.activeBond(state, "1", "2"), true);
  assert.equal(Bond.activeBond(state, "3", "1"), true);
});

test("reconnect clears a one-sided Puppet parent record and frees the Puppet", () => {
  let state = makeBond(createAccounts("1", "2"), "1", "2", "reconcile", 0);
  state.accounts["1"].children = [];
  const result = must(Bond.reconcilePair(state, "1", "2"));
  assert.equal(result.accounts["2"].parent, null);
  assert.equal(result.accounts["1"].children.length, 0);
  assert.equal(Bond.activeBond(result, "1", "2"), false);
});

test("reconnect removes a one-sided Puppeteer child entry", () => {
  let state = makeBond(createAccounts("1", "2"), "1", "2", "reconcile-parent", 0);
  state.accounts["2"].parent = null;
  const result = must(Bond.reconcilePair(state, "1", "2"));
  assert.equal(result.accounts["1"].children.length, 0);
  assert.equal(result.accounts["2"].parent, null);
});

test("reconnect cancels unfinished transactions and preserves completed relationships", () => {
  let state = makeBond(createAccounts("1", "2", "3"), "1", "2", "completed", 0);
  state = must(Bond.requestBond(state, "2", "3", 20_000, "incomplete"));
  const result = must(Bond.reconcileAll(state, 20_001));
  assert.equal(result.transactions.incomplete.phase, "cancelled");
  assert.equal(Bond.activeBond(result, "1", "2"), true);
  assert.equal(Bond.activeBond(result, "2", "3"), false);
});

test("stale revision during a pending transaction cancels before activation", () => {
  let state = must(Bond.requestBond(createAccounts("1", "2"), "1", "2", 0, "stale"));
  state = must(Bond.acceptRequest(state, "2", "stale", Bond.ACCEPT_DELAY_MS));
  state.accounts["1"].revision += 1;
  const result = Bond.confirmTransaction(state, "2", "stale", Bond.ACCEPT_DELAY_MS + Bond.CONFIRM_DELAY_MS);
  assert.equal(result.ok, true);
  assert.equal(result.transaction.phase, "cancelled");
  assert.equal(Bond.activeBond(result.state, "1", "2"), false);
});


test("three fake clients complete a bond through authenticated targeted messages", () => {
  const net = new FakeNetwork("1", "2", "3");
  const a = net.clients.get("1");
  const b = net.clients.get("2");
  const request = a.request("2", "fake-AB", 0);
  assert.equal(request.ok, true);
  assert.equal(request.transaction.requester, "1");

  must(b.accept("fake-AB", 0));
  const readyAt = Bond.ACCEPT_DELAY_MS + Bond.CONFIRM_DELAY_MS;
  mustFail(b.confirm("fake-AB", readyAt - 1), "CONFIRM_NOT_READY");
  mustFail(a.confirm("fake-AB", readyAt), "FORBIDDEN");
  must(b.confirm("fake-AB", readyAt));
  must(a.prepare("fake-AB", readyAt + 1));
  must(b.prepare("fake-AB", readyAt + 1));
  must(a.finalize("fake-AB", readyAt + 2));
  must(b.finalize("fake-AB", readyAt + 2));

  assert.equal(Bond.activeBond(net.world, "1", "2"), true);
  assert.equal(Bond.activeBond(net.world, "2", "1"), false);
  assert.equal(Bond.activeBond(net.world, "2", "3"), false);
});

test("three fake clients cannot create a simultaneous A-B, B-C, C-A transaction cycle", () => {
  const net = new FakeNetwork("1", "2", "3");
  const a = net.clients.get("1");
  const b = net.clients.get("2");
  const c = net.clients.get("3");

  must(a.request("2", "race-AB", 0));
  mustFail(b.request("3", "race-BC", 0), "TRANSACTION_BUSY");
  mustFail(c.request("1", "race-CA", 0), "TRANSACTION_BUSY");
  mustFail(b.request("1", "race-BA", 0), "TRANSACTION_BUSY");

  assert.equal(Bond.activeBond(net.world, "1", "2"), false);
  assert.equal(Bond.activeBond(net.world, "2", "3"), false);
  assert.equal(Bond.activeBond(net.world, "3", "1"), false);
});

test("three fake clients reject a competing requester and repeated request spam", () => {
  const net = new FakeNetwork("1", "2", "3");
  const a = net.clients.get("1");
  const b = net.clients.get("2");
  const c = net.clients.get("3");

  must(a.request("2", "spam-first", 0));
  mustFail(a.request("2", "spam-repeat", 1), "TRANSACTION_BUSY");
  mustFail(c.request("2", "spam-compete", 1), "TRANSACTION_BUSY");
  mustFail(b.request("1", "spam-reverse", 1), "TRANSACTION_BUSY");
  assert.equal(net.world.transactions["spam-repeat"], undefined);
  assert.equal(net.world.transactions["spam-compete"], undefined);
});

test("fake client going offline during a swap leaves the original bond active after expiry", () => {
  let world = makeBond(createAccounts("1", "2", "3"), "1", "2", "offline-base", 0);
  world = makeBond(world, "2", "3", "offline-child", 20_000);
  const net = new FakeNetwork("1", "2", "3");
  net.world = world;
  const a = net.clients.get("1");
  const b = net.clients.get("2");

  must(a.requestSwap("2", "offline-swap", 40_000));
  must(b.accept("offline-swap", 40_001));
  must(a.prepare("offline-swap", 40_002));
  must(b.prepare("offline-swap", 40_002));
  must(a.finalize("offline-swap", 40_003));

  b.online = false;
  const offlineSend = b.finalize("offline-swap", 40_004);
  assert.equal(offlineSend.ok, false);
  assert.equal(offlineSend.code, "OFFLINE");

  net.tick(40_003 + Bond.REQUEST_TTL_MS);
  assert.equal(net.world.transactions["offline-swap"].phase, "cancelled");
  assert.equal(Bond.activeBond(net.world, "1", "2"), true);
  assert.equal(Bond.activeBond(net.world, "2", "1"), false);
  assert.equal(Bond.activeBond(net.world, "2", "3"), true);
});

test("reconnect breaks a mutually matching but corrupted three-player cycle", () => {
  const state = createAccounts("1", "2", "3");
  state.accounts["1"].parent = { memberNumber: "3", bondId: "C-A" };
  state.accounts["1"].children = [{ memberNumber: "2", bondId: "A-B" }];
  state.accounts["2"].parent = { memberNumber: "1", bondId: "A-B" };
  state.accounts["2"].children = [{ memberNumber: "3", bondId: "B-C" }];
  state.accounts["3"].parent = { memberNumber: "2", bondId: "B-C" };
  state.accounts["3"].children = [{ memberNumber: "1", bondId: "C-A" }];

  assert.equal(Bond.graphError(state), "RELATIONSHIP_CYCLE");
  mustFail(Bond.authorizeCommand(state, "1", "2"), "CYCLE");

  const result = Bond.reconcileAll(state, 10_000);
  assert.equal(result.ok, true, result.code + ": " + result.message);
  assert.equal(result.cyclesCleared.length, 3);
  const reconciled = result.state;
  assert.equal(Bond.graphError(reconciled), null);
  for (const id of ["1", "2", "3"]) {
    assert.equal(reconciled.accounts[id].parent, null);
    assert.deepEqual(reconciled.accounts[id].children, []);
  }
});

test("reconnect clears a one-sided seal-only record", () => {
  let state = makeBond(createAccounts("1", "2"), "1", "2", "seal-reconnect", 0);
  state.accounts["1"].children = [];
  state.accounts["2"].parent = null;
  state.accounts["1"].sealedPuppets = [{ memberNumber: "2", bondId: "bond:seal-reconnect" }];
  const result = must(Bond.reconcileAll(state, 20_000));
  assert.equal(result.accounts["1"].sealedPuppets.length, 0);
  assert.equal(result.accounts["2"].seal, null);
});

test("message replay cannot repeat Accept or Confirm state transitions", () => {
  const net = new FakeNetwork("1", "2");
  const a = net.clients.get("1");
  const b = net.clients.get("2");
  must(a.request("2", "replay", 0));
  must(b.accept("replay", Bond.ACCEPT_DELAY_MS));
  mustFail(b.accept("replay", Bond.ACCEPT_DELAY_MS + 1), "FORBIDDEN");
  const readyAt = Bond.ACCEPT_DELAY_MS + Bond.CONFIRM_DELAY_MS;
  mustFail(a.confirm("replay", readyAt), "FORBIDDEN");
  must(b.confirm("replay", readyAt));
  mustFail(b.confirm("replay", readyAt + 1), "NOT_ACCEPTED");
  assert.equal(net.world.transactions.replay.confirmedBy.length, 1);
});


test("pending transaction snapshots are mirrored into both participants' account records", () => {
  let state = must(Bond.requestBond(createAccounts("1", "2"), "1", "2", 0, "persist-pending"));
  assert.equal(state.accounts["1"].pendingTransactionId, "persist-pending");
  assert.equal(state.accounts["2"].pendingTransactionId, "persist-pending");
  assert.deepEqual(state.accounts["1"].pendingTransaction, state.accounts["2"].pendingTransaction);

  state = must(Bond.acceptRequest(state, "2", "persist-pending", Bond.ACCEPT_DELAY_MS));
  assert.deepEqual(state.accounts["1"].pendingTransaction, state.transactions["persist-pending"]);
  assert.deepEqual(state.accounts["2"].pendingTransaction, state.transactions["persist-pending"]);

  const readyAt = Bond.ACCEPT_DELAY_MS + Bond.CONFIRM_DELAY_MS;
  state = must(Bond.confirmTransaction(state, "2", "persist-pending", readyAt));
  assert.deepEqual(state.accounts["1"].pendingTransaction, state.transactions["persist-pending"]);
  assert.deepEqual(state.accounts["2"].pendingTransaction, state.transactions["persist-pending"]);
});

test("reconnect hydrates account snapshots and cancels an unfinished handshake", () => {
  let state = must(Bond.requestBond(createAccounts("1", "2"), "1", "2", 0, "hydrate-pending"));
  state = must(Bond.acceptRequest(state, "2", "hydrate-pending", Bond.ACCEPT_DELAY_MS));
  const restored = Bond.hydrateWorld([
    Bond.snapshot(state, "1"),
    Bond.snapshot(state, "2")
  ]);
  assert.equal(restored.ok, true);
  assert.equal(restored.state.transactions["hydrate-pending"].phase, "accepted");
  const reconciled = must(Bond.reconcileAll(restored.state, 10_000));
  assert.equal(reconciled.transactions["hydrate-pending"].phase, "cancelled");
  assert.equal(reconciled.accounts["1"].pendingTransactionId, null);
  assert.equal(reconciled.accounts["2"].pendingTransactionId, null);
  assert.equal(Bond.activeBond(reconciled, "1", "2"), false);
});

test("reconnect with mismatching pending transaction snapshots cancels the transaction", () => {
  let state = must(Bond.requestBond(createAccounts("1", "2"), "1", "2", 0, "hydrate-conflict"));
  const one = Bond.snapshot(state, "1");
  const two = Bond.snapshot(state, "2");
  two.pendingTransaction.phase = "confirming";
  const restored = Bond.hydrateWorld([one, two]);
  assert.equal(restored.ok, true);
  assert.deepEqual(restored.conflicts, ["hydrate-conflict"]);
  const reconciled = must(Bond.reconcileAll(restored.state, 1_000));
  assert.equal(reconciled.transactions["hydrate-conflict"].phase, "cancelled");
  assert.equal(reconciled.accounts["1"].pendingTransactionId, null);
  assert.equal(reconciled.accounts["2"].pendingTransactionId, null);
});

test("a Puppet reconnecting without the Puppeteer's account record is freed", () => {
  const state = makeBond(createAccounts("1", "2"), "1", "2", "local-puppet-only", 0);
  const puppetOnly = Bond.hydrateWorld([Bond.snapshot(state, "2")]);
  assert.equal(puppetOnly.ok, true);
  assert.ok(puppetOnly.state.accounts["1"]);
  const reconciled = must(Bond.reconcileAll(puppetOnly.state, 50_000));
  assert.equal(reconciled.accounts["2"].parent, null);
  assert.equal(Bond.activeBond(reconciled, "1", "2"), false);
});

test("a Puppeteer reconnecting without the Puppet's account record removes the child link", () => {
  const state = makeBond(createAccounts("1", "2"), "1", "2", "local-holder-only", 0);
  const puppeteerOnly = Bond.hydrateWorld([Bond.snapshot(state, "1")]);
  assert.equal(puppeteerOnly.ok, true);
  const reconciled = must(Bond.reconcileAll(puppeteerOnly.state, 50_000));
  assert.equal(reconciled.accounts["1"].children.length, 0);
  assert.equal(Bond.activeBond(reconciled, "1", "2"), false);
});

test("orphaned pending locks without a transaction snapshot are cleared on reconnect", () => {
  const record = Bond.snapshot(createAccounts("1"), "1");
  record.pendingTransactionId = "missing-transaction";
  record.pendingTransaction = null;
  const restored = Bond.hydrateWorld([record]);
  assert.equal(restored.ok, true);
  assert.deepEqual(restored.orphanedLocks, ["1"]);
  const reconciled = must(Bond.reconcileAll(restored.state, 100));
  assert.equal(reconciled.accounts["1"].pendingTransactionId, null);
  assert.equal(reconciled.accounts["1"].pendingTransaction, null);
});


test("a Puppet who already controls another player can request a second bond with verified ancestry", () => {
  let world = createAccounts("1", "2", "3", "4");
  world = makeBond(world, "1", "2", "first", 0);
  world = makeBond(world, "2", "3", "second", 20_000);
  const partial = Bond.hydrateWorld([
    Bond.snapshot(world, "1"),
    Bond.snapshot(world, "2"),
    Bond.snapshot(world, "4")
  ]);
  assert.equal(partial.ok, true);
  // Member 3 is offline, but that child edge is not part of member 2's
  // Puppeteer ancestry chain and does not create a loop in a new 2 -> 4 edge.
  const request = Bond.requestBond(partial.state, "2", "4", 40_000, "dual-role-third");
  assert.equal(request.ok, true, request.code + ": " + request.message);
  assert.equal(Bond.activeBond(request.state, "1", "2"), true);
  assert.equal(Bond.activeBond(request.state, "2", "3"), false);
});

test("unknown Puppeteer ancestry fails closed rather than assuming no cycle", () => {
  let world = createAccounts("1", "2", "3");
  world = makeBond(world, "1", "2", "ancestor", 0);
  world = makeBond(world, "2", "3", "descendant", 20_000);
  const partial = Bond.hydrateWorld([
    Bond.snapshot(world, "2"),
    Bond.snapshot(world, "3")
  ]);
  assert.equal(partial.ok, true);
  const request = Bond.requestBond(partial.state, "3", "1", 40_000, "missing-ancestry");
  assert.equal(request.ok, false);
  assert.equal(request.code, "ANCESTRY_RECORD_MISMATCH");
});

test("a Puppet with any child entry cannot be sealed even when that child's record is offline", () => {
  let world = createAccounts("1", "2", "3");
  world = makeBond(world, "1", "2", "seal-parent", 0);
  world.accounts["2"].children.push({ memberNumber: "3", bondId: "offline-child" });
  const result = Bond.sealPuppet(world, "1", "2", 20_000);
  mustFail(result, "PUPPET_HAS_PUPPETS");
});

test("Safeword emergency release clears a bond even when sealed and rejects forged senders", () => {
  let state = makeBond(createAccounts("1", "2"), "1", "2", "safeword", 0);
  state = must(Bond.sealPuppet(state, "1", "2", 20_000));
  const forged = Bond.receive(state, { sender: "1" }, {
    version: Bond.VERSION, kind: "safeword"
  }, 30_000);
  mustFail(forged, "NOT_BONDED");
  assert.equal(Bond.activeBond(forged.state, "1", "2"), true);
  state = must(Bond.emergencyRelease(state, "2", 30_001));
  assert.equal(Bond.activeBond(state, "1", "2"), false);
  assert.equal(state.accounts["2"].parent, null);
  assert.equal(state.accounts["2"].seal, null);
  assert.equal(state.accounts["1"].children.length, 0);
  assert.equal(state.accounts["1"].sealedPuppets.length, 0);
});

test("Safeword still clears a local parent claim when the peer snapshot is stale", () => {
  let state = makeBond(createAccounts("1", "2"), "1", "2", "safeword-stale", 0);
  state.accounts["1"].children = [];
  assert.equal(Bond.activeBond(state, "1", "2"), false);
  state = must(Bond.emergencyRelease(state, "2", 20_000));
  assert.equal(state.accounts["2"].parent, null);
});

test("Block Puppeteer is refused while connected or while a transaction is pending", () => {
  const bonded = makeBond(createAccounts("1", "2"), "1", "2", "blocked-bond", 0);
  mustFail(Bond.setLocalBlock(bonded, "1", true, 20_000), "CONNECTED");
  mustFail(Bond.setLocalBlock(bonded, "2", true, 20_000), "CONNECTED");
  const pending = must(Bond.requestBond(createAccounts("1", "2"), "1", "2", 0, "blocked-pending"));
  mustFail(Bond.setLocalBlock(pending, "1", true, 1), "TRANSACTION_BUSY");
  mustFail(Bond.setLocalBlock(pending, "2", true, 1), "TRANSACTION_BUSY");
});

test("Block Puppeteer blocks new requests and can be disabled locally", () => {
  let state = must(Bond.setLocalBlock(createAccounts("1", "2"), "1", true, 0));
  assert.equal(state.accounts["1"].blocked, true);
  mustFail(Bond.requestBond(state, "1", "2", 20_000, "blocked-out"), "BLOCKED");
  mustFail(Bond.requestBond(state, "2", "1", 20_000, "blocked-in"), "BLOCKED");
  state = must(Bond.setLocalBlock(state, "1", false, 30_000));
  assert.equal(state.accounts["1"].blocked, false);
  state = must(Bond.requestBond(state, "1", "2", 40_000, "unblocked"));
  assert.equal(state.transactions.unblocked.phase, "requested");
});

test("legacy saved records without the Block Puppeteer field hydrate as unblocked", () => {
  const legacy = Bond.snapshot(createAccounts("1"), "1");
  delete legacy.blocked;
  const restored = Bond.hydrateWorld([legacy]);
  assert.equal(restored.ok, true, restored.code);
  assert.equal(restored.state.accounts["1"].blocked, false);
});

test("the incoming tether request Yes action is immediate and only Confirm has a three-second delay", () => {
  let state = must(Bond.requestBond(createAccounts("1", "2"), "1", "2", 1000, "gate"));
  assert.equal(state.transactions.gate.acceptReadyAt, 1000);
  mustFail(Bond.acceptRequest(state, "1", "gate", 1000), "FORBIDDEN");
  state = must(Bond.acceptRequest(state, "2", "gate", 1000));
  assert.equal(state.transactions.gate.phase, "accepted");
  assert.equal(state.transactions.gate.confirmReadyAt, 1000 + Bond.CONFIRM_DELAY_MS);
  assert.equal(Bond.activeBond(state, "1", "2"), false);
  mustFail(Bond.confirmTransaction(state, "2", "gate", 1000 + Bond.CONFIRM_DELAY_MS - 1), "CONFIRM_NOT_READY");
  state = must(Bond.confirmTransaction(state, "2", "gate", 1000 + Bond.CONFIRM_DELAY_MS));
  assert.equal(state.transactions.gate.phase, "confirmed");
  // Declining is always immediate.
  let declined = must(Bond.requestBond(createAccounts("1", "2"), "1", "3", 1000, "gate-decline"));
  declined = must(Bond.declineRequest(declined, "3", "gate-decline", 1000));
  assert.equal(declined.transactions["gate-decline"].phase, "cancelled");
});

test("an expired request cannot be accepted late and is treated as a decline", () => {
  const state = must(Bond.requestBond(createAccounts("1", "2"), "1", "2", 0, "late"));
  const expired = must(Bond.expireTransactions(state, Bond.REQUEST_TTL_MS));
  assert.equal(expired.transactions.late.phase, "cancelled");
  assert.equal(expired.transactions.late.cancelReason, "EXPIRED");
  mustFail(Bond.acceptRequest(expired, "2", "late", Bond.REQUEST_TTL_MS + 1), "TRANSACTION_CLOSED");
  mustFail(Bond.confirmTransaction(expired, "2", "late", Bond.REQUEST_TTL_MS + 1), "TRANSACTION_CLOSED");
  assert.equal(expired.accounts["1"].pendingTransactionId, null);
  assert.equal(expired.accounts["2"].pendingTransactionId, null);
  assert.equal(Bond.activeBond(expired, "1", "2"), false);
});

test("Allow Tether Requests defaults to enabled and blocks incoming requests when disabled", () => {
  let state = createAccounts("1", "2", "3");
  assert.equal(state.accounts["2"].allowRequests, true);
  state = must(Bond.setAllowRequests(state, "2", false, 100));
  assert.equal(state.accounts["2"].allowRequests, false);
  mustFail(Bond.requestBond(state, "1", "2", 200, "disabled-target"), "TARGET_REQUESTS_DISABLED");
  // Disabling incoming requests does not stop this player from requesting others.
  state = must(Bond.requestBond(state, "2", "3", 200, "outgoing-allowed"));
  assert.equal(state.transactions["outgoing-allowed"].phase, "requested");
  state = must(Bond.declineRequest(state, "3", "outgoing-allowed", 201));
  // Re-enabling allows new incoming requests again after the cooldown.
  state = must(Bond.setAllowRequests(state, "2", true, 20_000));
  state = must(Bond.requestBond(state, "1", "2", 20_000, "reenabled"));
  assert.equal(state.transactions.reenabled.phase, "requested");
});

test("disabling Allow Tether Requests cancels an incoming pending request safely", () => {
  const pending = must(Bond.requestBond(createAccounts("1", "2"), "1", "2", 0, "incoming-pending"));
  const outcome = Bond.setAllowRequests(pending, "2", false, 10);
  assert.equal(outcome.ok, true, outcome.code + ": " + outcome.message);
  assert.deepEqual(outcome.cancelledTransactions, ["incoming-pending"]);
  const result = outcome.state;
  assert.equal(result.transactions["incoming-pending"].phase, "cancelled");
  assert.equal(result.transactions["incoming-pending"].cancelReason, "REQUESTS_DISABLED");
  assert.equal(result.accounts["1"].pendingTransactionId, null);
  assert.equal(result.accounts["2"].pendingTransactionId, null);
  const late = Bond.acceptRequest(result, "2", "incoming-pending", 30_000);
  mustFail(late, "TRANSACTION_CLOSED");
  assert.equal(Bond.activeBond(result, "1", "2"), false);
});

test("legacy saved records without Allow Tether Requests hydrate as enabled", () => {
  const legacy = Bond.snapshot(createAccounts("1"), "1");
  delete legacy.allowRequests;
  const restored = Bond.hydrateWorld([legacy]);
  assert.equal(restored.ok, true, restored.code);
  assert.equal(restored.state.accounts["1"].allowRequests, true);
});

test("a tethered Puppet keeps Dom Client by default and can be blocked only when eligible", () => {
  let state = makeBond(createAccounts("1", "2", "3"), "1", "2", "dom-default", 0);
  assert.equal(Bond.isDomBlocked(state, "2"), false);
  assert.equal(Bond.canBlockDom(state, "1", "2").ok, true);
  state = must(Bond.setDomBlock(state, "1", "2", true, 20_000));
  assert.equal(Bond.isDomBlocked(state, "2"), true);
  assert.equal(state.accounts["2"].domBlocked.by, "1");
  // A blocked Puppet cannot start outgoing tether requests or swaps.
  mustFail(Bond.requestBond(state, "2", "3", 30_000, "blocked-out"), "DOM_BLOCKED");
  // Commands sent as a Dom Client are rejected while blocked.
  state = must(Bond.setDomBlock(state, "1", "2", false, 35_000));
  assert.equal(Bond.isDomBlocked(state, "2"), false);
  state = must(Bond.requestBond(state, "2", "3", 50_000, "unblocked-out"));
  assert.equal(state.transactions["unblocked-out"].phase, "requested");
});

test("a Puppet with their own Puppets cannot have their Dom Client blocked, even by crafted packet", () => {
  let state = makeBond(createAccounts("1", "2", "3"), "1", "2", "outer", 0);
  state = makeBond(state, "2", "3", "inner", 100_000);
  const check = Bond.canBlockDom(state, "1", "2");
  assert.equal(check.ok, false);
  assert.equal(check.code, "TARGET_HAS_PUPPETS");
  mustFail(Bond.setDomBlock(state, "1", "2", true, 200_000), "TARGET_HAS_PUPPETS");
  mustFail(Bond.receive(state, { sender: "1" }, {
    version: Bond.VERSION, kind: "dom-block", puppet: "2"
  }, 200_000), "TARGET_HAS_PUPPETS");
  assert.equal(Bond.isDomBlocked(state, "2"), false);
  assert.equal(Bond.activeBond(state, "2", "3"), true, "the Puppet's own tether is kept");
  assert.equal(Bond.activeBond(state, "1", "2"), true);
});

test("Dom Client block packets trust only the server envelope sender", () => {
  const state = makeBond(createAccounts("1", "2", "3"), "1", "2", "auth-block", 0);
  // Puppet cannot block their own Dom Client through a packet; only the Puppeteer can.
  mustFail(Bond.receive(state, { sender: "2" }, {
    version: Bond.VERSION, kind: "dom-block", puppet: "1", sender: "1"
  }, 20_000), "NOT_BONDED");
  mustFail(Bond.receive(state, { sender: "3" }, {
    version: Bond.VERSION, kind: "dom-block", puppet: "2", sender: "1"
  }, 20_000), "NOT_BONDED");
  const blocked = must(Bond.receive(state, { sender: "1" }, {
    version: Bond.VERSION, kind: "dom-block", puppet: "2"
  }, 20_000));
  assert.equal(Bond.isDomBlocked(blocked, "2"), true);
  // Unblock is accepted from the Puppet (self-recovery) or the blocking Puppeteer, not others.
  mustFail(Bond.receive(blocked, { sender: "3" }, {
    version: Bond.VERSION, kind: "dom-unblock", puppet: "2"
  }, 21_000), "FORBIDDEN");
  const unblockedBySelf = must(Bond.receive(blocked, { sender: "2" }, {
    version: Bond.VERSION, kind: "dom-unblock", puppet: "2"
  }, 21_000));
  assert.equal(Bond.isDomBlocked(unblockedBySelf, "2"), false);
});

test("release and Safeword clear a Dom Client block while keeping unrelated relationships", () => {
  let state = makeBond(createAccounts("1", "2", "3"), "1", "2", "blocked-puppet", 0);
  state = makeBond(state, "1", "3", "other-puppet", 100_000);
  state = must(Bond.setDomBlock(state, "1", "2", true, 200_000));
  const released = must(Bond.releaseBond(state, "1", "2", 205_000, 202_000));
  assert.equal(Bond.isDomBlocked(released, "2"), false);
  assert.equal(Bond.activeBond(released, "1", "3"), true);
  state = must(Bond.setDomBlock(state, "1", "2", true, 200_000));
  const safe = must(Bond.emergencyRelease(state, "2", 210_000));
  assert.equal(Bond.isDomBlocked(safe, "2"), false);
  assert.equal(Bond.activeBond(safe, "1", "3"), true, "Safeword never removes unrelated Puppets");
});

test("Release is engine-gated for three seconds on the same action before sending", () => {
  let state = makeBond(createAccounts("1", "2"), "1", "2", "release-gate", 0);
  mustFail(Bond.releaseBond(state, "1", "2", 20_000, 20_000), "RELEASE_NOT_READY");
  mustFail(Bond.releaseBond(state, "1", "2", 22_999, 20_000), "RELEASE_NOT_READY");
  mustFail(Bond.releaseBond(state, "1", "2", 90_000, 17_000), "RELEASE_CONFIRM_EXPIRED");
  assert.equal(Bond.activeBond(state, "1", "2"), true, "no release before confirmation");
  state = must(Bond.releaseBond(state, "1", "2", 23_000, 20_000));
  assert.equal(Bond.activeBond(state, "1", "2"), false);
});

test("Safemode blocks requests and accepts until a temporary or permanent override", () => {
  let state = createAccounts("1", "2", "3");
  state = must(Bond.setSafemode(state, "2", true, 100_000));
  assert.equal(Bond.getSafemode(state, "2", 100_000).protected, true);
  mustFail(Bond.requestBond(state, "1", "2", 100_001, "safe-target"), "TARGET_SAFEMODE_ACTIVE");
  mustFail(Bond.requestBond(state, "2", "3", 100_001, "safe-out"), "SAFEMODE_ACTIVE");
  // Temporary override expires and restores Safemode automatically.
  state = must(Bond.setSafemodeOverride(state, "2", "temporary", 60_000, 100_000));
  assert.equal(Bond.getSafemode(state, "2", 100_001).overridden, true);
  assert.equal(Bond.getSafemode(state, "2", 100_001).remainingMs, 59_999);
  state = must(Bond.requestBond(state, "1", "2", 100_002, "safe-override"));
  state = must(Bond.declineRequest(state, "2", "safe-override", 100_003));
  // A backwards wall clock does not extend the temporary override.
  state = must(Bond.touchSafemode(state, 150_000));
  assert.equal(Bond.getSafemode(state, "2", 120_000).overridden, true, "high-water mark blocks rollback extension");
  state = must(Bond.touchSafemode(state, 160_000));
  const expired = Bond.getSafemode(state, "2", 160_000);
  assert.equal(expired.ok, true);
  assert.equal(expired.protected, true, "expiry restores Safemode");
  assert.equal(expired.overridden, false);
  // Permanent override is a separate persisted mode, not a huge timer.
  state = must(Bond.setSafemodeOverride(state, "2", "permanent", 0, 200_000));
  const permanent = Bond.getSafemode(state, "2", 10_000_000);
  assert.equal(permanent.overridden, true);
  assert.equal(permanent.mode, "permanent");
  assert.equal(permanent.expiresAt, null);
  state = must(Bond.setSafemodeOverride(state, "2", "off", 0, 200_001));
  assert.equal(Bond.getSafemode(state, "2", 200_001).protected, true);
});

test("Safemode permission defaults off, belongs to the Puppet and resets with the bond", () => {
  let state = makeBond(createAccounts("1", "2", "3"), "1", "2", "perm-default", 0);
  assert.equal(Bond.snapshot(state, "2").allowPuppeteerSafemode, false);
  // An account without an active Puppeteer cannot enable the permission.
  mustFail(Bond.setAllowPuppeteerSafemode(state, "3", true, 100_000), "NOT_BONDED");
  state = must(Bond.setAllowPuppeteerSafemode(state, "2", true, 100_000));
  assert.equal(Bond.snapshot(state, "2").allowPuppeteerSafemode, true);
  state = must(Bond.setAllowPuppeteerSafemode(state, "2", false, 100_001));
  assert.equal(Bond.snapshot(state, "2").allowPuppeteerSafemode, false);
  // Release clears the permission and a new Puppeteer never inherits it.
  state = must(Bond.setAllowPuppeteerSafemode(state, "2", true, 100_002));
  state = must(Bond.releaseBond(state, "1", "2", 106_000, 103_000));
  assert.equal(Bond.snapshot(state, "2").allowPuppeteerSafemode, false);
  state = makeBond(state, "3", "2", "perm-rebond", 200_000);
  assert.equal(Bond.snapshot(state, "2").allowPuppeteerSafemode, false);
  // Missing values hydrate as disabled; invalid values are rejected.
  const legacy = Bond.snapshot(state, "2");
  delete legacy.allowPuppeteerSafemode;
  const hydrated = Bond.hydrateWorld([legacy]);
  assert.equal(hydrated.ok, true, hydrated.code);
  assert.equal(hydrated.state.accounts["2"].allowPuppeteerSafemode, false);
  const invalid = Bond.snapshot(state, "2");
  invalid.allowPuppeteerSafemode = "yes";
  assert.equal(Bond.hydrateWorld([invalid]).ok, false);
});

test("Safemode permission locks ON while the DOM blocks Safeword and unlocks without clearing it", () => {
  let state = makeBond(createAccounts("1", "2", "3"), "1", "2", "perm-lock", 0);
  // OFF + blocked stays OFF and editable.
  state = must(Bond.setDomBlock(state, "1", "2", true, 20_000));
  assert.equal(Bond.isSafemodePermissionLocked(state.accounts["2"]), false);
  assert.equal(state.accounts["2"].allowPuppeteerSafemode, false);
  // Enabling while blocked is allowed, then the permission locks ON.
  state = must(Bond.setAllowPuppeteerSafemode(state, "2", true, 20_001));
  assert.equal(Bond.isSafemodePermissionLocked(state.accounts["2"]), true);
  mustFail(Bond.setAllowPuppeteerSafemode(state, "2", false, 20_002), "PERMISSION_LOCKED");
  // Repeating enable while locked is a safe no-op that keeps the lock.
  state = must(Bond.setAllowPuppeteerSafemode(state, "2", true, 20_003));
  assert.equal(state.accounts["2"].allowPuppeteerSafemode, true);
  // Reload/reconnection reconstructs the lock from the persisted record.
  const hydrated = Bond.hydrateWorld(Object.values(state.accounts)
    .map(record => Bond.snapshot(state, record.memberNumber)));
  assert.equal(hydrated.ok, true, hydrated.code);
  state = hydrated.state;
  assert.equal(Bond.isSafemodePermissionLocked(state.accounts["2"]), true);
  mustFail(Bond.setAllowPuppeteerSafemode(state, "2", false, 20_004), "PERMISSION_LOCKED");
  // Locking or unlocking the permission never changes the actual Safemode state.
  assert.equal(Bond.getSafemode(state, "2", 20_004).enabled, false);
  // DOM unblocks: checkbox unlocks, permission stays ON, Puppet can now disable it.
  state = must(Bond.setDomBlock(state, "1", "2", false, 30_000));
  assert.equal(Bond.isSafemodePermissionLocked(state.accounts["2"]), false);
  assert.equal(state.accounts["2"].allowPuppeteerSafemode, true);
  state = must(Bond.setAllowPuppeteerSafemode(state, "2", false, 30_001));
  assert.equal(state.accounts["2"].allowPuppeteerSafemode, false);
  // Blocking again with the permission OFF does not silently enable it.
  state = must(Bond.setDomBlock(state, "1", "2", true, 40_000));
  assert.equal(state.accounts["2"].allowPuppeteerSafemode, false);
  assert.equal(Bond.isSafemodePermissionLocked(state.accounts["2"]), false);
  state = must(Bond.setDomBlock(state, "1", "2", false, 41_000));
});

test("remote Safemode ON and OFF require the Puppet permission and current verified Puppeteer authority", () => {
  let state = makeBond(createAccounts("1", "2", "3"), "1", "2", "safemode-remote", 0);
  // Permission OFF rejects both ON and OFF from the Puppeteer and from packets.
  mustFail(Bond.setPuppetSafemode(state, "1", "2", true, 100_000), "PERMISSION_DENIED");
  mustFail(Bond.receive(state, { sender: "1" }, {
    version: Bond.VERSION, kind: "safemode-set", puppet: "2", enabled: true
  }, 100_000), "PERMISSION_DENIED");
  state = must(Bond.setAllowPuppeteerSafemode(state, "2", true, 100_001));
  state = must(Bond.setPuppetSafemode(state, "1", "2", true, 100_002));
  assert.equal(Bond.getSafemode(state, "2", 100_002).enabled, true);
  assert.equal(Bond.getSafemode(state, "2", 100_002).protected, true);
  state = must(Bond.setPuppetSafemode(state, "1", "2", false, 100_003));
  assert.equal(Bond.getSafemode(state, "2", 100_003).enabled, false);
  // Invalid requested state is rejected.
  mustFail(Bond.setPuppetSafemode(state, "1", "2", "yes", 100_004), "INVALID_ARGUMENT");
  mustFail(Bond.receive(state, { sender: "1" }, {
    version: Bond.VERSION, kind: "safemode-set", puppet: "2"
  }, 100_004), "INVALID_ARGUMENT");
  // Other identities, including spoofed packet-body sender fields, are rejected.
  mustFail(Bond.receive(state, { sender: "3" }, {
    version: Bond.VERSION, kind: "safemode-set", puppet: "2", enabled: true, sender: "1"
  }, 100_005), "NOT_BONDED");
  mustFail(Bond.receive(state, { sender: "2" }, {
    version: Bond.VERSION, kind: "safemode-set", puppet: "2", enabled: true
  }, 100_006), "INVALID_ARGUMENT");
  // A Puppeteer cannot grant themselves the permission through any packet.
  mustFail(Bond.receive(state, { sender: "1" }, {
    version: Bond.VERSION, kind: "allow-safemode", puppet: "2", enabled: false
  }, 100_007), "UNKNOWN_MESSAGE");
  assert.equal(Bond.snapshot(state, "2").allowPuppeteerSafemode, true);
  // Revocation is immediate for both operations and rejects delayed old-state requests.
  state = must(Bond.setAllowPuppeteerSafemode(state, "2", false, 100_008));
  mustFail(Bond.setPuppetSafemode(state, "1", "2", true, 100_009), "PERMISSION_DENIED");
  mustFail(Bond.setPuppetSafemode(state, "1", "2", false, 100_010), "PERMISSION_DENIED");
  // An old Puppeteer cannot use a stale permission after release.
  state = must(Bond.setAllowPuppeteerSafemode(state, "2", true, 100_011));
  state = must(Bond.releaseBond(state, "1", "2", 110_000, 103_000));
  mustFail(Bond.setPuppetSafemode(state, "1", "2", true, 110_001), "NOT_BONDED");
});

test("Safeword still clears a locked Dom block and unrelated relationships keep separate Safemode permissions", () => {
  let state = makeBond(createAccounts("1", "2", "3", "4"), "1", "2", "lock-safeword", 0);
  state = makeBond(state, "1", "3", "lock-safeword-other", 100_000);
  state = makeBond(state, "3", "4", "lock-safeword-nested", 200_000);
  state = must(Bond.setAllowPuppeteerSafemode(state, "2", true, 300_000));
  state = must(Bond.setDomBlock(state, "1", "2", true, 300_001));
  assert.equal(Bond.isSafemodePermissionLocked(state.accounts["2"]), true);
  // One Puppet's permission never grants Safemode control over unrelated Puppets.
  mustFail(Bond.setPuppetSafemode(state, "1", "3", true, 300_002), "PERMISSION_DENIED");
  mustFail(Bond.setPuppetSafemode(state, "3", "4", true, 300_003), "PERMISSION_DENIED");
  // Safeword stays available while the permission is locked and clears the
  // block and tether without touching unrelated relationships or Safemode.
  state = must(Bond.emergencyRelease(state, "2", 300_004));
  assert.equal(Bond.isDomBlocked(state, "2"), false);
  assert.equal(state.accounts["2"].allowPuppeteerSafemode, false);
  assert.equal(state.accounts["2"].domBlocked, null);
  assert.equal(Bond.isSafemodePermissionLocked(state.accounts["2"]), false);
  assert.equal(Bond.getSafemode(state, "2", 300_004).enabled, false);
  assert.equal(Bond.activeBond(state, "1", "3"), true);
  assert.equal(Bond.activeBond(state, "3", "4"), true);
});

test("Safeword still works while Safemode is active and protects unrelated tethers", () => {
  let state = makeBond(createAccounts("1", "2", "3"), "1", "2", "safe-safeword", 0);
  state = makeBond(state, "1", "3", "safe-other", 100_000);
  state = must(Bond.setSafemode(state, "2", true, 200_000));
  assert.equal(Bond.getSafemode(state, "2", 200_000).protected, true);
  state = must(Bond.emergencyRelease(state, "2", 200_001));
  assert.equal(Bond.activeBond(state, "1", "2"), false);
  assert.equal(Bond.activeBond(state, "1", "3"), true);
});

test("authorizeCommand rejects a Dom action while the sender's Dom Client block is recorded", () => {
  let state = makeBond(createAccounts("1", "2", "3"), "1", "2", "dom-auth", 0);
  state = makeBond(state, "2", "3", "dom-child", 100_000);
  // Simulate inconsistent saved state; reconciliation clears it, but until then
  // the command path must fail closed and the relationship must remain intact.
  state.accounts["2"].domBlocked = { by: "1", at: 200_000 };
  mustFail(Bond.authorizeCommand(state, "2", "3"), "DOM_BLOCKED");
  assert.equal(Bond.activeBond(state, "2", "3"), true);
  const healed = must(Bond.revalidateDomBlocks(state));
  assert.equal(Bond.isDomBlocked(healed, "2"), false);
  assert.equal(Bond.authorizeCommand(healed, "2", "3").ok, true);
});

test("nested chains keep unrelated relationships through Swap Control", () => {
  let setup = createAccounts("1", "2", "3", "4");
  setup = makeBond(setup, "1", "2", "swap-original", 0);
  setup = makeBond(setup, "1", "4", "unrelated-puppet", 100_000);
  setup = makeBond(setup, "2", "3", "nested-puppet", 200_000);
  const swapped = swapBond(setup, "1", "2", "swap-tx", 300_000);
  assert.equal(Bond.activeBond(swapped, "2", "1"), true, "new Puppeteer is Bob");
  assert.equal(Bond.activeBond(swapped, "1", "2"), false, "no reciprocal tether remains");
  assert.equal(Bond.activeBond(swapped, "2", "3"), true, "Bob keeps Charlie");
  assert.equal(Bond.activeBond(swapped, "1", "4"), true, "Alice keeps David");
  // The new Puppet has their own Puppet, so Bob cannot block Alice's Dom Client.
  assert.equal(Bond.canBlockDom(swapped, "2", "1").code, "TARGET_HAS_PUPPETS");
});
