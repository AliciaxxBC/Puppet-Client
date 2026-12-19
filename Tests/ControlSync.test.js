"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const sources = {
  layers: fs.readFileSync(path.join(root, "Core/Layers.js"), "utf8"),
  controls: fs.readFileSync(path.join(root, "Core/Control-State.js"), "utf8"),
  storage: fs.readFileSync(path.join(root, "Core/Storage.js"), "utf8"),
  puppeteer: fs.readFileSync(path.join(root, "Core/Puppeteer-Core.js"), "utf8")
};

function plain(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function createPuppeteerHarness() {
  const player = { MemberNumber: 1, ExtensionSettings: {} };
  const window = {
    console,
    Player: player,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    ServerPlayerExtensionSettingsSync() {},
    PuppetClientAccountStore: null,
    PuppetBondSession: null
  };
  const context = vm.createContext({ window, console, Date, Math, setTimeout, clearTimeout });
  vm.runInContext(sources.layers, context, { filename: "Core/Layers.js" });
  vm.runInContext(sources.controls, context, { filename: "Core/Control-State.js" });
  vm.runInContext(sources.storage, context, { filename: "Core/Storage.js" });
  vm.runInContext(sources.puppeteer, context, { filename: "Core/Puppeteer-Core.js" });
  const store = window.PuppetClientStorage.create("1");
  const rel = store.getRelationshipRecord();
  rel.children = [{ memberNumber: "2", bondId: "bond:out" }, { memberNumber: "3", bondId: "bond:out-3" }];
  store.saveRelationshipRecord(rel);
  window.PuppetClientAccountStore = store;

  let handler = null;
  const sent = [];
  const transportState = { online: true };
  const transport = {
    subscribe(fn) { handler = fn; return () => { if (handler === fn) handler = null; }; },
    send(packet) { sent.push(plain(packet)); return transportState.online; }
  };
  const journal = new Map();
  const acked = [];
  const cancelled = [];
  window.PuppetBondSession = {
    queueControlCommand(input) {
      const id = "ctrl-" + input.requestId;
      journal.set(id, { ...plain(input.packet), kind: "command", to: input.puppetId });
      return id;
    },
    acknowledgeControlCommand(requestId, peer) {
      acked.push({ requestId, peer });
      return journal.delete("ctrl-" + requestId);
    },
    cancelControlCommand(requestId, peer) {
      cancelled.push({ requestId, peer });
      return journal.delete("ctrl-" + requestId);
    }
  };
  const puppeteer = window.PuppetClientPuppeteerCore.create({ id: "1" });
  // Expose a minimal DOM only for cleanup after UI construction was skipped.
  context.document = { getElementById: () => null };
  const responses = [];
  puppeteer.onResponse(message => responses.push(plain(message)));
  puppeteer.setAuthorization(id => id === "2" || id === "3");
  puppeteer.attachTransport(transport);
  puppeteer.syncBondedParticipants([
    { memberNumber: "2", name: "Puppet Two" },
    { memberNumber: "3", name: "Puppet Three" }
  ]);
  sent.length = 0;
  return {
    window, store, puppeteer, sent, responses, journal, acked, cancelled, transportState,
    deliver(packet) {
      assert.ok(handler);
      handler({ protocol: "PUPPET/1", version: 1, ...packet });
    },
    stop() { puppeteer.stop(); }
  };
}

const PAYLOAD = { blockSelfEscape: false, blockTyingOthers: false, blockCommunication: true };

test("Puppeteer requests are persisted before send, queued offline, superseded safely and confirmed by revision", () => {
  const env = createPuppeteerHarness();
  env.transportState.online = false;
  const first = env.puppeteer.sendCommand("sedate.set", PAYLOAD, "2");
  assert.equal(typeof first, "string");
  assert.equal(env.journal.size, 1, "command is queued in the durable journal");
  const firstRecord = env.store.getRequestedControl("2", "sedate");
  assert.equal(firstRecord.status, "pending");
  assert.equal(firstRecord.revision, 1);
  assert.equal(firstRecord.applied, false);
  assert.equal(firstRecord.operationId, first);
  assert.ok(env.sent.some(packet => packet.requestId === first && packet.controlRevision === 1 &&
    packet.operationId === first && packet.to === "2"));
  assert.ok(env.responses.some(message => message.requestId === first && message.status === "queued"),
    "offline state is reported as queued, never confirmed");

  // A newer change supersedes the old request, removes its journal entry, and
  // creates revision 2 without waiting for the offline Puppet.
  env.transportState.online = true;
  const second = env.puppeteer.sendCommand("sedate.set", {
    blockSelfEscape: true, blockTyingOthers: false, blockCommunication: true
  }, "2");
  assert.notEqual(second, first);
  assert.equal(env.journal.has("ctrl-" + first), false, "old queued request is cancelled");
  assert.equal(env.journal.has("ctrl-" + second), true);
  assert.equal(env.cancelled.some(item => item.requestId === first && item.peer === "2"), true);
  assert.equal(env.store.getRequestedControl("2", "sedate").revision, 2);
  assert.equal(env.store.getRequestedControl("2", "sedate").status, "pending");

  // Late response for the superseded revision is ignored.
  env.deliver({
    kind: "response", from: "2", to: "1", requestId: first, feature: "",
    command: "sedate.set", status: "ok", result: PAYLOAD,
    controlId: "sedate", controlRevision: 1, relationshipId: "bond:out"
  });
  assert.equal(env.store.getRequestedControl("2", "sedate").revision, 2);
  assert.equal(env.store.getRequestedControl("2", "sedate").status, "pending");

  // A response with a mismatching revision is rejected.
  env.deliver({
    kind: "response", from: "2", to: "1", requestId: second, feature: "",
    command: "sedate.set", status: "ok", result: PAYLOAD,
    controlId: "sedate", controlRevision: 1, relationshipId: "bond:out"
  });
  assert.equal(env.store.getRequestedControl("2", "sedate").status, "pending");
  assert.equal(env.acked.length, 0);

  // Matching confirmation moves the requested record to confirmed/applied and
  // acknowledges the durable journal entry for the addressed peer only.
  env.deliver({
    kind: "response", from: "2", to: "1", requestId: second, feature: "",
    command: "sedate.set", status: "ok",
    result: { blockSelfEscape: true, blockTyingOthers: false, blockCommunication: true },
    controlId: "sedate", controlRevision: 2, relationshipId: "bond:out"
  });
  const confirmed = env.store.getRequestedControl("2", "sedate");
  assert.equal(confirmed.status, "confirmed");
  assert.equal(confirmed.applied, true);
  assert.equal(confirmed.revision, 2);
  assert.equal(env.journal.has("ctrl-" + second), false, "journal acknowledged after confirmation");
  assert.deepEqual(plain(env.acked), [{ requestId: second, peer: "2" }]);
  assert.ok(env.store.getControlHistory().some(entry => entry.status === "confirmed" && entry.operationId === second));
  // Puppet 3 is isolated.
  assert.equal(env.store.getRequestedControl("3", "sedate"), null);
  env.stop();
});

test("control-state snapshot merges newer Puppet records and never downgrades a newer requested revision", () => {
  const env = createPuppeteerHarness();
  const requestId = env.puppeteer.sendCommand("luck.set", { enabled: true, luck: 25 }, "2");
  env.deliver({
    kind: "response", from: "2", to: "1", requestId, feature: "", command: "luck.set",
    status: "ok", result: { enabled: true, luck: 25 },
    controlId: "luck", controlRevision: 1, relationshipId: "bond:out"
  });
  assert.equal(env.store.getRequestedControl("2", "luck").revision, 1);

  // Force a sync request and capture its request id.
  env.sent.length = 0;
  assert.equal(env.puppeteer.syncControlsForParticipant("2", true), true);
  const sync = env.sent.find(packet => packet.command === "controlState.get");
  assert.ok(sync, "sync sends a read-only controlState.get command");
  // Newer authoritative record on the Puppet arrives.
  env.deliver({
    kind: "response", from: "2", to: "1", requestId: sync.requestId,
    feature: "control-sync", command: "controlState.get", status: "ok",
    result: {
      relationshipId: "bond:out", puppetAccountId: "2",
      controls: [
        { controlId: "luck", enabled: true, revision: 4, status: "active",
          payload: { enabled: true, luck: 75 }, applied: true, appliedAt: 10,
          updatedAt: 10, operationId: "puppet-side-4" },
        { controlId: "sedate", enabled: true, revision: 2, status: "active",
          payload: PAYLOAD, applied: true, appliedAt: 20, updatedAt: 20,
          operationId: "puppet-side-s" }
      ]
    }
  });
  assert.equal(env.store.getRequestedControl("2", "luck").revision, 4);
  assert.equal(env.store.getRequestedControl("2", "luck").payload.luck, 75);
  assert.equal(env.store.getRequestedControl("2", "luck").status, "confirmed");
  assert.equal(env.store.getRequestedControl("2", "sedate").revision, 2);
  assert.equal(env.store.getRequestedControl("2", "sedate").status, "confirmed");

  // An older snapshot cannot roll the requested revision back.
  env.sent.length = 0;
  env.puppeteer.syncControlsForParticipant("2", true);
  const older = env.sent.find(packet => packet.command === "controlState.get");
  env.deliver({
    kind: "response", from: "2", to: "1", requestId: older.requestId,
    feature: "control-sync", command: "controlState.get", status: "ok",
    result: {
      relationshipId: "bond:out", puppetAccountId: "2",
      controls: [{ controlId: "luck", enabled: false, revision: 1, status: "disabled",
        payload: {}, applied: false, appliedAt: null, updatedAt: 1, operationId: "old" }]
    }
  });
  assert.equal(env.store.getRequestedControl("2", "luck").revision, 4);
  assert.equal(env.store.getRequestedControl("2", "luck").payload.luck, 75);
  env.stop();
});

test("cancelling pending controls for an ended tether keeps another Puppet's queue intact", () => {
  const env = createPuppeteerHarness();
  env.transportState.online = true;
  const two = env.puppeteer.sendCommand("luck.set", { enabled: true, luck: 10 }, "2");
  const three = env.puppeteer.sendCommand("luck.set", { enabled: true, luck: 20 }, "3");
  env.puppeteer.cancelPendingForPeer("2", "RELATIONSHIP_ENDED");
  assert.equal(env.journal.has("ctrl-" + two), false);
  assert.equal(env.journal.has("ctrl-" + three), true, "other Puppet queue remains");
  assert.ok(env.responses.some(message => message.requestId === two && message.status === "error" &&
    message.error.code === "RELATIONSHIP_ENDED"));
  env.stop();
});
