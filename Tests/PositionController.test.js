"use strict";

// Executor and shared-model integration tests for the category-accurate
// Position Controller: real BodyUpper/BodyLower/BodyFull pose names, LSCG
// Assume Pose application order, independent categories, All Fours override,
// Position Lock and legacy migration through Node VM.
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

// Verified from current Bondage Club PoseFemale3DCG (master).
const GAME_CATALOGUE = Object.freeze([
  Object.freeze({ Name: "BaseUpper", Category: "BodyUpper", AllowMenu: true }),
  Object.freeze({ Name: "Yoked", Category: "BodyUpper", AllowMenu: true }),
  Object.freeze({ Name: "OverTheHead", Category: "BodyUpper", AllowMenu: true }),
  Object.freeze({ Name: "BackBoxTie", Category: "BodyUpper", AllowMenu: true }),
  Object.freeze({ Name: "BackElbowTouch", Category: "BodyUpper", AllowMenu: true }),
  Object.freeze({ Name: "BackCuffs", Category: "BodyUpper", AllowMenu: true }),
  Object.freeze({ Name: "BaseLower", Category: "BodyLower", AllowMenu: true }),
  Object.freeze({ Name: "LegsClosed", Category: "BodyLower", AllowMenu: true }),
  Object.freeze({ Name: "Kneel", Category: "BodyLower", AllowMenu: true }),
  Object.freeze({ Name: "KneelingSpread", Category: "BodyLower", AllowMenu: true }),
  Object.freeze({ Name: "Spread", Category: "BodyLower", AllowMenu: false }),
  Object.freeze({ Name: "AllFours", Category: "BodyFull", AllowMenuTransient: true }),
  Object.freeze({ Name: "Hogtied", Category: "BodyFull", AllowMenu: false }),
  Object.freeze({ Name: "TapedHands", Category: "BodyHands", AllowMenu: false }),
  Object.freeze({ Name: "Suspension", Category: "BodyAddon", AllowMenu: false })
]);

const POSE_RECORD = Object.fromEntries(GAME_CATALOGUE.map(entry => [entry.Name, entry]));

const UPPER_POSES = Object.freeze([
  "BaseUpper", "Yoked", "OverTheHead", "BackBoxTie", "BackElbowTouch", "BackCuffs"
]);
const LOWER_POSES = Object.freeze([
  "BaseLower", "LegsClosed", "Kneel", "KneelingSpread"
]);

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
      : ["AllFours", "Yoked", "OverTheHead", "BackBoxTie", "BackElbowTouch", "BackCuffs", "Kneel", "KneelingSpread", "LegsClosed"],
    AllowedActivePoseMapping: plain(options.allowedActivePoseMapping || {}),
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
  const refreshCalls = [];
  const loadCanvasCalls = [];
  const events = [];
  const game = {
    events,
    loadCanvasCalls,
    refreshCalls,
    unavailablePoses: new Set(options.unavailablePoses || []),
    unavailableCategories: new Set(options.unavailableCategories || []),
    refusePoses: new Set(options.refusePoses || []),
    roomBlocked: false,
    unaidedStatus: 3,
    syncThrows: false,
    catalogue: options.gameCatalogue || GAME_CATALOGUE,
    recomputePoseMapping(character) {
      const active = character.ActivePoseMapping || {};
      const allowedMapping = character.AllowedActivePoseMapping || {};
      const mapping = {};
      for (const [category, name] of Object.entries(active)) {
        if (!name) continue;
        const pose = POSE_RECORD[name];
        if (!pose) continue;
        const allowed = allowedMapping[category];
        if (Array.isArray(allowed) && !allowed.includes(name)) continue;
        if (game.unavailableCategories.has(category)) continue;
        if (game.unavailablePoses.has(name)) continue;
        mapping[category] = name;
      }
      if (mapping.BodyFull) {
        delete mapping.BodyUpper;
        delete mapping.BodyLower;
      } else {
        mapping.BodyUpper = mapping.BodyUpper || "BaseUpper";
        mapping.BodyLower = mapping.BodyLower || "BaseLower";
      }
      character.PoseMapping = mapping;
    },
    PoseSetActive(character, poseName, forceChange, refreshDialog) {
      const call = {
        poseName,
        forceChange: forceChange === undefined ? false : forceChange,
        refreshDialog: refreshDialog === undefined ? true : refreshDialog,
        argCount: arguments.length,
        before: plain(character ? character.ActivePoseMapping : null)
      };
      poseCalls.push(call);
      events.push("set:" + poseName);
      if (character !== player) return;
      if (game.refusePoses.has(poseName)) return;
      const before = { ...character.ActivePoseMapping };
      const newPose = poseName == null ? null : (POSE_RECORD[poseName] || null);
      if (!newPose) {
        character.ActivePoseMapping = { BodyLower: "BaseLower", BodyUpper: "BaseUpper" };
      } else if (newPose.Category === "BodyFull" || forceChange === true) {
        character.ActivePoseMapping = { [newPose.Category]: newPose.Name };
      } else {
        for (const [category, name] of Object.entries(character.ActivePoseMapping)) {
          const pose = name ? POSE_RECORD[name] : null;
          if (!pose || !pose.AllowMenu || pose.Category === "BodyFull") {
            delete character.ActivePoseMapping[category];
          }
        }
        character.ActivePoseMapping[newPose.Category] = newPose.Name;
      }
      if (character.ActivePoseMapping.BodyFull) {
        delete character.ActivePoseMapping.BodyUpper;
        delete character.ActivePoseMapping.BodyLower;
      } else {
        character.ActivePoseMapping.BodyUpper ??= "BaseUpper";
        character.ActivePoseMapping.BodyLower ??= "BaseLower";
      }
      if (JSON.stringify(before) !== JSON.stringify(character.ActivePoseMapping)) {
        game.recomputePoseMapping(character);
        window.CharacterRefresh(character, false, false);
      }
    },
    PoseAvailable(character, category, poseName) {
      if (character !== player) return true;
      if (game.unavailableCategories.has(category)) return false;
      if (game.unavailablePoses.has(poseName)) return false;
      const pose = POSE_RECORD[poseName];
      if (!pose || pose.Category !== category) return false;
      const list = (character.AllowedActivePoseMapping || {})[category];
      return !Array.isArray(list) || list.includes(poseName);
    },
    PoseCategoryAvailable(character, category) {
      if (character !== player) return true;
      if (game.unavailableCategories.has(category)) return false;
      const list = (character.AllowedActivePoseMapping || {})[category];
      return !Array.isArray(list) || list.length > 0;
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
      events.push("sync");
    },
    CharacterRefresh(character) {
      if (character !== player) return;
      refreshCalls.push(plain(character.PoseMapping));
      events.push("refresh");
    },
    CharacterLoadCanvas(character) {
      if (character !== player) return;
      loadCanvasCalls.push(true);
      events.push("loadCanvas");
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
  if (!options.noGameApi && !options.noCategoryApi) {
    window.PoseCategoryAvailable = (character, category) =>
      game.PoseCategoryAvailable(character, category);
  }
  if (!options.noCatalogueApi) {
    window.PoseFemale3DCG = plain(game.catalogue);
  }
  window.CharacterRefresh = (character, push, refreshDialog) => runHook(
    "CharacterRefresh", [character, push, refreshDialog],
    () => game.CharacterRefresh(character, push, refreshDialog)
  );
  window.CharacterLoadCanvas = character => game.CharacterLoadCanvas(character);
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
    refreshCalls, loadCanvasCalls, events,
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

function activePose(env) {
  return env.player.ActivePose.slice();
}

function availabilityEntry(snapshot, kind, pose) {
  const map = snapshot && snapshot.availability ? snapshot.availability[kind] : null;
  if (!map) return null;
  if (map[pose]) return map[pose];
  if (typeof map.available === "boolean") return map;
  return null;
}

function assertNoLegacyFields(result) {
  assert.equal(result.mode, undefined, "old mode field must not be emitted");
  assert.equal(result.armPosition, undefined, "old armPosition field must not be emitted");
  assert.equal(result.legPosition, undefined, "old legPosition field must not be emitted");
  assert.equal(result.lastArmPosition, undefined);
  assert.equal(result.lastLegPosition, undefined);
  assert.equal(result.positionId, undefined);
}

test("shared model exposes verified BodyUpper/BodyLower/BodyFull catalogue and strict category payloads", () => {
  const env = createEnv();
  const S = env.shared;
  assert.equal(S.CONTROL_ID, "position-controller");
  assert.deepEqual(plain(S.UPPER_POSES.map(item => item.pose)), UPPER_POSES);
  assert.deepEqual(plain(S.LOWER_POSES.map(item => item.pose)), LOWER_POSES);
  assert.equal(S.UPPER_POSES.every(item => item.category === "BodyUpper"), true);
  assert.equal(S.LOWER_POSES.every(item => item.category === "BodyLower"), true);
  assert.equal(S.ALL_FOURS.pose, "AllFours");
  assert.equal(S.ALL_FOURS.category, "BodyFull");
  assert.equal(S.FULL_POSES.length, 1);
  assert.equal(new Set(S.UPPER_POSES.map(item => item.icon)).size, UPPER_POSES.length, "upper icons are unique");
  assert.equal(new Set(S.LOWER_POSES.map(item => item.icon)).size, LOWER_POSES.length, "lower icons are unique");
  assert.equal(new Set(S.UPPER_POSES.map(item => item.label)).size, UPPER_POSES.length, "upper labels are unique");
  for (const pose of UPPER_POSES) {
    assert.equal(GAME_CATALOGUE.some(entry => entry.Name === pose && entry.Category === "BodyUpper" && entry.AllowMenu), true, pose + " exists as menu BodyUpper");
  }
  for (const pose of LOWER_POSES) {
    assert.equal(GAME_CATALOGUE.some(entry => entry.Name === pose && entry.Category === "BodyLower" && entry.AllowMenu), true, pose + " exists as menu BodyLower");
  }
  assert.equal(S.UPPER_POSES.some(item => item.pose === "Spread" || item.pose === "Hogtied"), false);
  assert.equal(S.LOWER_POSES.some(item => item.pose === "Spread"), false, "non-menu Spread is excluded");
  assert.equal(S.ALL_FOURS.pose === "Hogtied", false, "Hogtied is not substituted for All Fours");

  const base = plain(S.defaultPayload());
  assert.deepEqual(base, {
    upperPose: "BaseUpper",
    lowerPose: "BaseLower",
    fullPose: null,
    lockEnabled: false,
    lastUpperPose: "BaseUpper",
    lastLowerPose: "BaseLower"
  });
  assertNoLegacyFields(base);

  assert.equal(S.validatePayload({ upperPose: "Yoked", lowerPose: "Kneel", fullPose: null, lockEnabled: false }).ok, true);
  assert.equal(S.validatePayload({ upperPose: "Yoked", lockEnabled: true }).ok, true, "upper-only delta is valid");
  assert.equal(S.validatePayload({ lowerPose: "Kneel", lockEnabled: false }).ok, true, "lower-only delta is valid");
  assert.equal(S.validatePayload({ fullPose: "AllFours", lockEnabled: true }).ok, true, "Full Pose delta is valid");
  assert.equal(S.validatePayload({ lockEnabled: true }).ok, true, "lock-only delta is valid");
  assert.equal(S.validatePayload({ upperPose: "Yoked", fullPose: "AllFours", lockEnabled: false }).ok, false, "Full Pose cannot combine with Upper");
  assert.equal(S.validatePayload({ lowerPose: "Kneel", fullPose: "AllFours", lockEnabled: false }).ok, false, "Full Pose cannot combine with Lower");
  assert.equal(S.validatePayload({ fullPose: "Hogtied" }).ok, false, "unsupported BodyFull pose rejected");
  assert.equal(S.validatePayload({ upperPose: "AllFours" }).ok, false, "BodyFull pose rejected in Upper");
  assert.equal(S.validatePayload({ lowerPose: "Yoked" }).ok, false, "BodyUpper pose rejected in Lower");
  assert.equal(S.validatePayload({ upperPose: "Spread" }).ok, false, "non-menu BodyLower rejected in Upper");
  assert.equal(S.validatePayload({ lowerPose: "Hogtied" }).ok, false, "BodyFull rejected in Lower");
  assert.equal(S.validatePayload({ upperPose: "fake", lockEnabled: false }).ok, false);
  assert.equal(S.validatePayload({ lowerPose: "fake", lockEnabled: false }).ok, false);
  assert.equal(S.validatePayload({ upperPose: null, lockEnabled: false }).ok, false);
  assert.equal(S.validatePayload({ lowerPose: null, lockEnabled: false }).ok, false);
  assert.equal(S.validatePayload({ mode: "individual", armPosition: "yoked", legPosition: "kneel" }).ok, false, "old fields rejected as strict commands");
  assert.equal(S.validatePayload({ positionId: "kneel-yoked" }).ok, false);
  assert.equal(S.validatePayload({ upperPose: "Yoked", lockEnabled: "yes" }).ok, false);
  assert.equal(S.validatePayload({}).ok, false);
  assert.equal(S.validatePayload(null).ok, false);

  assert.deepEqual(plain(S.expectedPoseMapping({ upperPose: "Yoked", lowerPose: "Kneel", fullPose: null })), {
    BodyUpper: "Yoked", BodyLower: "Kneel"
  });
  assert.deepEqual(plain(S.expectedPoseMapping({ upperPose: null, lowerPose: null, fullPose: "AllFours" })), {
    BodyFull: "AllFours"
  });
  assert.equal(S.matchesTarget({ BodyUpper: "Yoked", BodyLower: "Kneel" },
    { upperPose: "Yoked", lowerPose: "Kneel", fullPose: null }), true);
  assert.equal(S.matchesTarget({ BodyFull: "AllFours" },
    { upperPose: null, lowerPose: null, fullPose: "AllFours" }), true);
  assert.equal(S.matchesTarget({ BodyUpper: "Yoked", BodyLower: "Kneel" },
    { upperPose: null, lowerPose: null, fullPose: "AllFours" }), false);
  assert.deepEqual(plain(S.componentsFromMapping({ BodyUpper: "Yoked", BodyLower: "Kneel" })),
    { upperPose: "Yoked", lowerPose: "Kneel", fullPose: null });
  assert.deepEqual(plain(S.componentsFromMapping({ BodyFull: "AllFours" })),
    { upperPose: null, lowerPose: null, fullPose: "AllFours" });
  assert.equal(S.componentsFromMapping({ BodyUpper: "Yoked", BodyLower: "Spread" }), null,
    "unlisted item-set lower pose is reported honestly");
  assert.equal(S.componentsFromMapping({ BodyFull: "Hogtied" }), null,
    "Hogtied is not reported as All Fours");
  assert.equal(S.matchesTarget({ BodyFull: "Hogtied" }, { upperPose: null, lowerPose: null, fullPose: "AllFours" }), false);

  // Legacy migration: old positionId, old compact state, locked alias.
  const legacy = S.sanitisePayload({ positionId: "kneel-yoked", lockEnabled: true });
  assert.deepEqual(plain(legacy), {
    upperPose: "Yoked", lowerPose: "Kneel", fullPose: null,
    lockEnabled: true, lastUpperPose: "Yoked", lastLowerPose: "Kneel"
  });
  const legacyFull = S.sanitisePayload({ positionId: "allfours", lockEnabled: true });
  assert.equal(legacyFull.fullPose, "AllFours");
  assert.equal(legacyFull.upperPose, null);
  assert.equal(legacyFull.lowerPose, null);
  assert.equal(legacyFull.lockEnabled, true);
  const oldCompact = S.sanitisePayload({
    mode: "individual", armPosition: "yoked", legPosition: "kneel",
    lastArmPosition: "back", lastLegPosition: "closed", locked: true
  });
  assert.equal(oldCompact.upperPose, "Yoked");
  assert.equal(oldCompact.lowerPose, "Kneel");
  assert.equal(oldCompact.fullPose, null);
  assert.equal(oldCompact.lastUpperPose, "BackBoxTie");
  assert.equal(oldCompact.lastLowerPose, "LegsClosed");
  assert.equal(oldCompact.lockEnabled, true);
  const oldCompactFull = S.sanitisePayload({
    mode: "allfours", armPosition: null, legPosition: null,
    lastArmPosition: "yoked", lastLegPosition: "kneel", lockEnabled: true
  });
  assert.equal(oldCompactFull.fullPose, "AllFours");
  assert.equal(oldCompactFull.upperPose, null);
  assert.equal(oldCompactFull.lowerPose, null);
  assert.equal(oldCompactFull.lastUpperPose, "Yoked");
  assert.equal(oldCompactFull.lastLowerPose, "Kneel");
  assert.equal(oldCompactFull.lockEnabled, true);
  assert.equal(S.legacyPositionIdFromState({ upperPose: "Yoked", lowerPose: "Kneel", fullPose: null }), "kneel-yoked");
  assert.equal(S.legacyPositionIdFromState({ upperPose: null, lowerPose: null, fullPose: "AllFours" }), "allfours");

  // Current game catalogue validation.
  assert.equal(S.validateCatalogue(env.window.PoseFemale3DCG).ok, true);
  assert.equal(S.validateCatalogue().ok, true);
  const missingUpper = S.validateCatalogue(env.window.PoseFemale3DCG.filter(entry => entry.Name !== "Yoked"));
  assert.equal(missingUpper.ok, false);
  assert.match(missingUpper.errors.join(" "), /Yoked/);
  assert.deepEqual(plain(S.validateCategoryPose("Yoked", "BodyUpper", env.window.PoseFemale3DCG)),
    { ok: true, code: null, message: null, source: "game-catalogue" });
  assert.equal(S.validateCategoryPose("Kneel", "BodyUpper", env.window.PoseFemale3DCG).ok, false);
  assert.equal(S.validateCategoryPose("Spread", "BodyUpper", env.window.PoseFemale3DCG).ok, false);
  assert.equal(S.validateCategoryPose("Hogtied", "BodyFull", env.window.PoseFemale3DCG).ok, false);
  assert.equal(S.validateCategoryPose("BaseUpper", "BodyLower", env.window.PoseFemale3DCG).ok, false);
  assert.equal(S.validateCategoryPose("AllFours", "BodyUpper", env.window.PoseFemale3DCG).ok, false);
  const noFours = env.window.PoseFemale3DCG.filter(entry => entry.Name !== "AllFours");
  assert.equal(S.validateCategoryPose("AllFours", "BodyFull", noFours).ok, false);
  env.stop();
});

test("every BodyUpper pose applies, preserves the current lower pose and syncs once in LSCG order", async () => {
  for (const pose of UPPER_POSES) {
    const env = createEnv();
    const baselineUpper = pose === "BaseUpper" ? "Yoked" : "BaseUpper";
    let response = await env.set({
      upperPose: baselineUpper, lowerPose: "Kneel", fullPose: null, lockEnabled: false
    }, 1, "op-base-" + pose);
    assert.equal(response.status, "ok", pose + " base: " + JSON.stringify(response.error));
    assert.deepEqual(poseMap(env), { BodyUpper: baselineUpper, BodyLower: "Kneel" });
    const syncBefore = env.syncCalls.length;
    const poseBefore = env.poseCalls.length;
    const canvasBefore = env.loadCanvasCalls.length;
    env.events.length = 0;

    response = await env.set({ upperPose: pose, lockEnabled: false }, 2, "op-upper-" + pose);
    assert.equal(response.status, "ok", pose + ": " + JSON.stringify(response.error));
    assert.equal(response.result.upperPose, pose);
    assert.equal(response.result.lowerPose, "Kneel", pose + " preserves lower");
    assert.equal(response.result.fullPose, null);
    assert.equal(response.result.lockEnabled, false);
    assertNoLegacyFields(response.result);
    assert.deepEqual(poseMap(env), { BodyUpper: pose, BodyLower: "Kneel" }, pose + " result mapping");
    assert.equal(env.player.PoseMapping.BodyUpper, pose);
    assert.equal(env.player.PoseMapping.BodyLower, "Kneel");
    assert.equal(env.player.PoseMapping.BodyFull, undefined);
    assert.equal(activePose(env).includes(pose), true, pose + " in ActivePose");
    assert.equal(activePose(env).includes("Kneel"), true, "lower remains in ActivePose");

    const newCalls = env.poseCalls.slice(poseBefore);
    assert.equal(newCalls.length, 1, pose + " applies only the changed upper category");
    assert.equal(newCalls[0].poseName, pose);
    assert.equal(newCalls[0].forceChange, false, pose + " must not use ForceChange");
    assert.equal(env.syncCalls.length, syncBefore + 1, pose + " sends exactly one sync");
    assert.equal(env.syncCalls[env.syncCalls.length - 1].type, "ChatRoomCharacterPoseUpdate");
    assert.equal(env.syncCalls[env.syncCalls.length - 1].payload.Pose.includes(pose), true);
    assert.equal(env.syncCalls[env.syncCalls.length - 1].payload.Pose.includes("Kneel"), true);

    // Verified LSCG sequence: CharacterRefresh before PoseSetActive; sync then canvas refresh.
    const firstSet = env.events.indexOf("set:" + pose);
    const firstRefresh = env.events.indexOf("refresh");
    const firstSync = env.events.indexOf("sync");
    const firstCanvas = env.events.indexOf("loadCanvas");
    assert.ok(firstRefresh >= 0 && firstRefresh < firstSet,
      pose + " requires a pre-apply CharacterRefresh before PoseSetActive");
    assert.ok(firstSync > firstSet, "sync happens after PoseSetActive");
    assert.ok(firstCanvas > firstSync, "CharacterLoadCanvas follows the single pose sync");
    assert.equal(env.loadCanvasCalls.length, canvasBefore + 1, pose + " refreshes the canvas once after sync");
    env.stop();
  }
});

test("every BodyLower pose applies, preserves the current upper pose and syncs once", async () => {
  for (const pose of LOWER_POSES) {
    const env = createEnv();
    const baselineLower = pose === "BaseLower" ? "Kneel" : "BaseLower";
    let response = await env.set({
      upperPose: "Yoked", lowerPose: baselineLower, fullPose: null, lockEnabled: false
    }, 1, "op-base-" + pose);
    assert.equal(response.status, "ok", pose + " base: " + JSON.stringify(response.error));
    const syncBefore = env.syncCalls.length;
    const poseBefore = env.poseCalls.length;
    env.events.length = 0;

    response = await env.set({ lowerPose: pose, lockEnabled: false }, 2, "op-lower-" + pose);
    assert.equal(response.status, "ok", pose + ": " + JSON.stringify(response.error));
    assert.equal(response.result.upperPose, "Yoked", pose + " preserves upper");
    assert.equal(response.result.lowerPose, pose);
    assert.equal(response.result.fullPose, null);
    assert.equal(response.result.lockEnabled, false);
    assertNoLegacyFields(response.result);
    assert.deepEqual(poseMap(env), { BodyUpper: "Yoked", BodyLower: pose }, pose + " result mapping");
    assert.equal(env.player.PoseMapping.BodyUpper, "Yoked");
    assert.equal(env.player.PoseMapping.BodyLower, pose);
    assert.equal(activePose(env).includes("Yoked"), true, "upper remains in ActivePose");
    assert.equal(activePose(env).includes(pose), true, pose + " in ActivePose");

    const newCalls = env.poseCalls.slice(poseBefore);
    assert.equal(newCalls.length, 1, pose + " applies only the changed lower category");
    assert.equal(newCalls[0].poseName, pose);
    assert.equal(newCalls[0].forceChange, false);
    assert.equal(env.syncCalls.length, syncBefore + 1, pose + " sends exactly one sync");
    const firstSet = env.events.indexOf("set:" + pose);
    const firstRefresh = env.events.indexOf("refresh");
    assert.ok(firstRefresh >= 0 && firstRefresh < firstSet, pose + " has pre-apply CharacterRefresh");
    env.stop();
  }
});

test("upper/lower changes preserve the Puppet's authoritative other category", async () => {
  const env = createEnv();
  let response = await env.set({
    upperPose: "Yoked", lowerPose: "BaseLower", fullPose: null, lockEnabled: false
  }, 1, "op-base");
  assert.equal(response.status, "ok");
  response = await env.set({ upperPose: "BackBoxTie", lockEnabled: false }, 2, "op-upper");
  assert.equal(response.status, "ok", JSON.stringify(response.error));
  assert.deepEqual(poseMap(env), { BodyUpper: "BackBoxTie", BodyLower: "BaseLower" });
  assert.equal(response.result.lowerPose, "BaseLower");

  // Game-driven lower change is authoritative; the next upper-only command preserves it.
  env.player.ActivePoseMapping = { BodyUpper: "BackBoxTie", BodyLower: "Kneel" };
  env.player.PoseMapping = { BodyUpper: "BackBoxTie", BodyLower: "Kneel" };
  response = await env.set({ upperPose: "BackCuffs", lockEnabled: false }, 3, "op-upper-authoritative");
  assert.equal(response.status, "ok", JSON.stringify(response.error));
  assert.equal(response.result.upperPose, "BackCuffs");
  assert.equal(response.result.lowerPose, "Kneel", "authoritative lower is preserved");
  assert.deepEqual(poseMap(env), { BodyUpper: "BackCuffs", BodyLower: "Kneel" });

  response = await env.set({ lowerPose: "LegsClosed", lockEnabled: false }, 4, "op-lower");
  assert.equal(response.status, "ok");
  assert.equal(response.result.upperPose, "BackCuffs", "upper is preserved");
  assert.equal(response.result.lowerPose, "LegsClosed");
  assert.deepEqual(poseMap(env), { BodyUpper: "BackCuffs", BodyLower: "LegsClosed" });

  // Game-driven upper change is authoritative; the next lower-only command preserves it.
  env.player.ActivePoseMapping = { BodyUpper: "Yoked", BodyLower: "LegsClosed" };
  env.player.PoseMapping = { BodyUpper: "Yoked", BodyLower: "LegsClosed" };
  response = await env.set({ lowerPose: "KneelingSpread", lockEnabled: false }, 5, "op-lower-authoritative");
  assert.equal(response.status, "ok", JSON.stringify(response.error));
  assert.equal(response.result.upperPose, "Yoked", "authoritative upper is preserved");
  assert.equal(response.result.lowerPose, "KneelingSpread");
  assert.deepEqual(poseMap(env), { BodyUpper: "Yoked", BodyLower: "KneelingSpread" });
  env.stop();
});

test("live individual mapping stays authoritative even when saved config still says Full Pose", async () => {
  const env = createEnv();
  let response = await env.set({
    upperPose: "OverTheHead", lowerPose: "Kneel", fullPose: null, lockEnabled: false
  }, 1, "op-base");
  assert.equal(response.status, "ok");
  response = await env.set({ fullPose: "AllFours", lockEnabled: false }, 2, "op-full");
  assert.equal(response.status, "ok", JSON.stringify(response.error));
  assert.deepEqual(poseMap(env), { BodyFull: "AllFours" });

  // The game moved to an individual pose while the saved config was Full Pose.
  // Leaving via an upper command must preserve the live lower, not stale Kneel.
  env.player.ActivePoseMapping = { BodyUpper: "Yoked", BodyLower: "LegsClosed" };
  env.player.PoseMapping = { BodyUpper: "Yoked", BodyLower: "LegsClosed" };
  response = await env.set({ upperPose: "BackBoxTie", lockEnabled: false }, 3, "op-live-upper");
  assert.equal(response.status, "ok", JSON.stringify(response.error));
  assert.equal(response.result.upperPose, "BackBoxTie");
  assert.equal(response.result.lowerPose, "LegsClosed", "live lower is preserved instead of stale remembered Kneel");
  assert.deepEqual(poseMap(env), { BodyUpper: "BackBoxTie", BodyLower: "LegsClosed" });

  response = await env.set({ fullPose: "AllFours", lockEnabled: false }, 4, "op-full-2");
  assert.equal(response.status, "ok");
  env.player.ActivePoseMapping = { BodyUpper: "Yoked", BodyLower: "KneelingSpread" };
  env.player.PoseMapping = { BodyUpper: "Yoked", BodyLower: "KneelingSpread" };
  response = await env.set({ lowerPose: "LegsClosed", lockEnabled: false }, 5, "op-live-lower");
  assert.equal(response.status, "ok", JSON.stringify(response.error));
  assert.equal(response.result.upperPose, "Yoked", "live upper is preserved instead of stale remembered BackBoxTie");
  assert.equal(response.result.lowerPose, "LegsClosed");
  assert.deepEqual(poseMap(env), { BodyUpper: "Yoked", BodyLower: "LegsClosed" });

  // Re-entering Full Pose while saved config is already Full Pose but the live
  // mapping is individual captures the live components as new preferences.
  const reenter = createEnv();
  let rr = await reenter.set({
    upperPose: "OverTheHead", lowerPose: "Kneel", fullPose: null, lockEnabled: false
  }, 1, "op-reenter-base");
  assert.equal(rr.status, "ok");
  rr = await reenter.set({ fullPose: "AllFours", lockEnabled: false }, 2, "op-reenter-full");
  assert.equal(rr.status, "ok");
  reenter.player.ActivePoseMapping = { BodyUpper: "Yoked", BodyLower: "LegsClosed" };
  reenter.player.PoseMapping = { BodyUpper: "Yoked", BodyLower: "LegsClosed" };
  rr = await reenter.set({ fullPose: "AllFours", lockEnabled: false }, 3, "op-reenter-full-2");
  assert.equal(rr.status, "ok", JSON.stringify(rr.error));
  assert.deepEqual(poseMap(reenter), { BodyFull: "AllFours" });
  rr = await reenter.set({ upperPose: "BackBoxTie", lockEnabled: false }, 4, "op-reenter-leave-upper");
  assert.equal(rr.status, "ok", JSON.stringify(rr.error));
  assert.equal(rr.result.lowerPose, "LegsClosed", "re-entering All Fours remembers the live lower, not stale Kneel");
  assert.deepEqual(poseMap(reenter), { BodyUpper: "BackBoxTie", BodyLower: "LegsClosed" });

  rr = await reenter.set({ fullPose: "AllFours", lockEnabled: false }, 5, "op-reenter-full-3");
  assert.equal(rr.status, "ok");
  reenter.player.ActivePoseMapping = { BodyUpper: "Yoked", BodyLower: "KneelingSpread" };
  reenter.player.PoseMapping = { BodyUpper: "Yoked", BodyLower: "KneelingSpread" };
  rr = await reenter.set({ fullPose: "AllFours", lockEnabled: false }, 6, "op-reenter-full-4");
  assert.equal(rr.status, "ok", JSON.stringify(rr.error));
  rr = await reenter.set({ lowerPose: "Kneel", lockEnabled: false }, 7, "op-reenter-leave-lower");
  assert.equal(rr.status, "ok", JSON.stringify(rr.error));
  assert.equal(rr.result.upperPose, "Yoked", "re-entering All Fours remembers the live upper, not stale BackBoxTie");
  assert.deepEqual(poseMap(reenter), { BodyUpper: "Yoked", BodyLower: "Kneel" });
  reenter.stop();
  env.stop();
});

test("unsupported live game mapping is reported honestly and never replaced by saved defaults", async () => {
  const env = createEnv();
  let response = await env.set({
    upperPose: "OverTheHead", lowerPose: "Kneel", fullPose: null, lockEnabled: false
  }, 1, "op-known");
  assert.equal(response.status, "ok");

  env.player.ActivePoseMapping = { BodyFull: "Hogtied" };
  env.player.PoseMapping = { BodyFull: "Hogtied" };
  const state = await env.get();
  assert.equal(state.status, "ok");
  assert.equal(state.result.upperPose, null, "saved BaseUpper default is not reported as live upper");
  assert.equal(state.result.lowerPose, null, "saved BaseLower default is not reported as live lower");
  assert.equal(state.result.fullPose, null, "Hogtied is not reported as All Fours");
  assert.equal(state.result.available, false);
  assert.equal(state.result.reason.code, "UNSUPPORTED_GAME_POSE");
  assert.deepEqual(plain(state.result.pose.mapping), { BodyFull: "Hogtied" });
  assertNoLegacyFields(state.result);

  response = await env.set({ upperPose: "BackBoxTie", lockEnabled: false }, 2, "op-recover");
  assert.equal(response.status, "ok", JSON.stringify(response.error));
  assert.equal(response.result.lowerPose, "Kneel", "saved valid other component is used when leaving unknown full mapping");
  assert.deepEqual(poseMap(env), { BodyUpper: "BackBoxTie", BodyLower: "Kneel" });
  env.stop();
});

test("All Fours Full Pose overrides both categories and leaving restores remembered valid components in lower-then-upper order", async () => {
  const env = createEnv();
  // Required reference state: second upper pose (Yoked), third lower pose (Kneel).
  let response = await env.set({
    upperPose: "Yoked", lowerPose: "Kneel", fullPose: null, lockEnabled: false
  }, 1, "op-screenshot");
  assert.equal(response.status, "ok");
  assert.equal(response.result.upperPose, "Yoked");
  assert.equal(response.result.lowerPose, "Kneel");

  env.events.length = 0;
  const poseBeforeFull = env.poseCalls.length;
  const syncBeforeFull = env.syncCalls.length;
  response = await env.set({ fullPose: "AllFours", lockEnabled: false }, 2, "op-allfours");
  assert.equal(response.status, "ok", JSON.stringify(response.error));
  assert.equal(response.result.fullPose, "AllFours");
  assert.equal(response.result.upperPose, null, "upper active selection is cleared by Full Pose");
  assert.equal(response.result.lowerPose, null, "lower active selection is cleared by Full Pose");
  assert.equal(response.result.lockEnabled, false);
  assertNoLegacyFields(response.result);
  assert.deepEqual(poseMap(env), { BodyFull: "AllFours" });
  assert.equal(activePose(env).includes("AllFours"), true);
  const fullCalls = env.poseCalls.slice(poseBeforeFull);
  assert.equal(fullCalls.length, 1, "All Fours is one real BodyFull pose, not an invented combination");
  assert.equal(fullCalls[0].poseName, "AllFours");
  assert.equal(fullCalls[0].forceChange, false);
  assert.equal(env.syncCalls.length, syncBeforeFull + 1);
  assert.ok(env.events.indexOf("refresh") >= 0 && env.events.indexOf("refresh") < env.events.indexOf("set:AllFours"));
  assert.ok(env.events.indexOf("sync") > env.events.indexOf("set:AllFours"));
  assert.ok(env.events.indexOf("loadCanvas") > env.events.indexOf("sync"));

  // Leave All Fours by selecting Upper: remembered lower is restored; order lower then upper.
  env.events.length = 0;
  const leaveUpperCallStart = env.poseCalls.length;
  response = await env.set({ upperPose: "OverTheHead", lockEnabled: false }, 3, "op-leave-upper");
  assert.equal(response.status, "ok", JSON.stringify(response.error));
  assert.equal(response.result.fullPose, null);
  assert.equal(response.result.upperPose, "OverTheHead");
  assert.equal(response.result.lowerPose, "Kneel", "remembered lower restored on leaving Full Pose");
  assert.deepEqual(poseMap(env), { BodyUpper: "OverTheHead", BodyLower: "Kneel" });
  const leaveUpperCalls = env.poseCalls.slice(leaveUpperCallStart);
  assert.deepEqual(leaveUpperCalls.map(call => call.poseName), ["Kneel", "OverTheHead"], "leaving Full Pose applies lower then upper");
  assert.equal(leaveUpperCalls.every(call => call.forceChange === false), true);
  assert.equal(env.syncCalls.length, syncBeforeFull + 2, "one sync for leaving All Fours");
  assert.equal(env.events.filter(event => event === "sync").length, 1);

  // Re-enter and leave by selecting Lower: remembered upper is restored.
  response = await env.set({ fullPose: "AllFours", lockEnabled: false }, 4, "op-allfours-2");
  assert.equal(response.status, "ok");
  const leaveLowerCallStart = env.poseCalls.length;
  response = await env.set({ lowerPose: "LegsClosed", lockEnabled: false }, 5, "op-leave-lower");
  assert.equal(response.status, "ok", JSON.stringify(response.error));
  assert.equal(response.result.fullPose, null);
  assert.equal(response.result.upperPose, "OverTheHead");
  assert.equal(response.result.lowerPose, "LegsClosed");
  assert.deepEqual(poseMap(env), { BodyUpper: "OverTheHead", BodyLower: "LegsClosed" });
  assert.deepEqual(env.poseCalls.slice(leaveLowerCallStart).map(call => call.poseName), ["LegsClosed", "OverTheHead"]);

  // Remembered preference unavailable: leave fails honestly and preserves All Fours.
  // Entering All Fours from OverTheHead + LegsClosed remembers LegsClosed as the lower preference.
  response = await env.set({ fullPose: "AllFours", lockEnabled: false }, 6, "op-allfours-3");
  assert.equal(response.status, "ok");
  env.game.unavailablePoses.add("LegsClosed");
  const syncBeforeFailedLeave = env.syncCalls.length;
  response = await env.set({ upperPose: "BackCuffs", lockEnabled: false }, 7, "op-leave-unavailable");
  assert.equal(response.status, "error");
  assert.match(JSON.stringify(response.error), /unavailable/i);
  assert.deepEqual(poseMap(env), { BodyFull: "AllFours" }, "failed leave keeps the valid Full Pose");
  assert.equal(env.syncCalls.length, syncBeforeFailedLeave, "failed leave sends no sync");
  let state = await env.get();
  assert.equal(state.result.fullPose, "AllFours");
  assert.equal(state.result.upperPose, null);
  assert.equal(state.result.lowerPose, null);
  env.game.unavailablePoses.delete("LegsClosed");

  // Full Pose combined with individual pose is rejected.
  const invalid = await env.set({ fullPose: "AllFours", upperPose: "Yoked", lockEnabled: false }, 8, "op-invalid-mix");
  assert.equal(invalid.status, "error");
  assert.deepEqual(poseMap(env), { BodyFull: "AllFours" });

  // Unsupported/wrong-category Full Pose, missing AllowedActivePose and unavailable category fail honestly.
  const badFull = await env.set({ fullPose: "Hogtied", lockEnabled: false }, 9, "op-hogtied");
  assert.equal(badFull.status, "error");
  assert.deepEqual(poseMap(env), { BodyFull: "AllFours" });
  const badUpper = await env.set({ upperPose: "AllFours", lockEnabled: false }, 9, "op-full-as-upper");
  assert.equal(badUpper.status, "error");
  const badLower = await env.set({ lowerPose: "Yoked", lockEnabled: false }, 9, "op-upper-as-lower");
  assert.equal(badLower.status, "error");
  assert.deepEqual(poseMap(env), { BodyFull: "AllFours" });

  const noFull = createEnv({ allowedActivePose: ["BaseUpper", "BaseLower", "Kneel"] });
  const allFours = await noFull.set({ fullPose: "AllFours", lockEnabled: false }, 1, "op-allfours-unavailable");
  assert.equal(allFours.status, "error");
  assert.match(allFours.error.message, /All Fours is unavailable/);
  assert.deepEqual(poseMap(noFull), { BodyUpper: "BaseUpper", BodyLower: "BaseLower" });
  noFull.stop();

  const noFullCategory = createEnv({ unavailableCategories: ["BodyFull"] });
  const categoryRejected = await noFullCategory.set({ fullPose: "AllFours", lockEnabled: false }, 1, "op-full-category");
  assert.equal(categoryRejected.status, "error");
  assert.match(JSON.stringify(categoryRejected.error), /unavailable/i);
  assert.deepEqual(poseMap(noFullCategory), { BodyUpper: "BaseUpper", BodyLower: "BaseLower" });
  noFullCategory.stop();
  env.stop();
});

test("invalid payload, unavailable categories/restraints, room rules, missing APIs and wrong catalogue fail honestly", async () => {
  const env = createEnv();
  let bad = await env.send({
    requestId: "bad-1", command: "positionController.set", controlRevision: 1,
    operationId: "op-bad", payload: { armPosition: "not-an-arm", lockEnabled: false }
  });
  assert.equal(bad.status, "error");
  assert.match(bad.error.message, /Unknown Position Controller field|supported|invalid/i);
  assert.equal(env.poseCalls.length, 0);

  for (const payload of [
    { fullPose: "Hogtied", lockEnabled: false },
    { upperPose: "AllFours", lockEnabled: false },
    { lowerPose: "Yoked", lockEnabled: false },
    { upperPose: "fake", lockEnabled: false },
    { lowerPose: "fake", lockEnabled: false }
  ]) {
    const rejected = await env.send({
      requestId: "bad-" + JSON.stringify(payload), command: "positionController.set",
      controlRevision: 1, operationId: "op-bad-" + JSON.stringify(payload), payload
    });
    assert.equal(rejected.status, "error", JSON.stringify(payload));
    assert.equal(env.poseCalls.length, 0, "invalid payload never reaches the game");
  }

  let setup = await env.set({
    upperPose: "Yoked", lowerPose: "Kneel", fullPose: null, lockEnabled: false
  }, 1, "op-base");
  assert.equal(setup.status, "ok");

  env.game.unavailablePoses.add("BackCuffs");
  let unavailable = await env.set({ upperPose: "BackCuffs", lockEnabled: false }, 2, "op-unavailable");
  assert.equal(unavailable.status, "error");
  assert.match(unavailable.error.message, /unavailable with the Puppet's current restraints/);
  assert.deepEqual(poseMap(env), { BodyUpper: "Yoked", BodyLower: "Kneel" }, "previous pose stays intact");
  let state = await env.get();
  assert.equal(state.result.upperPose, "Yoked");
  assert.equal(state.result.lowerPose, "Kneel");
  env.game.unavailablePoses.clear();

  // Category-level availability must be checked (LSCG PoseCategoryAvailable).
  env.game.unavailableCategories.add("BodyUpper");
  unavailable = await env.set({ upperPose: "OverTheHead", lockEnabled: false }, 3, "op-no-upper-category");
  assert.equal(unavailable.status, "error");
  assert.match(JSON.stringify(unavailable.error), /unavailable|restricted/i);
  assert.deepEqual(poseMap(env), { BodyUpper: "Yoked", BodyLower: "Kneel" });
  env.game.unavailableCategories.clear();

  env.game.unavailableCategories.add("BodyLower");
  unavailable = await env.set({ lowerPose: "LegsClosed", lockEnabled: false }, 4, "op-no-lower-category");
  assert.equal(unavailable.status, "error");
  assert.deepEqual(poseMap(env), { BodyUpper: "Yoked", BodyLower: "Kneel" });
  env.game.unavailableCategories.clear();

  env.player.AllowedActivePoseMapping.BodyUpper = [];
  unavailable = await env.set({ upperPose: "BackBoxTie", lockEnabled: false }, 5, "op-empty-upper-category");
  assert.equal(unavailable.status, "error");
  assert.deepEqual(poseMap(env), { BodyUpper: "Yoked", BodyLower: "Kneel" });
  delete env.player.AllowedActivePoseMapping.BodyUpper;

  env.game.roomBlocked = true;
  const room = await env.set({ lowerPose: "LegsClosed", lockEnabled: false }, 6, "op-room");
  assert.equal(room.status, "error");
  assert.match(room.error.message, /Room rules prevent pose changes/);
  env.game.roomBlocked = false;

  env.game.unaidedStatus = 0;
  const never = await env.set({ upperPose: "OverTheHead", lockEnabled: false }, 7, "op-never");
  assert.equal(never.status, "error");
  assert.match(never.error.message, /does not allow this position/);
  env.game.unaidedStatus = 3;

  const noGame = createEnv({ noGameApi: true });
  const getMissing = await noGame.get();
  assert.equal(getMissing.status, "ok", "get reports honest unavailable capabilities");
  assert.equal(getMissing.result.capabilities.poseApi, false);
  assert.equal(getMissing.result.capabilities.availabilityApi, false);
  assert.equal(getMissing.result.capabilities.ready, false);
  assert.equal(getMissing.result.capabilities.lockEnforcement, false);
  assert.equal(availabilityEntry(getMissing.result, "upper", "Yoked").available, false);
  assert.equal(availabilityEntry(getMissing.result, "lower", "Kneel").available, false);
  assert.equal(availabilityEntry(getMissing.result, "full", "AllFours").available, false);
  const setMissing = await noGame.set({ upperPose: "OverTheHead", lockEnabled: false }, 1, "op-missing");
  assert.equal(setMissing.status, "error");
  assert.match(setMissing.error.message, /pose or category API is unavailable|pose API is unavailable/);
  noGame.stop();

  const noCategory = createEnv({ noCategoryApi: true });
  const noCategoryState = await noCategory.get();
  assert.equal(noCategoryState.status, "ok");
  assert.equal(noCategoryState.result.capabilities.ready, false, "missing PoseCategoryAvailable is not ready");
  const noCategorySet = await noCategory.set({ upperPose: "OverTheHead", lockEnabled: false }, 1, "op-no-category-api");
  assert.equal(noCategorySet.status, "error");
  noCategory.stop();

  const noHooks = createEnv({ noHookApi: true });
  const lockMissing = await noHooks.set({ upperPose: "OverTheHead", lockEnabled: true }, 1, "op-no-hooks");
  assert.equal(lockMissing.status, "error");
  assert.match(lockMissing.error.message, /hook API is unavailable/);
  assert.deepEqual(poseMap(noHooks), { BodyUpper: "BaseUpper", BodyLower: "BaseLower" });
  noHooks.stop();

  const wrongCatalogue = createEnv({
    gameCatalogue: GAME_CATALOGUE.filter(entry => entry.Name !== "Yoked")
  });
  const catalogueReject = await wrongCatalogue.set({ upperPose: "Yoked", lockEnabled: false }, 1, "op-wrong-catalogue");
  assert.equal(catalogueReject.status, "error", "pose missing from the current game catalogue is rejected");
  assert.match(JSON.stringify(catalogueReject.error), /catalogue|unsupported|unavailable/i);
  assert.deepEqual(poseMap(wrongCatalogue), { BodyUpper: "BaseUpper", BodyLower: "BaseLower" });
  wrongCatalogue.stop();
  env.stop();
});

test("invalid sender, untethered, sealed, Dom blocked and wrong-Puppet commands fail closed", async () => {
  const env = createEnv();
  const intruder = await env.send({
    from: "3", requestId: "intrude-1", command: "positionController.set",
    controlRevision: 1, operationId: "op-intrude",
    payload: { upperPose: "OverTheHead", lockEnabled: true }
  });
  assert.equal(intruder, null, "unauthorised sender receives no response and no execution");
  assert.equal(env.poseCalls.length, 0);

  const rel = env.store.getRelationshipRecord();
  rel.parent = null;
  env.store.saveRelationshipRecord(rel);
  const untethered = await env.set({ upperPose: "OverTheHead", lockEnabled: false }, 1, "op-untethered");
  assert.equal(untethered.status, "error");
  assert.match(JSON.stringify(untethered.error), /NOT_TETHERED|verified Puppeteer/);
  assert.equal(env.poseCalls.length, 0);

  const sealedEnv = createEnv();
  const sealedRel = sealedEnv.store.getRelationshipRecord();
  sealedRel.parent = { memberNumber: "2", bondId: "bond:position" };
  sealedRel.seal = true;
  sealedEnv.store.saveRelationshipRecord(sealedRel);
  const sealed = await sealedEnv.set({ upperPose: "OverTheHead", lockEnabled: false }, 1, "op-sealed");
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
  const domBlocked = await domEnv.set({ upperPose: "OverTheHead", lockEnabled: false }, 1, "op-dom");
  assert.equal(domBlocked.status, "error");
  assert.equal(domBlocked.error.code, "DOM_BLOCKED");
  domEnv.stop();

  const wrong = createEnv();
  const wrongRel = wrong.store.getRelationshipRecord();
  wrongRel.parent = { memberNumber: "3", bondId: "bond:other" };
  wrong.store.saveRelationshipRecord(wrongRel);
  const wrongPuppeteer = await wrong.set({ upperPose: "OverTheHead", lockEnabled: false }, 1, "op-wrong");
  assert.equal(wrongPuppeteer.status, "error");
  assert.equal(wrongPuppeteer.error.code, "NOT_TETHERED");
  wrong.stop();
  env.stop();
});

test("Position Lock blocks manual upper, lower and All Fours pathways and releases on clear/reset", async () => {
  const env = createEnv();
  assert.equal(env.countHooks(), 6, "six owned hooks are installed once");
  const locked = await env.set({
    upperPose: "Yoked", lowerPose: "Kneel", fullPose: null, lockEnabled: true
  }, 1, "op-lock");
  assert.equal(locked.status, "ok");
  assert.equal(locked.result.lockState, "active");
  assert.equal(locked.result.lockEnabled, true);
  assert.equal(locked.result.upperPose, "Yoked");
  assert.equal(locked.result.lowerPose, "Kneel");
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
  assert.equal(off.result.upperPose, "Yoked", "unlocking does not change upper pose");
  assert.equal(off.result.lowerPose, "Kneel", "unlocking does not change lower pose");
  assert.deepEqual(poseMap(env), { BodyUpper: "Yoked", BodyLower: "Kneel" });
  let menuAfter = 0;
  env.runHook("DialogSelfMenuMapping.Pose._ClickButton", [{}, env.player, {}], () => { menuAfter += 1; });
  assert.equal(menuAfter, 1, "normal pose selection returns after unlock");

  const enterFull = await env.set({ fullPose: "AllFours", lockEnabled: true }, 3, "op-lock-allfours");
  assert.equal(enterFull.status, "ok", JSON.stringify(enterFull.error));
  assert.equal(enterFull.result.fullPose, "AllFours");
  assert.equal(enterFull.result.upperPose, null);
  assert.equal(enterFull.result.lowerPose, null);
  let manualAllFours = 0;
  env.runHook("ChatRoomToggleKneel", [], () => { manualAllFours += 1; });
  env.runHook("DialogSelfMenuMapping.Pose._ClickButton", [{}, env.player, {}], () => { manualAllFours += 1; });
  assert.equal(manualAllFours, 0, "manual transitions out of locked All Fours are blocked");
  const allFoursState = await env.get();
  assert.equal(allFoursState.result.fullPose, "AllFours");
  assert.equal(allFoursState.result.upperPose, null);
  assert.equal(allFoursState.result.lowerPose, null);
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

test("locked changes are atomic, keep the other category locked and preserve the old lock on failure", async () => {
  const env = createEnv();
  await env.set({
    upperPose: "Yoked", lowerPose: "Kneel", fullPose: null, lockEnabled: true
  }, 1, "op-lock-a");
  const beforeSync = env.syncCalls.length;
  const changedUpper = await env.set({ upperPose: "BackBoxTie", lockEnabled: true }, 2, "op-lock-upper");
  assert.equal(changedUpper.status, "ok", JSON.stringify(changedUpper.error));
  assert.equal(changedUpper.result.upperPose, "BackBoxTie");
  assert.equal(changedUpper.result.lowerPose, "Kneel", "lower lock stays in place when upper changes");
  assert.equal(changedUpper.result.fullPose, null);
  assert.equal(changedUpper.result.lockEnabled, true);
  assert.equal(changedUpper.result.lockState, "active");
  assert.deepEqual(poseMap(env), { BodyUpper: "BackBoxTie", BodyLower: "Kneel" });
  assert.equal(env.syncCalls.length, beforeSync + 1, "one sync after successful locked upper change");
  assert.equal(env.poseCalls[env.poseCalls.length - 1].poseName, "BackBoxTie", "locked upper change applies only upper");

  const changedLower = await env.set({ lowerPose: "LegsClosed", lockEnabled: true }, 3, "op-lock-lower");
  assert.equal(changedLower.status, "ok");
  assert.equal(changedLower.result.upperPose, "BackBoxTie", "upper stays locked when lower changes");
  assert.equal(changedLower.result.lowerPose, "LegsClosed");
  assert.equal(changedLower.result.lockEnabled, true);
  assert.deepEqual(poseMap(env), { BodyUpper: "BackBoxTie", BodyLower: "LegsClosed" });
  assert.equal(env.poseCalls[env.poseCalls.length - 1].poseName, "LegsClosed", "locked lower change applies only lower");

  env.game.refusePoses.add("BackCuffs");
  const failed = await env.set({ upperPose: "BackCuffs", lockEnabled: true }, 4, "op-lock-fail");
  assert.equal(failed.status, "error");
  assert.match(failed.error.message, /did not accept this position/);
  assert.deepEqual(poseMap(env), { BodyUpper: "BackBoxTie", BodyLower: "LegsClosed" }, "previous pose restored");
  const current = await env.get();
  assert.equal(current.result.lockEnabled, true, "previous valid lock stays enabled");
  assert.equal(current.result.lockState, "active");
  assert.equal(current.result.upperPose, "BackBoxTie");
  assert.equal(current.result.lowerPose, "LegsClosed");
  let stillBlocked = 0;
  env.runHook("DialogSelfMenuMapping.Pose._ClickButton", [{}, env.player, {}], () => { stillBlocked += 1; });
  assert.equal(stillBlocked, 0, "lock stays enforced after failed change");

  // Enter and leave All Fours while locked through authorised commands.
  env.game.refusePoses.clear();
  const enter = await env.set({ fullPose: "AllFours", lockEnabled: true }, 5, "op-lock-enter-full");
  assert.equal(enter.status, "ok");
  assert.equal(enter.result.fullPose, "AllFours");
  assert.equal(enter.result.upperPose, null);
  assert.equal(enter.result.lowerPose, null);
  assert.equal(enter.result.lockEnabled, true);
  assert.equal(enter.result.lockState, "active");
  assert.deepEqual(poseMap(env), { BodyFull: "AllFours" });
  const leave = await env.set({ lowerPose: "Kneel", lockEnabled: true }, 6, "op-lock-leave-full");
  assert.equal(leave.status, "ok", JSON.stringify(leave.error));
  assert.equal(leave.result.fullPose, null);
  assert.equal(leave.result.upperPose, "BackBoxTie", "remembered upper restored on leaving All Fours while locked");
  assert.equal(leave.result.lowerPose, "Kneel");
  assert.equal(leave.result.lockEnabled, true);
  assert.equal(leave.result.lockState, "active");
  assert.deepEqual(poseMap(env), { BodyUpper: "BackBoxTie", BodyLower: "Kneel" });

  // Unlock while temporarily unavailable still works without moving the pose.
  env.game.unavailablePoses.add("Kneel");
  const unlockUnavailable = await env.set({ lockEnabled: false }, 7, "op-unlock-unavailable");
  assert.equal(unlockUnavailable.status, "ok");
  assert.equal(unlockUnavailable.result.lockEnabled, false);
  assert.equal(unlockUnavailable.result.upperPose, "BackBoxTie");
  assert.equal(unlockUnavailable.result.lowerPose, "Kneel");
  env.game.unavailablePoses.clear();
  env.stop();
});

test("game-driven pose changes are reconciled safely, and unavailable locked poses are reported honestly", async () => {
  const env = createEnv();
  await env.set({
    upperPose: "Yoked", lowerPose: "Kneel", fullPose: null, lockEnabled: true
  }, 1, "op-lock");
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
  assert.equal(unavailable.result.upperPose, "Yoked");
  assert.equal(unavailable.result.lowerPose, "Kneel");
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

  // Locked Full Pose reconciliation restores All Fours after a game-driven individual mapping.
  const fullSync = await env.set({ fullPose: "AllFours", lockEnabled: true }, 2, "op-full-lock");
  assert.equal(fullSync.status, "ok", JSON.stringify(fullSync.error));
  env.player.ActivePoseMapping = { BodyUpper: "BaseUpper", BodyLower: "BaseLower" };
  env.player.PoseMapping = { BodyUpper: "BaseUpper", BodyLower: "BaseLower" };
  env.window.CharacterRefresh(env.player, false, false);
  assert.deepEqual(poseMap(env), { BodyFull: "AllFours" }, "locked Full Pose is reconciled without loops");
  const fullState = await env.get();
  assert.equal(fullState.result.fullPose, "AllFours");
  assert.equal(fullState.result.lockState, "active");
  env.stop();
});

test("reload/reconnect restores only valid enabled locks, never replays unlocked selections and migrates legacy payloads", async () => {
  const lockedEnv = createEnv();
  await lockedEnv.set({
    upperPose: "Yoked", lowerPose: "Kneel", fullPose: null, lockEnabled: true
  }, 1, "op-lock");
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
  assert.equal(restoredGet.result.fullPose, null);
  assert.equal(restoredGet.result.upperPose, "Yoked");
  assert.equal(restoredGet.result.lowerPose, "Kneel");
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
  await unlockedEnv.set({
    upperPose: "OverTheHead", lowerPose: "BaseLower", fullPose: null, lockEnabled: false
  }, 1, "op-once");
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

  // Legacy 25-position stored records migrate to canonical pose-name state on restore.
  const legacySnapshot = plain(lockedSnapshot);
  const stored = legacySnapshot.controls["2"]["position-controller"];
  stored.payload = { positionId: "kneel-yoked", lockEnabled: true };
  const legacyRestart = createEnv({ initial: legacySnapshot, skipRelationship: true });
  await legacyRestart.puppet.restorePersistedCommands();
  assert.deepEqual(poseMap(legacyRestart), { BodyUpper: "Yoked", BodyLower: "Kneel" },
    "legacy kneel-yoked locked record restores as Yoked + Kneel");
  const legacyState = await legacyRestart.get();
  assert.equal(legacyState.result.fullPose, null);
  assert.equal(legacyState.result.upperPose, "Yoked");
  assert.equal(legacyState.result.lowerPose, "Kneel");
  assert.equal(legacyState.result.lockEnabled, true);
  legacyRestart.stop();

  // Previous compact state migrates too.
  const oldCompactSnapshot = plain(lockedSnapshot);
  oldCompactSnapshot.controls["2"]["position-controller"].payload = {
    mode: "individual", armPosition: "yoked", legPosition: "kneel",
    lastArmPosition: "back", lastLegPosition: "closed", lockEnabled: true
  };
  const oldCompactRestart = createEnv({ initial: oldCompactSnapshot, skipRelationship: true });
  await oldCompactRestart.puppet.restorePersistedCommands();
  assert.deepEqual(poseMap(oldCompactRestart), { BodyUpper: "Yoked", BodyLower: "Kneel" });
  const oldCompactState = await oldCompactRestart.get();
  assert.equal(oldCompactState.result.upperPose, "Yoked");
  assert.equal(oldCompactState.result.lowerPose, "Kneel");
  assert.equal(oldCompactState.result.fullPose, null);
  assert.equal(oldCompactState.result.lockEnabled, true);
  oldCompactRestart.stop();

  // Legacy All Fours locked record migrates to the real BodyFull value.
  const legacyFullSnapshot = plain(lockedSnapshot);
  legacyFullSnapshot.controls["2"]["position-controller"].payload = { mode: "allfours", lockEnabled: true };
  const legacyFullRestart = createEnv({ initial: legacyFullSnapshot, skipRelationship: true });
  await legacyFullRestart.puppet.restorePersistedCommands();
  assert.deepEqual(poseMap(legacyFullRestart), { BodyFull: "AllFours" });
  const legacyFullState = await legacyFullRestart.get();
  assert.equal(legacyFullState.result.fullPose, "AllFours");
  assert.equal(legacyFullState.result.upperPose, null);
  assert.equal(legacyFullState.result.lowerPose, null);
  assert.equal(legacyFullState.result.lockEnabled, true);
  legacyFullRestart.stop();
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

test("snapshot reports honest category capabilities and per-pose availability for the UI", async () => {
  const env = createEnv();
  const state = await env.get();
  assert.equal(state.status, "ok");
  assert.equal(state.result.controlId, "position-controller");
  assert.equal(state.result.fullPose, null);
  assert.equal(state.result.upperPose, "BaseUpper");
  assert.equal(state.result.lowerPose, "BaseLower");
  assert.equal(state.result.lastUpperPose, "BaseUpper");
  assert.equal(state.result.lastLowerPose, "BaseLower");
  assert.equal(state.result.lockEnabled, false);
  assert.equal(state.result.locked, false);
  assert.equal(state.result.lockState, "disabled");
  assertNoLegacyFields(state.result);
  assert.equal(state.result.capabilities.poseApi, true);
  assert.equal(state.result.capabilities.availabilityApi, true);
  assert.equal(state.result.capabilities.syncApi, true);
  assert.equal(state.result.capabilities.lockEnforcement, true);
  assert.equal(state.result.capabilities.ready, true);
  assert.deepEqual(Object.keys(state.result.availability.upper), UPPER_POSES);
  assert.deepEqual(Object.keys(state.result.availability.lower), LOWER_POSES);
  assert.equal(availabilityEntry(state.result, "upper", "BaseUpper").available, true);
  assert.equal(availabilityEntry(state.result, "lower", "BaseLower").available, true);
  assert.equal(availabilityEntry(state.result, "full", "AllFours").available, true);
  assert.equal(state.result.availability.categories.BodyUpper.available, true);
  assert.equal(state.result.availability.categories.BodyLower.available, true);
  assert.equal(state.result.availability.categories.BodyFull.available, true);

  env.game.unavailablePoses.add("OverTheHead");
  const limited = await env.get();
  assert.equal(availabilityEntry(limited.result, "upper", "OverTheHead").available, false);
  assert.ok(availabilityEntry(limited.result, "upper", "OverTheHead").message.length > 0);
  assert.equal(availabilityEntry(limited.result, "upper", "BaseUpper").available, true);
  assert.equal(availabilityEntry(limited.result, "lower", "BaseLower").available, true);
  env.game.unavailablePoses.clear();

  env.game.unavailableCategories.add("BodyUpper");
  const categoryLimited = await env.get();
  assert.equal(categoryLimited.result.availability.categories.BodyUpper.available, false);
  assert.equal(availabilityEntry(categoryLimited.result, "upper", "Yoked").available, false);
  assert.equal(availabilityEntry(categoryLimited.result, "lower", "BaseLower").available, true);
  env.game.unavailableCategories.clear();

  const noFull = createEnv({ allowedActivePose: ["BaseUpper", "BaseLower"] });
  const noFullState = await noFull.get();
  assert.equal(availabilityEntry(noFullState.result, "full", "AllFours").available, false);
  assert.match(availabilityEntry(noFullState.result, "full", "AllFours").message, /All Fours is unavailable/);
  noFull.stop();
  env.stop();
});

test("already active combination, duplicate operation and stale revision do not double apply", async () => {
  const env = createEnv();
  const first = await env.set({
    upperPose: "Yoked", lowerPose: "BaseLower", fullPose: null, lockEnabled: false
  }, 1, "op-one");
  assert.equal(first.status, "ok");
  const yokedCalls = () => env.poseCalls.filter(call => call.poseName === "Yoked").length;
  assert.equal(yokedCalls(), 1);
  const syncCount = env.syncCalls.length;

  const duplicate = await env.send({
    requestId: "set-req-duplicate", command: "positionController.set",
    controlRevision: 1, operationId: "op-one",
    payload: { upperPose: "Yoked", lowerPose: "BaseLower", fullPose: null, lockEnabled: false }
  });
  assert.equal(duplicate.status, "ok");
  assert.equal(duplicate.duplicate, true, "same revision and operation is idempotent");
  assert.equal(env.syncCalls.length, syncCount, "duplicate must not sync again");
  assert.equal(yokedCalls(), 1);

  const stale = await env.set({ upperPose: "BackBoxTie", lockEnabled: false }, 0, "op-stale");
  assert.equal(stale.status, "error");
  assert.match(JSON.stringify(stale.error), /revision|older|EXECUTION/i);
  assert.deepEqual(poseMap(env), { BodyUpper: "Yoked", BodyLower: "BaseLower" });

  const already = await env.set({
    upperPose: "Yoked", lowerPose: "BaseLower", fullPose: null, lockEnabled: false
  }, 2, "op-already");
  assert.equal(already.status, "ok");
  assert.equal(already.result.upperPose, "Yoked");
  assert.equal(already.result.lowerPose, "BaseLower");
  assert.equal(already.result.fullPose, null);
  assert.equal(yokedCalls(), 1, "already active pose is not reapplied");
  assert.equal(env.syncCalls.length, syncCount, "already active pose sends no duplicate sync");
  env.stop();
});

test("native Safeword revert releases Position Lock and is not undone by reconciliation", async () => {
  const env = createEnv();
  const locked = await env.set({
    upperPose: "Yoked", lowerPose: "Kneel", fullPose: null, lockEnabled: true
  }, 1, "op-lock-safeword");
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
  const locked = await env.set({
    upperPose: "Yoked", lowerPose: "Kneel", fullPose: null, lockEnabled: true
  }, 1, "op-lock-safeword-persist-fail");
  assert.equal(locked.status, "ok");
  assert.ok(env.controlRecord() && env.controlRecord().enabled === true);
  env.setPersistFailure(true);
  env.player.ActivePoseMapping = { BodyUpper: "Yoked", BodyLower: "Kneel" };
  env.player.PoseMapping = { BodyUpper: "Yoked", BodyLower: "Kneel" };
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

test("persistence failure rolls back unlocked and locked canonical position changes honestly", async () => {
  const env = createEnv();
  env.setPersistFailure(true);
  const unlockedFail = await env.set({ upperPose: "OverTheHead", lockEnabled: false }, 1, "op-persist-unlocked");
  assert.equal(unlockedFail.status, "error");
  assert.equal(unlockedFail.error.code, "PERSISTENCE_FAILED");
  assert.deepEqual(poseMap(env), { BodyUpper: "BaseUpper", BodyLower: "BaseLower" },
    "failed unlocked persistence restores previous pose");
  let state = await env.get();
  assert.equal(state.result.fullPose, null);
  assert.equal(state.result.upperPose, "BaseUpper");
  assert.equal(state.result.lowerPose, "BaseLower");
  assert.equal(state.result.lockEnabled, false);

  env.setPersistFailure(false);
  const locked = await env.set({ upperPose: "Yoked", lockEnabled: true }, 1, "op-lock-persist");
  assert.equal(locked.status, "ok", JSON.stringify(locked));
  assert.equal(locked.result.lockState, "active");
  assert.equal(locked.result.upperPose, "Yoked");
  assert.equal(locked.result.lowerPose, "BaseLower");

  env.setPersistFailure(true);
  const lockedFail = await env.set({ upperPose: "BackBoxTie", lockEnabled: true }, 2, "op-lock-persist-fail");
  assert.equal(lockedFail.status, "error");
  assert.equal(lockedFail.error.code, "PERSISTENCE_FAILED");
  assert.deepEqual(poseMap(env), { BodyUpper: "Yoked", BodyLower: "BaseLower" },
    "failed locked persistence restores prior locked pose");
  state = await env.get();
  assert.equal(state.result.lockEnabled, true);
  assert.equal(state.result.lockState, "active");
  assert.equal(state.result.fullPose, null);
  assert.equal(state.result.upperPose, "Yoked");
  assert.equal(state.result.lowerPose, "BaseLower");

  env.setPersistFailure(false);
  env.stop();
});
