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

function makeBond(world, puppeteer, puppet, transactionId, startedAt = 0) {
  let state = must(Bond.requestBond(world, puppeteer, puppet, startedAt, transactionId));
  state = must(Bond.acceptRequest(state, puppet, transactionId, startedAt + 1));
  const readyAt = startedAt + 1 + Bond.CONFIRM_DELAY_MS;
  state = must(Bond.confirmTransaction(state, puppeteer, transactionId, readyAt));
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
  state = must(Bond.acceptRequest(state, puppet, transactionId, now + 1));
  return { state, readyAt: now + 1 + Bond.CONFIRM_DELAY_MS };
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
  let state = must(Bond.requestSwap(world, puppeteer, puppet, now, transactionId));
  state = must(Bond.acceptRequest(state, puppet, transactionId, now + 1));
  state = must(Bond.acceptRequest(state, puppeteer, transactionId, now + 2));
  return finishHandshake(state, puppeteer, puppet, transactionId, now + 2 + Bond.CONFIRM_DELAY_MS);
}

test("normal bond needs target acceptance, both five-second confirmations and both finalizations", () => {
  const world = createAccounts("1", "2");
  const { state, readyAt } = startBondHandshake(world, "1", "2", "normal");
  mustFail(Bond.confirmTransaction(state, "1", "normal", readyAt - 1), "CONFIRM_NOT_READY");
  let next = must(Bond.confirmTransaction(state, "1", "normal", readyAt));
  assert.equal(next.transactions.normal.phase, "confirming");
  assert.equal(Bond.activeBond(next, "1", "2"), false);
  next = must(Bond.confirmTransaction(next, "2", "normal", readyAt));
  assert.equal(next.transactions.normal.phase, "confirmed");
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
  mustFail(Bond.releaseBond(state, "2", "2"), "NOT_BONDED");
  state = must(Bond.releaseBond(state, "1", "2"));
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
  state = must(Bond.releaseBond(state, "1", "2"));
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

test("cancelled or offline swap keeps the original bond and drops the reverse proposal", () => {
  let state = makeBond(createAccounts("1", "2"), "1", "2", "original", 0);
  state = must(Bond.requestSwap(state, "1", "2", 20_000, "swap-cancel"));
  state = must(Bond.acceptRequest(state, "2", "swap-cancel", 20_001));
  state = must(Bond.acceptRequest(state, "1", "swap-cancel", 20_002));
  const readyAt = 20_002 + Bond.CONFIRM_DELAY_MS;
  state = must(Bond.confirmTransaction(state, "1", "swap-cancel", readyAt));
  state = must(Bond.confirmTransaction(state, "2", "swap-cancel", readyAt));
  state = must(Bond.prepareTransaction(state, "1", "swap-cancel", readyAt + 1));
  state = must(Bond.prepareTransaction(state, "2", "swap-cancel", readyAt + 1));
  state = must(Bond.finalizeTransaction(state, "1", "swap-cancel", readyAt + 2));
  state = must(Bond.cancelTransaction(state, "2", "swap-cancel", readyAt + 3, "OFFLINE"));
  assert.equal(state.transactions["swap-cancel"].phase, "cancelled");
  assert.equal(Bond.activeBond(state, "1", "2"), true);
  assert.equal(Bond.activeBond(state, "2", "1"), false);
});

test("swap requires Accept from both players before the five-second Confirm countdown", () => {
  let state = makeBond(createAccounts("1", "2"), "1", "2", "swap-base", 0);
  state = must(Bond.requestSwap(state, "1", "2", 20_000, "swap-two-accepts"));
  state = must(Bond.acceptRequest(state, "2", "swap-two-accepts", 20_001));
  assert.equal(state.transactions["swap-two-accepts"].phase, "accepting");
  mustFail(Bond.confirmTransaction(state, "1", "swap-two-accepts", 30_000), "NOT_ACCEPTED");
  mustFail(Bond.acceptRequest(state, "2", "swap-two-accepts", 20_002), "ALREADY_ACCEPTED");
  state = must(Bond.acceptRequest(state, "1", "swap-two-accepts", 20_002));
  const readyAt = 20_002 + Bond.CONFIRM_DELAY_MS;
  mustFail(Bond.confirmTransaction(state, "1", "swap-two-accepts", readyAt - 1), "CONFIRM_NOT_READY");
  state = must(Bond.confirmTransaction(state, "1", "swap-two-accepts", readyAt));
  state = must(Bond.confirmTransaction(state, "2", "swap-two-accepts", readyAt));
  assert.equal(state.transactions["swap-two-accepts"].phase, "confirmed");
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
  mustFail(Bond.requestSwap(state, "1", "2", 40_000, "bad-swap"), "TARGET_HAS_PUPPETEER");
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
  state = must(Bond.acceptRequest(state, "2", "stale", 1));
  state.accounts["1"].revision += 1;
  const result = Bond.confirmTransaction(state, "1", "stale", 1 + Bond.CONFIRM_DELAY_MS);
  assert.equal(result.ok, true);
  assert.equal(result.transaction.phase, "cancelled");
  assert.equal(Bond.activeBond(result.state, "1", "2"), false);
});
