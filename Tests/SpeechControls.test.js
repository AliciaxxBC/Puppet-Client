"use strict";

// Integration tests for the real Speech Controls executor through the real
// Puppet runtime, Storage, Control-State and Mod SDK hook chain.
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
  rules: fs.readFileSync(path.join(root, "Features/Speech-Rules.js"), "utf8"),
  speech: fs.readFileSync(path.join(root, "Features/Executors/Speech-Controls.js"), "utf8")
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
  const player = { MemberNumber: Number(ownId), Name: "Sub", Nickname: "Sub", ExtensionSettings: {} };
  if (options.initial !== undefined) {
    player.ExtensionSettings.PuppetClient = plain(options.initial);
  }
  const inputChat = { value: "", maxLength: 2500 };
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
    Intl,
    Player: player,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    ServerPlayerExtensionSettingsSync() {},
    serverSendCalls: [],
    sentChats: [],
    ServerSend(name, payload) {
      window.serverSendCalls.push({ name, payload: plain(payload) });
      if (name === "ChatRoomChat" && payload && payload.Type === "Chat") {
        window.sentChats.push(payload.Content);
      }
    },
    document: {
      getElementById(id) { return id === "InputChat" ? inputChat : null; },
      createElement() { return { style: {}, setAttribute() {}, remove() {} }; },
      body: { appendChild() {} }
    },
    ChatRoomCharacter: [{ MemberNumber: Number(ownId), Name: "Sub" }],
    PuppetClientAccountStore: null,
    PuppetClientPuppet: null,
    PuppetClientPuppetCore: null,
    PuppetClientPuppetFeatures: null,
    PuppetClientControls: null,
    PuppetClientSedateIntegration: null,
    PuppetClientModSDK: { api: modApi },
    CharacterNickname: () => "Sub",
    queueMicrotask
  };
  const context = vm.createContext({
    window, console, Date, Math, setTimeout, clearTimeout, Intl, queueMicrotask
  });
  for (const [name, filename] of [
    ["controlState", "Core/Control-State.js"],
    ["storage", "Core/Storage.js"],
    ["features", "Core/Puppet-Features.js"],
    ["puppetCore", "Core/Puppet-Core.js"],
    ["rules", "Features/Speech-Rules.js"],
    ["speech", "Features/Executors/Speech-Controls.js"]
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

  // Simulate the game submitting the chat input.
  function submitChat(text) {
    inputChat.value = text;
    let submitted = null;
    const result = runHook("ChatRoomSendChat", [], () => {
      submitted = inputChat.value;
      inputChat.value = "";
      return true;
    });
    return { blocked: result === true && submitted === null, submitted, inputAfter: inputChat.value, result };
  }

  return {
    window, player, store, puppet, sent, installed, hooks, inputChat,
    submitChat,
    async send(fields) {
      assert.ok(handler, "transport subscriber must be attached");
      const before = sent.length;
      handler({
        protocol: "PUPPET/1", version: 1, kind: "command",
        from: puppeteerId, to: ownId, feature: "speech-controls", sentAt: Date.now(),
        ...fields
      });
      await flush();
      return sent.slice(before).find(packet => packet.kind === "response") ||
        sent[sent.length - 1];
    },
    snapshot: () => plain(player.ExtensionSettings.PuppetClient),
    stop() {
      window.PuppetClientPuppetFeatures.stop();
      puppet.stop();
    }
  };
}

async function setConfig(env, payload, revision = 1, operationId = "op-" + revision) {
  const reply = await env.send({
    requestId: "req-" + revision,
    command: "speech-controls.set",
    payload,
    controlRevision: revision,
    operationId
  });
  return reply;
}

function baseConfig(overrides = {}) {
  return {
    blockedWords: [],
    replacements: [],
    shouting: { enabled: false, threshold: 60 },
    maxWords: { enabled: false, value: 10 },
    minWords: { enabled: false, value: 1 },
    maxCharsPerWord: { enabled: false, value: 12 },
    ...overrides
  };
}

test("Speech Controls replacement examples use the neutral word:replacementword format", () => {
  const controlSource = fs.readFileSync(path.join(root, "Features/Controls/Speech-Controls.js"), "utf8");
  assert.equal(controlSource.includes("hate:like"), false, "visible examples must not suggest a specific replacement");
  assert.match(controlSource, /Use the format word:replacementword\./);
  assert.match(controlSource, /replaceInput\.placeholder = "word:replacementword";/);
  assert.match(controlSource, /Add an entry using word:replacementword\./);
  assert.match(controlSource, /toInput\.placeholder = "replacementword";/);
});

test("blocked words block chat, keep the draft, send room feedback once, and persist", async () => {
  const env = createEnv();
  assert.equal(env.installed.find(item => item.id === "speech-controls")?.installed, true);
  const reply = await setConfig(env, baseConfig({ blockedWords: ["forbidden"] }), 1, "op-block");
  assert.equal(reply.status, "ok", JSON.stringify(reply.error));
  assert.equal(reply.controlId, "speech-controls");
  assert.equal(reply.controlRevision, 1);
  assert.equal(env.store.getImposedControl("2", "speech-controls").status, "active");

  env.window.serverSendCalls.length = 0;
  for (const text of ["forbidden", "FORBIDDEN", "ForBiDdEn", "f o r b i d d e n",
    "f-o-r-b-i-d-d-e-n", "I am forbidden.", "forbbidden", "forbiden"]) {
    const result = env.submitChat(text);
    assert.equal(result.blocked, true, "must block: " + text);
    assert.equal(result.inputAfter, text, "unsent message stays in chat input");
  }
  // Feedback was sent to the room as actions and identifies the Puppet.
  const actions = env.window.serverSendCalls.filter(call =>
    call.name === "ChatRoomChat" && call.payload.Type === "Action");
  assert.ok(actions.length >= 1);
  for (const call of actions) {
    assert.match(call.payload.Dictionary[0].Text,
      /^Sub tried to use a word forbidden by their Puppeteer\.$/);
  }
  assert.equal(env.window.sentChats.length, 0, "no Chat message is sent for a blocked attempt");
  assert.equal(env.sent.some(packet =>
    packet.kind === "command" && packet.to === "99"), false, "hidden transport is untouched");

  // False positive protection: "class" is allowed when "ass" is blocked.
  await setConfig(env, baseConfig({ blockedWords: ["ass"] }), 2, "op-ass");
  const allowed = env.submitChat("class");
  assert.equal(allowed.blocked, false);
  assert.equal(allowed.submitted, "class");
  const blocked = env.submitChat("ass");
  assert.equal(blocked.blocked, true);

  // Restart/refresh: a fresh runtime has no rules until restore, then
  // restores the newest saved configuration.
  const snapshot = env.snapshot();
  env.stop();
  assert.equal([...env.hooks.values()].reduce((sum, list) => sum + list.length, 0), 0,
    "cleanup removes all hooks");
  const restarted = createEnv({ initial: snapshot, skipRelationship: true });
  restarted.submitChat("ass");
  assert.equal(restarted.window.serverSendCalls.length, 0, "no code enforces before restore");
  const restored = await restarted.puppet.restorePersistedCommands();
  assert.deepEqual(plain(restored), ["speech-controls"]);
  const afterRestore = restarted.submitChat("ass");
  assert.equal(afterRestore.blocked, true, "restored blocked word is enforced");
  restarted.stop();
});

test("replacement transforms the sent message and then blocked words/limits are checked", async () => {
  const env = createEnv();
  await setConfig(env, baseConfig({
    replacements: [{ from: "hate", to: "like" }]
  }), 1, "op-rep");
  let result = env.submitChat("I HATE this.");
  assert.equal(result.blocked, false);
  assert.equal(result.submitted, "I LIKE this.");
  assert.equal(env.inputChat.value, "", "game clears input after a successful send");
  result = env.submitChat("whatever");
  assert.equal(result.submitted, "whatever");

  // Replacement introduces a blocked word -> message is blocked.
  await setConfig(env, baseConfig({
    blockedWords: ["bad"],
    replacements: [{ from: "hate", to: "bad" }]
  }), 2, "op-rep-block");
  result = env.submitChat("I hate this");
  assert.equal(result.blocked, true);
  assert.equal(result.inputAfter, "I hate this");
  const lastAction = env.window.serverSendCalls.filter(call => call.payload?.Type === "Action").pop();
  assert.match(lastAction.payload.Dictionary[0].Text, /forbidden by their Puppeteer/);
});

test("shouting, word limits and per-word character limits block with room feedback", async () => {
  const env = createEnv();
  env.window.serverSendCalls.length = 0;
  await setConfig(env, baseConfig({
    shouting: { enabled: true, threshold: 60 },
    maxWords: { enabled: true, value: 3 },
    minWords: { enabled: true, value: 2 },
    maxCharsPerWord: { enabled: true, value: 5 }
  }), 1, "op-limits");

  assert.equal(env.submitChat("Hello!").blocked, true, "min words blocks one word");
  assert.match(env.window.serverSendCalls.filter(c => c.payload?.Type === "Action").pop()
    .payload.Dictionary[0].Text,
    /^Sub's Puppeteer requires messages to contain at least 2 words\.$/);

  assert.equal(env.submitChat("one two three four").blocked, true);
  assert.match(env.window.serverSendCalls.filter(c => c.payload?.Type === "Action").pop()
    .payload.Dictionary[0].Text,
    /^Sub's Puppeteer forbids messages longer than 3 words\.$/);

  assert.equal(env.submitChat("hello wonderful").blocked, true);
  assert.match(env.window.serverSendCalls.filter(c => c.payload?.Type === "Action").pop()
    .payload.Dictionary[0].Text,
    /^Sub's Puppeteer forbids words longer than 5 characters\.$/);

  const shoutedInLimits = env.submitChat("STOP THAT NOW");
  assert.equal(shoutedInLimits.blocked, true, "all-caps message is rejected");
  assert.match(env.window.serverSendCalls.filter(c => c.payload?.Type === "Action").pop()
    .payload.Dictionary[0].Text,
    /^Sub's Puppeteer forbids shouting\.$/);
  // Verify shouting alone with a message within limits.
  await setConfig(env, baseConfig({ shouting: { enabled: true, threshold: 60 } }), 2, "op-shout");
  const shouted = env.submitChat("HELLO EVERYONE");
  assert.equal(shouted.blocked, true);
  assert.match(env.window.serverSendCalls.filter(c => c.payload?.Type === "Action").pop()
    .payload.Dictionary[0].Text,
    /^Sub's Puppeteer forbids shouting\.$/);
  assert.equal(env.submitChat("I live in the UK.").submitted, "I live in the UK.");
});

test("whispers, emotes, slash commands and hidden transport are not restricted", async () => {
  const env = createEnv();
  await setConfig(env, baseConfig({
    blockedWords: ["forbidden"],
    maxWords: { enabled: true, value: 1 }
  }), 1, "op-scope");
  for (const text of ["/me waves forbidden", "*waves forbidden*", "/w Bob forbidden",
    ".help", "!command", "((forbidden))", "PuppetClient"]) {
    const result = env.submitChat(text);
    assert.equal(result.blocked, false, "must not restrict: " + text);
    assert.equal(result.submitted, text);
  }
  assert.equal(env.window.serverSendCalls.length, 0);
  // Hidden transport packets are sent via ServerSend, not intercepted.
  assert.equal(env.sent.length >= 1, true, "responses use ServerSend directly");
});

test("forced speech sends real room chat, is idempotent, validated and active-tether-authorised", async () => {
  const env = createEnv();
  await setConfig(env, baseConfig({
    blockedWords: ["forbidden"],
    replacements: [{ from: "hate", to: "like" }]
  }), 1, "op-say-config");
  env.window.sentChats.length = 0;
  env.window.serverSendCalls.length = 0;

  const ok = await env.send({
    requestId: "req-say-1",
    command: "speech-controls.say",
    payload: { message: "I hate this room", operationId: "op-say-1" }
  });
  assert.equal(ok.status, "ok", JSON.stringify(ok.error));
  assert.equal(ok.result.operationId, "op-say-1");
  assert.equal(ok.result.sent, true);
  assert.equal(ok.result.text, "I like this room");
  assert.deepEqual(env.window.sentChats, ["I like this room"]);
  const chatCalls = env.window.serverSendCalls.filter(call =>
    call.name === "ChatRoomChat" && call.payload.Type === "Chat");
  assert.equal(chatCalls.length, 1);

  // Retry with the same operation ID never sends a second message.
  const duplicate = await env.send({
    requestId: "req-say-1-retry",
    command: "speech-controls.say",
    payload: { message: "I hate this room", operationId: "op-say-1" }
  });
  assert.equal(duplicate.status, "ok");
  assert.equal(duplicate.result.duplicate, true);
  assert.deepEqual(env.window.sentChats, ["I like this room"]);

  // Blocked word in forced speech is rejected back to the Puppeteer with no room feedback.
  const blocked = await env.send({
    requestId: "req-say-2",
    command: "speech-controls.say",
    payload: { message: "forbidden words", operationId: "op-say-2" }
  });
  assert.equal(blocked.status, "error");
  assert.equal(blocked.error.code, "SPEECH_REJECTED");
  assert.match(blocked.error.message, /forbidden by their Puppeteer/);
  assert.equal(env.window.sentChats.length, 1, "rejected forced speech does not send");
  assert.equal(env.window.serverSendCalls.filter(call => call.payload?.Type === "Action").length, 0,
    "forced speech rejection does not create a room-visible message");

  for (const message of ["", "/me waves", ".help", "!command", "*waves*", "((ooc))", "x".repeat(2501)]) {
    const bad = await env.send({
      requestId: "req-bad-" + Math.random().toString(36).slice(2, 8),
      command: "speech-controls.say",
      payload: { message, operationId: "op-bad-" + Math.random().toString(36).slice(2, 8) }
    });
    assert.equal(bad.status, "error", "should reject: " + message.slice(0, 20));
    assert.equal(["INVALID_MESSAGE", "UNSUPPORTED_SYNTAX", "MESSAGE_TOO_LONG"].includes(bad.error.code), true);
  }
  const badOp = await env.send({
    requestId: "req-bad-op",
    command: "speech-controls.say",
    payload: { message: "hello", operationId: "bad op id!" }
  });
  assert.equal(badOp.status, "error");
  assert.equal(badOp.error.code, "INVALID_OPERATION_ID");

  // Wrong sender is ignored by the runtime authorization gate.
  const before = env.sent.length;
  const wrongSender = await env.send({
    from: "99",
    requestId: "req-wrong-sender",
    command: "speech-controls.say",
    payload: { message: "hello", operationId: "op-wrong-sender" }
  });
  assert.equal(wrongSender.status, "error");
  assert.equal(env.window.sentChats.length, 1, "unauthorized sender cannot send");

  // Missing relationship record ownership is rejected.
  const rel = env.store.getRelationshipRecord();
  const savedParent = rel.parent;
  rel.parent = { memberNumber: "9", bondId: "bond:other" };
  env.store.saveRelationshipRecord(rel);
  const stale = await env.send({
    requestId: "req-stale",
    command: "speech-controls.say",
    payload: { message: "hello", operationId: "op-stale" }
  });
  assert.equal(stale.status, "error");
  assert.equal(stale.error.code, "NOT_TETHERED");
  rel.parent = savedParent;
  env.store.saveRelationshipRecord(rel);

  // Old saved allowForcedSpeech=false must be ignored: the active tether authorises speech.
  rel.allowForcedSpeech = false;
  env.store.saveRelationshipRecord(rel);
  const legacyAllowed = await env.send({
    requestId: "req-legacy-permission",
    command: "speech-controls.say",
    payload: { message: "legacy hello", operationId: "op-legacy-permission" }
  });
  assert.equal(legacyAllowed.status, "ok", JSON.stringify(legacyAllowed.error));
  assert.equal(env.window.sentChats[env.window.sentChats.length - 1], "legacy hello");
  delete rel.allowForcedSpeech;
  env.store.saveRelationshipRecord(rel);

  // A sealed Puppet or blocked Dom Client still rejects Forced Speech.
  rel.seal = true;
  env.store.saveRelationshipRecord(rel);
  const sealed = await env.send({
    requestId: "req-sealed",
    command: "speech-controls.say",
    payload: { message: "hello", operationId: "op-sealed" }
  });
  assert.equal(sealed.status, "error");
  assert.equal(sealed.error.code, "SEALED");
  rel.seal = null;
  rel.domBlocked = { by: "2", at: 1000 };
  env.store.saveRelationshipRecord(rel);
  const domBlocked = await env.send({
    requestId: "req-dom-blocked",
    command: "speech-controls.say",
    payload: { message: "hello", operationId: "op-dom-blocked" }
  });
  assert.equal(domBlocked.status, "error");
  assert.equal(domBlocked.error.code, "DOM_BLOCKED");
  rel.domBlocked = null;
  env.store.saveRelationshipRecord(rel);

  // Puppet not in a room.
  env.window.ChatRoomCharacter = [];
  const notInRoom = await env.send({
    requestId: "req-not-room",
    command: "speech-controls.say",
    payload: { message: "hello", operationId: "op-not-room" }
  });
  assert.equal(notInRoom.status, "error");
  assert.equal(notInRoom.error.code, "NOT_IN_ROOM");
  env.window.ChatRoomCharacter = [{ MemberNumber: 1 }];

  // Clear removes the rules and persists a disabled tombstone.
  const cleared = await env.send({
    requestId: "req-clear",
    command: "speech-controls.clear",
    payload: {},
    controlRevision: 2,
    operationId: "op-clear"
  });
  assert.equal(cleared.status, "ok");
  const tombstone = env.store.getImposedControl("2", "speech-controls");
  assert.equal(tombstone.enabled, false);
  assert.equal(tombstone.revision, 2);
  const afterClear = await env.send({
    requestId: "req-say-3",
    command: "speech-controls.say",
    payload: { message: "forbidden words", operationId: "op-say-3" }
  });
  assert.equal(afterClear.status, "ok", "clear removes speech rules");
  env.stop();
});

test("forced speech rejects a non-tethered player and an old Puppeteer after transfer", async () => {
  const env = createEnv({ skipRelationship: true });
  const noTether = await env.send({
    requestId: "req-say-no-tether",
    command: "speech-controls.say",
    payload: { message: "hello", operationId: "op-say-no-tether" }
  });
  assert.equal(noTether.status, "error");
  assert.equal(noTether.error.code, "NOT_TETHERED");
  assert.equal(env.window.sentChats.length, 0, "non-tethered player cannot use Forced Speech");
  env.stop();

  const oldEnv = createEnv();
  const rel = oldEnv.store.getRelationshipRecord();
  rel.parent = { memberNumber: "3", bondId: "bond:new-puppeteer" };
  oldEnv.store.saveRelationshipRecord(rel);
  const oldPuppeteer = await oldEnv.send({
    from: "2",
    requestId: "req-say-old-puppeteer",
    command: "speech-controls.say",
    payload: { message: "hello", operationId: "op-say-old-puppeteer" }
  });
  assert.ok(oldPuppeteer, "old Puppeteer receives an error response");
  assert.equal(oldPuppeteer.status, "error");
  assert.equal(oldPuppeteer.error.code, "NOT_TETHERED");
  assert.equal(oldEnv.window.sentChats.length, 0,
    "previous Puppeteer cannot use Forced Speech after a new tether starts");
  oldEnv.stop();
});

test("forced speech has no puppet toast and duplicate retries do not double count every-N replacements", async () => {
  const executorSource = fs.readFileSync(path.join(root, "Features/Executors/Speech-Controls.js"), "utf8");
  assert.equal(/pc-forced-speech-toast|showPuppetNotice|toastEl|toastTimers/.test(executorSource), false,
    "the unwanted Puppet Forced Speech notification is removed");
  assert.match(executorSource, /operations\.has\(operationId\)/,
    "duplicate-send protection remains");

  const controlSource = fs.readFileSync(path.join(root, "Features/Controls/Speech-Controls.js"), "utf8");
  assert.match(controlSource, /Every Nth occurrence/);
  assert.match(controlSource, /replaceChanceRange/);
  assert.match(controlSource, /% chance/);

  const env = createEnv();
  await setConfig(env, baseConfig({
    replacements: [{ from: "hate", to: "like", mode: "every", everyN: 2 }]
  }), 1, "op-every");
  env.window.sentChats.length = 0;
  const sendSay = (requestId, operationId) => env.send({
    requestId,
    command: "speech-controls.say",
    payload: { message: "I hate this", operationId }
  });

  const first = await sendSay("req-every-1", "op-every-1");
  assert.equal(first.status, "ok", JSON.stringify(first.error));
  assert.equal(first.result.text, "I hate this", "1st occurrence is not replaced");
  assert.deepEqual(env.window.sentChats, ["I hate this"]);

  // Duplicate operation ID returns the cached result and must not advance the counter.
  const duplicate = await sendSay("req-every-1-retry", "op-every-1");
  assert.equal(duplicate.status, "ok");
  assert.equal(duplicate.result.duplicate, true);
  assert.equal(duplicate.result.text, "I hate this");
  assert.deepEqual(env.window.sentChats, ["I hate this"], "no second room message is sent");

  const second = await sendSay("req-every-2", "op-every-2");
  assert.equal(second.status, "ok");
  assert.equal(second.result.text, "I like this", "2nd occurrence is replaced after the duplicate retry");

  const third = await sendSay("req-every-3", "op-every-3");
  assert.equal(third.result.text, "I hate this", "3rd occurrence is not replaced");
  assert.deepEqual(env.window.sentChats, ["I hate this", "I like this", "I hate this"]);
  env.stop();
});

test("failed forced speech sends restore every-N counters so retries are deterministic", async () => {
  const env = createEnv();
  await setConfig(env, baseConfig({
    replacements: [{ from: "hate", to: "like", mode: "every", everyN: 2 }]
  }), 1, "op-retry-config");
  const originalSend = env.window.ServerSend;
  let sendFailures = 1;
  env.window.ServerSend = function(name, payload) {
    if (sendFailures > 0 && name === "ChatRoomChat" && payload && payload.Type === "Chat") {
      sendFailures -= 1;
      throw new Error("simulated send failure");
    }
    return originalSend.call(this, name, payload);
  };
  env.window.sentChats.length = 0;
  const sendSay = (requestId, operationId) => env.send({
    requestId,
    command: "speech-controls.say",
    payload: { message: "I hate this", operationId }
  });

  // A pre-send environment failure must not advance the every-N counter.
  env.window.PuppetClientSedateIntegration = { isCommunicationBlocked: () => true };
  const blocked = await sendSay("req-retry-blocked", "op-retry-1");
  assert.equal(blocked.status, "error");
  assert.equal(blocked.error.code, "COMMUNICATION_BLOCKED");
  env.window.PuppetClientSedateIntegration = null;

  // A failed game send must not advance the counter either.
  const failed = await sendSay("req-retry-failed", "op-retry-1");
  assert.equal(failed.status, "error");
  assert.equal(failed.error.code, "SEND_FAILED");
  assert.equal(env.window.sentChats.length, 0);

  // Retrying the same operation ID yields the same first-occurrence output.
  const retried = await sendSay("req-retry-ok", "op-retry-1");
  assert.equal(retried.status, "ok", JSON.stringify(retried.error));
  assert.equal(retried.result.text, "I hate this", "1st occurrence stays unreplaced after retry");
  assert.deepEqual(env.window.sentChats, ["I hate this"]);

  const second = await sendSay("req-retry-second", "op-retry-2");
  assert.equal(second.status, "ok");
  assert.equal(second.result.text, "I like this", "2nd occurrence is replaced once");
  assert.deepEqual(env.window.sentChats, ["I hate this", "I like this"]);
  env.stop();
});
