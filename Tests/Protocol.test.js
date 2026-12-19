"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const compatSource = fs.readFileSync(path.join(root, "Core/Compatibility.js"), "utf8");
const transportSource = fs.readFileSync(path.join(root, "Core/Transport.js"), "utf8");

function loadTransport() {
  const hooks = [];
  const sent = [];
  const window = {
    console,
    PuppetClientModSDK: {
      api: {
        hookFunction(name, priority, callback) {
          hooks.push({ name, priority, callback });
          return () => {};
        }
      }
    },
    ServerSend(name, payload) {
      sent.push({ name, payload: JSON.parse(JSON.stringify(payload)) });
    },
    ChatRoomCharacter: []
  };
  window.window = window;
  const context = vm.createContext({ window, console, setTimeout, clearTimeout });
  vm.runInContext(compatSource, context, { filename: "Core/Compatibility.js" });
  vm.runInContext(transportSource, context, { filename: "Core/Transport.js" });
  const hook = name => hooks.find(item => item.name === name).callback;
  return { window, transport: window.PuppetClientTransport, hook, sent };
}

function hiddenData(dictionary, sender = 2) {
  return [{ Type: "Hidden", Content: "PuppetClient", Sender: sender, Dictionary: dictionary }];
}

test("protocol metadata separates supported protocol and message version", () => {
  const { transport } = loadTransport();
  assert.equal(transport.protocol, "PUPPET/1");
  assert.equal(transport.version, 1);
  assert.deepEqual(Array.from(transport.supportedProtocols), ["PUPPET/1"]);
  assert.deepEqual(Array.from(transport.supportedVersions), [1]);
  assert.equal(transport.isCompatible("PUPPET/1", 1), true);
  assert.equal(transport.isCompatible("PUPPET/2", 1), false);
  assert.equal(transport.isCompatible("PUPPET/1", 2), false);
});

test("compatible old and new clients using PUPPET/1 version 1 still communicate", () => {
  const { transport, hook, sent } = loadTransport();
  const received = [];
  const session = transport.createSession();
  session.subscribe(message => received.push(message));
  const outgoing = {
    kind: "bond-sync",
    to: "1",
    protocol: "PUPPET/1",
    version: 1,
    record: { memberNumber: "2", schemaVersion: 7, revision: 1 }
  };
  assert.equal(transport.sendRoom({ ...outgoing, to: "1" }, "1"), true);
  assert.equal(sent.length, 1);
  const outbound = sent[0];
  assert.equal(outbound.name, "ChatRoomChat");
  assert.equal(outbound.payload.Type, "Hidden");
  assert.equal(outbound.payload.Content, "PuppetClient");
  assert.equal(outbound.payload.Dictionary.protocol, "PUPPET/1");
  assert.equal(outbound.payload.Dictionary.version, 1);
  assert.equal(typeof outbound.payload.Dictionary.messageId, "string");
  assert.equal(outbound.payload.Target, 1);

  const nextCalls = [];
  hook("ChatRoomMessage")(hiddenData(outbound.payload.Dictionary, 2), args => { nextCalls.push(args); });
  assert.equal(received.length, 1, "a newer application client's PUPPET/1 packet is accepted");
  assert.equal(received[0].sender, "2");
  assert.equal(received[0].packet.from, "2");
  assert.equal(received[0].packet.version, 1);
  assert.equal(nextCalls.length, 0, "Puppet Client hidden transport is consumed, not shown as chat");
  session.close();
});

test("unsupported protocol versions and malformed packets are rejected and counted", () => {
  const { transport, hook } = loadTransport();
  let received = 0;
  transport.createSession().subscribe(() => { received += 1; });
  const callback = hook("ChatRoomMessage");
  callback(hiddenData({ protocol: "PUPPET/2", version: 1, kind: "bond-sync" }), () => {});
  callback(hiddenData({ protocol: "PUPPET/1", version: 2, kind: "bond-sync" }), () => {});
  callback(hiddenData({ protocol: "PUPPET/1", version: "1", kind: "bond-sync" }), () => {});
  callback(hiddenData({ protocol: "PUPPET/1" }), () => {});
  callback(hiddenData({ protocol: "PUPPET/1", version: 1, kind: "future-command" }), () => {});
  callback([{ Type: "Hidden", Content: "PuppetClient", Sender: "not-a-number", Dictionary: { protocol: "PUPPET/1", version: 1 } }], () => {});
  callback([{ Type: "Hidden", Content: "PuppetClient", Sender: 2, Dictionary: null }], () => {});
  assert.equal(received, 1, "only the valid protocol/version reaches the subscriber; unknown kinds are rejected later by Session");
  const status = transport.status();
  assert.equal(status.stats.rejectedProtocol, 1);
  assert.equal(status.stats.rejectedVersion, 3, "missing, non-numeric and wrong numeric versions are rejected");
  assert.equal(status.stats.malformed, 2);
  assert.equal(status.stats.accepted, 1, "valid envelope with unknown command reaches Session, which rejects unsupported commands");
});

test("packet-body sender claims never replace the server envelope sender", () => {
  const { transport, hook } = loadTransport();
  const received = [];
  transport.createSession().subscribe(message => received.push(message));
  hook("ChatRoomMessage")(hiddenData({
    protocol: "PUPPET/1", version: 1, kind: "bond-sync",
    from: "999", sender: "999"
  }, 2), () => {});
  assert.equal(received.length, 1);
  assert.equal(received[0].sender, "2");
  assert.equal(received[0].packet.from, "2");
  assert.equal(Object.prototype.hasOwnProperty.call(received[0].packet, "sender"), false);
});

test("account-beep transport preserves its size limit and envelope identity", () => {
  const { transport, hook, sent } = loadTransport();
  const received = [];
  transport.createSession().subscribe(message => received.push(message));
  assert.equal(transport.sendBeep({ kind: "bond-sync", record: { ok: true } }, 2), true);
  assert.equal(sent[0].name, "AccountBeep");
  assert.equal(sent[0].payload.MemberNumber, 2);
  assert.equal(sent[0].payload.BeepType, "BCX");
  const packet = sent[0].payload.Message.PuppetClient;
  hook("ServerAccountBeep")([{
    BeepType: "BCX", MemberNumber: 2, Message: { PuppetClient: packet }
  }], () => {});
  assert.equal(received.length, 1);
  assert.equal(received[0].channel, "beep");
  assert.equal(received[0].sender, "2");
  const huge = { kind: "bond-sync", blob: "x".repeat(2000) };
  assert.equal(transport.sendBeep(huge, 2), false, "oversized account-beep packets are refused");
});
