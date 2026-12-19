"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const storageSource = fs.readFileSync(path.join(root, "Core/Storage.js"), "utf8");

function plain(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function loadStorage(initial, options = {}) {
  const player = { MemberNumber: 1, ExtensionSettings: {} };
  if (initial !== undefined) player.ExtensionSettings.PuppetClient = plain(initial);
  let syncCalls = 0;
  let failures = options.failSyncs || 0;
  let corrupt = options.corruptRead || false;
  const window = {
    console,
    Player: player,
    localStorage: { getItem: () => null },
    ServerPlayerExtensionSettingsSync(key) {
      syncCalls += 1;
      if (failures > 0) {
        failures -= 1;
        throw new Error("simulated interrupted save");
      }
      if (corrupt) window.Player.ExtensionSettings[key] = { corrupted: true };
    }
  };
  const context = vm.createContext({ window, console });
  vm.runInContext(storageSource, context, { filename: "Core/Storage.js" });
  return {
    window,
    player,
    create: () => window.PuppetClientStorage.create("1"),
    syncCalls: () => syncCalls,
    setFailures: value => { failures = value; },
    setCorrupt: value => { corrupt = value; }
  };
}

function relationship(memberNumber = "1", schemaVersion = 1) {
  return {
    schemaVersion,
    memberNumber,
    revision: 3,
    parent: null,
    children: [{ memberNumber: "2", bondId: "bond:keep" }],
    seal: null,
    sealedPuppets: [],
    blocked: false,
    allowRequests: true,
    blockedMembers: ["9"],
    cooldowns: {},
    pendingTransactionId: null,
    pendingTransaction: null,
    pendingBond: null,
    settings: { custom: true, futureRelationshipField: "keep-me" }
  };
}

test("schema 2 migration preserves every account section and unknown future fields", () => {
  const old = {
    schemaVersion: 2,
    memberNumber: "1",
    revision: 7,
    relationship: relationship(),
    peers: { "2": relationship("2") },
    features: {
      "text-overlay": { enabled: true, text: "kept", futureStyleField: "present" },
      "speech-controls": { blockedWords: ["bad"] }
    },
    controlSettings: { luck: { "2": { mode: "persistent" } } },
    controls: {
      "2": {
        luck: {
          schemaVersion: 1, controlId: "luck", enabled: true,
          puppetAccountId: "1", puppeteerAccountId: "2", relationshipId: "bond:keep",
          revision: 2, updatedAt: 10, updatedBy: "2", source: "puppeteer",
          status: "active", payload: { enabled: true }
        }
      }
    },
    controlRequests: {},
    controlHistory: [],
    libraries: { "text-overlay": { entries: [{ name: "saved", text: "safe" }] } },
    lastControlledPeer: "2",
    panelPositions: { panel: { left: 10, top: 20 } },
    journal: [{ id: "ev-keep", kind: "release", peer: "2", createdAt: 1, payload: {} }],
    journalAcked: ["ev-old"],
    activityLog: [],
    migrations: { textOverlay: true, panelPositions: true, schema: 2, controls: true },
    futureTopLevelField: { keep: true }
  };
  const env = loadStorage(old);
  const snapshot = env.create().getSnapshot();
  assert.equal(snapshot.schemaVersion, 3);
  assert.equal(snapshot.revision, 7);
  assert.deepEqual(plain(snapshot.features), old.features);
  assert.deepEqual(plain(snapshot.controlSettings), old.controlSettings);
  assert.deepEqual(plain(snapshot.controls), old.controls);
  assert.deepEqual(plain(snapshot.libraries), old.libraries);
  assert.equal(snapshot.lastControlledPeer, "2");
  assert.deepEqual(plain(snapshot.panelPositions), old.panelPositions);
  assert.deepEqual(plain(snapshot.journal), old.journal);
  assert.deepEqual(plain(snapshot.journalAcked), old.journalAcked);
  assert.deepEqual(plain(snapshot.futureTopLevelField), { keep: true });
  assert.equal(snapshot.relationship.settings.futureRelationshipField, "keep-me");
  assert.equal(snapshot.relationship.children[0].memberNumber, "2");
  assert.equal(snapshot.peers["2"].settings.futureRelationshipField, "keep-me");
  assert.equal(env.syncCalls(), 1);
  assert.equal(env.player.ExtensionSettings.PuppetClient.schemaVersion, 3);
});

test("schema 1 migration keeps valid journal entries and is repeat-safe", () => {
  const old = {
    schemaVersion: 1,
    memberNumber: "1",
    revision: 2,
    relationship: relationship(),
    peers: {},
    features: { sedate: { enabled: true } },
    controlSettings: {},
    panelPositions: { panel: { left: 5, top: 6 } },
    journal: [{ id: "ev-1", kind: "release", peer: "2", createdAt: 2, payload: {} }],
    journalAcked: [],
    migrations: { textOverlay: true, panelPositions: true }
  };
  const env = loadStorage(old);
  const first = env.create();
  assert.equal(first.getSnapshot().schemaVersion, 3);
  assert.deepEqual(plain(first.getSnapshot().journal.map(entry => entry.id)), ["ev-1"]);
  const writes = env.syncCalls();
  const second = env.create();
  assert.equal(second.getSnapshot().schemaVersion, 3);
  assert.equal(env.syncCalls(), writes, "already-migrated data does not trigger another migration write");
  assert.deepEqual(plain(second.getSnapshot().journal.map(entry => entry.id)), ["ev-1"]);
});

test("a newer unsupported schema is rejected and left untouched", () => {
  const future = {
    schemaVersion: 99,
    memberNumber: "1",
    revision: 5,
    futureData: { doNotDestroy: true }
  };
  const env = loadStorage(future);
  assert.throws(() => env.create(), /invalid or from an unsupported version/);
  assert.deepEqual(plain(env.player.ExtensionSettings.PuppetClient), future);
  assert.equal(env.syncCalls(), 0);
});

test("a failed or corrupted migration write restores the original data", () => {
  const old = {
    schemaVersion: 2,
    memberNumber: "1",
    revision: 9,
    relationship: relationship(),
    peers: {},
    features: { keep: true },
    controlSettings: {},
    controls: {},
    controlRequests: {},
    controlHistory: [],
    libraries: {},
    lastControlledPeer: null,
    panelPositions: null,
    journal: [],
    journalAcked: [],
    activityLog: [],
    migrations: { textOverlay: true, panelPositions: true, schema: 2, controls: true },
    unknownNewerField: "must survive"
  };
  const failed = loadStorage(old, { failSyncs: 3 });
  assert.throws(() => failed.create(), /Could not synchronise/);
  assert.deepEqual(plain(failed.player.ExtensionSettings.PuppetClient), old);
  assert.equal(failed.syncCalls(), 3, "bounded retries, then rollback");

  const corrupt = loadStorage(old, { corruptRead: true });
  assert.throws(() => corrupt.create(), /Could not synchronise/);
  assert.deepEqual(plain(corrupt.player.ExtensionSettings.PuppetClient), old);
});

test("a partial record gets safe defaults without deleting valid data", () => {
  const partial = {
    schemaVersion: 2,
    memberNumber: "1",
    revision: 1,
    relationship: relationship(),
    peers: {},
    features: { "text-overlay": { enabled: true, text: "keep" } },
    migrations: { textOverlay: true, panelPositions: true, schema: 2, controls: true },
    libraries: { "text-overlay": { entries: [] } },
    unknownField: 42
  };
  const env = loadStorage(partial);
  const snapshot = env.create().getSnapshot();
  assert.equal(snapshot.schemaVersion, 3);
  assert.equal(snapshot.featureState ?? snapshot.features["text-overlay"].text, "keep");
  assert.deepEqual(plain(snapshot.controls), {});
  assert.deepEqual(plain(snapshot.controlRequests), {});
  assert.deepEqual(plain(snapshot.journal), []);
  assert.deepEqual(plain(snapshot.activityLog), []);
  assert.equal(snapshot.relationship.domBlocked, null);
  assert.equal(snapshot.relationship.allowRequests, true);
  assert.equal(snapshot.unknownField, 42);
  assert.deepEqual(plain(snapshot.libraries), { "text-overlay": { entries: [] } });
});

test("malformed control records are dropped without losing valid records or other data", () => {
  const valid = {
    schemaVersion: 1, controlId: "luck", enabled: true,
    puppetAccountId: "1", puppeteerAccountId: "2", relationshipId: "bond:keep",
    revision: 1, updatedAt: 10, updatedBy: "2", source: "puppeteer",
    status: "active", payload: { enabled: true }
  };
  const old = {
    schemaVersion: 2,
    memberNumber: "1",
    revision: 4,
    relationship: relationship(),
    peers: {},
    features: { safe: { value: 1 } },
    controlSettings: {},
    controls: {
      "2": { luck: valid, broken: { ...valid, controlId: "broken", payload: "not-an-object" } }
    },
    controlRequests: {},
    controlHistory: [],
    libraries: {},
    lastControlledPeer: null,
    panelPositions: null,
    journal: [],
    journalAcked: [],
    activityLog: [],
    migrations: { textOverlay: true, panelPositions: true, schema: 2, controls: true }
  };
  const env = loadStorage(old);
  const snapshot = env.create().getSnapshot();
  assert.deepEqual(Object.keys(snapshot.controls["2"]), ["luck"]);
  assert.equal(snapshot.features.safe.value, 1);
  assert.equal(snapshot.relationship.children[0].memberNumber, "2");
});
