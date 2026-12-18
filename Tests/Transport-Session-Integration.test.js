"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const Engine = require("../Core/Bond-Engine.js");
const transportSource = fs.readFileSync(path.join(__dirname, "../Core/Transport.js"), "utf8");
const sessionSource = fs.readFileSync(path.join(__dirname, "../Core/Session.js"), "utf8");
const storageSource = fs.readFileSync(path.join(__dirname, "../Core/Storage.js"), "utf8");

class FakeGameServer {
  constructor(clock) {
    this.clock = clock;
    this.clients = new Map();
    this.sent = [];
  }

  addClient(id, room, savedSettings = null) {
    const key = String(id);
    const hooks = new Map();
    const intervals = new Map();
    let nextInterval = 1;
    const player = {
      MemberNumber: Number(key),
      Name: "Player " + key,
      ExtensionSettings: savedSettings || {}
    };
    const client = {
      id: key,
      room,
      hooks,
      intervals,
      player,
      context: null,
      store: null,
      wire: null,
      session: null
    };

    const context = {
      console,
      Player: player,
      ChatRoomCharacter: [],
      ServerSend: (name, payload) => this.serverSend(key, name, payload),
      ServerPlayerExtensionSettingsSync: keyName => {
        client.syncCalls = (client.syncCalls || 0) + 1;
        return true;
      },
      PuppetClientModSDK: {
        api: {
          hookFunction: (name, priority, callback) => {
            const fn = typeof priority === "function" ? priority : callback;
            if (typeof fn !== "function") throw new TypeError("hookFunction callback missing");
            const list = hooks.get(name) || [];
            const entry = { priority: Number(priority) || 0, fn };
            list.push(entry);
            list.sort((a, b) => a.priority - b.priority);
            hooks.set(name, list);
            return () => {
              const current = hooks.get(name) || [];
              hooks.set(name, current.filter(item => item !== entry));
            };
          }
        }
      },
      setInterval: (fn, delay) => {
        const token = nextInterval++;
        intervals.set(token, { fn, delay });
        return token;
      },
      clearInterval: token => intervals.delete(token),
      setTimeout,
      clearTimeout
    };

    context.window = context;
    client.context = vm.createContext(context);
    this.clients.set(key, client);

    context.PuppetBondEngine = Engine;
    vm.runInContext(storageSource, client.context, { filename: "Storage.js" });
    vm.runInContext(transportSource, client.context, { filename: "Transport.js" });
    vm.runInContext(sessionSource, client.context, { filename: "Session.js" });

    client.store = context.PuppetClientStorage.create(Number(key));
    client.wire = context.PuppetClientTransport.createSession();
    this.refreshRooms();
    return client;
  }

  startSession(client) {
    client.session = client.context.PuppetClientSession.create({
      memberNumber: Number(client.id),
      store: client.store,
      transport: client.wire,
      now: () => this.clock.value,
      setInterval: client.context.setInterval,
      clearInterval: client.context.clearInterval,
      dialogs: {
        showIncomingRequest() {},
        showConfirm() {},
        showIncomingSwapRequest() {},
        showSwapAcceptance() {},
        showWaiting() {},
        showStatus() {},
        close() {}
      }
    });
    client.session.start();
    return client;
  }

  refreshRooms() {
    for (const client of this.clients.values()) {
      client.context.ChatRoomCharacter = [...this.clients.values()]
        .filter(other => other.room === client.room)
        .map(other => ({
          MemberNumber: Number(other.id),
          Name: other.player.Name
        }));
    }
  }

  deliver(client, hookName, event) {
    const callbacks = client.hooks.get(hookName) || [];
    for (const hook of [...callbacks]) hook.fn([event], () => undefined);
  }

  serverSend(senderId, name, payload) {
    this.sent.push({
      senderId: String(senderId),
      name,
      payload: JSON.parse(JSON.stringify(payload))
    });

    if (name === "ChatRoomChat") {
      const sender = this.clients.get(String(senderId));
      if (!sender) return false;
      const target = payload.Target == null ? null : String(payload.Target);
      const recipients = [...this.clients.values()].filter(client =>
        client.id !== String(senderId) &&
        client.room === sender.room &&
        (target === null || client.id === target)
      );
      for (const recipient of recipients) {
        this.deliver(recipient, "ChatRoomMessage", {
          Type: payload.Type,
          Content: payload.Content,
          Dictionary: payload.Dictionary,
          Sender: Number(senderId)
        });
      }
      return true;
    }

    if (name === "AccountBeep") {
      const recipient = this.clients.get(String(payload.MemberNumber));
      if (!recipient || recipient.offline) return false;
      this.deliver(recipient, "ServerAccountBeep", {
        BeepType: payload.BeepType,
        MemberNumber: Number(senderId),
        Message: payload.Message
      });
      return true;
    }

    return false;
  }

  injectRoomEnvelope(senderId, targetId, packet) {
    const sender = this.clients.get(String(senderId));
    const recipient = this.clients.get(String(targetId));
    if (!sender || !recipient) throw new Error("Missing test client");
    this.deliver(recipient, "ChatRoomMessage", {
      Type: "Hidden",
      Content: "PuppetClient",
      Dictionary: packet,
      Sender: Number(senderId)
    });
  }

  injectBeepEnvelope(senderId, targetId, packet) {
    const recipient = this.clients.get(String(targetId));
    if (!recipient) throw new Error("Missing target test client");
    this.deliver(recipient, "ServerAccountBeep", {
      BeepType: "BCX",
      MemberNumber: Number(senderId),
      Message: { PuppetClient: packet }
    });
  }

  tickIntervals() {
    for (const client of this.clients.values()) {
      for (const timer of [...client.intervals.values()]) timer.fn();
    }
  }

  stop() {
    for (const client of this.clients.values()) {
      try { client.session?.stop?.(); } catch {}
      try { client.wire?.stop?.(); } catch {}
    }
  }

  transmissionsFrom(senderId) {
    return this.sent.filter(item => item.senderId === String(senderId));
  }
}

function createNetwork(ids, rooms = {}) {
  const clock = { value: 1000000 };
  const server = new FakeGameServer(clock);
  const clients = new Map();
  for (const id of ids) {
    const client = server.addClient(id, rooms[String(id)] || "room-a");
    clients.set(String(id), client);
  }
  server.refreshRooms();
  for (const client of clients.values()) server.startSession(client);
  server.refreshRooms();
  return { clock, server, clients };
}

function requestBond(from, to) {
  const result = from.session.handleAction({
    type: "request",
    targetMemberNumber: to.id,
    targetName: to.player.Name
  });
  assert.equal(result.ok, true, result.error?.message || "bond request failed");
  const transactionId = from.store.getRelationshipRecord().pendingTransactionId;
  assert.ok(transactionId, "request transaction must be persisted");
  return transactionId;
}

function completeBond(from, to, clock) {
  const transactionId = requestBond(from, to);
  const acceptance = to.session.handleAction({ type: "accept", transactionId });
  assert.equal(acceptance.ok, true, acceptance.message || "recipient could not accept request");
  clock.value += Engine.CONFIRM_DELAY_MS + 1;
  assert.equal(to.session.handleAction({ type: "confirm", transactionId }).ok, true);
  assert.equal(from.session.handleAction({ type: "confirm", transactionId }).ok, true);
  assert.equal(from.session.isVerifiedPuppet(to.id), true);
  assert.equal(to.session.isVerifiedPuppeteer(from.id), true);
  return transactionId;
}

test("real Transport + Session complete a cross-room bond and route by server sender", () => {
  const { clock, server, clients } = createNetwork(
    [101, 202, 303],
    { "101": "room-a", "202": "room-a", "303": "room-c" }
  );
  const a = clients.get("101");
  const b = clients.get("202");
  const c = clients.get("303");

  completeBond(a, b, clock);
  b.room = "room-b";
  server.refreshRooms();
  assert.ok(server.sent.some(item =>
    item.name === "AccountBeep" &&
    item.senderId === "101" &&
    String(item.payload.MemberNumber) === "202"
  ), "cross-room Session traffic must use the real account-beep transport");

  // A body claiming member 303 must not change the sender supplied by the
  // ServerAccountBeep event. The reply is routed to account 101, not 303.
  server.injectBeepEnvelope("101", "202", {
    protocol: "PUPPET/1",
    version: 1,
    kind: "record-request",
    from: "303",
    sender: "303"
  });
  assert.ok(server.sent.some(item =>
    item.name === "AccountBeep" &&
    item.senderId === "202" &&
    String(item.payload.MemberNumber) === "101"
  ), "reply must use the server-envelope sender, not forged packet fields");

  assert.equal(b.session.isVerifiedPuppeteer("101"), true);
  assert.equal(c.session.isVerifiedPuppeteer("101"), false);

  assert.equal(a.session.handleAction({
    type: "seal",
    memberNumber: "202"
  }).ok, true);
  assert.equal(b.session.isSealed(), true);

  // Keep the sealed A->B bond intact; release a separate C->A relationship
  // so release behavior is tested independently of the seal restriction.
  c.room = "room-a";
  server.refreshRooms();
  completeBond(c, a, clock);
  assert.equal(c.session.handleAction({
    type: "release",
    memberNumber: "101"
  }).ok, true);
  assert.equal(c.session.isVerifiedPuppet("101"), false);
  assert.equal(a.session.isVerifiedPuppeteer("303"), false);
  assert.equal(
    a.session.isVerifiedPuppet("202"),
    true,
    "unrelated A->B verification was lost after C->A release: " + JSON.stringify({
      verifiedPeers: a.session.getVerifiedPeers(),
      localRecord: a.session.getLocalRecord(),
      cachedB: a.store.getPeerRecord("202"),
      activeBond: Engine.activeBond(a.session.getWorld(), "101", "202")
    })
  );
  assert.equal(Engine.activeBond(a.session.getWorld(), "101", "202"), true);
  assert.equal(Engine.activeBond(c.session.getWorld(), "303", "101"), false);
  server.stop();
});

test("real Transport + Session enforce decline, duplicate requests, expiry and cycle prevention", () => {
  const { clock, server, clients } = createNetwork([401, 402, 403]);
  const a = clients.get("401");
  const b = clients.get("402");
  const c = clients.get("403");

  const first = requestBond(a, b);
  assert.equal(a.session.handleAction({
    type: "request",
    targetMemberNumber: b.id,
    targetName: b.player.Name
  }).ok, false, "duplicate pending request must be rejected");
  assert.equal(b.session.handleAction({
    type: "decline",
    transactionId: first
  }).ok, true);
  assert.equal(a.store.getRelationshipRecord().pendingTransactionId, null);

  const timeoutId = requestBond(a, c);
  clock.value += Engine.REQUEST_TTL_MS + 1;
  server.tickIntervals();
  assert.equal(a.store.getRelationshipRecord().pendingTransactionId, null);
  assert.equal(a.session.getWorld().transactions[timeoutId]?.phase, "cancelled");
  assert.equal(a.session.getWorld().transactions[timeoutId]?.cancelReason, "EXPIRED");

  completeBond(a, b, clock);
  completeBond(b, c, clock);
  const loop = c.session.handleAction({
    type: "request",
    targetMemberNumber: a.id,
    targetName: a.player.Name
  });
  assert.equal(loop.ok, false, "a three-client cycle must never be established");
  assert.equal(Engine.activeBond(c.session.getWorld(), "403", "401"), false);
  assert.equal(Engine.activeBond(a.session.getWorld(), "401", "403"), false);
  server.stop();
});

test("real Transport + Session complete a two-party swap after both Accept and Confirm", () => {
  const { clock, server, clients } = createNetwork([601, 602, 603]);
  const a = clients.get("601");
  const b = clients.get("602");

  completeBond(a, b, clock);
  clock.value += Engine.REQUEST_COOLDOWN_MS + 1;
  const started = a.session.handleAction({ type: "swap", memberNumber: "602" });
  assert.equal(started.ok, true, started.message || "swap request could not be started");
  const transactionId = a.store.getRelationshipRecord().pendingTransactionId;
  assert.ok(transactionId, "swap transaction must be persisted on the requester");

  assert.equal(
    b.store.getRelationshipRecord().pendingTransactionId,
    transactionId,
    "the Puppet account must persist the same swap transaction before accepting"
  );
  const puppetAccept = b.session.handleAction({ type: "accept", transactionId });
  assert.equal(puppetAccept.ok, true, puppetAccept.message || "Puppet could not accept swap");
  const puppeteerAccept = a.session.handleAction({ type: "accept", transactionId });
  assert.equal(puppeteerAccept.ok, true, puppeteerAccept.message || "Puppeteer could not accept swap");

  clock.value += Engine.CONFIRM_DELAY_MS + 1;
  const puppetConfirm = b.session.handleAction({ type: "confirm", transactionId });
  assert.equal(puppetConfirm.ok, true, puppetConfirm.message || "Puppet could not confirm swap");
  const puppeteerConfirm = a.session.handleAction({ type: "confirm", transactionId });
  assert.equal(puppeteerConfirm.ok, true, puppeteerConfirm.message || "Puppeteer could not confirm swap");

  assert.equal(Engine.activeBond(a.session.getWorld(), "602", "601"), true);
  assert.equal(Engine.activeBond(b.session.getWorld(), "602", "601"), true);
  assert.equal(Engine.activeBond(a.session.getWorld(), "601", "602"), false);
  assert.equal(Engine.activeBond(b.session.getWorld(), "601", "602"), false);
  assert.equal(a.store.getRelationshipRecord().parent?.memberNumber, "602");
  assert.equal(b.store.getRelationshipRecord().children.some(item => item.memberNumber === "601"), true);
  server.stop();
});

test("real Transport + Session fail closed when a peer disappears during reconnect", () => {
  const { clock, server, clients } = createNetwork(
    [501, 502, 503],
    { "501": "room-a", "502": "room-a", "503": "room-c" }
  );
  const a = clients.get("501");
  const b = clients.get("502");
  completeBond(a, b, clock);

  const bSettings = b.player.ExtensionSettings;
  server.stop();
  bSettings.PuppetClient = bSettings.PuppetClient || {};

  // A new server session for the Puppet has a newer record with no parent.
  const newer = b.store.getRelationshipRecord();
  newer.parent = null;
  newer.revision += 1;
  b.store.saveRelationshipRecord(newer);

  const reconnect = server.addClient(502, "room-b", bSettings);
  server.startSession(reconnect);
  const reconnectA = server.addClient(501, "room-a", a.player.ExtensionSettings);
  server.startSession(reconnectA);

  reconnectA.session.reconcile();
  assert.equal(reconnectA.session.isVerifiedPuppet("502"), false);
  assert.equal(reconnect.session.isVerifiedPuppeteer("501"), false);
  assert.equal(Engine.activeBond(reconnectA.session.getWorld(), "501", "502"), false);
  server.stop();
});
