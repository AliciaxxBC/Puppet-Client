"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const storageSource = fs.readFileSync(path.join(root, "Core/Storage.js"), "utf8");
const controlStateSource = fs.readFileSync(path.join(root, "Core/Control-State.js"), "utf8");
const puppetCoreSource = fs.readFileSync(path.join(root, "Core/Puppet-Core.js"), "utf8");

function plain(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

async function flush() {
  for (let i = 0; i < 6; i += 1) await new Promise(resolve => setImmediate(resolve));
}

function createEnv(options = {}) {
  const ownId = String(options.ownId || "1");
  const puppeteerId = String(options.puppeteerId || "2");
  const player = { MemberNumber: Number(ownId), ExtensionSettings: {} };
  if (options.initial !== undefined) player.ExtensionSettings.PuppetClient = plain(options.initial);
  let failuresRemaining = options.failSyncs || 0;
  let syncCalls = 0;
  const window = {
    console,
    Player: player,
    localStorage: { getItem: () => null },
    PuppetClientAccountStore: null,
    ServerPlayerExtensionSettingsSync() {
      syncCalls += 1;
      if (failuresRemaining > 0) {
        failuresRemaining -= 1;
        throw new Error("simulated account sync failure");
      }
    }
  };
  const context = vm.createContext({ window, console, Date, Math, setTimeout, clearTimeout });
  vm.runInContext(controlStateSource, context, { filename: "Core/Control-State.js" });
  vm.runInContext(storageSource, context, { filename: "Core/Storage.js" });
  vm.runInContext(puppetCoreSource, context, { filename: "Core/Puppet-Core.js" });
  const store = window.PuppetClientStorage.create(ownId);
  window.PuppetClientAccountStore = store;
  const existing = player.ExtensionSettings.PuppetClient;
  if (!options.skipRelationship && !(existing && existing.relationship && existing.relationship.parent)) {
    const rel = store.getRelationshipRecord();
    rel.parent = { memberNumber: puppeteerId, bondId: "bond:r1" };
    store.saveRelationshipRecord(rel);
  }
  let handler = null;
  const sent = [];
  const transport = {
    subscribe(fn) { handler = fn; return () => { if (handler === fn) handler = null; }; },
    send(packet) { sent.push(plain(packet)); return true; }
  };
  const runtime = { applied: null, applyCount: 0, clearCount: 0 };
  const puppet = window.PuppetClientPuppetCore.create({
    id: ownId,
    authorizePuppeteer: id => String(id) === puppeteerId
  });
  puppet.registerCommand("sedate.set", payload => {
    if (!payload || typeof payload.blockCommunication !== "boolean" ||
        typeof payload.blockSelfEscape !== "boolean" ||
        typeof payload.blockTyingOthers !== "boolean") {
      throw new TypeError("Invalid Sedate payload.");
    }
    runtime.applied = plain(payload);
    runtime.applyCount += 1;
    return plain(payload);
  }, {
    controlId: "sedate",
    action: "set",
    defaultPayload: { blockSelfEscape: false, blockTyingOthers: false, blockCommunication: false }
  });
  puppet.registerCommand("sedate.clear", () => {
    runtime.applied = null;
    runtime.clearCount += 1;
    return { cleared: true };
  }, { controlId: "sedate", action: "clear" });
  puppet.attachTransport(transport);
  return {
    window, player, store, puppet, sent, runtime,
    setFailures(value) { failuresRemaining = value; },
    syncCalls: () => syncCalls,
    snapshot: () => plain(player.ExtensionSettings.PuppetClient),
    async send(fields) {
      assert.ok(handler, "transport subscriber must be attached");
      handler({
        protocol: "PUPPET/1", version: 1, kind: "command",
        from: puppeteerId, to: ownId, feature: "sedate", sentAt: Date.now(),
        ...fields
      });
      await flush();
      return sent[sent.length - 1];
    }
  };
}

const VALID = { blockSelfEscape: false, blockTyingOthers: false, blockCommunication: true };

test("a control is applied, persisted before the ok response, and restored after restart", async () => {
  const env = createEnv();
  const reply = await env.send({
    requestId: "req-1", command: "sedate.set", payload: VALID,
    controlRevision: 1, operationId: "op-1"
  });
  assert.equal(reply.status, "ok");
  assert.equal(reply.command, "sedate.set");
  assert.equal(reply.controlId, "sedate");
  assert.equal(reply.controlRevision, 1);
  assert.deepEqual(env.runtime.applied, VALID);
  assert.equal(env.runtime.applyCount, 1, "handler applies before persistence/ack");
  const record = env.store.getImposedControl("2", "sedate");
  assert.equal(record.status, "active");
  assert.equal(record.applied, true);
  assert.equal(record.revision, 1);
  assert.equal(record.relationshipId, "bond:r1");
  assert.equal(record.operationId, "op-1");
  assert.deepEqual(plain(record.payload), VALID);
  assert.equal(env.store.getControlHistory().length, 1, "control history records the change");
  env.puppet.stop();

  // Restart with the persisted account data. Running code no longer exists.
  const restarted = createEnv({ initial: env.snapshot(), skipRelationship: true });
  assert.equal(restarted.runtime.applied, null, "nothing enforced before startup restore");
  const restored = await restarted.puppet.restorePersistedCommands();
  assert.deepEqual(plain(restored), ["sedate"]);
  assert.deepEqual(plain(restarted.runtime.applied), VALID);
  assert.equal(restarted.runtime.applyCount, 1);
  assert.equal(restarted.store.getImposedControl("2", "sedate").status, "active");
  restarted.puppet.stop();
});

test("persistence failure rolls back the runtime change and never reports ok", async () => {
  const env = createEnv();
  env.setFailures(3);
  const reply = await env.send({
    requestId: "req-fail", command: "sedate.set", payload: VALID,
    controlRevision: 1, operationId: "op-fail"
  });
  assert.equal(reply.status, "error");
  assert.equal(reply.error.code, "PERSISTENCE_FAILED");
  assert.match(reply.error.message, /rolled back/i);
  assert.equal(env.runtime.applied, null,
    "the executor is rolled back (clear/default) when persist fails");
  assert.equal(env.runtime.applyCount, 1, "handler applied once before rollback");
  assert.equal(env.store.getImposedControl("2", "sedate"), null,
    "no authoritative record is left behind");
  assert.equal(env.store.getControlHistory().length, 0);
  env.puppet.stop();
});

test("stale and conflicting revisions are rejected while exact replay after restart is idempotent", async () => {
  const env = createEnv();
  await env.send({
    requestId: "req-r2", command: "sedate.set", payload: VALID,
    controlRevision: 2, operationId: "op-r2"
  });
  const stale = await env.send({
    requestId: "req-r1", command: "sedate.set",
    payload: { blockSelfEscape: false, blockTyingOthers: false, blockCommunication: false },
    controlRevision: 1, operationId: "op-r1"
  });
  assert.equal(stale.status, "error");
  assert.equal(stale.error.code, "STALE_CONTROL_REVISION");
  assert.equal(env.runtime.applied.blockCommunication, true);
  assert.equal(env.store.getImposedControl("2", "sedate").revision, 2);
  const conflict = await env.send({
    requestId: "req-conflict", command: "sedate.set",
    payload: { blockSelfEscape: true, blockTyingOthers: false, blockCommunication: false },
    controlRevision: 2, operationId: "op-other"
  });
  assert.equal(conflict.status, "error");
  assert.equal(conflict.error.code, "CONTROL_REVISION_CONFLICT");
  assert.equal(env.store.getImposedControl("2", "sedate").revision, 2);
  env.puppet.stop();

  // A fresh runtime restores once, then a replay of the same completed
  // operation is answered from the persisted record without a second apply.
  const restarted = createEnv({ initial: env.snapshot(), skipRelationship: true });
  await restarted.puppet.restorePersistedCommands();
  assert.equal(restarted.runtime.applyCount, 1);
  const replay = await restarted.send({
    requestId: "req-r2-retry", command: "sedate.set", payload: VALID,
    controlRevision: 2, operationId: "op-r2"
  });
  assert.equal(replay.status, "ok");
  assert.equal(replay.duplicate, true);
  assert.equal(restarted.runtime.applyCount, 1, "duplicate does not execute a second time");
  restarted.puppet.stop();
});

test("legacy speaking restriction migrates, applies, clears with a tombstone and stays disabled after restart", async () => {
  const base = createEnv();
  await base.send({
    requestId: "req-base", command: "sedate.set", payload: VALID,
    controlRevision: 1, operationId: "op-base"
  });
  const old = base.snapshot();
  base.puppet.stop();
  // Build a genuine schema 2 snapshot with only legacy generic feature state.
  old.schemaVersion = 2;
  delete old.controls;
  delete old.controlRequests;
  delete old.controlHistory;
  old.features = { sedate: { command: "sedate.set", payload: VALID } };

  const migrated = createEnv({ initial: old, skipRelationship: true });
  const restored = await migrated.puppet.restorePersistedCommands();
  assert.deepEqual(plain(restored), ["sedate"]);
  assert.deepEqual(plain(migrated.runtime.applied), VALID);
  const record = migrated.store.getImposedControl("2", "sedate");
  assert.equal(record.source, "migration");
  assert.equal(record.status, "active");
  assert.equal(record.revision, 1, "legacy state without a revision starts at revision 1");
  assert.deepEqual(plain(migrated.store.getSnapshot().features.sedate),
    { command: "sedate.set", payload: VALID }, "legacy source remains until verified");
  assert.equal(migrated.store.getControlHistory().some(entry => entry.action === "restore"), true);

  // Clear with a newer revision; record becomes a disabled tombstone.
  const clear = await migrated.send({
    requestId: "req-clear", command: "sedate.clear", payload: {},
    controlRevision: 2, operationId: "op-clear"
  });
  assert.equal(clear.status, "ok");
  assert.equal(clear.controlRevision, 2);
  assert.equal(migrated.runtime.applied, null);
  const tombstone = migrated.store.getImposedControl("2", "sedate");
  assert.equal(tombstone.enabled, false);
  assert.equal(tombstone.status, "disabled");
  assert.deepEqual(plain(tombstone.payload), {});

  // Old set at revision 1 cannot resurrect the control after the clear.
  const replaySet = await migrated.send({
    requestId: "req-old", command: "sedate.set", payload: VALID,
    controlRevision: 1, operationId: "op-old"
  });
  assert.equal(replaySet.error.code, "STALE_CONTROL_REVISION");
  migrated.puppet.stop();

  const afterRestart = createEnv({ initial: migrated.snapshot(), skipRelationship: true });
  const restoredAfter = await afterRestart.puppet.restorePersistedCommands();
  assert.deepEqual(plain(restoredAfter), [], "disabled tombstone is not re-applied");
  assert.equal(afterRestart.runtime.applyCount, 0);
  afterRestart.puppet.stop();
});

test("an unrelated or wrong relationship sender cannot impose controls even if transport authorizes it", async () => {
  const env = createEnv();
  const rel = env.store.getRelationshipRecord();
  rel.parent = { memberNumber: "9", bondId: "bond:other" };
  env.store.saveRelationshipRecord(rel);
  const reply = await env.send({
    requestId: "req-wrong", command: "sedate.set", payload: VALID,
    controlRevision: 1, operationId: "op-wrong"
  });
  // authorizePuppeteer still accepts 2 in this harness, but ownership checks
  // resolve parent 9, so sender 2 is rejected.
  assert.equal(reply.status, "error");
  assert.equal(reply.error.code, "NOT_TETHERED");
  assert.equal(env.runtime.applyCount, 0);
  assert.equal(env.store.getImposedControl("2", "sedate"), null);
  env.puppet.stop();
});
