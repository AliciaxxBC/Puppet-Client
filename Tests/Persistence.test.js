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
  assert.equal(snapshot.relationship.allowControlRestriction, false, "restriction permission defaults OFF");
  assert.equal(snapshot.relationship.restrictionPermissionRevision, 0);
  assert.equal(snapshot.relationship.controlRestriction, null);
  assert.equal(snapshot.relationship.restrictionRevision, 0);
  assert.equal(snapshot.relationship.lastRestrictionOperationId, null);
  assert.equal(snapshot.relationship.allowSafewordBlock, false, "Safeword block permission defaults OFF");
  assert.equal(snapshot.relationship.safewordBlockPermissionRevision, 0);
  assert.equal(snapshot.relationship.safewordBlock, null);
  assert.equal(snapshot.relationship.safewordBlockRevision, 0);
  assert.equal(snapshot.relationship.lastSafewordBlockOperationId, null);
  assert.equal("allowPuppeteerSafemode" in snapshot.relationship, false, "legacy Safemode permission is removed");
  assert.equal("safemode" in snapshot.relationship, false, "legacy Safemode state is removed");
  assert.equal("allowForcedSpeech" in snapshot.relationship, false, "legacy Forced Speech permission is removed");
  assert.equal(snapshot.lastControlledPeer, null);
  assert.deepEqual(plain(snapshot.peers), {
    "2": {
      ...old.peers["2"], domBlocked: null,
      allowControlRestriction: false, restrictionPermissionRevision: 0,
      controlRestriction: null, restrictionRevision: 0, lastRestrictionOperationId: null,
      allowSafewordBlock: false, safewordBlockPermissionRevision: 0,
      safewordBlock: null, safewordBlockRevision: 0, lastSafewordBlockOperationId: null
    }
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

test("legacy Safemode and Forced Speech settings are migrated away without losing unrelated data", () => {
  const baseEnv = loadStorage("1");
  const initial = plain(baseEnv.create().getSnapshot());
  initial.relationship.parent = { memberNumber: "2", bondId: "bond:legacy" };
  initial.relationship.allowPuppeteerSafemode = true;
  initial.relationship.safemode = { enabled: true, override: { mode: "permanent", expiresAt: null }, highWater: 123 };
  initial.relationship.allowForcedSpeech = false;
  initial.relationship.settings = { keepMe: true };
  initial.relationship.blockedMembers = ["9"];
  initial.peers["2"] = {
    ...plain(initial.relationship),
    memberNumber: "2",
    parent: { memberNumber: "1", bondId: "bond:legacy" },
    children: []
  };
  initial.activityLog = [
    {
      id: "pc-1-safemode-old", ts: 1, type: "safemode-enabled", category: "safemode",
      puppeteer: "1", puppet: "2", actor: "1", subject: "2", outcome: "ok", detail: ""
    },
    {
      id: "pc-1-tether-keep", ts: 2, type: "tether-established", category: "tether",
      puppeteer: "1", puppet: "2", actor: "1", subject: "2", outcome: "ok", detail: ""
    }
  ];
  const env = loadStorage("1", initial);
  const store = env.create();
  const snapshot = store.getSnapshot();
  for (const record of [snapshot.relationship, snapshot.peers["2"]]) {
    assert.equal("allowPuppeteerSafemode" in record, false, "obsolete permission is stripped");
    assert.equal("safemode" in record, false, "obsolete Safemode state is stripped");
    assert.equal("allowForcedSpeech" in record, false, "obsolete Forced Speech permission is stripped");
  }
  assert.deepEqual(plain(snapshot.relationship.settings), { keepMe: true });
  assert.deepEqual(plain(snapshot.relationship.blockedMembers), ["9"]);
  assert.equal(snapshot.relationship.parent.bondId, "bond:legacy");
  assert.equal(snapshot.activityLog.some(item => item.id === "pc-1-safemode-old"), false,
    "obsolete Safemode activity is not restored");
  assert.equal(snapshot.activityLog.some(item => item.id === "pc-1-tether-keep"), true,
    "unrelated activity is preserved");
  const second = env.create();
  assert.equal("safemode" in second.getRelationshipRecord(), false, "repeat load stays clean");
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

test("Block Requests and Disable Tether Requests persist and never auto-accept", () => {
  let world = Bond.createWorld(["1", "2", "3", "4"]);
  world = makeBond(world, "1", "2", "block-persist", 0);
  world = must(Bond.blockPlayer(world, "2", "3", 100_000));
  world = must(Bond.setAllowRequests(world, "2", false, 100_001));
  const env = loadStorage("2");
  const store = env.create();
  saveWorld(store, world, "2");
  const reloaded = loadWorld(loadStorage("2", plain(env.player.ExtensionSettings.PuppetClient)).create());
  assert.equal(Bond.activeBond(reloaded, "1", "2"), true, "existing tether survives reload");
  const blockedAttempt = Bond.requestBond(reloaded, "3", "2", 200_000, "blocked-after-reload");
  assert.equal(blockedAttempt.ok, false);
  assert.equal(blockedAttempt.code, "BLOCKED");
  const disabledAttempt = Bond.requestBond(reloaded, "4", "2", 200_001, "disabled-after-reload");
  assert.equal(disabledAttempt.ok, false);
  assert.equal(disabledAttempt.code, "TARGET_REQUESTS_DISABLED");
  assert.equal(Bond.activeBond(reloaded, "4", "2"), false, "no request is auto-accepted");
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
