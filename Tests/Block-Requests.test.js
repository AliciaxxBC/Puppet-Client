"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Bond = require("../Core/Bond-Engine.js");

test("a player can block and later unblock another player's requests", () => {
  let world = Bond.createWorld(["101", "202"]);
  const blocked = Bond.blockPlayer(world, "101", "202", 1000);
  assert.equal(blocked.ok, true);
  world = blocked.state;
  assert.deepEqual(world.accounts["101"].blockedMembers, ["202"]);
  const rejected = Bond.requestBond(world, "202", "101", 1001, "blocked-request");
  assert.equal(rejected.ok, false);
  assert.equal(rejected.code, "BLOCKED");
  const unblocked = Bond.unblockPlayer(world, "101", "202");
  assert.equal(unblocked.ok, true);
  assert.deepEqual(unblocked.state.accounts["101"].blockedMembers, []);
  const allowed = Bond.requestBond(unblocked.state, "202", "101", 20000, "unblocked-request");
  assert.equal(allowed.ok, true);
});
