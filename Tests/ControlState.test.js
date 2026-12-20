"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const storageSource = fs.readFileSync(path.join(root, "Core/Storage.js"), "utf8");
const controlStateSource = fs.readFileSync(path.join(root, "Core/Control-State.js"), "utf8");

function plain(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function loadStorage(memberNumber, initial) {
  const player = { MemberNumber: memberNumber, ExtensionSettings: {} };
  if (initial !== undefined) player.ExtensionSettings.PuppetClient = initial;
  let syncCalls = 0;
  const window = {
    console,
    Player: player,
    localStorage: { getItem: () => null },
    ServerPlayerExtensionSettingsSync() { syncCalls += 1; }
  };
  const context = vm.createContext({ window, console });
  vm.runInContext(controlStateSource, context, { filename: "Core/Control-State.js" });
  vm.runInContext(storageSource, context, { filename: "Core/Storage.js" });
  return {
    window, player,
    create: () => window.PuppetClientStorage.create(memberNumber),
    syncCalls: () => syncCalls
  };
}

function record(overrides = {}) {
  return {
    schemaVersion: 1,
    controlId: "sedate",
    enabled: true,
    puppetAccountId: "1",
    puppeteerAccountId: "2",
    relationshipId: "bond:r1",
    revision: 1,
    updatedAt: 1000,
    updatedBy: "2",
    source: "puppeteer",
    status: "active",
    payload: { blockSelfEscape: false, blockTyingOthers: false, blockCommunication: true },
    applied: true,
    appliedAt: 1000,
    lastError: null,
    operationId: "req-1",
    ...overrides
  };
}

test("schema 2 data migrates to schema 3 and keeps controls, requests and history validated", () => {
  const old = {
    schemaVersion: 2,
    memberNumber: "1",
    revision: 7,
    relationship: {
      schemaVersion: 1, memberNumber: "1", revision: 2,
      parent: { memberNumber: "2", bondId: "bond:r1" }, children: [],
      seal: null, sealedPuppets: [], blocked: false, domBlocked: null,
      allowPuppeteerSafemode: false,
      safemode: { enabled: false, override: null, highWater: 0 },
      allowRequests: true, blockedMembers: [], cooldowns: {},
      pendingTransactionId: null, pendingTransaction: null, pendingBond: null,
      settings: { custom: true }
    },
    peers: {}, features: { old: { command: "sedate.set", payload: { blockCommunication: true } } },
    controlSettings: { sedate: { "2": { state: { blockCommunication: true } } } },
    libraries: {}, journal: [{ id: "ev-keep", kind: "release", peer: "2", createdAt: 1, payload: {} }],
    journalAcked: ["ev-old"], panelPositions: null,
    migrations: { textOverlay: true, panelPositions: true, schema: 2 }
  };
  const env = loadStorage("1", old);
  const store = env.create();
  const snapshot = store.getSnapshot();
  assert.equal(snapshot.schemaVersion, 3);
  const migratedRelationship = plain(snapshot.relationship);
  assert.equal("allowPuppeteerSafemode" in migratedRelationship, false, "legacy Safemode permission is stripped");
  assert.equal("safemode" in migratedRelationship, false, "legacy Safemode state is stripped");
  assert.equal("allowForcedSpeech" in migratedRelationship, false, "legacy Forced Speech permission is stripped");
  assert.equal(migratedRelationship.parent.bondId, "bond:r1");
  assert.equal(migratedRelationship.settings.custom, true);
  assert.equal(migratedRelationship.allowRequests, true);
  assert.deepEqual(plain(snapshot.features), plain(old.features));
  assert.deepEqual(plain(snapshot.controlSettings), plain(old.controlSettings));
  assert.equal(snapshot.journal.length, 1, "pending journal is not lost in schema 2 -> 3 migration");
  assert.deepEqual(plain(snapshot.controls), {});
  assert.deepEqual(plain(snapshot.controlRequests), {});
  assert.deepEqual(plain(snapshot.controlHistory), []);
  const first = store.saveImposedControl(record());
  assert.equal(first.revision, 1);
  const reloaded = loadStorage("1", plain(env.player.ExtensionSettings.PuppetClient)).create();
  assert.deepEqual(plain(reloaded.getImposedControl("2", "sedate")), plain(first));
  const reloadedRelationship = plain(reloaded.getRelationshipRecord());
  assert.equal("safemode" in reloadedRelationship, false);
  assert.equal(reloadedRelationship.settings.custom, true, "unrelated settings survive reload");
});

test("imposed records are account/relationship scoped, revision monotonic and keep clear tombstones", () => {
  const env = loadStorage("1");
  const store = env.create();
  const before = env.syncCalls();
  const saved = store.saveImposedControl(record({ revision: 2, enabled: true }));
  assert.equal(saved.revision, 2);
  // Identical snapshot is idempotent and causes no write.
  const afterFirst = env.syncCalls();
  store.saveImposedControl(record({ revision: 2, enabled: true }));
  assert.equal(env.syncCalls(), afterFirst, "idempotent replay does not write");
  assert.ok(afterFirst > before);
  assert.throws(
    () => store.saveImposedControl(record({ revision: 1, payload: { blockCommunication: false } })),
    error => error.code === "STALE_CONTROL_REVISION"
  );
  assert.throws(
    () => store.saveImposedControl(record({ revision: 2, payload: { blockCommunication: false } })),
    error => error.code === "CONTROL_REVISION_CONFLICT"
  );
  assert.equal(store.getImposedControl("2", "sedate").revision, 2);
  // Clear is stored as a disabled tombstone with a higher revision.
  const cleared = store.saveImposedControl(record({
    revision: 3, enabled: false, status: "disabled", payload: {}, applied: false, operationId: "req-clear"
  }));
  assert.equal(cleared.enabled, false);
  assert.equal(store.getImposedControl("2", "sedate").revision, 3);
  // Old set must not resurrect the control.
  assert.throws(
    () => store.saveImposedControl(record({ revision: 2 })),
    error => error.code === "STALE_CONTROL_REVISION"
  );
  // Wrong account ownership is refused.
  assert.throws(
    () => store.saveImposedControl(record({ puppetAccountId: "9", controlId: "luck" })),
    /current Puppet account/
  );
  // Tombstones never authorise enforcement once disabled.
  assert.equal(store.getImposedControl("2", "sedate").enabled, false);
});

test("multi-puppet controls are isolated and ending one relationship keeps the others", () => {
  const env = loadStorage("1");
  const store = env.create();
  store.saveImposedControl(record({
    controlId: "sedate", puppeteerAccountId: "2", relationshipId: "bond:a", revision: 1,
    payload: { blockCommunication: true }
  }));
  store.saveImposedControl(record({
    controlId: "luck", puppeteerAccountId: "2", relationshipId: "bond:a", revision: 1,
    payload: { enabled: true, luck: 10 }
  }));
  store.saveImposedControl(record({
    controlId: "sedate", puppeteerAccountId: "3", relationshipId: "bond:b", revision: 1,
    payload: { blockCommunication: false, blockSelfEscape: true }
  }));
  assert.equal(store.getImposedControl("2", "sedate").payload.blockCommunication, true);
  assert.equal(store.getImposedControl("3", "sedate").payload.blockSelfEscape, true);
  assert.equal(store.getImposedControls("2").luck.payload.luck, 10);
  const cleared = store.clearControlsForPeer("2");
  assert.deepEqual(plain(cleared.imposed.map(item => item.controlId)).sort(), ["luck", "sedate"]);
  assert.deepEqual(plain(store.getImposedControls("2")), {});
  assert.equal(store.getImposedControl("3", "sedate").revision, 1, "unrelated Puppeteer is untouched");
  // Request side is isolated by Puppet account too.
  store.saveRequestedControl(record({
    puppetAccountId: "2", puppeteerAccountId: "1", relationshipId: "bond:x", revision: 4,
    status: "pending", applied: false
  }));
  store.saveRequestedControl(record({
    controlId: "luck", puppetAccountId: "3", puppeteerAccountId: "1", relationshipId: "bond:y", revision: 1,
    status: "pending", applied: false, payload: { enabled: true, luck: 5 }
  }));
  assert.equal(store.getRequestedControl("2", "sedate").revision, 4);
  assert.equal(store.getRequestedControl("3", "luck").payload.luck, 5);
  store.clearControlsForPeer("2");
  assert.equal(store.getRequestedControl("2", "sedate"), null);
  assert.equal(store.getRequestedControl("3", "luck").revision, 1);
  assert.equal(store.getImposedControl("3", "sedate").payload.blockSelfEscape, true);
});

test("corrupt control records are ignored without hiding valid records, and history is bounded", () => {
  const env = loadStorage("1");
  const valid = record({ controlId: "words", payload: { limit: 50 } });
  const base = loadStorage("1").create();
  const initial = {
    ...plain(base.getSnapshot()),
    schemaVersion: 3,
    controls: {
      "2": { words: valid, broken: { nonsense: true }, sedate: record({ controlId: "wrong" }) },
      bad: { x: valid }
    },
    controlRequests: { "2": { luck: { ...valid, controlId: "luck", puppetAccountId: "2", puppeteerAccountId: "1" } } }
  };
  const loaded = loadStorage("1", initial).create();
  assert.equal(loaded.getImposedControl("2", "words").revision, 1);
  assert.equal(loaded.getImposedControl("2", "broken"), null);
  assert.equal(loaded.getImposedControl("2", "sedate"), null);
  for (let i = 0; i < 140; i += 1) {
    loaded.appendControlHistory({
      id: "h-" + i, ts: i, controlId: "sedate", puppet: "1", puppeteer: "2",
      relationshipId: "bond:r1", revision: i, enabled: i % 2 === 0,
      action: "set", status: "active", operationId: "op-" + i
    });
  }
  const history = loaded.getControlHistory();
  assert.equal(history.length, 120);
  assert.equal(history[0].id, "h-20");
  assert.equal(history[history.length - 1].id, "h-139");
  assert.equal(loaded.getRequestedControl("2", "luck").revision, 1);
  assert.equal(loaded.getRequestedControl("2", "sedate"), null, "mismatched ownership is dropped");
});

test("shared control-state module classifies every existing command and validates relationship ownership", () => {
  const env = loadStorage("1");
  const store = env.create();
  const Controls = env.window.PuppetClientControls;
  assert.equal(Controls.classifyCommand("luck.set").controlId, "luck");
  assert.equal(Controls.classifyCommand("sedate.set").action, "set");
  assert.equal(Controls.classifyCommand("type.clear").action, "clear");
  assert.equal(Controls.classifyCommand("textOverlay.set").controlId, "text-overlay");
  assert.equal(Controls.classifyCommand("textOverlay.clear").action, "clear");
  assert.equal(Controls.classifyCommand("textOverlay.watermark.set").controlId, "text-overlay-watermark");
  assert.equal(Controls.classifyCommand("textOverlay.watermark.get").action, "get");
  assert.equal(Controls.classifyCommand("textOverlay.get").persistent, false);
  assert.equal(Controls.classifyCommand("future.set", { controlId: "future-control" }).controlId, "future-control");
  assert.equal(Controls.classifyCommand("orgasmController.set", { controlId: "orgasm-controller", action: "set" }).controlId, "orgasm-controller");
  assert.equal(Controls.classifyCommand("positionController.set").controlId, "position-controller");
  assert.equal(Controls.classifyCommand("positionController.clear").action, "clear");
  assert.equal(Controls.classifyCommand("positionController.get").persistent, false);
  assert.equal(Controls.commandForControl("positionController", "set"), "positionController.set");
  assert.equal(Controls.classifyCommand("invalid command"), null);

  // Multi-overlay and orgasm-controller records stay active when any of
  // their independent parts are enabled.
  assert.equal(Controls.effectiveEnabled("text-overlay", {
    enabled: false, overlays: [{ enabled: false }, { enabled: true }]
  }, "set"), true);
  assert.equal(Controls.effectiveEnabled("text-overlay", {
    enabled: false, overlays: [{ enabled: false }]
  }, "set"), false);
  assert.equal(Controls.effectiveEnabled("orgasm-controller", {
    lockEnabled: false, permissionMode: "ask-puppet", timer: { enabled: false }
  }, "set"), true);
  assert.equal(Controls.effectiveEnabled("orgasm-controller", {
    lockEnabled: false, permissionMode: "none", timer: { enabled: false }
  }, "set"), false);
  assert.equal(Controls.effectiveEnabled("orgasm-controller", {
    lockEnabled: true, permissionMode: "none", timer: { enabled: false }
  }, "set"), true);
  assert.equal(Controls.effectiveEnabled("position-controller", {
    upperPose: "Yoked", lowerPose: "Kneel", fullPose: null, lockEnabled: false
  }, "set"), false, "unlocked one-shot position selections must not replay on reload");
  assert.equal(Controls.effectiveEnabled("position-controller", {
    upperPose: "Yoked", lowerPose: "Kneel", fullPose: null, lockEnabled: true
  }, "set"), true, "locked individual upper/lower pose must restore");
  assert.equal(Controls.effectiveEnabled("position-controller", {
    upperPose: null, lowerPose: null, fullPose: "AllFours", lockEnabled: false
  }, "set"), false, "unlocked Full Pose must not replay on reload");
  assert.equal(Controls.effectiveEnabled("position-controller", {
    upperPose: null, lowerPose: null, fullPose: "AllFours", lockEnabled: true
  }, "set"), true, "locked Full Pose must restore");
  assert.equal(Controls.effectiveEnabled("position-controller", {
    upperPose: null, lowerPose: null, fullPose: "AllFours", lockEnabled: true
  }, "clear"), false, "clear is never effective even for a locked Full Pose");

  // Sub side needs an active parent bond id.
  assert.equal(Controls.imposedRelationshipFor(store, "2", "1").ok, false);
  const rel = store.getRelationshipRecord();
  rel.parent = { memberNumber: "2", bondId: "bond:r1" };
  store.saveRelationshipRecord(rel);
  const owned = Controls.imposedRelationshipFor(store, "2", "1");
  assert.equal(owned.ok, true);
  assert.equal(owned.relationshipId, "bond:r1");
  assert.equal(Controls.imposedRelationshipFor(store, "3", "1").code, "NOT_TETHERED");
  assert.equal(Controls.imposedRelationshipFor(store, "2", "9").code, "WRONG_PUPPET");

  // Requested side resolves the Puppeteer's child bond id.
  assert.equal(Controls.requestedRelationshipFor(store, "2").ok, false);
  const withChild = store.getRelationshipRecord();
  withChild.children = [{ memberNumber: "3", bondId: "bond:out" }];
  store.saveRelationshipRecord(withChild);
  const requested = Controls.requestedRelationshipFor(store, "3");
  assert.equal(requested.ok, true);
  assert.equal(requested.relationshipId, "bond:out");

  const built = Controls.createRecord({
    controlId: "sedate", enabled: true, puppetAccountId: "1", puppeteerAccountId: "2",
    relationshipId: "bond:r1", revision: 1, updatedAt: 10, updatedBy: "2",
    source: "puppeteer", status: "active", payload: { blockCommunication: true }
  });
  assert.equal(built.controlId, "sedate");
  assert.equal(Controls.statusLabel(built), "Active");
  assert.equal(Controls.statusLabel({ ...built, status: "pending" }), "Pending delivery");
  assert.equal(Controls.statusLabel({ ...built, status: "unapplied" }), "Saved — not applied");
  assert.throws(() => Controls.createRecord({ ...built, controlId: "bad id!" }), /Invalid control identifier/);
  assert.throws(() => Controls.createRecord({ ...built, revision: -1 }), /revision/);
});
