"use strict";

// Executor and shared-model integration tests for the real Position Controller
// through real Control-State, Storage, Puppet-Core and Puppet-Features in Node VM.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
const sources = {
  controlState: read("Core/Control-State.js"),
  storage: read("Core/Storage.js"),
  features: read("Core/Puppet-Features.js"),
  puppetCore: read("Core/Puppet-Core.js"),
  shared: read("Features/Position-Controller-Shared.js"),
  executor: read("Features/Executors/Position-Controller.js")
};

function plain(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

async function flush(count = 16) {
  for (let i = 0; i < count; i += 1) await new Promise(resolve => setImmediate(resolve));
}

const POSE_CATEGORY = {
  BaseUpper: "BodyUpper", Yoked: "BodyUpper", OverTheHead: "BodyUpper",
  BackBoxTie: "BodyUpper", BackElbowTouch: "BodyUpper", BackCuffs: "BodyUpper",
  BaseLower: "BodyLower", LegsClosed: "BodyLower", Kneel: "BodyLower", KneelingSpread: "BodyLower",
  AllFours: "BodyFull"
};

const ALL_POSES = [
  "BaseUpper", "Yoked", "OverTheHead", "BackBoxTie", "BackElbowTouch", "BackCuffs",
  "BaseLower", "LegsClosed", "Kneel", "KneelingSpread", "AllFours"
];

function createEnv(options = {}) {
  const ownId = String(options.ownId || "1");
  const puppeteerId = String(options.puppeteerId || "2");
  let now = options.startAt || 1700000000000;
  const FakeDate = class FakeDate extends Date {
    constructor(...args) {
      if (args.length) super(...args);
      else super(now);
    }
    static now() { return now; }
  };
  FakeDate.advance = ms => { now += ms; };

  const document = {
    body: { appendChild() {}, removeChild() {}, children: [] },
    documentElement: { appendChild() {}, removeChild() {}, children: [] },
    head: { appendChild() {}, removeChild() {}, children: [] },
    createElement() {
      return {
        style: {}, hidden: false, textContent: "", id: "", className: "", children: [],
        setAttribute() {}, appendChild() {}, remove() {}, addEventListener() {}
      };
    },
    getElementById() { return null; }
  };

  const player = {
    MemberNumber: Number(ownId),
    Name: "Sub",
    Nickname: "Sub",
    IsPlayer() { return true; },
    ActivePoseMapping: { BodyUpper: "BaseUpper", BodyLower: "BaseLower" },
    PoseMapping: { BodyUpper: "BaseUpper", BodyLower: "BaseLower" },
    get ActivePose() { return Object.values(this.PoseMapping); },
    AllowedActivePose: options.allowedActivePose !== undefined
      ? options.allowedActivePose.slice()
      : ALL_POSES.slice(),
    AllowedActivePoseMapping: {},
    ExtensionSettings: {}
  };
  if (options.initial !== undefined) {
    player.ExtensionSettings.PuppetClient = plain(options.initial);
  }

  const hooks = new Map();
  const modApi = options.noHookApi ? null : {
    hookFunction(name, priority, callback) {
      const list = hooks.get(name) || [];
      const entry = { priority, callback };
      list.push(entry);
      hooks.set(name, list);
      return () => {
        const current = hooks.get(name) || [];
        const index = current.indexOf(entry);
        if (index >= 0) current.splice(index, 1);
      };
    }
  };

  function runHook(name, args, fallback) {
    const list = (hooks.get(name) || []).slice().sort((a, b) => b.priority - a.priority);
    let next = fallback;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const callback = list[i].callback;
      const previous = next;
      next = currentArgs => callback(currentArgs, previous);
    }
    return next(args);
  }

  const poseCalls = [];
  const syncCalls = [];
  const game = {
    unavailablePoses: new Set(options.unavailablePoses || []),
    refusePoses: new Set(),
    roomBlocked: false,
    unaidedStatus: 3,
    syncThrows: false,
    PoseSetActive(character, poseName, forceChange, refreshDialog) {
      poseCalls.push({ poseName, forceChange, refreshDialog });
      if (character !== player) return;
      if (game.refusePoses.has(poseName)) return;
      if (poseName == null) {
        character.ActivePoseMapping = { BodyUpper: "BaseUpper", BodyLower: "BaseLower" };
      } else if (poseName === "AllFours") {
        character.ActivePoseMapping = { BodyFull: "AllFours" };
      } else {
        const category = POSE_CATEGORY[poseName];
        if (!category) return;
        const next = { ...character.ActivePoseMapping };
        delete next.BodyFull;
        next[category] = poseName;
        if (!next.BodyUpper) next.BodyUpper = "BaseUpper";
        if (!next.BodyLower) next.BodyLower = "BaseLower";
        character.ActivePoseMapping = next;
      }
      character.PoseMapping = { ...character.ActivePoseMapping };
    },
    PoseAvailable(character, category, poseName) {
      if (character !== player) return true;
      return !game.unavailablePoses.has(poseName);
    },
    PoseCanChangeUnaidedStatus(character, poseName) {
      return game.unaidedStatus;
    },
    ChatRoomOwnerPresenceRule() {
      return game.roomBlocked === true;
    },
    ServerSend(type, payload) {
      if (game.syncThrows) throw new Error("server unavailable");
      syncCalls.push({ type, payload: plain(payload) });
    },
    CharacterRefresh(character) {
      if (character !== player) return;
    }
  };

  const window = {
    console: { info() {}, warn() {}, error() {} },
    document,
    Player: player,
    Date: FakeDate,
    Math, JSON, Object, Array, Number, String, Boolean, RegExp, Map, Set, Promise,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    CurrentScreen: options.inRoom === false ? "ChatRoomList" : "ChatRoom",
    ServerPlayerExtensionSettingsSync() {},
    PuppetClientModSDK: modApi ? { api: modApi } : null,
    setTimeout,
    clearTimeout
  };
  window.window = window;
  if (!options.noGameApi) {
    window.PoseSetActive = (character, poseName, force, refresh) =>
      game.PoseSetActive(character, poseName, force, refresh);
    window.PoseAvailable = (character, category, poseName) =>
      game.PoseAvailable(character, category, poseName);
    window.PoseCanChangeUnaidedStatus = (character, poseName) =>
      game.PoseCanChangeUnaidedStatus(character, poseName);
    window.ChatRoomOwnerPresenceRule = (rule, character) =>
      game.ChatRoomOwnerPresenceRule(rule, character);
    window.ServerSend = (type, payload) => game.ServerSend(type, payload);
  }
  window.CharacterRefresh = (character, push, refreshDialog) => runHook(
    "CharacterRefresh", [character, push, refreshDialog], () => game.CharacterRefresh(character, push, refreshDialog)
  );
  window.DialogSelfMenuMapping = { Pose: { _ClickButton() {} } };
  window.ChatRoomToggleKneel = () => {};
  window.ChatRoomAttemptStandMinigameEnd = () => {};
  window.ChatRoomKneelStandAssist = () => {};

  const context = vm.createContext({
    window, document, console: window.console, Date: FakeDate, Math, JSON, Object, Array, Number,
    String, Boolean, RegExp, Map, Set, Promise, setTimeout, clearTimeout
  });
  for (const [key, filename] of [
    ["controlState", "Core/Control-State.js"],
    ["storage", "Core/Storage.js"],
    ["features", "Core/Puppet-Features.js"],
    ["puppetCore", "Core/Puppet-Core.js"],
    ["shared", "Features/Position-Controller-Shared.js"],
    ["executor", "Features/Executors/Position-Controller.js"]
  ]) {
    vm.runInContext(sources[key], context, { filename });
  }

  const rawStore = window.PuppetClientStorage.create(ownId);
  const persistFailure = { active: false };
  const store = new Proxy({}, {
    get(target, prop) {
      if (prop === "saveImposedControl") {
        return (record, ...rest) => {
          if (persistFailure.active) throw new Error("disk full");
          return rawStore.saveImposedControl(record, ...rest);
        };
      }
      const value = rawStore[prop];
      return typeof value === "function" ? value.bind(rawStore) : value;
    },
    set(target, prop, value) {
      rawStore[prop] = value;
      return true;
    }
  });
  window.PuppetClientAccountStore = store;
  const existing = player.ExtensionSettings.PuppetClient;
  if (!options.skipRelationship &&
      !(existing && existing.relationship && existing.relationship.parent)) {
    const rel = store.getRelationshipRecord();
    rel.parent = { memberNumber: puppeteerId, bondId: options.bondId || "bond:position" };
    store.saveRelationshipRecord(rel);
  }

  let handler = null;
  const sent = [];
  const puppet = window.PuppetClientPuppetCore.create({
    id: ownId,
    authorizePuppeteer: id => String(id) === puppeteerId ||
      (Array.isArray(options.extraAuthorized) && options.extraAuthorized.map(String).includes(String(id)))
  });
  window.PuppetClientPuppet = puppet;
  puppet.attachTransport({
    subscribe(fn) { handler = fn; return () => { if (handler === fn) handler = null; }; },
    send(packet) { sent.push(plain(packet)); return true; }
  });
  const installed = window.PuppetClientPuppetFeatures.compose(puppet);

  function countHooks() {
    return [...hooks.values()].reduce((sum, list) => sum + list.length, 0);
  }

  return {
    window, player, store, puppet, sent, installed, hooks, game, poseCalls, syncCalls,
    countHooks, runHook, document, Date: FakeDate,
    shared: window.PuppetClientPositionShared,
    setPersistFailure(value) { persistFailure.active = value === true; },
    snapshot() { return plain(player.ExtensionSettings.PuppetClient); },
    controlRecord() { return store.getImposedControl(puppeteerId, "position-controller"); },
    presence() {
      for (let i = sent.length - 1; i >= 0; i -= 1) {
        const packet = sent[i];
        if (packet.kind === "presence" && packet.metadata && packet.metadata.positionController) {
          return packet.metadata.positionController;
        }
      }
      return null;
    },
    async send(fields) {
      assert.ok(handler, "transport subscriber must be attached");
      const before = sent.length;
      handler({
        protocol: "PUPPET/1", version: 1, kind: "command",
        from: puppeteerId, to: ownId, feature: "position-controller",
        sentAt: FakeDate.now(), ...fields
      });
      await flush();
      const responses = sent.slice(before).filter(packet => packet.kind === "response");
      return responses.length ? responses[responses.length - 1] : null;
    },
    async set(positionId, lockEnabled, revision, operationId) {
      return this.send({
        requestId: "set-req-" + revision,
        command: "positionController.set",
        controlRevision: revision,
        operationId: operationId || ("op-set-" + revision),
        payload: { positionId, lockEnabled }
      });
    },
    async clear(revision) {
      return this.send({
        requestId: "clear-req-" + revision,
        command: "positionController.clear",
        controlRevision: revision,
        operationId: "op-clear-" + revision,
        payload: {}
      });
    },
    async get() {
      return this.send({
        requestId: "get-req-" + Math.random().toString(36).slice(2),
        command: "positionController.get",
        payload: {}
      });
    },
    async reset() {
      await puppet.resetPuppetControls(puppeteerId);
      await flush();
    },
    stop() {
      window.PuppetClientPuppetFeatures.stop();
      puppet.stop();
    }
  };
}

function expectedMapping(env, positionId) {
  return env.shared.expectedPoseMapping(positionId);
}

test("shared catalogue exposes 25 verified positions and validates payloads strictly", () => {
  const env = createEnv();
  const S = env.shared;
  assert.equal(S.CONTROL_ID, "position-controller");
  assert.equal(S.listPositions().length, 25);
  assert.equal(new Set(S.listPositions().map(p => p.id)).size, 25);
  assert.equal(S.listGroups().length, 5);
  for (const position of S.listPositions()) {
    if (position.kind === "full") {
      assert.equal(position.fullPose, "AllFours");
      assert.equal(position.id, "allfours");
    } else {
      assert.ok(ALL_POSES.includes(position.armPose), "verified arm pose " + position.armPose);
      assert.ok(["BaseLower", "LegsClosed", "Kneel", "KneelingSpread"].includes(position.lowerPose));
    }
  }
  assert.deepEqual(plain(S.validatePayload({ positionId: "stand-up", lockEnabled: true })).ok, true);
  assert.equal(S.validatePayload({ positionId: "stand-up", lockEnabled: true }).payload.positionId, "stand-up");
  assert.equal(S.validatePayload({ positionId: "fake-pose", lockEnabled: true }).ok, false);
  assert.equal(S.validatePayload({ positionId: "stand-up", lockEnabled: "yes" }).ok, false);
  assert.equal(S.validatePayload(null).ok, false);
  assert.equal(S.validatePayload({ positionId: "stand-up", lockEnabled: true, extra: 1 }).ok, true);
  assert.equal(S.matchPosition({ BodyUpper: "OverTheHead", BodyLower: "Kneel" }), "kneel-up");
  assert.equal(S.matchPosition({ BodyFull: "Hogtied" }), null);
  assert.equal(S.matchesTarget({ BodyFull: "AllFours" }, "allfours"), true);
  assert.equal(S.matchesTarget({ BodyUpper: "BaseUpper", BodyLower: "BaseLower" }, "stand-down"), true);
  assert.equal(S.defaultPayload().lockEnabled, false);
  env.stop();
});

test("every supported position applies through PoseSetActive, syncs once, and returns confirmed state", async () => {
  const env = createEnv();
  const positions = env.shared.listPositions();
  let revision = 1;
  let syncBefore = 0;
  for (const position of positions) {
    const poseBefore = env.poseCalls.length;
    const response = await env.set(position.id, false, revision, "op-apply-" + position.id);
    assert.equal(response && response.status, "ok", position.id + ": " + JSON.stringify(response && response.error));
    assert.equal(response.result.positionId, position.id, position.id + " confirmed position");
    assert.equal(response.result.lockEnabled, false);
    assert.equal(response.result.lockState, "disabled");
    assert.equal(env.shared.matchesTarget(env.player.PoseMapping, position), true, position.id + " effective pose");
    if (position.id !== "stand-down") {
      assert.ok(env.poseCalls.length > poseBefore, position.id + " must call PoseSetActive");
      assert.ok(env.syncCalls.length > syncBefore, position.id + " must synchronise pose update");
      syncBefore = env.syncCalls.length;
    }
    revision += 1;
  }
  assert.equal(syncCallsOf(env).every(call => call.type === "ChatRoomCharacterPoseUpdate"), true);
  assert.ok(syncCallsOf(env).every(call => Array.isArray(call.payload.Pose) && call.payload.Pose.length > 0));
  env.stop();
});

function syncCallsOf(env) { return env.syncCalls; }

test("already active position, duplicate operation and stale revision do not double apply", async () => {
  const env = createEnv();
  const first = await env.set("stand-up", false, 1, "op-one");
  assert.equal(first.status, "ok");
  assert.equal(env.poseCalls.filter(call => call.poseName === "OverTheHead").length, 1);
  const syncCount = env.syncCalls.length;

  const duplicate = await env.send({
    requestId: "set-req-duplicate", command: "positionController.set",
    controlRevision: 1, operationId: "op-one",
    payload: { positionId: "stand-up", lockEnabled: false }
  });
  assert.equal(duplicate.status, "ok");
  assert.equal(duplicate.duplicate, true, "same revision and operation is idempotent");
  assert.equal(env.syncCalls.length, syncCount, "duplicate must not sync again");
  assert.equal(env.poseCalls.filter(call => call.poseName === "OverTheHead").length, 1);

  const stale = await env.set("stand-back", false, 0, "op-stale");
  assert.equal(stale.status, "error");
  assert.match(JSON.stringify(stale.error), /revision|older|EXECUTION/i);
  assert.equal(env.shared.matchesTarget(env.player.PoseMapping, "stand-up"), true);

  const already = await env.set("stand-up", false, 2, "op-already");
  assert.equal(already.status, "ok");
  assert.equal(already.result.positionId, "stand-up");
  assert.equal(env.poseCalls.filter(call => call.poseName === "OverTheHead").length, 1, "already active pose is not reapplied");
  assert.equal(env.syncCalls.length, syncCount, "already active pose sends no duplicate sync");
  env.stop();
});

test("invalid payload, unsupported pose, unavailable restraints, room rules and missing APIs fail honestly", async () => {
  const env = createEnv();
  const bad = await env.send({
    requestId: "bad-1", command: "positionController.set", controlRevision: 1,
    operationId: "op-bad", payload: { positionId: "not-a-pose", lockEnabled: false }
  });
  assert.equal(bad.status, "error");
  assert.match(bad.error.message, /supported Bondage Club position/);
  assert.equal(env.poseCalls.length, 0);

  env.game.unavailablePoses.add("BackCuffs");
  const unavailable = await env.set("stand-wrists", false, 1, "op-unavailable");
  assert.equal(unavailable.status, "error");
  assert.match(unavailable.error.message, /unavailable with the Puppet's current restraints/);
  assert.equal(env.poseCalls.length, 0);
  assert.equal(env.shared.matchesTarget(env.player.PoseMapping, "stand-down"), true);

  env.game.unavailablePoses.clear();
  env.game.roomBlocked = true;
  const room = await env.set("stand-up", false, 2, "op-room");
  assert.equal(room.status, "error");
  assert.match(room.error.message, /Room rules prevent pose changes/);
  env.game.roomBlocked = false;

  env.game.unaidedStatus = 0;
  const never = await env.set("stand-up", false, 3, "op-never");
  assert.equal(never.status, "error");
  assert.match(never.error.message, /does not allow this position/);
  env.game.unaidedStatus = 3;

  const noFull = createEnv({
    allowedActivePose: ["BaseUpper", "BaseLower", "Kneel"]
  });
  const allFours = await noFull.set("allfours", false, 1, "op-allfours");
  assert.equal(allFours.status, "error");
  assert.match(allFours.error.message, /All Fours is unavailable/);
  assert.equal(noFull.shared.matchesTarget(noFull.player.PoseMapping, "stand-down"), true);
  noFull.stop();

  const noGame = createEnv({ noGameApi: true });
  const getMissing = await noGame.get();
  assert.equal(getMissing.status, "ok", "get reports honest unavailable capabilities");
  assert.equal(getMissing.result.capabilities.poseApi, false);
  assert.equal(getMissing.result.capabilities.availabilityApi, false);
  assert.equal(getMissing.result.capabilities.ready, false);
  assert.equal(getMissing.result.capabilities.lockEnforcement, false);
  assert.equal(getMissing.result.availability["stand-down"].available, false);
  const setMissing = await noGame.set("stand-up", false, 1, "op-missing");
  assert.equal(setMissing.status, "error");
  assert.match(setMissing.error.message, /pose API is unavailable/);
  noGame.stop();

  const noHooks = createEnv({ noHookApi: true });
  const lockMissing = await noHooks.set("stand-up", true, 1, "op-no-hooks");
  assert.equal(lockMissing.status, "error");
  assert.match(lockMissing.error.message, /hook API is unavailable/);
  assert.equal(noHooks.shared.matchesTarget(noHooks.player.PoseMapping, "stand-down"), true);
  noHooks.stop();
  env.stop();
});

test("invalid sender, untethered, sealed, Dom blocked and wrong-Puppet commands fail closed", async () => {
  const env = createEnv();
  const intruder = await env.send({
    from: "3", requestId: "intrude-1", command: "positionController.set",
    controlRevision: 1, operationId: "op-intrude",
    payload: { positionId: "stand-up", lockEnabled: true }
  });
  assert.equal(intruder, null, "unauthorised sender receives no response and no execution");
  assert.equal(env.poseCalls.length, 0);

  const rel = env.store.getRelationshipRecord();
  rel.parent = null;
  env.store.saveRelationshipRecord(rel);
  const untethered = await env.set("stand-up", false, 1, "op-untethered");
  assert.equal(untethered.status, "error");
  assert.match(JSON.stringify(untethered.error), /NOT_TETHERED|verified Puppeteer/);
  assert.equal(env.poseCalls.length, 0);

  const sealedEnv = createEnv();
  const sealedRel = sealedEnv.store.getRelationshipRecord();
  sealedRel.parent = { memberNumber: "2", bondId: "bond:position" };
  sealedRel.seal = true;
  sealedEnv.store.saveRelationshipRecord(sealedRel);
  const sealed = await sealedEnv.set("stand-up", false, 1, "op-sealed");
  assert.equal(sealed.status, "error");
  assert.equal(sealed.error.code, "SEALED");
  const sealedGet = await sealedEnv.get();
  assert.equal(sealedGet.status, "error");
  assert.equal(sealedGet.error.code, "SEALED");
  sealedEnv.stop();

  const domEnv = createEnv();
  const domRel = domEnv.store.getRelationshipRecord();
  domRel.parent = { memberNumber: "2", bondId: "bond:position" };
  domRel.domBlocked = { by: "2", at: Date.now() };
  domEnv.store.saveRelationshipRecord(domRel);
  const domBlocked = await domEnv.set("stand-up", false, 1, "op-dom");
  assert.equal(domBlocked.status, "error");
  assert.equal(domBlocked.error.code, "DOM_BLOCKED");
  domEnv.stop();

  const wrong = createEnv();
  const wrongRel = wrong.store.getRelationshipRecord();
  wrongRel.parent = { memberNumber: "3", bondId: "bond:other" };
  wrong.store.saveRelationshipRecord(wrongRel);
  const wrongPuppeteer = await wrong.set("stand-up", false, 1, "op-wrong");
  assert.equal(wrongPuppeteer.status, "error");
  assert.equal(wrongPuppeteer.error.code, "NOT_TETHERED");
  wrong.stop();
  env.stop();
});

test("Position Lock hooks enforce manual paths only while locked and release on clear/reset", async () => {
  const env = createEnv();
  assert.equal(env.countHooks(), 6, "six owned hooks (four manual paths, refresh reconciliation and Safeword suppression) are installed once");
  const locked = await env.set("stand-up", true, 1, "op-lock");
  assert.equal(locked.status, "ok");
  assert.equal(locked.result.lockState, "active");
  assert.equal(locked.result.lockEnabled, true);
  assert.equal(locked.result.lockedPositionId, "stand-up");
  assert.equal(env.presence().lockState, "active");

  let menuCalls = 0;
  env.runHook("DialogSelfMenuMapping.Pose._ClickButton",
    [{}, env.player, { Category: "BodyUpper", Name: "BackCuffs" }], () => { menuCalls += 1; });
  assert.equal(menuCalls, 0, "manual pose menu is blocked");
  let kneelCalls = 0;
  env.runHook("ChatRoomToggleKneel", [], () => { kneelCalls += 1; });
  assert.equal(kneelCalls, 0, "manual kneel/stand toggle is blocked");
  let standCalls = 0;
  env.runHook("ChatRoomAttemptStandMinigameEnd", [], () => { standCalls += 1; });
  assert.equal(standCalls, 0, "manual stand minigame completion is blocked");
  let assistCalls = 0;
  env.runHook("ChatRoomKneelStandAssist", [env.player], () => { assistCalls += 1; });
  assert.equal(assistCalls, 0, "manual assist on the Player is blocked");
  const other = { MemberNumber: 99, Name: "Other", IsPlayer() { return false; } };
  let otherAssist = 0;
  env.runHook("ChatRoomKneelStandAssist", [other], () => { otherAssist += 1; });
  assert.equal(otherAssist, 1, "other characters are never blocked");

  const off = await env.set("stand-up", false, 2, "op-unlock");
  assert.equal(off.status, "ok");
  assert.equal(off.result.lockEnabled, false);
  assert.equal(off.result.lockState, "disabled");
  assert.equal(env.shared.matchesTarget(env.player.PoseMapping, "stand-up"), true, "unlocking does not move the pose");
  let menuAfter = 0;
  env.runHook("DialogSelfMenuMapping.Pose._ClickButton", [{}, env.player, {}], () => { menuAfter += 1; });
  assert.equal(menuAfter, 1, "normal pose selection returns after unlock");

  await env.set("stand-up", true, 3, "op-relock");
  await env.reset();
  let menuReset = 0;
  env.runHook("DialogSelfMenuMapping.Pose._ClickButton", [{}, env.player, {}], () => { menuReset += 1; });
  assert.equal(menuReset, 1, "untether/Safeword reset clears enforcement");
  const afterReset = await env.get();
  assert.equal(afterReset.status, "ok");
  assert.equal(afterReset.result.lockEnabled, false);
  assert.equal(afterReset.result.lockState, "disabled");
  env.stop();
});

test("authorised change while locked is atomic and a failed change preserves the old pose and lock", async () => {
  const env = createEnv();
  await env.set("stand-up", true, 1, "op-lock-a");
  const beforeSync = env.syncCalls.length;
  const changed = await env.set("stand-back", true, 2, "op-lock-b");
  assert.equal(changed.status, "ok");
  assert.equal(changed.result.positionId, "stand-back");
  assert.equal(changed.result.lockedPositionId, "stand-back");
  assert.equal(changed.result.lockEnabled, true);
  assert.equal(changed.result.lockState, "active");
  assert.equal(env.shared.matchesTarget(env.player.PoseMapping, "stand-back"), true);
  assert.equal(env.syncCalls.length, beforeSync + 1, "one sync after successful locked change");

  // The old lock was never disabled and manual paths stay blocked.
  let menuCalls = 0;
  env.runHook("DialogSelfMenuMapping.Pose._ClickButton", [{}, env.player, {}], () => { menuCalls += 1; });
  assert.equal(menuCalls, 0);

  // Fail after availability passes: the game ignores the requested arm pose.
  env.game.refusePoses.add("BackCuffs");
  const failed = await env.set("stand-wrists", true, 3, "op-lock-fail");
  assert.equal(failed.status, "error");
  assert.match(failed.error.message, /did not accept this position/);
  assert.equal(env.shared.matchesTarget(env.player.PoseMapping, "stand-back"), true, "previous pose restored");
  assert.equal(env.game.unavailablePoses.size, 0);
  const current = await env.get();
  assert.equal(current.status, "ok");
  assert.equal(current.result.lockEnabled, true, "previous valid lock stays enabled");
  assert.equal(current.result.lockState, "active");
  assert.equal(current.result.lockedPositionId, "stand-back");
  assert.equal(current.result.positionId, "stand-back");
  let stillBlocked = 0;
  env.runHook("DialogSelfMenuMapping.Pose._ClickButton", [{}, env.player, {}], () => { stillBlocked += 1; });
  assert.equal(stillBlocked, 0, "lock stays enforced after failed change");

  // Unlock while temporarily unavailable still works with the previous locked position.
  env.game.refusePoses.clear();
  env.game.unavailablePoses.add("BaseLower");
  const unlockUnavailable = await env.set("stand-back", false, 4, "op-unlock-unavailable");
  assert.equal(unlockUnavailable.status, "ok");
  assert.equal(unlockUnavailable.result.lockEnabled, false);
  env.game.unavailablePoses.clear();
  env.stop();
});

test("game-driven pose changes are reconciled safely, and unavailable locked poses are reported honestly", async () => {
  const env = createEnv();
  await env.set("stand-up", true, 1, "op-lock");
  const syncBefore = env.syncCalls.length;

  // Character refresh / room sync changes the pose behind our back.
  env.player.ActivePoseMapping = { BodyUpper: "BaseUpper", BodyLower: "BaseLower" };
  env.player.PoseMapping = { BodyUpper: "BaseUpper", BodyLower: "BaseLower" };
  env.window.CharacterRefresh(env.player, false, false);
  assert.equal(env.shared.matchesTarget(env.player.PoseMapping, "stand-up"), true, "locked pose is reconciled once");
  assert.equal(env.syncCalls.length, syncBefore + 1, "reconciled pose syncs once");
  assert.equal(env.presence().lockState, "active");

  // Restraints make the locked pose unavailable: do not fight the game or claim active.
  env.game.unavailablePoses.add("OverTheHead");
  env.player.ActivePoseMapping = { BodyUpper: "BaseUpper", BodyLower: "BaseLower" };
  env.player.PoseMapping = { BodyUpper: "BaseUpper", BodyLower: "BaseLower" };
  const syncBeforeUnavailable = env.syncCalls.length;
  const poseBeforeUnavailable = env.poseCalls.length;
  env.window.CharacterRefresh(env.player, false, false);
  const unavailable = await env.get();
  assert.equal(unavailable.status, "ok");
  assert.equal(unavailable.result.lockState, "temporarily-unavailable");
  assert.equal(unavailable.result.available, false);
  assert.match(unavailable.result.reason.message, /unavailable/);
  assert.equal(env.presence().lockState, "temporarily-unavailable");
  env.window.CharacterRefresh(env.player, false, false);
  assert.equal(env.poseCalls.length, poseBeforeUnavailable, "no repeated force loop while unavailable");
  assert.equal(env.syncCalls.length, syncBeforeUnavailable, "no repeated sync while unavailable");

  // Restraints removed: a later refresh after the short reconcile throttle restores the lock.
  env.Date.advance(1200);
  env.game.unavailablePoses.clear();
  env.window.CharacterRefresh(env.player, false, false);
  assert.equal(env.shared.matchesTarget(env.player.PoseMapping, "stand-up"), true);
  const recovered = await env.get();
  assert.equal(recovered.result.lockState, "active");
  assert.equal(recovered.result.available, true);
  env.stop();
});

test("reload/reconnect restores only valid current-session locks and does not replay unlocked poses", async () => {
  const lockedEnv = createEnv();
  await lockedEnv.set("stand-up", true, 1, "op-lock");
  const lockedSnapshot = lockedEnv.snapshot();
  lockedEnv.stop();

  const restoredEnv = createEnv({ initial: lockedSnapshot, skipRelationship: true });
  const restored = await restoredEnv.puppet.restorePersistedCommands();
  assert.ok(restored.includes("position-controller"), "enabled lock is restored");
  assert.equal(restoredEnv.shared.matchesTarget(restoredEnv.player.PoseMapping, "stand-up"), true);
  const restoredGet = await restoredEnv.get();
  assert.equal(restoredGet.status, "ok");
  assert.equal(restoredGet.result.lockEnabled, true);
  assert.equal(restoredGet.result.lockState, "active");
  let menuCalls = 0;
  restoredEnv.runHook("DialogSelfMenuMapping.Pose._ClickButton", [{}, restoredEnv.player, {}], () => { menuCalls += 1; });
  assert.equal(menuCalls, 0, "restored lock is enforced");
  const poseCount = restoredEnv.poseCalls.length;
  const syncCount = restoredEnv.syncCalls.length;
  await restoredEnv.puppet.restorePersistedCommands();
  assert.equal(restoredEnv.poseCalls.length, poseCount, "repeated restore does not reapply/sync the same position");
  assert.equal(restoredEnv.syncCalls.length, syncCount);
  restoredEnv.stop();

  const unlockedEnv = createEnv();
  await unlockedEnv.set("stand-up", false, 1, "op-once");
  const unlockedSnapshot = unlockedEnv.snapshot();
  unlockedEnv.stop();
  const unlockedRestart = createEnv({ initial: unlockedSnapshot, skipRelationship: true });
  const unlockedRestored = await unlockedRestart.puppet.restorePersistedCommands();
  assert.equal(unlockedRestored.includes("position-controller"), false, "unlocked one-shot position is not replayed");
  assert.equal(unlockedRestart.shared.matchesTarget(unlockedRestart.player.PoseMapping, "stand-down"), true);
  unlockedRestart.stop();

  const unavailableRestart = createEnv({
    initial: lockedSnapshot, skipRelationship: true, unavailablePoses: ["OverTheHead"]
  });
  await unavailableRestart.puppet.restorePersistedCommands();
  assert.equal(unavailableRestart.shared.matchesTarget(unavailableRestart.player.PoseMapping, "stand-down"), true,
    "unavailable saved lock is not forced");
  const record = unavailableRestart.store.getImposedControl("2", "position-controller");
  assert.equal(record.enabled, false, "unavailable restore is marked inactive");
  assert.equal(record.status, "disabled");
  const state = await unavailableRestart.get();
  assert.equal(state.result.lockEnabled, false);
  assert.notEqual(state.result.lockState, "active");
  unavailableRestart.stop();
});

test("composition is idempotent and cleanup removes hooks, commands and presence registration", async () => {
  const env = createEnv();
  const hooks = env.countHooks();
  const commands = env.puppet.getCommands().length;
  const again = env.window.PuppetClientPuppetFeatures.compose(env.puppet);
  assert.equal(again.every(result => result.installed), true);
  assert.equal(env.countHooks(), hooks, "recompose must not duplicate hooks");
  assert.equal(env.puppet.getCommands().length, commands, "recompose must not duplicate commands");
  assert.equal(env.puppet.getCommands().includes("positionController.set"), true);
  assert.equal(env.puppet.getCommands().includes("positionController.clear"), true);
  assert.equal(env.puppet.getCommands().includes("positionController.get"), true);
  env.stop();
  assert.equal(env.countHooks(), 0, "stop removes every hook");
  assert.equal(env.puppet.getCommands().length, 0, "stop removes every command");
  let manual = 0;
  env.runHook("ChatRoomToggleKneel", [], () => { manual += 1; });
  assert.equal(manual, 1, "manual pose paths work after cleanup");
});

test("snapshot reports honest capabilities and availability for the UI", async () => {
  const env = createEnv();
  const state = await env.get();
  assert.equal(state.status, "ok");
  assert.equal(state.result.controlId, "position-controller");
  assert.equal(state.result.positionId, "stand-down");
  assert.equal(state.result.lockEnabled, false);
  assert.equal(state.result.lockState, "disabled");
  assert.equal(state.result.capabilities.poseApi, true);
  assert.equal(state.result.capabilities.availabilityApi, true);
  assert.equal(state.result.capabilities.syncApi, true);
  assert.equal(state.result.capabilities.lockEnforcement, true);
  assert.equal(state.result.capabilities.ready, true);
  assert.equal(Object.keys(state.result.availability).length, 25);
  assert.equal(state.result.availability["stand-up"].available, true);
  env.game.unavailablePoses.add("OverTheHead");
  const limited = await env.get();
  assert.equal(limited.result.availability["stand-up"].available, false);
  assert.equal(limited.result.availability["stand-up"].message.length > 0, true);
  assert.equal(limited.result.availability["stand-down"].available, true);
  env.stop();
});

test("native Safeword revert releases Position Lock and is not undone by reconciliation", async () => {
  const env = createEnv();
  const locked = await env.set("stand-up", true, 1, "op-lock-safeword");
  assert.equal(locked.status, "ok");
  assert.equal(locked.result.lockState, "active");
  env.player.ActivePoseMapping = { BodyUpper: "BaseUpper", BodyLower: "BaseLower" };
  env.player.PoseMapping = { BodyUpper: "BaseUpper", BodyLower: "BaseLower" };
  const poseBefore = env.poseCalls.length;
  const syncBefore = env.syncCalls.length;
  env.runHook("ChatRoomSafewordRevert", [], () => {
    env.player.PoseMapping = { BodyUpper: "BaseUpper", BodyLower: "BaseLower" };
    env.window.CharacterRefresh(env.player, false, false);
  });
  assert.equal(env.shared.matchesTarget(env.player.PoseMapping, "stand-up"), false,
    "native Safeword pose is not overwritten by the old lock");
  assert.equal(env.poseCalls.length, poseBefore, "no reapply during Safeword revert");
  assert.equal(env.syncCalls.length, syncBefore, "no sync during Safeword revert");
  const state = await env.get();
  assert.equal(state.status, "ok");
  assert.equal(state.result.lockEnabled, false);
  assert.equal(state.result.lockState, "disabled");
  const record = env.controlRecord();
  assert.ok(record && record.enabled === false, "disabled tombstone prevents lock restore");
  assert.equal(record.status, "disabled");
  let menuCalls = 0;
  env.runHook("DialogSelfMenuMapping.Pose._ClickButton", [{}, env.player, {}], () => { menuCalls += 1; });
  assert.equal(menuCalls, 1, "normal pose selection works after native Safeword");
  env.stop();
});

test("native Safeword removes the stale enabled record when tombstone persistence fails", async () => {
  const env = createEnv();
  const locked = await env.set("stand-up", true, 1, "op-lock-safeword-persist-fail");
  assert.equal(locked.status, "ok");
  assert.ok(env.controlRecord() && env.controlRecord().enabled === true);
  env.setPersistFailure(true);
  env.player.ActivePoseMapping = { BodyUpper: "BaseUpper", BodyLower: "BaseLower" };
  env.player.PoseMapping = { BodyUpper: "BaseUpper", BodyLower: "BaseLower" };
  env.runHook("ChatRoomSafewordRevert", [], () => {
    env.player.PoseMapping = { BodyUpper: "BaseUpper", BodyLower: "BaseLower" };
    env.window.CharacterRefresh(env.player, false, false);
  });
  const state = await env.get();
  assert.equal(state.status, "ok");
  assert.equal(state.result.lockEnabled, false);
  assert.equal(state.result.lockState, "disabled");
  assert.equal(env.controlRecord(), null,
    "failed tombstone persistence removes the old enabled record so reload cannot restore the lock");
  let menuCalls = 0;
  env.runHook("DialogSelfMenuMapping.Pose._ClickButton", [{}, env.player, {}], () => { menuCalls += 1; });
  assert.equal(menuCalls, 1, "normal pose selection works after Safeword storage failure");
  env.setPersistFailure(false);
  env.stop();
});

test("persistence failure rolls back unlocked and locked position changes honestly", async () => {
  const env = createEnv();
  env.setPersistFailure(true);
  const unlockedFail = await env.set("stand-up", false, 1, "op-persist-unlocked");
  assert.equal(unlockedFail.status, "error");
  assert.equal(unlockedFail.error.code, "PERSISTENCE_FAILED");
  assert.equal(env.shared.matchesTarget(env.player.PoseMapping, "stand-down"), true,
    "failed unlocked persistence restores previous pose");
  let state = await env.get();
  assert.equal(state.result.positionId, "stand-down");
  assert.equal(state.result.lockEnabled, false);

  env.setPersistFailure(false);
  const locked = await env.send({
    requestId: "set-req-lock-persist", command: "positionController.set",
    controlRevision: 1, operationId: "op-lock-persist",
    payload: { positionId: "stand-up", lockEnabled: true }
  });
  assert.equal(locked.status, "ok", JSON.stringify(locked));
  assert.equal(locked.result.lockState, "active");

  env.setPersistFailure(true);
  const lockedFail = await env.set("stand-back", true, 2, "op-lock-persist-fail");
  assert.equal(lockedFail.status, "error");
  assert.equal(lockedFail.error.code, "PERSISTENCE_FAILED");
  assert.equal(env.shared.matchesTarget(env.player.PoseMapping, "stand-up"), true,
    "failed locked persistence restores prior locked pose");
  state = await env.get();
  assert.equal(state.result.lockEnabled, true);
  assert.equal(state.result.lockState, "active");
  assert.equal(state.result.lockedPositionId, "stand-up");

  env.setPersistFailure(false);
  env.stop();
});
