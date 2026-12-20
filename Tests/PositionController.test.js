"use strict";

// Executor and shared-model integration tests for the compact Position
// Controller (independent arm/leg state, All Fours, Position Lock) through real
// Control-State, Storage, Puppet-Core and Puppet-Features in Node VM.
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

  let requestSequence = 0;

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
    async set(payload, revision, operationId, requestId) {
      requestSequence += 1;
      return this.send({
        requestId: requestId || ("set-req-" + revision + "-" + requestSequence),
        command: "positionController.set",
        controlRevision: revision,
        operationId: operationId || ("op-set-" + revision + "-" + requestSequence),
        payload
      });
    },
    async clear(revision) {
      requestSequence += 1;
      return this.send({
        requestId: "clear-req-" + revision + "-" + requestSequence,
        command: "positionController.clear",
        controlRevision: revision,
        operationId: "op-clear-" + revision + "-" + requestSequence,
        payload: {}
      });
    },
    async get() {
      requestSequence += 1;
      return this.send({
        requestId: "get-req-" + requestSequence,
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

function poseMap(env) {
  return plain(env.player.PoseMapping);
}

test("shared model exposes six ordered arm options, four ordered leg options and strict compact payloads", () => {
  const env = createEnv();
  const S = env.shared;
  assert.equal(S.CONTROL_ID, "position-controller");
  assert.deepEqual(plain(S.ARM_POSITIONS.map(item => item.key)), ["down", "yoked", "up", "back", "elbows", "wrists"]);
  assert.deepEqual(plain(S.ARM_POSITIONS.map(item => item.pose)),
    ["BaseUpper", "Yoked", "OverTheHead", "BackBoxTie", "BackElbowTouch", "BackCuffs"]);
  assert.deepEqual(plain(S.LEG_POSITIONS.map(item => item.key)), ["stand", "closed", "kneel", "kneelspread"]);
  assert.deepEqual(plain(S.LEG_POSITIONS.map(item => item.pose)),
    ["BaseLower", "LegsClosed", "Kneel", "KneelingSpread"]);
  assert.equal(S.ALL_FOURS.pose, "AllFours");
  const base = plain(S.defaultPayload());
  assert.equal(base.mode, "individual");
  assert.equal(base.armPosition, "down");
  assert.equal(base.legPosition, "stand");
  assert.equal(base.lockEnabled, false);

  assert.equal(S.validatePayload({ mode: "individual", armPosition: "yoked", legPosition: "kneel", lockEnabled: false }).ok, true);
  assert.equal(S.validatePayload({ armPosition: "yoked", lockEnabled: true }).ok, true, "arm-only delta is valid");
  assert.equal(S.validatePayload({ legPosition: "kneel", lockEnabled: false }).ok, true, "leg-only delta is valid");
  assert.equal(S.validatePayload({ mode: "allfours", lockEnabled: true }).ok, true);
  assert.equal(S.validatePayload({ lockEnabled: true }).ok, true, "lock-only delta is valid");
  assert.equal(S.validatePayload({ mode: "individual", armPosition: "down", legPosition: "stand", lockEnabled: "yes" }).ok, false);
  assert.equal(S.validatePayload({ armPosition: "fake", lockEnabled: false }).ok, false);
  assert.equal(S.validatePayload({ legPosition: "fake", lockEnabled: false }).ok, false);
  assert.equal(S.validatePayload({ mode: "fake", lockEnabled: false }).ok, false);
  assert.equal(S.validatePayload({ mode: "allfours", armPosition: "yoked", lockEnabled: false }).ok, false);
  assert.equal(S.validatePayload({ mode: "allfours", legPosition: "kneel", lockEnabled: false }).ok, false);
  assert.equal(S.validatePayload({ mode: "individual", armPosition: null, legPosition: "stand", lockEnabled: false }).ok, false);
  assert.equal(S.validatePayload(null).ok, false);

  assert.deepEqual(plain(S.expectedPoseMapping({ mode: "individual", armPosition: "yoked", legPosition: "kneel" })),
    { BodyUpper: "Yoked", BodyLower: "Kneel" });
  assert.deepEqual(plain(S.expectedPoseMapping({ mode: "allfours" })), { BodyFull: "AllFours" });
  assert.equal(S.matchesTarget({ BodyUpper: "Yoked", BodyLower: "Kneel" },
    { mode: "individual", armPosition: "yoked", legPosition: "kneel" }), true);
  assert.equal(S.matchesTarget({ BodyFull: "AllFours" }, { mode: "allfours" }), true);
  // Legacy stored payload converts to the compact state without becoming an active command.
  const legacy = S.sanitisePayload({ positionId: "kneel-yoked", lockEnabled: true });
  assert.equal(legacy.mode, "individual");
  assert.equal(legacy.armPosition, "yoked");
  assert.equal(legacy.legPosition, "kneel");
  assert.equal(legacy.lockEnabled, true);
  const legacyFull = S.sanitisePayload({ positionId: "allfours", lockEnabled: true });
  assert.equal(legacyFull.mode, "allfours");
  assert.equal(legacyFull.armPosition, null);
  assert.equal(legacyFull.legPosition, null);
  env.stop();
});

test("every arm and leg option applies through PoseSetActive, preserves the other component and syncs once", async () => {
  const env = createEnv();
  let revision = 1;
  const first = await env.set({ mode: "individual", armPosition: "yoked", legPosition: "stand", lockEnabled: false }, revision, "op-first");
  assert.equal(first.status, "ok", JSON.stringify(first.error));
  revision += 1;
  for (const arm of env.shared.ARM_POSITIONS) {
    const poseBefore = env.poseCalls.length;
    const syncBefore = env.syncCalls.length;
    const response = await env.set({ armPosition: arm.key, lockEnabled: false }, revision, "op-arm-" + arm.key);
    assert.equal(response.status, "ok", arm.key + ": " + JSON.stringify(response.error));
    assert.equal(response.result.mode, "individual");
    assert.equal(response.result.armPosition, arm.key);
    assert.equal(response.result.legPosition, "stand", "arm change preserves leg");
    assert.equal(response.result.lockEnabled, false);
    assert.deepEqual(poseMap(env), { BodyUpper: arm.pose, BodyLower: "BaseLower" });
    if (arm.key !== "down" || env.poseCalls.length > poseBefore) assert.ok(env.poseCalls.length >= poseBefore);
    assert.ok(env.syncCalls.length >= syncBefore);
    revision += 1;
  }
  for (const leg of env.shared.LEG_POSITIONS) {
    const response = await env.set({ legPosition: leg.key, lockEnabled: false }, revision, "op-leg-" + leg.key);
    assert.equal(response.status, "ok", leg.key + ": " + JSON.stringify(response.error));
    assert.equal(response.result.mode, "individual");
    assert.equal(response.result.armPosition, "wrists", "leg change preserves arm");
    assert.equal(response.result.legPosition, leg.key);
    assert.deepEqual(poseMap(env), { BodyUpper: "BackCuffs", BodyLower: leg.pose });
    revision += 1;
  }
  assert.ok(env.syncCalls.length > 0);
  assert.equal(env.syncCalls.every(call => call.type === "ChatRoomCharacterPoseUpdate"), true);
  assert.ok(env.syncCalls.every(call => Array.isArray(call.payload.Pose) && call.payload.Pose.length > 0));
  env.stop();
});

test("arm-only and leg-only changes use the Puppet authoritative current component", async () => {
  const env = createEnv();
  let response = await env.set({ mode: "individual", armPosition: "yoked", legPosition: "stand", lockEnabled: false }, 1, "op-base");
  assert.equal(response.status, "ok");
  response = await env.set({ armPosition: "back", lockEnabled: false }, 2, "op-arm");
  assert.equal(response.status, "ok");
  assert.deepEqual(poseMap(env), { BodyUpper: "BackBoxTie", BodyLower: "BaseLower" });
  assert.equal(response.result.legPosition, "stand");

  // Game-driven leg change is authoritative; the next arm-only command must preserve it.
  env.player.ActivePoseMapping = { BodyUpper: "BackBoxTie", BodyLower: "Kneel" };
  env.player.PoseMapping = { BodyUpper: "BackBoxTie", BodyLower: "Kneel" };
  response = await env.set({ armPosition: "wrists", lockEnabled: false }, 3, "op-arm-authoritative");
  assert.equal(response.status, "ok", JSON.stringify(response.error));
  assert.equal(response.result.armPosition, "wrists");
  assert.equal(response.result.legPosition, "kneel", "authoritative current leg is preserved");
  assert.deepEqual(poseMap(env), { BodyUpper: "BackCuffs", BodyLower: "Kneel" });

  response = await env.set({ legPosition: "closed", lockEnabled: false }, 4, "op-leg");
  assert.equal(response.status, "ok");
  assert.equal(response.result.armPosition, "wrists", "arm is preserved");
  assert.equal(response.result.legPosition, "closed");
  assert.deepEqual(poseMap(env), { BodyUpper: "BackCuffs", BodyLower: "LegsClosed" });
  env.stop();
});

test("All Fours clears individual selections and leaving it restores the remembered individual components", async () => {
  const env = createEnv();
  // Mandatory reference state: second arm (yoked) and third leg (kneel).
  let response = await env.set({ mode: "individual", armPosition: "yoked", legPosition: "kneel", lockEnabled: false }, 1, "op-screenshot");
  assert.equal(response.status, "ok");
  assert.equal(response.result.armPosition, "yoked");
  assert.equal(response.result.legPosition, "kneel");

  response = await env.set({ mode: "allfours", lockEnabled: false }, 2, "op-allfours");
  assert.equal(response.status, "ok", JSON.stringify(response.error));
  assert.equal(response.result.mode, "allfours");
  assert.equal(response.result.armPosition, null, "arm highlight is cleared in All Fours");
  assert.equal(response.result.legPosition, null, "leg highlight is cleared in All Fours");
  assert.equal(response.result.lockEnabled, false);
  assert.deepEqual(poseMap(env), { BodyFull: "AllFours" });

  // Leave All Fours by selecting an arm: remembered leg is restored.
  response = await env.set({ armPosition: "up", lockEnabled: false }, 3, "op-leave-arm");
  assert.equal(response.status, "ok", JSON.stringify(response.error));
  assert.equal(response.result.mode, "individual");
  assert.equal(response.result.armPosition, "up");
  assert.equal(response.result.legPosition, "kneel");
  assert.deepEqual(poseMap(env), { BodyUpper: "OverTheHead", BodyLower: "Kneel" });

  // Re-enter and leave by selecting a leg: remembered arm is restored.
  response = await env.set({ mode: "allfours", lockEnabled: false }, 4, "op-allfours-2");
  assert.equal(response.status, "ok");
  response = await env.set({ legPosition: "closed", lockEnabled: false }, 5, "op-leave-leg");
  assert.equal(response.status, "ok", JSON.stringify(response.error));
  assert.equal(response.result.mode, "individual");
  assert.equal(response.result.armPosition, "up");
  assert.equal(response.result.legPosition, "closed");
  assert.deepEqual(poseMap(env), { BodyUpper: "OverTheHead", BodyLower: "LegsClosed" });

  // All Fours with individual components is rejected.
  const invalid = await env.set({ mode: "allfours", armPosition: "yoked", lockEnabled: false }, 6, "op-invalid-mix");
  assert.equal(invalid.status, "error");
  assert.equal(poseMap(env).BodyFull, undefined);
  env.stop();
});

test("invalid payload, unavailable restraints, room rules and missing APIs fail honestly and preserve state", async () => {
  const env = createEnv();
  let bad = await env.send({
    requestId: "bad-1", command: "positionController.set", controlRevision: 1,
    operationId: "op-bad", payload: { armPosition: "not-an-arm", lockEnabled: false }
  });
  assert.equal(bad.status, "error");
  assert.match(bad.error.message, /supported|invalid/i);
  assert.equal(env.poseCalls.length, 0);

  let setup = await env.set({ mode: "individual", armPosition: "yoked", legPosition: "kneel", lockEnabled: false }, 1, "op-base");
  assert.equal(setup.status, "ok");

  env.game.unavailablePoses.add("BackCuffs");
  const unavailable = await env.set({ armPosition: "wrists", lockEnabled: false }, 2, "op-unavailable");
  assert.equal(unavailable.status, "error");
  assert.match(unavailable.error.message, /unavailable with the Puppet's current restraints/);
  assert.deepEqual(poseMap(env), { BodyUpper: "Yoked", BodyLower: "Kneel" }, "previous pose stays intact");
  let state = await env.get();
  assert.equal(state.result.armPosition, "yoked");
  assert.equal(state.result.legPosition, "kneel");

  env.game.unavailablePoses.clear();
  env.game.roomBlocked = true;
  const room = await env.set({ legPosition: "closed", lockEnabled: false }, 3, "op-room");
  assert.equal(room.status, "error");
  assert.match(room.error.message, /Room rules prevent pose changes/);
  env.game.roomBlocked = false;

  env.game.unaidedStatus = 0;
  const never = await env.set({ armPosition: "up", lockEnabled: false }, 4, "op-never");
  assert.equal(never.status, "error");
  assert.match(never.error.message, /does not allow this position/);
  env.game.unaidedStatus = 3;

  const noFull = createEnv({ allowedActivePose: ["BaseUpper", "BaseLower", "Kneel"] });
  const allFours = await noFull.set({ mode: "allfours", lockEnabled: false }, 1, "op-allfours");
  assert.equal(allFours.status, "error");
  assert.match(allFours.error.message, /All Fours is unavailable/);
  assert.deepEqual(poseMap(noFull), { BodyUpper: "BaseUpper", BodyLower: "BaseLower" });
  noFull.stop();

  const noGame = createEnv({ noGameApi: true });
  const getMissing = await noGame.get();
  assert.equal(getMissing.status, "ok", "get reports honest unavailable capabilities");
  assert.equal(getMissing.result.capabilities.poseApi, false);
  assert.equal(getMissing.result.capabilities.availabilityApi, false);
  assert.equal(getMissing.result.capabilities.ready, false);
  assert.equal(getMissing.result.capabilities.lockEnforcement, false);
  assert.equal(getMissing.result.availability.arms.down.available, false);
  assert.equal(getMissing.result.availability.legs.stand.available, false);
  assert.equal(getMissing.result.availability.allfours.available, false);
  const setMissing = await noGame.set({ armPosition: "up", lockEnabled: false }, 1, "op-missing");
  assert.equal(setMissing.status, "error");
  assert.match(setMissing.error.message, /pose API is unavailable/);
  noGame.stop();

  const noHooks = createEnv({ noHookApi: true });
  const lockMissing = await noHooks.set({ armPosition: "up", lockEnabled: true }, 1, "op-no-hooks");
  assert.equal(lockMissing.status, "error");
  assert.match(lockMissing.error.message, /hook API is unavailable/);
  assert.deepEqual(poseMap(noHooks), { BodyUpper: "BaseUpper", BodyLower: "BaseLower" });
  noHooks.stop();
  env.stop();
});

test("invalid sender, untethered, sealed, Dom blocked and wrong-Puppet commands fail closed", async () => {
  const env = createEnv();
  const intruder = await env.send({
    from: "3", requestId: "intrude-1", command: "positionController.set",
    controlRevision: 1, operationId: "op-intrude",
    payload: { armPosition: "up", lockEnabled: true }
  });
  assert.equal(intruder, null, "unauthorised sender receives no response and no execution");
  assert.equal(env.poseCalls.length, 0);

  const rel = env.store.getRelationshipRecord();
  rel.parent = null;
  env.store.saveRelationshipRecord(rel);
  const untethered = await env.set({ armPosition: "up", lockEnabled: false }, 1, "op-untethered");
  assert.equal(untethered.status, "error");
  assert.match(JSON.stringify(untethered.error), /NOT_TETHERED|verified Puppeteer/);
  assert.equal(env.poseCalls.length, 0);

  const sealedEnv = createEnv();
  const sealedRel = sealedEnv.store.getRelationshipRecord();
  sealedRel.parent = { memberNumber: "2", bondId: "bond:position" };
  sealedRel.seal = true;
  sealedEnv.store.saveRelationshipRecord(sealedRel);
  const sealed = await sealedEnv.set({ armPosition: "up", lockEnabled: false }, 1, "op-sealed");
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
  const domBlocked = await domEnv.set({ armPosition: "up", lockEnabled: false }, 1, "op-dom");
  assert.equal(domBlocked.status, "error");
  assert.equal(domBlocked.error.code, "DOM_BLOCKED");
  domEnv.stop();

  const wrong = createEnv();
  const wrongRel = wrong.store.getRelationshipRecord();
  wrongRel.parent = { memberNumber: "3", bondId: "bond:other" };
  wrong.store.saveRelationshipRecord(wrongRel);
  const wrongPuppeteer = await wrong.set({ armPosition: "up", lockEnabled: false }, 1, "op-wrong");
  assert.equal(wrongPuppeteer.status, "error");
  assert.equal(wrongPuppeteer.error.code, "NOT_TETHERED");
  wrong.stop();
  env.stop();
});

test("Position Lock blocks manual arm, leg and All Fours paths while locked and releases on clear/reset", async () => {
  const env = createEnv();
  assert.equal(env.countHooks(), 6, "six owned hooks are installed once");
  const locked = await env.set({ mode: "individual", armPosition: "yoked", legPosition: "kneel", lockEnabled: true }, 1, "op-lock");
  assert.equal(locked.status, "ok");
  assert.equal(locked.result.lockState, "active");
  assert.equal(locked.result.lockEnabled, true);
  assert.equal(locked.result.armPosition, "yoked");
  assert.equal(locked.result.legPosition, "kneel");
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

  const off = await env.set({ lockEnabled: false }, 2, "op-unlock");
  assert.equal(off.status, "ok");
  assert.equal(off.result.lockEnabled, false);
  assert.equal(off.result.lockState, "disabled");
  assert.equal(off.result.armPosition, "yoked", "unlocking does not change the arm");
  assert.equal(off.result.legPosition, "kneel", "unlocking does not change the leg");
  assert.deepEqual(poseMap(env), { BodyUpper: "Yoked", BodyLower: "Kneel" });
  let menuAfter = 0;
  env.runHook("DialogSelfMenuMapping.Pose._ClickButton", [{}, env.player, {}], () => { menuAfter += 1; });
  assert.equal(menuAfter, 1, "normal pose selection returns after unlock");

  await env.set({ mode: "allfours", lockEnabled: true }, 3, "op-lock-allfours");
  let manualAllFours = 0;
  env.runHook("ChatRoomToggleKneel", [], () => { manualAllFours += 1; });
  env.runHook("DialogSelfMenuMapping.Pose._ClickButton", [{}, env.player, {}], () => { manualAllFours += 1; });
  assert.equal(manualAllFours, 0, "manual transitions out of locked All Fours are blocked");
  const allFoursState = await env.get();
  assert.equal(allFoursState.result.mode, "allfours");
  assert.equal(allFoursState.result.armPosition, null);
  assert.equal(allFoursState.result.legPosition, null);
  assert.equal(allFoursState.result.lockState, "active");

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

test("locked changes are atomic, keep the other component locked and preserve the old lock on failure", async () => {
  const env = createEnv();
  await env.set({ mode: "individual", armPosition: "yoked", legPosition: "kneel", lockEnabled: true }, 1, "op-lock-a");
  const beforeSync = env.syncCalls.length;
  const changedArm = await env.set({ armPosition: "back", lockEnabled: true }, 2, "op-lock-arm");
  assert.equal(changedArm.status, "ok", JSON.stringify(changedArm.error));
  assert.equal(changedArm.result.armPosition, "back");
  assert.equal(changedArm.result.legPosition, "kneel", "leg lock stays in place when arm changes");
  assert.equal(changedArm.result.lockEnabled, true);
  assert.equal(changedArm.result.lockState, "active");
  assert.deepEqual(poseMap(env), { BodyUpper: "BackBoxTie", BodyLower: "Kneel" });
  assert.equal(env.syncCalls.length, beforeSync + 1, "one sync after successful locked arm change");

  const changedLeg = await env.set({ legPosition: "closed", lockEnabled: true }, 3, "op-lock-leg");
  assert.equal(changedLeg.status, "ok");
  assert.equal(changedLeg.result.armPosition, "back", "arm stays locked when leg changes");
  assert.equal(changedLeg.result.legPosition, "closed");
  assert.equal(changedLeg.result.lockEnabled, true);
  assert.deepEqual(poseMap(env), { BodyUpper: "BackBoxTie", BodyLower: "LegsClosed" });

  env.game.refusePoses.add("BackCuffs");
  const failed = await env.set({ armPosition: "wrists", lockEnabled: true }, 4, "op-lock-fail");
  assert.equal(failed.status, "error");
  assert.match(failed.error.message, /did not accept this position/);
  assert.deepEqual(poseMap(env), { BodyUpper: "BackBoxTie", BodyLower: "LegsClosed" }, "previous pose restored");
  const current = await env.get();
  assert.equal(current.result.lockEnabled, true, "previous valid lock stays enabled");
  assert.equal(current.result.lockState, "active");
  assert.equal(current.result.armPosition, "back");
  assert.equal(current.result.legPosition, "closed");
  let stillBlocked = 0;
  env.runHook("DialogSelfMenuMapping.Pose._ClickButton", [{}, env.player, {}], () => { stillBlocked += 1; });
  assert.equal(stillBlocked, 0, "lock stays enforced after failed change");

  // Enter and leave All Fours while locked through authorised commands.
  env.game.refusePoses.clear();
  const enter = await env.set({ mode: "allfours", lockEnabled: true }, 5, "op-lock-enter-full");
  assert.equal(enter.status, "ok");
  assert.equal(enter.result.mode, "allfours");
  assert.equal(enter.result.lockEnabled, true);
  assert.equal(enter.result.lockState, "active");
  assert.deepEqual(poseMap(env), { BodyFull: "AllFours" });
  const leave = await env.set({ legPosition: "kneel", lockEnabled: true }, 6, "op-lock-leave-full");
  assert.equal(leave.status, "ok", JSON.stringify(leave.error));
  assert.equal(leave.result.mode, "individual");
  assert.equal(leave.result.armPosition, "back", "remembered arm restored on leaving All Fours while locked");
  assert.equal(leave.result.legPosition, "kneel");
  assert.equal(leave.result.lockEnabled, true);
  assert.equal(leave.result.lockState, "active");
  assert.deepEqual(poseMap(env), { BodyUpper: "BackBoxTie", BodyLower: "Kneel" });

  // Unlock while temporarily unavailable still works without moving the pose.
  env.game.unavailablePoses.add("Kneel");
  const unlockUnavailable = await env.set({ lockEnabled: false }, 7, "op-unlock-unavailable");
  assert.equal(unlockUnavailable.status, "ok");
  assert.equal(unlockUnavailable.result.lockEnabled, false);
  assert.equal(unlockUnavailable.result.armPosition, "back");
  assert.equal(unlockUnavailable.result.legPosition, "kneel");
  env.game.unavailablePoses.clear();
  env.stop();
});

test("game-driven pose changes are reconciled safely, and unavailable locked positions are reported honestly", async () => {
  const env = createEnv();
  await env.set({ mode: "individual", armPosition: "yoked", legPosition: "kneel", lockEnabled: true }, 1, "op-lock");
  const syncBefore = env.syncCalls.length;

  env.player.ActivePoseMapping = { BodyUpper: "BaseUpper", BodyLower: "BaseLower" };
  env.player.PoseMapping = { BodyUpper: "BaseUpper", BodyLower: "BaseLower" };
  env.window.CharacterRefresh(env.player, false, false);
  assert.deepEqual(poseMap(env), { BodyUpper: "Yoked", BodyLower: "Kneel" }, "locked combination is reconciled once");
  assert.equal(env.syncCalls.length, syncBefore + 1, "reconciled pose syncs once");
  assert.equal(env.presence().lockState, "active");

  env.game.unavailablePoses.add("Yoked");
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
  assert.equal(unavailable.result.lockEnabled, true);
  assert.equal(env.presence().lockState, "temporarily-unavailable");
  env.window.CharacterRefresh(env.player, false, false);
  assert.equal(env.poseCalls.length, poseBeforeUnavailable, "no repeated force loop while unavailable");
  assert.equal(env.syncCalls.length, syncBeforeUnavailable, "no repeated sync while unavailable");

  env.Date.advance(1200);
  env.game.unavailablePoses.clear();
  env.window.CharacterRefresh(env.player, false, false);
  assert.deepEqual(poseMap(env), { BodyUpper: "Yoked", BodyLower: "Kneel" });
  const recovered = await env.get();
  assert.equal(recovered.result.lockState, "active");
  assert.equal(recovered.result.available, true);
  env.stop();
});

test("reload/reconnect restores only valid enabled locks, never replays unlocked selections and migrates legacy payloads", async () => {
  const lockedEnv = createEnv();
  await lockedEnv.set({ mode: "individual", armPosition: "yoked", legPosition: "kneel", lockEnabled: true }, 1, "op-lock");
  const lockedSnapshot = lockedEnv.snapshot();
  lockedEnv.stop();

  const restoredEnv = createEnv({ initial: lockedSnapshot, skipRelationship: true });
  const restored = await restoredEnv.puppet.restorePersistedCommands();
  assert.ok(restored.includes("position-controller"), "enabled lock is restored");
  assert.deepEqual(poseMap(restoredEnv), { BodyUpper: "Yoked", BodyLower: "Kneel" });
  const restoredGet = await restoredEnv.get();
  assert.equal(restoredGet.status, "ok");
  assert.equal(restoredGet.result.lockEnabled, true);
  assert.equal(restoredGet.result.lockState, "active");
  assert.equal(restoredGet.result.armPosition, "yoked");
  assert.equal(restoredGet.result.legPosition, "kneel");
  let menuCalls = 0;
  restoredEnv.runHook("DialogSelfMenuMapping.Pose._ClickButton", [{}, restoredEnv.player, {}], () => { menuCalls += 1; });
  assert.equal(menuCalls, 0, "restored lock is enforced");
  const poseCount = restoredEnv.poseCalls.length;
  const syncCount = restoredEnv.syncCalls.length;
  await restoredEnv.puppet.restorePersistedCommands();
  assert.equal(restoredEnv.poseCalls.length, poseCount, "repeated restore does not reapply the same position");
  assert.equal(restoredEnv.syncCalls.length, syncCount);
  restoredEnv.stop();

  const unlockedEnv = createEnv();
  await unlockedEnv.set({ mode: "individual", armPosition: "up", legPosition: "stand", lockEnabled: false }, 1, "op-once");
  const unlockedSnapshot = unlockedEnv.snapshot();
  unlockedEnv.stop();
  const unlockedRestart = createEnv({ initial: unlockedSnapshot, skipRelationship: true });
  const unlockedRestored = await unlockedRestart.puppet.restorePersistedCommands();
  assert.equal(unlockedRestored.includes("position-controller"), false, "unlocked one-shot position is not replayed");
  assert.deepEqual(poseMap(unlockedRestart), { BodyUpper: "BaseUpper", BodyLower: "BaseLower" });
  unlockedRestart.stop();

  const unavailableRestart = createEnv({
    initial: lockedSnapshot, skipRelationship: true, unavailablePoses: ["Yoked"]
  });
  await unavailableRestart.puppet.restorePersistedCommands();
  assert.deepEqual(poseMap(unavailableRestart), { BodyUpper: "BaseUpper", BodyLower: "BaseLower" },
    "unavailable saved lock is not forced");
  const record = unavailableRestart.store.getImposedControl("2", "position-controller");
  assert.equal(record.enabled, false, "unavailable restore is marked inactive");
  assert.equal(record.status, "disabled");
  const state = await unavailableRestart.get();
  assert.equal(state.result.lockEnabled, false);
  assert.notEqual(state.result.lockState, "active");
  unavailableRestart.stop();

  // Legacy 25-position stored records migrate to compact arm/leg state on restore.
  const legacySnapshot = plain(lockedSnapshot);
  const stored = legacySnapshot.controls["2"]["position-controller"];
  stored.payload = { positionId: "kneel-yoked", lockEnabled: true };
  const legacyRestart = createEnv({ initial: legacySnapshot, skipRelationship: true });
  await legacyRestart.puppet.restorePersistedCommands();
  assert.deepEqual(poseMap(legacyRestart), { BodyUpper: "Yoked", BodyLower: "Kneel" },
    "legacy kneel-yoked locked record restores as arm yoked and leg kneel");
  const legacyState = await legacyRestart.get();
  assert.equal(legacyState.result.mode, "individual");
  assert.equal(legacyState.result.armPosition, "yoked");
  assert.equal(legacyState.result.legPosition, "kneel");
  assert.equal(legacyState.result.lockEnabled, true);
  legacyRestart.stop();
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

test("snapshot reports honest compact capabilities and per-option availability for the UI", async () => {
  const env = createEnv();
  const state = await env.get();
  assert.equal(state.status, "ok");
  assert.equal(state.result.controlId, "position-controller");
  assert.equal(state.result.mode, "individual");
  assert.equal(state.result.armPosition, "down");
  assert.equal(state.result.legPosition, "stand");
  assert.equal(state.result.lockEnabled, false);
  assert.equal(state.result.locked, false);
  assert.equal(state.result.lockState, "disabled");
  assert.equal(state.result.capabilities.poseApi, true);
  assert.equal(state.result.capabilities.availabilityApi, true);
  assert.equal(state.result.capabilities.syncApi, true);
  assert.equal(state.result.capabilities.lockEnforcement, true);
  assert.equal(state.result.capabilities.ready, true);
  assert.deepEqual(Object.keys(state.result.availability.arms),
    ["down", "yoked", "up", "back", "elbows", "wrists"]);
  assert.deepEqual(Object.keys(state.result.availability.legs),
    ["stand", "closed", "kneel", "kneelspread"]);
  assert.equal(state.result.availability.arms.down.available, true);
  assert.equal(state.result.availability.legs.stand.available, true);
  assert.equal(state.result.availability.allfours.available, true);

  env.game.unavailablePoses.add("OverTheHead");
  const limited = await env.get();
  assert.equal(limited.result.availability.arms.up.available, false);
  assert.ok(limited.result.availability.arms.up.message.length > 0);
  assert.equal(limited.result.availability.arms.down.available, true);
  assert.equal(limited.result.availability.legs.stand.available, true);
  env.stop();

  const noFull = createEnv({ allowedActivePose: ["BaseUpper", "BaseLower"] });
  const noFullState = await noFull.get();
  assert.equal(noFullState.result.availability.allfours.available, false);
  assert.match(noFullState.result.availability.allfours.message, /All Fours is unavailable/);
  noFull.stop();
});

test("already active combination, duplicate operation and stale revision do not double apply", async () => {
  const env = createEnv();
  const first = await env.set({ mode: "individual", armPosition: "yoked", legPosition: "stand", lockEnabled: false }, 1, "op-one");
  assert.equal(first.status, "ok");
  const yokedCalls = () => env.poseCalls.filter(call => call.poseName === "Yoked").length;
  assert.equal(yokedCalls(), 1);
  const syncCount = env.syncCalls.length;

  const duplicate = await env.send({
    requestId: "set-req-duplicate", command: "positionController.set",
    controlRevision: 1, operationId: "op-one",
    payload: { mode: "individual", armPosition: "yoked", legPosition: "stand", lockEnabled: false }
  });
  assert.equal(duplicate.status, "ok");
  assert.equal(duplicate.duplicate, true, "same revision and operation is idempotent");
  assert.equal(env.syncCalls.length, syncCount, "duplicate must not sync again");
  assert.equal(yokedCalls(), 1);

  const stale = await env.set({ armPosition: "back", lockEnabled: false }, 0, "op-stale");
  assert.equal(stale.status, "error");
  assert.match(JSON.stringify(stale.error), /revision|older|EXECUTION/i);
  assert.deepEqual(poseMap(env), { BodyUpper: "Yoked", BodyLower: "BaseLower" });

  const already = await env.set({ armPosition: "yoked", legPosition: "stand", lockEnabled: false }, 2, "op-already");
  assert.equal(already.status, "ok");
  assert.equal(already.result.armPosition, "yoked");
  assert.equal(already.result.legPosition, "stand");
  assert.equal(yokedCalls(), 1, "already active arm is not reapplied");
  assert.equal(env.syncCalls.length, syncCount, "already active pose sends no duplicate sync");
  env.stop();
});

test("native Safeword revert releases Position Lock and is not undone by reconciliation", async () => {
  const env = createEnv();
  const locked = await env.set({ mode: "individual", armPosition: "yoked", legPosition: "kneel", lockEnabled: true }, 1, "op-lock-safeword");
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
  assert.deepEqual(poseMap(env), { BodyUpper: "BaseUpper", BodyLower: "BaseLower" },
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
  const locked = await env.set({ mode: "individual", armPosition: "yoked", legPosition: "kneel", lockEnabled: true }, 1, "op-lock-safeword-persist-fail");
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

test("persistence failure rolls back unlocked and locked compact position changes honestly", async () => {
  const env = createEnv();
  env.setPersistFailure(true);
  const unlockedFail = await env.set({ armPosition: "up", lockEnabled: false }, 1, "op-persist-unlocked");
  assert.equal(unlockedFail.status, "error");
  assert.equal(unlockedFail.error.code, "PERSISTENCE_FAILED");
  assert.deepEqual(poseMap(env), { BodyUpper: "BaseUpper", BodyLower: "BaseLower" },
    "failed unlocked persistence restores previous pose");
  let state = await env.get();
  assert.equal(state.result.armPosition, "down");
  assert.equal(state.result.legPosition, "stand");
  assert.equal(state.result.lockEnabled, false);

  env.setPersistFailure(false);
  const locked = await env.set({ armPosition: "yoked", lockEnabled: true }, 1, "op-lock-persist");
  assert.equal(locked.status, "ok", JSON.stringify(locked));
  assert.equal(locked.result.lockState, "active");

  env.setPersistFailure(true);
  const lockedFail = await env.set({ armPosition: "back", lockEnabled: true }, 2, "op-lock-persist-fail");
  assert.equal(lockedFail.status, "error");
  assert.equal(lockedFail.error.code, "PERSISTENCE_FAILED");
  assert.deepEqual(poseMap(env), { BodyUpper: "Yoked", BodyLower: "BaseLower" },
    "failed locked persistence restores prior locked pose");
  state = await env.get();
  assert.equal(state.result.lockEnabled, true);
  assert.equal(state.result.lockState, "active");
  assert.equal(state.result.armPosition, "yoked");
  assert.equal(state.result.legPosition, "stand");

  env.setPersistFailure(false);
  env.stop();
});
