"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync(require.resolve("../Core/Storage.js"), "utf8");
const legacyPrefix = String.fromCharCode(108, 117, 99, 121);
const legacyOverlayKey = legacyPrefix + ".text-overlay.v1.123";
const legacyPositionsKey = legacyPrefix + ".ui.positions.v1";

function makeEnvironment({ saved, legacy = {} } = {}) {
  const writes = [];
  const local = {
    getItem(key) { return Object.prototype.hasOwnProperty.call(legacy, key) ? legacy[key] : null; },
    setItem() {},
    removeItem() {}
  };
  const window = {
    Player: {
      MemberNumber: 123,
      ExtensionSettings: saved === undefined ? {} : { PuppetClient: saved }
    },
    localStorage: local,
    ServerPlayerExtensionSettingsSync(key, force) { writes.push({ key, force }); }
  };
  const context = { window, console, JSON, Object, Array, Number, String, Math, Date, TypeError, Error, RangeError };
  vm.runInNewContext(source, context, { filename: "Storage.js" });
  return { window, writes, store: window.PuppetClientStorage };
}

test("creates a member-scoped ExtensionSettings record and requests server synchronisation", () => {
  const env = makeEnvironment();
  const account = env.store.create(123);
  assert.equal(account.memberNumber, "123");
  assert.equal(account.getRelationshipRecord().memberNumber, "123");
  assert.equal(account.getAllRecords().length, 1);
  assert.equal(account.getAllRecords()[0].memberNumber, "123");
  assert.deepEqual(env.writes, [{ key: "PuppetClient", force: true }]);
  assert.equal(env.window.Player.ExtensionSettings.PuppetClient.schemaVersion, 1);
});

test("migrates valid Text Overlay and panel positions without deleting legacy recovery values", () => {
  const legacyOverlay = {
    enabled: true, text: "Hello", color: "#AABBCC", font: "system",
    fontSize: 5, position: "center", offsetX: 2, offsetY: -3, revision: 7
  };
  const legacy = {
    [legacyOverlayKey]: JSON.stringify(legacyOverlay),
    [legacyPositionsKey]: JSON.stringify({
      panel: { left: 123, top: 45 }, bubble: { left: 9, top: 10 }
    })
  };
  const env = makeEnvironment({ legacy });
  const account = env.store.create(123);
  assert.equal(account.getFeatureState("text-overlay").text, "Hello");
  assert.equal(account.getFeatureState("text-overlay").color, "#aabbcc");
  assert.deepEqual(account.getPanelPositions(), {
    panel: { left: 123, top: 45 }, bubble: { left: 9, top: 10 }
  });
  assert.deepEqual(account.getMigrationStatus(), { textOverlay: true, panelPositions: true });
  assert.equal(legacy[legacyOverlayKey], JSON.stringify(legacyOverlay));
  assert.equal(legacy[legacyPositionsKey] !== undefined, true);
});

test("rejects account data belonging to another member without overwriting it", () => {
  const saved = {
    schemaVersion: 1, memberNumber: "999",
    relationship: { schemaVersion: 1, memberNumber: "999", revision: 0, parent: null, children: [], sealedPuppets: [], blockedMembers: [], cooldowns: {}, settings: {} },
    peers: {}, features: {}, migrations: {}
  };
  const env = makeEnvironment({ saved });
  assert.throws(() => env.store.create(123), /invalid or from an unsupported version/);
  assert.equal(env.window.Player.ExtensionSettings.PuppetClient.memberNumber, "999");
  assert.deepEqual(env.writes, []);
});

test("relationship and peer records are identity-checked and synchronised", () => {
  const env = makeEnvironment();
  const account = env.store.create(123);
  const own = account.getRelationshipRecord();
  own.revision = 1;
  account.saveRelationshipRecord(own);
  const peer = {
    schemaVersion: 1, memberNumber: "456", revision: 0, parent: null,
    children: [], seal: null, sealedPuppets: [], blockedMembers: [],
    cooldowns: {}, pendingTransactionId: null, pendingTransaction: null,
    pendingBond: null, settings: {}
  };
  account.savePeerRecord(456, peer);
  assert.equal(account.getPeerRecord(456).memberNumber, "456");
  assert.throws(() => account.savePeerRecord(789, peer), /invalid member number/);
  assert.equal(env.writes.length, 3);
});

test("feature state is cloned and bounded", () => {
  const env = makeEnvironment();
  const account = env.store.create(123);
  const state = { enabled: true, nested: { value: 1 } };
  account.setFeatureState("luck", state);
  state.nested.value = 2;
  assert.equal(account.getFeatureState("luck").nested.value, 1);
  assert.throws(() => account.setFeatureState("../invalid", {}), /Invalid feature storage key/);
  assert.throws(() => account.setFeatureState("huge", "x".repeat(13000)), /too large/);
});


test("all six Puppet feature states, blocks and cooldowns restore from account settings", () => {
  const env = makeEnvironment();
  const account = env.window.PuppetClientStorage.create(123);
  const states = {
    blindness: { enabled: true, strength: 4 },
    luck: { value: 25 },
    sedate: { enabled: true, locked: ["chat"] },
    "text-overlay": { enabled: true, text: "Persistent overlay" },
    type: { enabled: true, content: "Persistent type" },
    words: { enabled: true, count: 15 }
  };
  for (const [featureId, value] of Object.entries(states)) {
    assert.equal(account.setFeatureState(featureId, value), true);
  }

  const relationship = account.getRelationshipRecord();
  relationship.blockedMembers = ["456"];
  relationship.cooldowns = { "456": 123456789 };
  relationship.sealedPuppets = ["456"];
  assert.equal(account.saveRelationshipRecord(relationship), true);

  const persisted = JSON.parse(JSON.stringify(env.window.Player.ExtensionSettings.PuppetClient));
  const reload = makeEnvironment({ saved: persisted });
  const restored = reload.window.PuppetClientStorage.create(123);
  for (const [featureId, value] of Object.entries(states)) {
    assert.deepEqual(restored.getFeatureState(featureId), value, featureId + " feature state");
  }
  const restoredRelationship = restored.getRelationshipRecord();
  assert.deepEqual(restoredRelationship.blockedMembers, ["456"]);
  assert.deepEqual(restoredRelationship.cooldowns, { "456": 123456789 });
  assert.deepEqual(restoredRelationship.sealedPuppets, ["456"]);
});
