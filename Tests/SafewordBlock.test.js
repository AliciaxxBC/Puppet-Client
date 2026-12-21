"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Bond = require("../Core/Bond-Engine.js");

const root = path.resolve(__dirname, "..");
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

function grantSafewordBlock(world, puppet, now = 10_000) {
  return must(Bond.setSafewordBlockPermission(world, puppet, true, now));
}

function activateSafewordBlock(world, puppeteer, puppet, now, operationId) {
  const record = world.accounts[puppet];
  return must(Bond.setSafewordBlock(
    world,
    puppeteer,
    puppet,
    true,
    now,
    operationId,
    record.safewordBlockPermissionRevision,
    record.safewordBlockRevision,
    record.parent.bondId
  ));
}

function loadStorage(memberNumber, initial) {
  const player = { MemberNumber: memberNumber, ExtensionSettings: {} };
  if (initial !== undefined) player.ExtensionSettings.PuppetClient = plain(initial);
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
    player,
    create: () => window.PuppetClientStorage.create(memberNumber),
    syncCalls: () => syncCalls
  };
}

test("fresh relationship has explicit Safeword block defaults", () => {
  const world = Bond.createWorld(["1"]);
  const record = Bond.snapshot(world, "1");
  assert.equal(record.allowSafewordBlock, false, "Safeword block permission starts OFF");
  assert.equal(record.safewordBlockPermissionRevision, 0);
  assert.equal(record.safewordBlock, null);
  assert.equal(record.safewordBlockRevision, 0);
  assert.equal(record.lastSafewordBlockOperationId, null);
  assert.equal(Bond.isSafewordButtonBlocked(Bond.createWorld(["1"]), "1"), false);
});

test("Safeword block permission is explicit, Puppet-owned and locked while the block is active", () => {
  let world = Bond.createWorld(["1", "2"]);
  mustFail(Bond.setSafewordBlockPermission(world, "1", true, 10), "NOT_BONDED");
  mustFail(Bond.setSafewordBlockPermission(world, "2", true, 10), "NOT_BONDED");
  mustFail(Bond.setSafewordBlockPermission(world, "2", "yes", 10), "INVALID_ARGUMENT");

  world = makeBond(world, "1", "2", "safeword-permission-bond", 0);
  const granted = must(Bond.setSafewordBlockPermission(world, "2", true, 20_000));
  assert.equal(granted.accounts["2"].allowSafewordBlock, true);
  assert.equal(granted.accounts["2"].safewordBlockPermissionRevision, 1);
  assert.equal(granted.accounts["1"].allowSafewordBlock, false,
    "the Puppeteer record cannot grant permission to itself");
  const repeated = must(Bond.setSafewordBlockPermission(granted, "2", true, 20_001));
  assert.equal(repeated.accounts["2"].safewordBlockPermissionRevision, 1,
    "repeating the same permission state is idempotent");
  assert.equal(repeated.accounts["2"].revision, granted.accounts["2"].revision);

  const locked = activateSafewordBlock(granted, "1", "2", 20_002, "swb-lock-1");
  mustFail(Bond.setSafewordBlockPermission(locked, "2", false, 20_003), "SAFEWORD_BLOCK_ACTIVE");
  assert.equal(locked.accounts["2"].allowSafewordBlock, true,
    "permission stays ON while the block is active");

  // A pending transfer locks permission changes as well.
  let transfer = makeBond(Bond.createWorld(["1", "2"]), "1", "2", "swb-transfer-lock", 0);
  transfer = must(Bond.requestSwap(transfer, "1", "2", 1_000_000, "swb-swap-1",
    1_000_000 - Bond.TRANSFER_CONFIRM_DELAY_MS));
  mustFail(Bond.setSafewordBlockPermission(transfer, "2", true, 1_000_001), "TRANSACTION_BUSY");
});

test("Safeword block activation validates permission, revision, session and sender", () => {
  let world = makeBond(Bond.createWorld(["1", "2"]), "1", "2", "swb-validation", 0);
  const bondId = world.accounts["2"].parent.bondId;

  mustFail(Bond.setSafewordBlock(world, "1", "2", true, 20_000,
    "swb-no-permission", 0, 0, bondId), "PERMISSION_REQUIRED");

  world = grantSafewordBlock(world, "2", 20_001);
  const permissionRevision = world.accounts["2"].safewordBlockPermissionRevision;
  const puppeteerRevisionBefore = world.accounts["1"].revision;

  mustFail(Bond.setSafewordBlock(world, "1", "2", true, 20_010,
    "swb-stale-permission", permissionRevision - 1, 0, bondId), "STALE_PERMISSION_REVISION");
  mustFail(Bond.setSafewordBlock(world, "1", "2", true, 20_011,
    "swb-stale-base", permissionRevision, 99, bondId), "STALE_SAFEWORD_BLOCK_REVISION");
  mustFail(Bond.setSafewordBlock(world, "1", "2", true, 20_012,
    "swb-stale-session", permissionRevision, 0, "bond:other-session"), "STALE_SESSION");
  mustFail(Bond.setSafewordBlock(world, "3", "2", true, 20_013,
    "swb-wrong-sender", permissionRevision, 0, bondId));

  const active = activateSafewordBlock(world, "1", "2", 20_020, "swb-valid-1");
  const record = active.accounts["2"];
  assert.equal(record.allowSafewordBlock, true);
  assert.equal(record.safewordBlock.active, true);
  assert.equal(record.safewordBlock.by, "1");
  assert.equal(record.safewordBlock.bondId, bondId);
  assert.equal(record.safewordBlock.operationId, "swb-valid-1");
  assert.equal(record.safewordBlock.permissionRevision, permissionRevision);
  assert.equal(record.safewordBlock.startedAt, 20_020);
  assert.equal(record.lastSafewordBlockOperationId, "swb-valid-1");
  assert.ok(record.safewordBlockRevision >= 1);
  assert.equal(Bond.isSafewordButtonBlocked(active, "2"), true);
  assert.equal(Bond.isSafewordButtonBlocked(active, "1"), false);
  assert.equal(active.accounts["1"].revision, puppeteerRevisionBefore,
    "Puppet-authoritative activation must not inflate the Puppeteer peer record revision");

  const duplicate = must(Bond.setSafewordBlock(active, "1", "2", true, 20_021,
    "swb-valid-1", permissionRevision, 0, bondId));
  assert.equal(duplicate.accounts["2"].safewordBlock.operationId, "swb-valid-1");
  mustFail(Bond.setSafewordBlock(active, "1", "2", false, 20_022,
    "swb-valid-1", permissionRevision, record.safewordBlockRevision, bondId), "DUPLICATE_OPERATION");
  mustFail(Bond.setSafewordBlock(active, "1", "2", true, 20_023,
    "swb-second-op", permissionRevision, record.safewordBlockRevision, bondId), "ALREADY_SAFEWORD_BLOCKED");
  mustFail(Bond.setSafewordBlock(active, "3", "2", false, 20_024,
    "swb-wrong-release", permissionRevision, record.safewordBlockRevision, bondId));

  const released = must(Bond.setSafewordBlock(active, "1", "2", false, 20_030,
    "swb-release-1", permissionRevision, record.safewordBlockRevision, bondId));
  assert.equal(released.accounts["2"].safewordBlock, null);
  assert.equal(released.accounts["2"].allowSafewordBlock, true,
    "releasing the block keeps the Puppet's permission ON and editable");
  assert.equal(Bond.isSafewordButtonBlocked(released, "2"), false);
  assert.ok(released.accounts["2"].safewordBlockRevision > record.safewordBlockRevision);
  assert.equal(released.accounts["1"].revision, puppeteerRevisionBefore,
    "releasing the block must not inflate the Puppeteer peer record revision");

  const revoked = must(Bond.setSafewordBlockPermission(released, "2", false, 20_031));
  assert.equal(revoked.accounts["2"].allowSafewordBlock, false);
  assert.equal(revoked.accounts["2"].safewordBlockPermissionRevision, permissionRevision + 1);
  mustFail(Bond.setSafewordBlock(revoked, "1", "2", true, 20_032,
    "swb-after-revoke", revoked.accounts["2"].safewordBlockPermissionRevision,
    revoked.accounts["2"].safewordBlockRevision, bondId), "PERMISSION_REQUIRED");
});

test("local release clears only the active block and never leaves permission permanently stuck", () => {
  let world = makeBond(Bond.createWorld(["1", "2"]), "1", "2", "swb-local", 0);
  world = grantSafewordBlock(world, "2", 10_000);
  const permissionRevision = world.accounts["2"].safewordBlockPermissionRevision;
  const active = activateSafewordBlock(world, "1", "2", 10_001, "swb-local-active");
  const activeRevision = active.accounts["2"].safewordBlockRevision;

  const cleared = must(Bond.releaseSafewordBlockLocal(active, "2", 10_002));
  assert.equal(cleared.accounts["2"].safewordBlock, null);
  assert.equal(cleared.accounts["2"].allowSafewordBlock, true,
    "local cleanup preserves permission for the same tether");
  assert.equal(cleared.accounts["2"].safewordBlockPermissionRevision, permissionRevision);
  assert.ok(cleared.accounts["2"].safewordBlockRevision > activeRevision);
  assert.equal(Bond.isSafewordButtonBlocked(cleared, "2"), false);

  const idle = must(Bond.releaseSafewordBlockLocal(cleared, "2", 10_003));
  assert.equal(idle.accounts["2"].safewordBlockRevision,
    cleared.accounts["2"].safewordBlockRevision,
    "local release with no active block is a no-op");

  const revoked = must(Bond.setSafewordBlockPermission(cleared, "2", false, 10_004));
  assert.equal(revoked.accounts["2"].allowSafewordBlock, false);

  // Permission ON + local cleanup also allows a fresh consensual activation.
  const regranted = must(Bond.setSafewordBlockPermission(cleared, "2", true, 10_005));
  const reactivated = activateSafewordBlock(regranted, "1", "2", 10_006, "swb-reactivated");
  assert.equal(Bond.isSafewordButtonBlocked(reactivated, "2"), true);
});

test("reconcile, untethering, Safeword and transfer clear the Safeword block and permission", () => {
  let base = makeBond(Bond.createWorld(["1", "2", "3"]), "1", "2", "swb-cleanup-base", 0);
  base = makeBond(base, "1", "3", "swb-cleanup-unrelated", 100_000);
  base = grantSafewordBlock(base, "2", 200_000);
  let world = activateSafewordBlock(base, "1", "2", 200_001, "swb-cleanup-active");

  // Invalid persisted permission/block combinations are cleared by reconciliation.
  const tampered = plain(world);
  tampered.accounts["2"].allowSafewordBlock = false;
  const reconciled = must(Bond.reconcilePair(tampered, "1", "2"));
  assert.equal(reconciled.accounts["2"].safewordBlock, null,
    "a block without current permission is cleared");
  assert.equal(reconciled.accounts["2"].allowSafewordBlock, false);

  // Both invalid permission-backed states are cleared in a single reconcile pass.
  const tamperedBoth = plain(world);
  tamperedBoth.accounts["2"].allowSafewordBlock = false;
  tamperedBoth.accounts["2"].allowControlRestriction = false;
  tamperedBoth.accounts["2"].controlRestriction = {
    active: true, by: "1", bondId: world.accounts["2"].parent.bondId,
    operationId: "invalid-cr-both", permissionRevision: 0, startedAt: 200_002
  };
  const reconciledBoth = must(Bond.reconcilePair(tamperedBoth, "1", "2"));
  assert.equal(reconciledBoth.accounts["2"].controlRestriction, null,
    "invalid control restriction is cleared");
  assert.equal(reconciledBoth.accounts["2"].safewordBlock, null,
    "invalid Safeword block is cleared in the same reconcile pass");

  // Release resets permission and block only for the released pair.
  const releasedBond = must(Bond.releaseBond(world, "1", "2", 220_000, 217_000));
  assert.equal(releasedBond.accounts["2"].safewordBlock, null);
  assert.equal(releasedBond.accounts["2"].allowSafewordBlock, false);
  assert.equal(Bond.activeBond(releasedBond, "1", "2"), false);
  assert.equal(Bond.activeBond(releasedBond, "1", "3"), true, "unrelated tether is preserved");

  // Safeword emergency release works immediately and clears the block and permission.
  const safe = Bond.emergencyRelease(world, "2", 220_001);
  assert.equal(safe.ok, true, safe.code + ": " + safe.message);
  assert.equal(safe.emergency, true);
  assert.equal(safe.state.accounts["2"].parent, null);
  assert.equal(safe.state.accounts["2"].safewordBlock, null);
  assert.equal(safe.state.accounts["2"].allowSafewordBlock, false);
  assert.equal(Bond.isSafewordButtonBlocked(safe.state, "2"), false);
  assert.equal(Bond.activeBond(safe.state, "1", "3"), true);

  // A delayed activation packet from the old session cannot reactivate the block.
  const delayed = Bond.receive(safe.state, { sender: "1" }, {
    version: Bond.VERSION,
    kind: "safeword-block",
    puppet: "2",
    enabled: true,
    operationId: "swb-delayed-after-safeword",
    permissionRevision: world.accounts["2"].safewordBlockPermissionRevision,
    baseRevision: world.accounts["2"].safewordBlockRevision,
    bondId: world.accounts["2"].parent.bondId
  }, 220_002);
  assert.equal(delayed.ok, false);
  assert.equal(delayed.state.accounts["2"].safewordBlock, null);

  // Control transfer clears the old permission and block and needs fresh permission.
  let transferBase = makeBond(Bond.createWorld(["1", "2"]), "1", "2", "swb-swap-base", 0);
  transferBase = grantSafewordBlock(transferBase, "2", 10_000);
  transferBase = activateSafewordBlock(transferBase, "1", "2", 10_001, "swb-swap-active");
  const swapped = swapBond(transferBase, "1", "2", "swb-swap", 100_000);
  assert.equal(swapped.accounts["1"].allowSafewordBlock, false,
    "new Puppet must grant fresh Safeword block permission");
  assert.equal(swapped.accounts["1"].safewordBlock, null);
  assert.equal(swapped.accounts["2"].allowSafewordBlock, false);
  assert.equal(swapped.accounts["2"].safewordBlock, null);
  assert.equal(Bond.activeBond(swapped, "2", "1"), true);

  // One-sided bond cleanup resets both permission and block fields.
  const orphaned = plain(world);
  orphaned.accounts["1"].children = orphaned.accounts["1"].children
    .filter(child => String(child.memberNumber) !== "2");
  const oneSided = Bond.reconcilePair(orphaned, "1", "2");
  assert.equal(oneSided.ok, true);
  assert.equal(oneSided.state.accounts["2"].safewordBlock, null);
  assert.equal(oneSided.state.accounts["2"].allowSafewordBlock, false);
});

test("Safeword block fields are independent from ordinary control restrictions", () => {
  let world = makeBond(Bond.createWorld(["1", "2"]), "1", "2", "swb-independent", 0);
  world = grantSafewordBlock(world, "2", 10_000);
  world = activateSafewordBlock(world, "1", "2", 10_001, "swb-independent-block");
  const puppeteer = world.accounts["1"];

  // Safeword blocking does not alter the separate ordinary control-restriction permission.
  const withControlPermission = must(Bond.setControlRestrictionPermission(world, "2", true, 10_003));
  const record = withControlPermission.accounts["2"];
  const withControlRestriction = must(Bond.setControlRestriction(
    withControlPermission,
    "1",
    "2",
    true,
    10_004,
    "cr-independent-activate",
    record.restrictionPermissionRevision,
    0,
    record.parent.bondId
  ));
  assert.equal(Bond.isControlRestricted(withControlRestriction, "2"), true);
  assert.equal(Bond.isSafewordButtonBlocked(withControlRestriction, "2"), true);
  assert.equal(withControlRestriction.accounts["1"].revision, puppeteer.revision,
    "independent Puppet-authoritative permissions stay revision-consistent");
});

test("Storage persists Safeword block fields additively and rejects malformed values", () => {
  const freshEnv = loadStorage("1");
  const fresh = freshEnv.create().getRelationshipRecord();
  assert.equal(fresh.allowSafewordBlock, false);
  assert.equal(fresh.safewordBlockPermissionRevision, 0);
  assert.equal(fresh.safewordBlock, null);
  assert.equal(fresh.safewordBlockRevision, 0);
  assert.equal(fresh.lastSafewordBlockOperationId, null);

  let world = makeBond(Bond.createWorld(["1", "2"]), "1", "2", "swb-storage", 0);
  world = grantSafewordBlock(world, "2", 10_000);
  world = activateSafewordBlock(world, "1", "2", 10_001, "swb-storage-active");
  const own = Bond.snapshot(world, "2");
  const peer = Bond.snapshot(world, "1");
  const env = loadStorage("2");
  const store = env.create();
  store.saveWorldRecords(own, [peer]);
  const reloaded = loadStorage("2", plain(env.player.ExtensionSettings.PuppetClient)).create();
  const saved = reloaded.getRelationshipRecord();
  assert.equal(saved.allowSafewordBlock, true);
  assert.equal(saved.safewordBlock.active, true);
  assert.equal(saved.safewordBlock.by, "1");
  assert.equal(saved.safewordBlock.operationId, "swb-storage-active");
  assert.ok(saved.safewordBlockRevision >= 1);
  assert.ok(saved.safewordBlockPermissionRevision >= 1);

  // Legacy Safemode fields are still stripped while new Safeword block fields survive.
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
  assert.equal(cleanedOwn.allowSafewordBlock, true, "new Safeword block fields are preserved");
  assert.equal(cleanedOwn.safewordBlock.active, true);

  // Invalid new field shapes are rejected untouched.
  for (const mutate of [
    data => { data.relationship.allowSafewordBlock = "yes"; },
    data => { data.relationship.safewordBlockPermissionRevision = -1; },
    data => { data.relationship.safewordBlockRevision = "2"; },
    data => { data.relationship.lastSafewordBlockOperationId = "bad op id"; },
    data => { data.relationship.safewordBlock = { active: true, by: "not-an-id" }; },
    data => {
      data.relationship.safewordBlock = {
        active: true, by: "1", bondId: "bond:x", operationId: "op-1",
        permissionRevision: 1, startedAt: -1
      };
    }
  ]) {
    const invalid = plain(env.player.ExtensionSettings.PuppetClient);
    mutate(invalid);
    assert.throws(() => loadStorage("2", invalid).create(),
      /invalid or from an unsupported version/);
  }

  const hydrated = Bond.hydrateWorld([{
    ...plain(own), allowSafewordBlock: "yes"
  }]);
  assert.equal(hydrated.ok, false, "engine hydration rejects malformed Safeword block fields");
});

test("Activity log accepts Safeword block permission events and rejects removed legacy events", () => {
  const window = { console };
  const context = vm.createContext({ window, console });
  vm.runInContext(activitySource, context, { filename: "Core/Activity-Log.js" });
  const Log = window.PuppetClientActivityLog;
  const base = {
    ts: 1000, puppeteer: "1", puppet: "2", actor: "1", subject: "2",
    outcome: "ok", detail: ""
  };
  for (const type of [
    "safeword-block-permission", "safeword-block-enabled",
    "safeword-block-released", "safeword-block-denied"
  ]) {
    const permissionEvent = type === "safeword-block-permission";
    const entry = Log.validate({
      ...base,
      id: "ev-" + type,
      type,
      category: "permission",
      actor: permissionEvent ? "2" : "1",
      subject: permissionEvent ? "1" : "2"
    });
    assert.ok(entry, type + " is an accepted activity type");
    assert.equal(entry.category, "permission");
    assert.ok(entry.type === type);
  }
  assert.equal(Log.validate({
    ...base, id: "ev-old", type: "permission-granted", category: "permission"
  }), null, "removed legacy permission event stays rejected");
  assert.equal(Log.validate({
    ...base, id: "ev-old-2", type: "permission-revoked", category: "permission"
  }), null);
});
