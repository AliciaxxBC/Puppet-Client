"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Bond = require("../Core/Bond-Engine.js");

const root = path.resolve(__dirname, "..");
const storageSource = fs.readFileSync(path.join(root, "Core/Storage.js"), "utf8");

function plain(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function must(result) {
  assert.equal(result.ok, true, result.code + ": " + result.message);
  return result.state;
}

function loadStorage(memberNumber, initial, options = {}) {
  const player = { MemberNumber: memberNumber, ExtensionSettings: {} };
  if (initial !== undefined) player.ExtensionSettings.PuppetClient = initial;
  let syncCalls = 0;
  let failuresRemaining = options.failSyncs || 0;
  let corruptRead = options.corruptRead || false;
  const window = {
    console,
    Player: player,
    localStorage: { getItem: () => null },
    ServerPlayerExtensionSettingsSync(key) {
      syncCalls += 1;
      if (failuresRemaining > 0) {
        failuresRemaining -= 1;
        throw new Error("simulated network failure");
      }
      if (corruptRead) {
        window.Player.ExtensionSettings[key] = { corrupted: true };
      }
    }
  };
  const context = vm.createContext({ window, console });
  vm.runInContext(storageSource, context, { filename: "Core/Storage.js" });
  return {
    window,
    player,
    create: () => window.PuppetClientStorage.create(memberNumber),
    syncCalls: () => syncCalls,
    setCorruptRead: value => { corruptRead = value; },
    setFailures: value => { failuresRemaining = value; }
  };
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

function saveWorld(store, world, ownId) {
  const own = Bond.snapshot(world, ownId);
  const peers = Object.values(world.accounts)
    .filter(record => record.memberNumber !== ownId)
    .map(record => Bond.snapshot(world, record.memberNumber));
  store.saveWorldRecords(own, peers);
}

function loadWorld(store) {
  const hydrated = Bond.hydrateWorld(store.getAllRecords());
  assert.equal(hydrated.ok, true, hydrated.code + ": " + hydrated.message);
  return hydrated.state;
}

test("schema 1 account data migrates to schema 3 without losing relationships or feature settings", () => {
  const old = {
    schemaVersion: 1,
    memberNumber: "1",
    revision: 4,
    relationship: {
      schemaVersion: 1, memberNumber: "1", revision: 3,
      parent: null, children: [{ memberNumber: "2", bondId: "bond:old" }],
      seal: null, sealedPuppets: [], blocked: false, allowRequests: true,
      blockedMembers: ["9"], cooldowns: {}, pendingTransactionId: null,
      pendingTransaction: null, pendingBond: null, settings: { custom: true }
    },
    peers: {
      "2": {
        schemaVersion: 1, memberNumber: "2", revision: 3,
        parent: { memberNumber: "1", bondId: "bond:old" }, children: [],
        seal: null, sealedPuppets: [], blocked: false, allowRequests: true,
        blockedMembers: [], cooldowns: {}, pendingTransactionId: null,
        pendingTransaction: null, pendingBond: null, settings: {}
      }
    },
    features: { sedate: { enabled: true }, "text-overlay": { text: "kept" } },
    controlSettings: { luck: { "2": { mode: "x" } } },
    panelPositions: { panel: { left: 10, top: 20 } },
    migrations: { textOverlay: true, panelPositions: true }
  };
  const env = loadStorage("1", old);
  const store = env.create();
  const snapshot = store.getSnapshot();
  assert.equal(snapshot.schemaVersion, 3);
  assert.deepEqual(plain(snapshot.controls), {});
  assert.deepEqual(plain(snapshot.controlRequests), {});
  assert.deepEqual(plain(snapshot.controlHistory), []);
  assert.deepEqual(plain(snapshot.relationship.children), old.relationship.children);
  assert.deepEqual(plain(snapshot.relationship.blockedMembers), ["9"]);
  assert.equal(snapshot.relationship.domBlocked, null);
  assert.equal(snapshot.relationship.allowPuppeteerSafemode, false);
  assert.deepEqual(plain(snapshot.relationship.safemode), { enabled: false, override: null, highWater: 0 });
  assert.equal(snapshot.lastControlledPeer, null);
  assert.deepEqual(plain(snapshot.peers), {
    "2": { ...old.peers["2"], domBlocked: null, allowPuppeteerSafemode: false }
  });
  assert.deepEqual(plain(snapshot.features), old.features);
  assert.deepEqual(plain(snapshot.controlSettings), old.controlSettings);
  assert.deepEqual(plain(snapshot.panelPositions), old.panelPositions);
  assert.deepEqual(plain(snapshot.journal), []);
  assert.equal(env.syncCalls() >= 1, true);
  // Re-opening migrated data is repeat-safe.
  const second = env.create();
  assert.equal(second.getSnapshot().schemaVersion, 3);
});

test("Safemode permission is stored on the Puppet account record and defaults off for existing data", () => {
  const env = loadStorage("1");
  const store = env.create();
  const record = store.getRelationshipRecord();
  assert.equal(record.allowPuppeteerSafemode, false);
  record.allowPuppeteerSafemode = true;
  store.saveRelationshipRecord(record);
  // Reload from the same ExtensionSettings data keeps the permission.
  const reloaded = env.create();
  assert.equal(reloaded.getRelationshipRecord().allowPuppeteerSafemode, true);
});

test("storage refuses to persist a permission disable while the record is locked by a Dom block", () => {
  const env = loadStorage("1");
  const store = env.create();
  const locked = store.getRelationshipRecord();
  locked.domBlocked = { by: "2", at: 10 };
  locked.allowPuppeteerSafemode = true;
  store.saveRelationshipRecord(locked);
  const tampered = store.getRelationshipRecord();
  tampered.allowPuppeteerSafemode = false;
  assert.throws(() => store.saveRelationshipRecord(tampered), /Locked while your Safeword is blocked/);
  assert.throws(() => store.saveWorldRecords(tampered, []), /Locked while your Safeword is blocked/);
  assert.equal(env.create().getRelationshipRecord().allowPuppeteerSafemode, true,
    "locked ON value is kept after reload");
  const hydrated = Bond.hydrateWorld(env.create().getAllRecords());
  assert.equal(hydrated.ok, true, hydrated.code);
  assert.equal(Bond.isSafemodePermissionLocked(hydrated.state.accounts["1"]), true,
    "lock condition is reconstructed from the persisted Dom block state");
  // Unblocking first (domBlocked cleared) allows the Puppet to disable it.
  const unlocked = store.getRelationshipRecord();
  unlocked.domBlocked = null;
  store.saveRelationshipRecord(unlocked);
  const disabled = store.getRelationshipRecord();
  disabled.allowPuppeteerSafemode = false;
  store.saveRelationshipRecord(disabled);
  assert.equal(env.create().getRelationshipRecord().allowPuppeteerSafemode, false);
});

test("durable relationship journal persists, is idempotent and acknowledges by id", () => {
  const env = loadStorage("1");
  const store = env.create();
  store.appendJournal({ id: "ev-1", kind: "release", peer: "2", createdAt: 5, payload: { kind: "release", puppet: "2" } });
  store.appendJournal({ id: "ev-1", kind: "release", peer: "2", createdAt: 5, payload: { kind: "release", puppet: "2" } });
  store.appendJournal({ id: "ev-2", kind: "dom-block", peer: "3", createdAt: 6, payload: { kind: "dom-block", puppet: "3" } });
  assert.equal(store.getJournal().length, 2);
  // A fresh store reads the same durable data from ExtensionSettings.
  const reloaded = env.create();
  assert.deepEqual(plain(reloaded.getJournal().map(entry => entry.id)), ["ev-1", "ev-2"]);
  assert.equal(reloaded.ackJournal("ev-1"), true);
  assert.deepEqual(plain(env.create().getJournal().map(entry => entry.id)), ["ev-2"]);
  assert.equal(reloaded.ackJournal("missing"), false);
});

test("storage retries transient save failures and rejects unverified writes", () => {
  const env = loadStorage("1", undefined, { failSyncs: 2 });
  const store = env.create();
  assert.equal(store.getSnapshot().memberNumber, "1");
  assert.equal(env.syncCalls(), 3, "two failed attempts and one successful retry");

  const failed = loadStorage("1");
  const store2 = failed.create();
  store2.saveRelationshipRecord(store2.getRelationshipRecord());
  const before = plain(failed.player.ExtensionSettings.PuppetClient);
  failed.setCorruptRead(true);
  assert.throws(() => store2.appendJournal({
    id: "ev-corrupt", kind: "release", peer: "2", createdAt: 1, payload: {}
  }));
  store2.getSnapshot();
  // Rolled back ExtensionSettings to the previous confirmed write.
  assert.deepEqual(plain(failed.player.ExtensionSettings.PuppetClient), before);
});

test("relationships survive reload and offline changes reconcile without destroying unrelated tethers", () => {
  // Account 1 controls 2 and 3.
  let world = Bond.createWorld(["1", "2", "3"]);
  world = makeBond(world, "1", "2", "tether-2", 0);
  world = makeBond(world, "1", "3", "tether-3", 100_000);

  // Both accounts durably save their records.
  const store1 = loadStorage("1");
  const account1 = store1.create();
  saveWorld(account1, world, "1");
  const store2 = loadStorage("2");
  const account2 = store2.create();
  saveWorld(account2, world, "2");
  const store3 = loadStorage("3");
  const account3 = store3.create();
  saveWorld(account3, world, "3");

  // Reload page: saved relationships are present before any live message.
  const reloaded1 = loadStorage("1", plain(store1.player.ExtensionSettings.PuppetClient)).create();
  const reloadedWorld = loadWorld(reloaded1);
  assert.equal(Bond.activeBond(reloadedWorld, "1", "2"), true);
  assert.equal(Bond.activeBond(reloadedWorld, "1", "3"), true);

  // Puppet Client is off for account 1. Account 2 uses Safeword offline.
  const offline2 = loadWorld(loadStorage("2", plain(store2.player.ExtensionSettings.PuppetClient)).create());
  const afterSafeword = must(Bond.emergencyRelease(offline2, "2", 400_000));
  assert.equal(Bond.activeBond(afterSafeword, "1", "2"), false);
  assert.equal(Bond.activeBond(afterSafeword, "1", "3"), true, "unrelated tether is preserved");
  const account2After = loadStorage("2", plain(store2.player.ExtensionSettings.PuppetClient)).create();
  saveWorld(account2After, afterSafeword, "2");

  // Account 1 returns. It reconciles with account 2's newer snapshot and with 3.
  const back1Env = loadStorage("1", plain(store1.player.ExtensionSettings.PuppetClient));
  const back1 = back1Env.create();
  const localState = loadWorld(back1);
  const peer2 = loadWorld(account2After).accounts["2"];
  const combined = {
    schemaVersion: Bond.VERSION,
    accounts: {
      ...localState.accounts,
      "2": plain(peer2)
    },
    transactions: { ...localState.transactions }
  };
  const reconciled = must(Bond.reconcileAll(combined, 500_000));
  assert.equal(Bond.activeBond(reconciled, "1", "2"), false, "offline Safeword reconciles on next meeting");
  assert.equal(Bond.activeBond(reconciled, "1", "3"), true, "other Puppet is not lost");
  assert.equal(reconciled.accounts["1"].children.length, 1);
  assert.equal(reconciled.accounts["1"].children[0].memberNumber, "3");
  // Re-running reconciliation is idempotent and does not duplicate relationships.
  const again = must(Bond.reconcileAll(reconciled, 500_001));
  assert.deepEqual(again.accounts["1"].children, reconciled.accounts["1"].children);
  assert.equal(Bond.activeBond(again, "1", "3"), true);

  // Account 1 saves the reconciled state; reload restores only tether 3.
  saveWorld(back1, again, "1");
  const finalReload = loadWorld(loadStorage("1", plain(back1Env.player.ExtensionSettings.PuppetClient)).create());
  assert.equal(Bond.activeBond(finalReload, "1", "2"), false);
  assert.equal(Bond.activeBond(finalReload, "1", "3"), true);
});

test("journal never silently drops unacknowledged events when it grows past the soft limit", () => {
  const env = loadStorage("1");
  const store = env.create();
  for (let i = 0; i < 100; i += 1) {
    store.appendJournal({
      id: "ev-" + i, kind: i % 2 ? "dom-block" : "release",
      peer: String(2 + (i % 5)), createdAt: i, payload: { kind: "release", puppet: "2" }
    });
  }
  assert.equal(store.getJournal().length, 100, "no unacknowledged event is truncated");
  assert.equal(store.getJournalHealth().healthy, false, "oversized queue is reported as unhealthy");
  const reloaded = env.create();
  assert.equal(reloaded.getJournal().length, 100, "all pending events survive reload");
  assert.equal(reloaded.ackJournal("ev-0"), true);
  assert.equal(reloaded.getJournal().length, 99);
  // An acknowledged event ID is not re-added by a replay.
  reloaded.appendJournal({
    id: "ev-0", kind: "release", peer: "2", createdAt: 0, payload: { kind: "release", puppet: "2" }
  });
  assert.equal(reloaded.getJournal().length, 99);
});

test("all saved peer records are preserved without a 24-peer truncation", () => {
  const members = ["1"];
  for (let i = 2; i <= 31; i += 1) members.push(String(i));
  let world = Bond.createWorld(members);
  for (const id of members.slice(1)) {
    world = makeBond(world, "1", id, "tether-" + id, Number(id) * 100_000);
  }
  const env = loadStorage("1");
  const store = env.create();
  saveWorld(store, world, "1");
  assert.equal(Object.keys(store.getSnapshot().peers).length, 30);
  const reloaded = loadStorage("1", plain(env.player.ExtensionSettings.PuppetClient)).create();
  assert.equal(reloaded.getAllRecords().length, 31);
  assert.ok(reloaded.getPeerRecord("31"));
  const hydrated = Bond.hydrateWorld(reloaded.getAllRecords());
  assert.equal(hydrated.ok, true, hydrated.code + ": " + hydrated.message);
  assert.equal(Bond.activeBond(hydrated.state, "1", "31"), true);
});

test("temporary Safemode override persists across reload, resists rollback extension and restores on expiry", () => {
  let world = Bond.createWorld(["1"]);
  world = must(Bond.setSafemode(world, "1", true, 1000));
  world = must(Bond.setSafemodeOverride(world, "1", "temporary", 60_000, 1000));
  const env = loadStorage("1");
  const store = env.create();
  saveWorld(store, world, "1");

  // Reload keeps the durable absolute expiry and active override.
  const reloadedEnv = loadStorage("1", plain(env.player.ExtensionSettings.PuppetClient));
  const reloadedStore = reloadedEnv.create();
  const reloaded = loadWorld(reloadedStore);
  let status = Bond.getSafemode(reloaded, "1", 30_000);
  assert.equal(status.overridden, true);
  assert.equal(status.expiresAt, 61_000);

  // Persist a later high-water mark, then simulate the Windows clock moved
  // backwards before a reload. The override must not gain extra time.
  const touched = must(Bond.touchSafemode(reloaded, 40_000));
  saveWorld(reloadedStore, touched, "1");
  const rolledBack = loadWorld(loadStorage("1", plain(reloadedEnv.player.ExtensionSettings.PuppetClient)).create());
  status = Bond.getSafemode(rolledBack, "1", 20_000);
  assert.equal(status.overridden, true);
  assert.equal(status.remainingMs, 21_000, "backwards clock does not extend the override");

  // Expiry restores Safemode automatically without a peer message.
  const expired = must(Bond.touchSafemode(rolledBack, 61_000));
  assert.equal(Bond.getSafemode(expired, "1", 61_000).protected, true);
  assert.equal(expired.accounts["1"].safemode.override, null);
  saveWorld(store, expired, "1");
  const afterReload = loadWorld(loadStorage("1", plain(env.player.ExtensionSettings.PuppetClient)).create());
  assert.equal(Bond.getSafemode(afterReload, "1", 200_000).protected, true, "re-enable does not reset expiry or restore an override");
});

test("dom block state persists and reconciliation invalidates a block when the Puppet has own Puppets", () => {
  let world = Bond.createWorld(["1", "2", "3"]);
  world = makeBond(world, "1", "2", "tether-12", 0);
  world = must(Bond.setDomBlock(world, "1", "2", true, 200_000));
  assert.equal(Bond.isDomBlocked(world, "2"), true);

  const store1 = loadStorage("1");
  const account1 = store1.create();
  saveWorld(account1, world, "1");
  const store2 = loadStorage("2");
  const account2 = store2.create();
  saveWorld(account2, world, "2");
  assert.equal(Bond.isDomBlocked(loadWorld(account2), "2"), true, "block persists across reload");

  // Simulate conflicting saved state where the blocked Puppet also controls
  // Charlie. Reconciliation must clear the block and keep both relationships.
  const chained = plain(world);
  chained.accounts["2"].children.push({ memberNumber: "3", bondId: "bond:tether-23" });
  chained.accounts["3"].parent = { memberNumber: "2", bondId: "bond:tether-23" };
  assert.equal(Bond.activeBond(chained, "2", "3"), true);
  const reconciled = must(Bond.reconcileAll(chained, 500_000));
  assert.equal(Bond.isDomBlocked(reconciled, "2"), false, "invalid Dom block is cleared on reconciliation");
  assert.equal(Bond.activeBond(reconciled, "2", "3"), true, "Puppet's own tether is preserved");
  assert.equal(Bond.activeBond(reconciled, "1", "2"), true);
});
