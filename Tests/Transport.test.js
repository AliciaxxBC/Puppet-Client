"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync(require.resolve("../Core/Transport.js"), "utf8");

function setup() {
  const hooks = new Map();
  const sent = [];
  const window = {
    PuppetClientModSDK: {
      api: {
        hookFunction(name, priority, callback) {
          hooks.set(name, { priority, callback });
          return () => hooks.delete(name);
        }
      }
    },
    ServerSend(name, payload) { sent.push({ name, payload }); }
  };
  vm.runInNewContext(source, {
    window, console, Map, Set, Object, String, Number, Math, JSON, TypeError, Error
  });
  return { window, hooks, sent };
}

test("room transport replaces packet-body sender with ChatRoomMessage.Sender", () => {
  const env = setup();
  const transport = env.window.PuppetClientTransport.create({ localId: "200", role: "puppeteer" });
  let received = null;
  transport.subscribe(packet => { received = packet; });
  env.hooks.get("ChatRoomMessage").callback([{
    Content: "PuppetClient", Type: "Hidden", Sender: 100,
    Dictionary: { protocol: "PUPPET/1", version: 1, kind: "hello", from: "999", sender: "888", role: "puppeteer" }
  }], () => { throw new Error("The hidden message should be consumed."); });
  assert.equal(received.from, "100");
  assert.equal(received.sender, undefined);
  assert.equal(received.role, "puppeteer");
  assert.equal(received.protocol, "PUPPET/1");
  assert.equal(received.version, 1);
  transport.close();
});

test("unrelated game chat is passed through", () => {
  const env = setup();
  let called = false;
  const result = env.hooks.get("ChatRoomMessage").callback([{
    Content: "normal", Type: "Chat", Sender: 100, Dictionary: {}
  }], () => { called = true; return "next"; });
  assert.equal(called, true);
  assert.equal(result, "next");
});

test("account beep sender comes from ServerAccountBeep.MemberNumber", () => {
  const env = setup();
  const session = env.window.PuppetClientTransport.createSession();
  let received = null;
  session.subscribe(message => { received = message; });
  env.hooks.get("ServerAccountBeep").callback([{
    BeepType: "BCX", MemberNumber: 321,
    Message: { PuppetClient: { protocol: "PUPPET/1", version: 1, kind: "reconcile-response", from: "654", sender: "999" } }
  }], () => { throw new Error("The private account message should be consumed."); });
  assert.equal(received.sender, "321");
  assert.equal(received.packet.from, "321");
  assert.equal(received.packet.sender, undefined);
  assert.equal(received.packet.version, 1);
  assert.equal(received.channel, "beep");
  session.close();
});

test("outgoing room and account messages use distinct Puppet Client envelopes", () => {
  const env = setup();
  const session = env.window.PuppetClientTransport.createSession();
  assert.equal(session.sendRoom({ kind: "request" }, "456"), true);
  assert.equal(session.sendBeep({ kind: "reconcile-request" }, "789"), true);
  assert.equal(env.sent[0].name, "ChatRoomChat");
  assert.equal(env.sent[0].payload.Content, "PuppetClient");
  assert.equal(env.sent[0].payload.Type, "Hidden");
  assert.equal(env.sent[0].payload.Target, 456);
  assert.equal(env.sent[0].payload.Dictionary.protocol, "PUPPET/1");
  assert.equal(env.sent[0].payload.Dictionary.version, 1);
  assert.equal(env.sent[0].payload.Dictionary.from, undefined);
  assert.equal(env.sent[1].name, "AccountBeep");
  assert.equal(env.sent[1].payload.MemberNumber, 789);
  assert.equal(env.sent[1].payload.Message.PuppetClient.protocol, "PUPPET/1");
  assert.equal(env.sent[1].payload.Message.PuppetClient.version, 1);
  assert.equal(env.sent[1].payload.Message.PuppetClient.from, undefined);
  session.close();
});

test("transport rejects legacy, unversioned and unsupported protocol packets", () => {
  const env = setup();
  const session = env.window.PuppetClientTransport.createSession();
  const received = [];
  session.subscribe(message => received.push(message));
  const hook = env.hooks.get("ChatRoomMessage").callback;
  const packets = [
    { protocol: "LEGACY/1", version: 1, kind: "hello" },
    { protocol: "LUCY3", version: 1, kind: "hello" },
    { protocol: "PUPPET/1", kind: "hello" },
    { protocol: "PUPPET/1", version: 2, kind: "hello" }
  ];
  for (const packet of packets) {
    hook([{
      Content: "PuppetClient", Type: "Hidden", Sender: 100, Dictionary: packet
    }], () => undefined);
  }
  assert.equal(received.length, 0);
  assert.equal(env.window[String.fromCharCode(76, 117, 99, 121) + "BCV3Transport"], undefined);
  assert.equal(env.window.PuppetClientTransport.version, 1);
  session.close();
});


test("feature transport uses room chat for room peers and account beeps cross-room", () => {
  const env = setup();
  env.window.ChatRoomCharacter = [{ MemberNumber: 456 }];
  const transport = env.window.PuppetClientTransport.create({ localId: "200" });
  assert.equal(transport.send({ kind: "command", to: "456" }), true);
  assert.equal(env.sent[0].name, "ChatRoomChat");
  assert.equal(env.sent[0].payload.Target, 456);
  assert.equal(transport.send({ kind: "command", to: "789" }), true);
  assert.equal(env.sent[1].name, "AccountBeep");
  assert.equal(env.sent[1].payload.MemberNumber, 789);
  assert.equal(env.sent[1].payload.Message.PuppetClient.version, 1);
  transport.close();
});
