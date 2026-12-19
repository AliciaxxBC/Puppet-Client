"use strict";

// Integration test through the real Puppet runtime, Storage, Control-State and
// the real Sedate executor. Speech is checked by invoking the installed
// ChatRoomSendChat hook rather than inspecting a UI toggle.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const sources = {
  controlState: fs.readFileSync(path.join(root, "Core/Control-State.js"), "utf8"),
  storage: fs.readFileSync(path.join(root, "Core/Storage.js"), "utf8"),
  features: fs.readFileSync(path.join(root, "Core/Puppet-Features.js"), "utf8"),
  puppetCore: fs.readFileSync(path.join(root, "Core/Puppet-Core.js"), "utf8"),
  sedate: fs.readFileSync(path.join(root, "Features/Executors/Sedate.js"), "utf8")
};

function plain(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

async function flush() {
  for (let i = 0; i < 12; i += 1) await new Promise(resolve => setImmediate(resolve));
}

function createEnv(options = {}) {
  const ownId = String(options.ownId || "1");
  const puppeteerId = String(options.puppeteerId || "2");
  const player = { MemberNumber: Number(ownId), Name: "Sub", ExtensionSettings: {} };
  if (options.initial !== undefined) {
    player.ExtensionSettings.PuppetClient = plain(options.initial);
  }

  const hooks = new Map();
  const modApi = {
    hookFunction(name, priority, callback) {
      const list = hooks.get(name) || [];
      list.push({ priority, callback });
      hooks.set(name, list);
      return () => {
        const current = hooks.get(name) || [];
        const index = current.findIndex(item => item.callback === callback);
        if (index >= 0) current.splice(index, 1);
      };
    }
  };

  const window = {
    console,
    Player: player,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    ServerPlayerExtensionSettingsSync() {},
    serverSendCalls: [],
    ServerSend(name, payload) { window.serverSendCalls.push({ name, payload }); },
    PuppetClientAccountStore: null,
    PuppetClientPuppet: null,
    PuppetClientPuppetCore: null,
    PuppetClientPuppetFeatures: null,
    PuppetClientSedateIntegration: null,
    PuppetClientModSDK: { api: modApi },
    DialogMenuMapping: { items: { clickStatusCallbacks: {} } },
    DialogMenuButton: [],
    InventoryGet: () => null,
    CharacterNickname: () => "Sub"
  };

  const context = vm.createContext({ window, console, Date, Math, setTimeout, clearTimeout });
  for (const [name, filename] of [
    ["controlState", "Core/Control-State.js"],
    ["storage", "Core/Storage.js"],
    ["features", "Core/Puppet-Features.js"],
    ["puppetCore", "Core/Puppet-Core.js"],
    ["sedate", "Features/Executors/Sedate.js"]
  ]) {
    vm.runInContext(sources[name], context, { filename });
  }

  const store = window.PuppetClientStorage.create(ownId);
  window.PuppetClientAccountStore = store;
  const existing = player.ExtensionSettings.PuppetClient;
  if (!options.skipRelationship &&
      !(existing && existing.relationship && existing.relationship.parent)) {
    const rel = store.getRelationshipRecord();
    rel.parent = { memberNumber: puppeteerId, bondId: "bond:speech" };
    store.saveRelationshipRecord(rel);
  }

  let handler = null;
  const sent = [];
  const transport = {
    subscribe(fn) { handler = fn; return () => { if (handler === fn) handler = null; }; },
    send(packet) { sent.push(plain(packet)); return true; }
  };
  const puppet = window.PuppetClientPuppetCore.create({
    id: ownId,
    authorizePuppeteer: id => String(id) === puppeteerId
  });
  window.PuppetClientPuppet = puppet;
  puppet.attachTransport(transport);
  const installed = window.PuppetClientPuppetFeatures.compose(puppet);

  function runHook(name, args = [], fallback = () => false) {
    const list = (hooks.get(name) || []).slice().sort((a, b) => b.priority - a.priority);
    let next = fallback;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const callback = list[i].callback;
      const previous = next;
      next = currentArgs => callback(currentArgs, previous);
    }
    return next(args);
  }

  return {
    window, player, store, puppet, sent, installed,
    hooks,
    speechBlocked() {
      return runHook("ChatRoomSendChat", [], () => false) === true;
    },
    async send(fields) {
      assert.ok(handler, "transport subscriber must be attached");
      const before = sent.length;
      handler({
        protocol: "PUPPET/1", version: 1, kind: "command",
        from: puppeteerId, to: ownId, feature: "sedate", sentAt: Date.now(),
        ...fields
      });
      await flush();
      const response = sent.slice(before).find(packet => packet.kind === "response");
      assert.ok(response, "a response packet must be sent");
      return response;
    },
    snapshot: () => plain(player.ExtensionSettings.PuppetClient),
    stop() {
      window.PuppetClientPuppetFeatures.stop();
      puppet.stop();
    }
  };
}

const SPEAK_BLOCKED = { blockSelfEscape: false, blockTyingOthers: false, blockCommunication: true };
const SPEAK_ALLOWED = { blockSelfEscape: false, blockTyingOthers: false, blockCommunication: false };

test("the real Sedate executor blocks speech, persists it, restores it after restart, and removes the block when disabled", async () => {
  const env = createEnv();
  assert.equal(env.installed.find(item => item.id === "sedate")?.installed, true);
  assert.equal(env.speechBlocked(), false, "speech starts allowed");

  const setReply = await env.send({
    requestId: "speech-1", command: "sedate.set", payload: SPEAK_BLOCKED,
    controlRevision: 1, operationId: "op-speech-1"
  });
  assert.equal(setReply.status, "ok", JSON.stringify(setReply.error));
  assert.equal(env.speechBlocked(), true, "the installed chat hook actually blocks sending");
  assert.equal(env.window.serverSendCalls.some(call => call.name === "ChatRoomChat"), true,
    "the blocked action sends the game feedback action");
  const saved = env.store.getImposedControl("2", "sedate");
  assert.equal(saved.enabled, true);
  assert.equal(saved.applied, true);
  assert.equal(saved.status, "active");
  assert.equal(saved.revision, 1);
  assert.equal(saved.payload.blockCommunication, true);
  env.stop();
  assert.equal([...env.hooks.values()].reduce((sum, list) => sum + list.length, 0), 0,
    "disabling/stopping the runtime removes all of its hooks");

  // Browser closed/reopened (or addon disabled/enabled): a fresh runtime starts
  // with no in-memory enforcement, then restores from account settings.
  const restarted = createEnv({ initial: env.snapshot(), skipRelationship: true });
  assert.equal(restarted.speechBlocked(), false, "no code can enforce before startup restore");
  const restored = await restarted.puppet.restorePersistedCommands();
  assert.deepEqual(plain(restored), ["sedate"]);
  assert.equal(restarted.speechBlocked(), true, "speech is blocked again after restore");
  assert.equal(restarted.store.getImposedControl("2", "sedate").applied, true);
  restarted.stop();

  // A refresh with only saved data also restores. Disabling persists a newer
  // revision and genuinely stops blocking speech.
  const refreshed = createEnv({ initial: env.snapshot(), skipRelationship: true });
  await refreshed.puppet.restorePersistedCommands();
  assert.equal(refreshed.speechBlocked(), true);
  const clearReply = await refreshed.send({
    requestId: "speech-2", command: "sedate.set", payload: SPEAK_ALLOWED,
    controlRevision: 2, operationId: "op-speech-2"
  });
  assert.equal(clearReply.status, "ok", JSON.stringify(clearReply.error));
  assert.equal(refreshed.speechBlocked(), false, "the real speech hook is released");
  const disabled = refreshed.store.getImposedControl("2", "sedate");
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.status, "disabled");
  assert.equal(disabled.revision, 2);
  const disabledSnapshot = refreshed.snapshot();
  refreshed.stop();

  const afterDisable = createEnv({ initial: disabledSnapshot, skipRelationship: true });
  const restoredAfter = await afterDisable.puppet.restorePersistedCommands();
  assert.deepEqual(plain(restoredAfter), [], "a disabled control is not re-applied");
  assert.equal(afterDisable.speechBlocked(), false);
  afterDisable.stop();
});
