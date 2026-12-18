"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(require.resolve("../Core/Puppeteer-Core.js"), "utf8");

function makeController() {
  const window = {};
  vm.runInNewContext(source, {
    window, console, document: undefined,
    Map, Set, Object, String, Number, Math, Date, JSON,
    Promise, TypeError, Error, RangeError, setTimeout, clearTimeout
  }, { filename: "Controller-Core.js" });
  let receive = null;
  const sent = [];
  const transport = {
    send(packet) { sent.push(packet); return true; },
    subscribe(handler) { receive = handler; return () => { receive = null; }; }
  };
  const authorized = new Set(["202"]);
  const controller = window.PuppetClientPuppeteerCore.create({
    id: "101", authorizeParticipant: id => authorized.has(String(id)), requestTimeoutMs: 1000
  });
  controller.attachTransport(transport);
  return { controller, sent, deliver: packet => receive?.(packet), authorized };
}

test("controller list is sourced from verified bonds and sends without discovery", () => {
  const env = makeController();
  assert.equal(env.sent.length, 0, "transport attach must not send hello/presence");
  assert.equal(env.controller.getParticipants().length, 0);
  env.controller.syncBondedParticipants([
    { memberNumber: 202, name: "Player 202" },
    { memberNumber: 303, name: "Unbonded Player" },
    { memberNumber: "invalid", name: "Invalid" }
  ]);
  assert.deepEqual(Array.from(env.controller.getParticipants(), peer => peer.id), ["202"]);
  assert.equal(env.controller.getParticipants()[0].bonded, true);
  assert.equal(env.controller.selectParticipant("202"), true);
  const requestId = env.controller.sendCommand("luck.set", { value: 7 }, "202");
  assert.equal(env.sent.length, 1);
  assert.equal(env.sent[0].kind, "command");
  assert.equal(env.sent[0].to, "202");
  assert.equal(env.sent.some(packet => ["hello", "presence", "goodbye"].includes(packet.kind)), false);

  let responses = 0;
  env.controller.onResponse(() => { responses += 1; });
  env.deliver({
    protocol: "PUPPET/1", version: 1, kind: "response", from: "303", to: "101",
    requestId, feature: "", command: "luck.set", result: { ok: true }
  });
  assert.equal(responses, 0, "a different sender cannot answer the request");
  env.deliver({
    protocol: "PUPPET/1", version: 1, kind: "response", from: "202", to: "101",
    requestId, feature: "", command: "luck.set", result: { ok: true }
  });
  assert.equal(responses, 1);

  env.authorized.delete("202");
  env.controller.syncBondedParticipants([]);
  assert.equal(env.controller.getParticipants().length, 0);
  assert.equal(env.controller.selectParticipant("202"), false);
  assert.throws(() => env.controller.sendCommand("luck.set", { value: 8 }, "202"),
    /verified Puppet bond/i);
});
