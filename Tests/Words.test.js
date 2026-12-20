"use strict";

// Integration tests for the real Words executor, Sedate lock integration and
// account runtime startup order.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const sources = {
  layers: fs.readFileSync(path.join(root, "Core/Layers.js"), "utf8"),
  compat: fs.readFileSync(path.join(root, "Core/Compatibility.js"), "utf8"),
  controlState: fs.readFileSync(path.join(root, "Core/Control-State.js"), "utf8"),
  storage: fs.readFileSync(path.join(root, "Core/Storage.js"), "utf8"),
  puppetCore: fs.readFileSync(path.join(root, "Core/Puppet-Core.js"), "utf8"),
  features: fs.readFileSync(path.join(root, "Core/Puppet-Features.js"), "utf8"),
  sedate: fs.readFileSync(path.join(root, "Features/Executors/Sedate.js"), "utf8"),
  words: fs.readFileSync(path.join(root, "Features/Executors/Words.js"), "utf8")
};

function plain(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

async function flush() {
  for (let i = 0; i < 12; i += 1) await new Promise(resolve => setImmediate(resolve));
}

function createEnv() {
  const ownId = "1";
  const puppeteerId = "2";
  const hooks = new Map();
  let nextHookId = 0;
  const logs = [];
  const logger = {
    info: (...args) => logs.push({ level: "info", text: args.join(" ") }),
    warn: (...args) => logs.push({ level: "warn", text: args.join(" ") }),
    error: (...args) => logs.push({ level: "error", text: args.join(" ") })
  };
  const modApi = {
    hookFunction(name, priority, callback) {
      const id = ++nextHookId;
      const list = hooks.get(name) || [];
      list.push({ id, priority, callback });
      hooks.set(name, list);
      return () => {
        hooks.set(name, (hooks.get(name) || []).filter(item => item.id !== id));
      };
    }
  };
  const inputChat = { value: "", maxLength: 2500 };
  const player = {
    MemberNumber: Number(ownId),
    Name: "Puppet",
    Nickname: "Puppet",
    ExtensionSettings: {}
  };
  const window = {
    console: logger,
    Intl,
    Player: player,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    ServerPlayerExtensionSettingsSync() {},
    ServerSend() {},
    document: {
      getElementById(id) { return id === "InputChat" ? inputChat : null; },
      createElement() { return { style: {}, setAttribute() {}, remove() {} }; },
      body: { appendChild() {} }
    },
    DialogMenuMapping: {
      items: {
        clickStatusCallbacks: {},
        _ClickButton() {},
        eventListeners: { _ClickDisabledButton() {} }
      }
    },
    ChatRoomCharacter: [{ MemberNumber: Number(ownId), Name: "Puppet" }],
    PuppetClientModSDK: { api: modApi },
    CharacterNickname: () => "Puppet",
    queueMicrotask
  };
  window.window = window;
  const context = vm.createContext({
    window, console: logger, Date, Math, setTimeout, clearTimeout, Intl, queueMicrotask
  });

  for (const [name, filename] of [
    ["layers", "Core/Layers.js"],
    ["compat", "Core/Compatibility.js"],
    ["controlState", "Core/Control-State.js"],
    ["storage", "Core/Storage.js"],
    ["puppetCore", "Core/Puppet-Core.js"],
    ["features", "Core/Puppet-Features.js"],
    ["sedate", "Features/Executors/Sedate.js"],
    ["words", "Features/Executors/Words.js"]
  ]) {
    vm.runInContext(sources[name], context, { filename });
  }

  const store = window.PuppetClientStorage.create(ownId);
  window.PuppetClientAccountStore = store;
  const rel = store.getRelationshipRecord();
  rel.parent = { memberNumber: puppeteerId, bondId: "bond:words" };
  store.saveRelationshipRecord(rel);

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

  // Simulate the game submitting chat through the real Sedate/chat hook chain.
  function submitChat(text) {
    inputChat.value = text;
    let submitted = false;
    const result = runHook("ChatRoomSendChat", [], () => {
      submitted = true;
      inputChat.value = "";
      return true;
    });
    return { blocked: result === true && !submitted, submitted };
  }

  return {
    window, player, store, puppet, sent, installed, hooks, logs, inputChat,
    submitChat,
    async send(fields) {
      assert.ok(handler, "transport subscriber must be attached");
      const before = sent.length;
      handler({
        protocol: "PUPPET/1", version: 1, kind: "command",
        from: puppeteerId, to: ownId, feature: "words", sentAt: Date.now(),
        ...fields
      });
      await flush();
      return sent.slice(before).find(packet => packet.kind === "response") ||
        sent[sent.length - 1];
    },
    stop() {
      window.PuppetClientPuppetFeatures.stop();
      puppet.stop();
    }
  };
}

test("Words installs, registers, counts chat, locks and clears through the real executor", async () => {
  const env = createEnv();
  assert.equal(env.installed.find(item => item.id === "words").installed, true,
    JSON.stringify(env.installed));
  assert.equal(env.installed.find(item => item.id === "sedate").installed, true);
  assert.ok(env.window.PuppetClientWordsCounter);
  assert.ok(env.puppet.getCommands().includes("words.set"));
  assert.ok(env.puppet.getCommands().includes("words.clear"));

  const set = await env.send({
    requestId: "req-1",
    command: "words.set",
    controlRevision: 1,
    operationId: "op-1",
    payload: { limit: 3 }
  });
  assert.equal(set.status, "ok", JSON.stringify(set.error));
  assert.equal(set.result.enabled, true);
  assert.equal(set.result.remaining, 3);

  assert.equal(env.submitChat("one two").submitted, true);

  // Remaining is 1 now; the next word exhausts the allowance and locks chat.
  assert.equal(env.submitChat("three").submitted, true);
  const locked = env.submitChat("four");
  assert.equal(locked.blocked, true, "Sedate block hook stops chat after exhaustion");
  assert.equal(env.window.PuppetClientSedateIntegration.isCommunicationBlocked(), true);

  const clear = await env.send({
    requestId: "req-2",
    command: "words.clear",
    controlRevision: 2,
    operationId: "op-2",
    payload: {}
  });
  assert.equal(clear.status, "ok", JSON.stringify(clear.error));
  assert.equal(env.window.PuppetClientSedateIntegration.isCommunicationBlocked(), false);
  assert.equal(env.submitChat("allowed again").submitted, true);

  // Cleanup removes commands, hooks, counter and the Sedate integration.
  env.stop();
  assert.equal(env.window.PuppetClientWordsCounter, undefined);
  assert.equal(env.window.PuppetClientSedateIntegration, undefined);
  assert.equal(env.puppet.getCommands().includes("words.set"), false);
  assert.equal(env.puppet.getCommands().includes("words.clear"), false);
  assert.equal([...env.hooks.values()].reduce((sum, list) => sum + list.length, 0), 0);
});

test("Words reinstalls without duplicate commands or hooks", async () => {
  const env = createEnv();
  const commandCount = env.puppet.getCommands().length;
  const hookCount = [...env.hooks.values()].reduce((sum, list) => sum + list.length, 0);

  const cached = await env.send({
    requestId: "req-cache", command: "words.set", controlRevision: 1,
    operationId: "op-cache", payload: { limit: 5 }
  });
  assert.equal(cached.status, "ok");

  const again = env.window.PuppetClientPuppetFeatures.compose(env.puppet);
  assert.equal(again.every(item => item.installed), true);
  assert.equal(env.puppet.getCommands().length, commandCount);
  assert.equal([...env.hooks.values()].reduce((sum, list) => sum + list.length, 0), hookCount);
  env.stop();
});
